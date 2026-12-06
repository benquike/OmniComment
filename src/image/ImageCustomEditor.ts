import * as path from 'path';
import * as vscode from 'vscode';

class ImageCustomDocument implements vscode.CustomDocument {
  constructor(public readonly uri: vscode.Uri) {}
  dispose(): void {}
}

// Invariant: Native VS Code CustomReadonlyEditorProvider for image files with region commenting.
// Why: VS Code's built-in imagePreview.previewEditor cannot be patched in-place; providing
//      omnicomment.imageViewer enables region-marked comments on images without vscode-office.
// Example: Opening diagram.png opens ImageCustomEditor with ▭ Mark region & comment panel.
export class ImageCustomEditorProvider implements vscode.CustomReadonlyEditorProvider<ImageCustomDocument> {
  public static readonly viewType = 'omnicomment.imageViewer';
  private static readonly activePanels = new Set<vscode.WebviewPanel>();

  constructor(private readonly extensionUri: vscode.Uri) {}

  public static postToAllPanels(type: string, payload: unknown): void {
    for (const panel of ImageCustomEditorProvider.activePanels) {
      try {
        panel.webview.postMessage({ type, content: payload });
      } catch {}
    }
  }

  public openCustomDocument(uri: vscode.Uri): ImageCustomDocument {
    return new ImageCustomDocument(uri);
  }

  public async resolveCustomEditor(
    document: ImageCustomDocument,
    webviewPanel: vscode.WebviewPanel
  ): Promise<void> {
    const parentDir = vscode.Uri.file(path.dirname(document.uri.fsPath));
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, 'media'),
        parentDir
      ]
    };

    ImageCustomEditorProvider.activePanels.add(webviewPanel);
    webviewPanel.onDidDispose(() => {
      ImageCustomEditorProvider.activePanels.delete(webviewPanel);
    });

    webviewPanel.webview.onDidReceiveMessage(async message => {
      if (message && message.type === 'omniCommand' && Array.isArray(message.content)) {
        const [cmd, ...args] = message.content as [string, ...unknown[]];
        if (args[0] && typeof args[0] === 'object') {
          const obj = args[0] as Record<string, unknown>;
          if (!obj.uri) {
            obj.uri = document.uri.toString();
          }
        }
        await vscode.commands.executeCommand(cmd, ...args);
      }
    });

    webviewPanel.webview.html = this.buildHtml(webviewPanel.webview, document.uri);
  }

  private buildHtml(webview: vscode.Webview, imageUri: vscode.Uri): string {
    const imgSrc = webview.asWebviewUri(imageUri).toString();
    const cssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'media', 'image-viewer', 'omniImageAnnotations.css')
    ).toString();
    const jsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'media', 'image-viewer', 'omniImageAnnotations.js')
    ).toString();
    const fileName = path.basename(imageUri.fsPath).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch] || ch));

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data: blob:; media-src data: blob: https:; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource} 'unsafe-inline';">
  <title>${fileName}</title>
  <link rel="stylesheet" href="${cssUri}" />
  <style>
    html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; background: var(--vscode-editor-background, #1e1e1e); color: var(--vscode-foreground, #ccc); font-family: var(--vscode-font-family, system-ui, sans-serif); }
    #root { height: 100%; display: flex; flex-direction: column; }
    .omni-img-toolbar { display: flex; align-items: center; gap: 8px; padding: 6px 12px; border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28)); font-size: 12px; }
    .omni-img-toolbar__name { font-weight: 600; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .omni-img-toolbar button { border: 1px solid rgba(128,128,128,0.35); background: transparent; color: inherit; border-radius: 4px; padding: 2px 8px; cursor: pointer; font-size: 11.5px; }
    .omni-img-toolbar button:hover { background: rgba(128,128,128,0.18); }
    .omni-img-stage { flex: 1; overflow: auto; display: flex; align-items: center; justify-content: center; padding: 24px; background-image: linear-gradient(45deg, rgba(128,128,128,0.08) 25%, transparent 25%), linear-gradient(-45deg, rgba(128,128,128,0.08) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.08) 75%), linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.08) 75%); background-size: 20px 20px; background-position: 0 0, 0 10px, 10px -10px, -10px 0; }
    .omni-img-stage img { max-width: 100%; max-height: 100%; object-fit: contain; box-shadow: 0 6px 24px rgba(0,0,0,0.35); user-select: none; -webkit-user-drag: none; transition: transform 100ms ease; }
  </style>
  <script>
    window.__OMNI_IMAGE_FORCE__ = true;
    (function(){
      var orig = window.acquireVsCodeApi;
      if (typeof orig === 'function') {
        window.acquireVsCodeApi = function() {
          if (!window.__omniVscodeApi) window.__omniVscodeApi = orig();
          return window.__omniVscodeApi;
        };
      }
    })();
  </script>
</head>
<body>
  <div id="root">
    <div class="omni-img-toolbar">
      <span class="omni-img-toolbar__name">${fileName}</span>
      <button type="button" id="omni-zoom-out" title="Zoom out">−</button>
      <button type="button" id="omni-zoom-reset" title="Reset zoom">Fit</button>
      <button type="button" id="omni-zoom-in" title="Zoom in">+</button>
    </div>
    <div class="omni-img-stage" id="omni-img-stage">
      <img id="omni-preview-image" src="${imgSrc}" alt="${fileName}" />
    </div>
  </div>
  <script>
    (function(){
      var img = document.getElementById('omni-preview-image');
      var zoom = 1;
      function applyZoom() {
        img.style.maxWidth = zoom === 1 ? '100%' : 'none';
        img.style.maxHeight = zoom === 1 ? '100%' : 'none';
        img.style.transform = zoom === 1 ? '' : 'scale(' + zoom + ')';
        img.style.transformOrigin = 'center center';
        window.__omniImageAnnotations?.renderRegions?.();
      }
      document.getElementById('omni-zoom-out').onclick = function(){ zoom = Math.max(0.25, Number((zoom - 0.25).toFixed(2))); applyZoom(); };
      document.getElementById('omni-zoom-reset').onclick = function(){ zoom = 1; applyZoom(); };
      document.getElementById('omni-zoom-in').onclick = function(){ zoom = Math.min(4, Number((zoom + 0.25).toFixed(2))); applyZoom(); };
      document.getElementById('omni-img-stage').addEventListener('scroll', function(){ window.__omniImageAnnotations?.renderRegions?.(); });
      img.addEventListener('load', function(){ window.__omniImageAnnotations?.renderRegions?.(); });
      var stage = document.getElementById('omni-img-stage');
      var pan = null;
      stage.addEventListener('pointerdown', function(e) {
        if (zoom <= 1 || e.button !== 0 || e.altKey || e.shiftKey || e.pointerType === 'pen') return;
        var st = window.__omniImageAnnotations?.getState?.();
        if (st && (st.markMode || st.penMode)) return;
        pan = { x: e.clientX, y: e.clientY, sl: stage.scrollLeft, st: stage.scrollTop };
        stage.style.cursor = 'grabbing';
      });
      window.addEventListener('pointermove', function(e) {
        if (!pan) return;
        stage.scrollLeft = pan.sl - (e.clientX - pan.x);
        stage.scrollTop = pan.st - (e.clientY - pan.y);
      });
      window.addEventListener('pointerup', function() {
        if (pan) { pan = null; stage.style.cursor = ''; }
      });
    })();
  </script>
  <script src="${jsUri}"></script>
</body>
</html>`;
  }
}
