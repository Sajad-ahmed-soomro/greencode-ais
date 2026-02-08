import * as vscode from 'vscode';
import * as path from 'path';
import { exec } from 'child_process';

export function activate(context: vscode.ExtensionContext) {
    console.log('GreenCode AI extension activated');

    // Register analysis command
    const analysisCommand = vscode.commands.registerCommand('greencode.runAnalysis', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            vscode.window.showErrorMessage('No active editor found');
            return;
        }

        const document = editor.document;
        const filePath = document.uri.fsPath;
        const language = document.languageId;

        vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: "GreenCode AI Analysis",
            cancellable: true
        }, async (progress) => {
            progress.report({ message: "Analyzing code..." });
            
            try {
                // Call your analysis engine
                const issues = await analyzeCode(filePath, language);
                
                // Create diagnostics
                const diagnostics: vscode.Diagnostic[] = [];
                
                issues.forEach(issue => {
                    const severity = mapSeverity(issue.severity);
                    const range = new vscode.Range(
                        issue.line, 0,
                        issue.line, 100
                    );
                    
                    const diagnostic = new vscode.Diagnostic(
                        range,
                        `${issue.description}\n${issue.explanation}`,
                        severity
                    );
                    
                    diagnostic.source = 'GreenCode AI';
                    diagnostic.code = issue.issueType;
                    diagnostics.push(diagnostic);
                });
                
                // Show in problems panel
                const diagnosticCollection = vscode.languages.createDiagnosticCollection('greencode');
                diagnosticCollection.set(document.uri, diagnostics);
                
                // Show summary
                vscode.window.showInformationMessage(
                    `GreenCode AI found ${issues.length} issues. Check Problems panel for details.`
                );
                
            } catch (error) {
                vscode.window.showErrorMessage(`Analysis failed: ${error}`);
            }
        });
    });

    // Register fix application command
    const fixCommand = vscode.commands.registerCommand('greencode.applyFix', async (issueId: string) => {
        // Implement fix application logic
        await applyFix(issueId);
    });

    // Register hover provider for inline suggestions
    const hoverProvider = vscode.languages.registerHoverProvider(
        { scheme: 'file', language: 'java' },
        {
            async provideHover(document, position) {
                const issues = await getIssuesAtPosition(document, position);
                if (issues.length > 0) {
                    const markdown = new vscode.MarkdownString();
                    issues.forEach(issue => {
                        markdown.appendMarkdown(`**GreenCode AI Suggestion**\n\n`);
                        markdown.appendMarkdown(`${issue.description}\n\n`);
                        markdown.appendMarkdown(`**Fix:** ${issue.fixedCode}\n\n`);
                        markdown.appendMarkdown(`*Confidence: ${(issue.confidence * 100).toFixed(1)}%*`);
                    });
                    return new vscode.Hover(markdown);
                }
            }
        }
    );

    context.subscriptions.push(analysisCommand, fixCommand, hoverProvider);
}

// Helper functions
async function analyzeCode(filePath: string, language: string): Promise<any[]> {
    // Call your existing analysis engine
    // This should integrate with your refactoring-engine
    return new Promise((resolve, reject) => {
        const enginePath = path.join(__dirname, '..', '..', 'modules', 'refactoring-engine', 'engine');
        
        exec(`node ${enginePath} analyze "${filePath}"`, (error, stdout, stderr) => {
            if (error) {
                reject(error);
                return;
            }
            
            try {
                const issues = JSON.parse(stdout);
                resolve(issues);
            } catch (e) {
                reject(e);
            }
        });
    });
}

function mapSeverity(severity: string): vscode.DiagnosticSeverity {
    switch (severity) {
        case 'high': return vscode.DiagnosticSeverity.Error;
        case 'medium': return vscode.DiagnosticSeverity.Warning;
        case 'low': return vscode.DiagnosticSeverity.Information;
        default: return vscode.DiagnosticSeverity.Hint;
    }
}

async function applyFix(issueId: string): Promise<void> {
    // Implement fix application
    vscode.window.showInformationMessage(`Applying fix for issue: ${issueId}`);
}

async function getIssuesAtPosition(document: vscode.TextDocument, position: vscode.Position): Promise<any[]> {
    // Get issues for current position
    const line = position.line;
    const issues = await analyzeCode(document.uri.fsPath, document.languageId);
    return issues.filter(issue => issue.line === line);
}

export function deactivate() {}