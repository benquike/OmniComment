import * as path from 'path';
import * as vscode from 'vscode';
import { CommentBoxConfig } from '../core/commentBoxConfig';
import { buildCustomizerHtml } from '../core/customizerHtml';

let activePanel: vscode.WebviewPanel | undefined;

// Invariant: Opens or reveals the singleton WYSIWYG Comment Box Customizer panel.
// Why: Gives users a visual studio with live preview to customize presets, colors, radius, typography, and toggles.
// Example: openUiCustomizerPanel(ctx, getConfig, onSave) -> opens/focuses WebviewPanel.
export function openUiCustomizerPanel(
  context: vscode.ExtensionContext,
  getConfig: () => CommentBoxConfig,
  onSave: (cfg: Partial<CommentBoxConfig>) => Promise<void>
): void {
  if (activePanel) {
    activePanel.reveal(vscode.ViewColumn.Beside);
    return;
  }

  const mediaRoot = vscode.Uri.file(path.join(context.extensionPath, 'media'));
  const panel = vscode.window.createWebviewPanel(
    'omnicomment.uiCustomizer',
    'OmniComment UI Customizer',
    vscode.ViewColumn.Beside,
    {
      enableScripts: true,
      localResourceRoots: [mediaRoot]
    }
  );
  activePanel = panel;

  const cssUri = panel.webview.asWebviewUri(
    vscode.Uri.file(path.join(context.extensionPath, 'media', 'markdown-editor', 'index.css'))
  );
  panel.webview.html = buildCustomizerHtml(getConfig(), cssUri.toString());

  panel.webview.onDidReceiveMessage(async msg => {
    if (msg && msg.type === 'saveConfig' && msg.config) {
      await onSave(msg.config);
      vscode.window.showInformationMessage('OmniComment UI configuration saved and applied.');
    }
  });

  panel.onDidDispose(() => {
    activePanel = undefined;
  });
}
