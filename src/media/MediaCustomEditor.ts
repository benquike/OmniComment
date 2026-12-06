import * as path from 'path';
import * as vscode from 'vscode';

class MediaCustomDocument implements vscode.CustomDocument {
  constructor(public readonly uri: vscode.Uri) {}
  dispose(): void {}
}

const VIDEO_EXTS = new Set(['.mp4', '.webm']);

/**
 * Custom readonly editor for audio/video files with timestamped commenting.
 */
export class MediaCustomEditorProvider implements vscode.CustomReadonlyEditorProvider<MediaCustomDocument> {
  public static readonly viewType = 'omnicomment.mediaViewer';
  private static readonly activePanels = new Set<vscode.WebviewPanel>();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly loadComments: (uri: vscode.Uri) => unknown[],
    private readonly saveComments: (uri: vscode.Uri, comments: unknown[]) => void,
    private readonly getAuthor: () => string
  ) {}

  public static postToAllPanels(type: string, payload: unknown): void {
    for (const panel of MediaCustomEditorProvider.activePanels) {
      try {
        panel.webview.postMessage({ type, content: payload });
      } catch {}
    }
  }

  public openCustomDocument(uri: vscode.Uri): MediaCustomDocument {
    return new MediaCustomDocument(uri);
  }

  public async resolveCustomEditor(
    document: MediaCustomDocument,
    webviewPanel: vscode.WebviewPanel
  ): Promise<void> {
    const parentDir = vscode.Uri.file(path.dirname(document.uri.fsPath));
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media'), parentDir]
    };

    MediaCustomEditorProvider.activePanels.add(webviewPanel);
    webviewPanel.onDidDispose(() => {
      MediaCustomEditorProvider.activePanels.delete(webviewPanel);
    });

    webviewPanel.webview.onDidReceiveMessage(async message => {
      if (message && message.type === 'omniCommand' && Array.isArray(message.content)) {
        const [cmd, ...args] = message.content as [string, ...unknown[]];
        if (cmd === 'omnicomment.mediaHello') {
          webviewPanel.webview.postMessage({
            type: 'omniSetComments',
            content: {
              uri: document.uri.toString(),
              author: this.getAuthor(),
              comments: this.loadComments(document.uri)
            }
          });
          return;
        }
        if (cmd === 'omnicomment.mediaSaveComments' && args[0] && typeof args[0] === 'object') {
          const obj = args[0] as { comments?: unknown[] };
          if (Array.isArray(obj.comments)) {
            this.saveComments(document.uri, obj.comments);
          }
          return;
        }
        if (args[0] && typeof args[0] === 'object') {
          const obj = args[0] as Record<string, unknown>;
          if (!obj.uri) {
            obj.uri = document.uri.toString();
          }
        }
        await vscode.commands.executeCommand(cmd, ...args);
      }
    });

    const webview = webviewPanel.webview;
    const mediaSrc = webview.asWebviewUri(document.uri).toString();
    const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'media-viewer', 'omniMediaAnnotations.css')).toString();
    const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'media-viewer', 'omniMediaAnnotations.js')).toString();
    const isVideo = VIDEO_EXTS.has(path.extname(document.uri.fsPath).toLowerCase());
    const playerTag = isVideo
      ? `<video id="omni-media-player" class="omni-media-player" controls src="${mediaSrc}"></video>`
      : `<audio id="omni-media-player" class="omni-media-player" controls src="${mediaSrc}"></audio>`;

    webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <link rel="stylesheet" href="${cssUri}" />
</head>
<body>
  <div class="omni-media-shell">
    <div class="omni-media-stage">
      ${playerTag}
      <div class="omni-media-controls">
        <button type="button" id="omni-media-add-at-ts" class="omni-media-btn is-primary">💬 Comment at 0:00</button>
      </div>
    </div>
    <div id="omni-media-panel">
      <div class="omni-media-header">
        <span class="omni-media-title">💬 Timeline <span class="omni-media-count"></span></span>
        <button type="button" class="omni-media-btn" data-action="toggle-resolved" title="Show/hide resolved">✓</button>
        <button type="button" class="omni-media-btn" data-action="toggle-panel" title="Hide comments">⇥</button>
      </div>
      <div class="omni-media-cards"></div>
    </div>
  </div>
  <script>window.__OMNI_MEDIA_URI__ = ${JSON.stringify(document.uri.toString())};</script>
  <script src="${jsUri}"></script>
</body>
</html>`;
  }
}
