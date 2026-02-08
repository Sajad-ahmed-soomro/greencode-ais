import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

declare const fetch: (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string>; json(): Promise<unknown> }>;

const DIAGNOSTIC_COLLECTION = 'greencode';
let diagnosticCollection: vscode.DiagnosticCollection;
let statusBarItem: vscode.StatusBarItem;
let lastAnalysis: { issues: any[]; patches: any[] } = { issues: [], patches: [] };

export function activate(context: vscode.ExtensionContext) {
  console.log('GreenCode AI extension activated');
  diagnosticCollection = vscode.languages.createDiagnosticCollection(DIAGNOSTIC_COLLECTION);
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  context.subscriptions.push(diagnosticCollection, statusBarItem);

  const config = () => vscode.workspace.getConfiguration('greencode');
  const gatewayUrl = () => (config().get<string>('gatewayUrl') || 'http://localhost:5400').replace(/\/$/, '');

  const runAnalysisCommand = vscode.commands.registerCommand('greencode.runAnalysis', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showErrorMessage('No active editor found');
      return;
    }
    const doc = editor.document;
    if (doc.languageId !== 'java') {
      vscode.window.showWarningMessage('GreenCode AI analysis is supported for Java files. Use Gateway for other languages.');
    }
    await runAnalysisForDocument(doc, gatewayUrl());
  });

  const applyFixCommand = vscode.commands.registerCommand('greencode.applyFix', async (issueId?: string) => {
    if (issueId) {
      await applyFixById(issueId);
    } else {
      const editor = vscode.window.activeTextEditor;
      if (editor) await applyFixAtCursor(editor);
        else vscode.window.showErrorMessage('No active editor');
    }
  });

  const analyzeOnSave = vscode.workspace.onDidSaveTextDocument(async (doc: vscode.TextDocument) => {
    if (!config().get<boolean>('analyzeOnSave') || doc.languageId !== 'java') return;
    if (config().get<boolean>('enabled') !== false) {
      await runAnalysisForDocument(doc, gatewayUrl());
    }
  });

  const codeActionProvider = vscode.languages.registerCodeActionsProvider(
    { language: 'java' },
    {
      provideCodeActions(document: vscode.TextDocument, range: vscode.Range, context: vscode.CodeActionContext) {
        const actions: vscode.CodeAction[] = [];
        const filePath = path.basename(document.uri.fsPath);
        for (const diag of context.diagnostics) {
          if (diag.source !== DIAGNOSTIC_COLLECTION) continue;
          const issueId = (diag as any).issueId as string | undefined;
          if (!issueId) continue;
          const patch = lastAnalysis.patches.find((p: any) => p.issueId === issueId);
          if (patch && patch.recommendation) {
            const action = new vscode.CodeAction(
              `GreenCode: ${patch.recommendation.slice(0, 50)}...`,
              vscode.CodeActionKind.QuickFix
            );
            action.diagnostics = [diag];
            action.command = { command: 'greencode.applyFix', title: 'Apply fix', arguments: [issueId] };
            actions.push(action);
          }
        }
        return actions;
      },
    }
  );

  const hoverProvider = vscode.languages.registerHoverProvider(
    { scheme: 'file', language: 'java' },
    {
      async provideHover(document: vscode.TextDocument, position: vscode.Position) {
        const filePath = path.basename(document.uri.fsPath);
        const line = position.line;
        const issues = lastAnalysis.issues.filter(
          (i: any) => i.filePath === filePath && (i.line === line || i.line === line + 1)
        );
        if (issues.length === 0) return null;
        const md = new vscode.MarkdownString();
        md.appendMarkdown('**GreenCode AI**\n\n');
        for (const issue of issues) {
          md.appendMarkdown(`- **${issue.agent}** (${issue.severity}): ${issue.description}\n`);
          if (issue.recommendation) md.appendMarkdown(`  → ${issue.recommendation}\n`);
        }
        return new vscode.Hover(md);
      },
    }
  );

  context.subscriptions.push(
    runAnalysisCommand,
    applyFixCommand,
    analyzeOnSave,
    codeActionProvider,
    hoverProvider
  );
  statusBarItem.text = '$(beaker) GreenCode';
  statusBarItem.tooltip = 'GreenCode AI – Run analysis from Command Palette';
  statusBarItem.show();
}

async function runAnalysisForDocument(document: vscode.TextDocument, gatewayUrl: string) {
  statusBarItem.text = '$(sync~spin) GreenCode analyzing…';
  try {
    const code = document.getText();
    const fileName = path.basename(document.uri.fsPath);
    const res = await fetch(`${gatewayUrl}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, fileName }),
    });
    if (!res.ok) {
      const err = await res.text();
      throw new Error(err || `HTTP ${res.status}`);
    }
    const data = (await res.json()) as { unifiedIssues?: unknown[]; patches?: unknown[] };
    const issues: any[] = data.unifiedIssues || [];
    const patches: any[] = data.patches || [];
    lastAnalysis = { issues, patches };

    const severityThreshold = vscode.workspace.getConfiguration('greencode').get<string>('severityThreshold') || 'medium';
    const order = { high: 0, medium: 1, low: 2 };
    const threshold = order[severityThreshold as keyof typeof order] ?? 1;
    const filtered = issues.filter((i: any) => (order[i.severity as keyof typeof order] ?? 2) <= threshold);

    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const issue of filtered) {
      const fp = issue.filePath || fileName;
      if (!byFile.has(fp)) byFile.set(fp, []);
      const range = new vscode.Range(issue.line || 0, 0, issue.line || 0, 256);
      const severity = issue.severity === 'high' ? vscode.DiagnosticSeverity.Error
        : issue.severity === 'medium' ? vscode.DiagnosticSeverity.Warning
        : vscode.DiagnosticSeverity.Information;
      const diag = new vscode.Diagnostic(range, `[${issue.agent}] ${issue.description}`, severity);
      diag.source = DIAGNOSTIC_COLLECTION;
      (diag as any).issueId = issue.id;
      if (issue.recommendation) diag.code = issue.recommendation;
      byFile.get(fp)!.push(diag);
    }

    diagnosticCollection.clear();
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    for (const [file, diags] of byFile) {
      const uri = workspaceRoot && fs.existsSync(path.join(workspaceRoot, file))
        ? vscode.Uri.file(path.join(workspaceRoot, file))
        : document.uri;
      diagnosticCollection.set(uri, diags);
    }
    statusBarItem.text = `$(check) GreenCode: ${issues.length} issues`;
    statusBarItem.tooltip = `${issues.length} issues, ${patches.length} fixes`;
    vscode.window.showInformationMessage(`GreenCode AI: ${issues.length} issues found. Check Problems panel.`);
  } catch (error: any) {
    statusBarItem.text = '$(warning) GreenCode';
    statusBarItem.tooltip = error?.message || 'Analysis failed';
    const msg = error?.message || String(error);
    const isNetwork = /fetch failed|ECONNREFUSED|ENOTFOUND|network|connection/i.test(msg);
    if (isNetwork) {
      vscode.window.showErrorMessage(
        `GreenCode AI: Cannot reach the gateway at ${gatewayUrl}. Start it with: cd modules/gateway && npm start`,
        'Open settings'
      ).then((choice) => {
        if (choice === 'Open settings') {
          vscode.commands.executeCommand('workbench.action.openSettings', 'greencode.gatewayUrl');
        }
      });
    } else {
      vscode.window.showErrorMessage(`GreenCode AI analysis failed: ${msg}`);
    }
  }
}

async function applyFixById(issueId: string) {
  const patch = lastAnalysis.patches.find((p: any) => p.issueId === issueId);
  if (!patch) {
    vscode.window.showWarningMessage('Fix not found. Run analysis first.');
    return;
  }
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage('Open the file to apply the fix.');
    return;
  }
  const fileName = path.basename(editor.document.uri.fsPath);
  if (patch.filePath !== fileName) {
    vscode.window.showWarningMessage(`Fix is for ${patch.filePath}. Open that file to apply.`);
    return;
  }
  const line = Math.max(0, (patch.line || 1) - 1);
  const range = new vscode.Range(line, 0, line, 1024);
  const replacement = patch.code || patch.recommendation || '';
  await editor.edit((eb: vscode.TextEditorEdit) => eb.replace(range, replacement));
  vscode.window.showInformationMessage('Fix applied.');
}

async function applyFixAtCursor(editor: vscode.TextEditor) {
  const line = editor.selection.active.line;
  const filePath = path.basename(editor.document.uri.fsPath);
  const patch = lastAnalysis.patches.find(
    (p: any) => p.filePath === filePath && (p.line === line || p.line === line + 1)
  );
  if (patch) await applyFixById(patch.issueId);
  else vscode.window.showInformationMessage('No fix available at cursor. Run analysis first.');
}

export function deactivate() {
  diagnosticCollection?.dispose();
  statusBarItem?.dispose();
}
