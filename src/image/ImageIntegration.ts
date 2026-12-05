import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Comment } from '../core/types';
import type { CommentBoxConfig } from '../core/commentBoxConfig';
import type { CommentService } from '../services/CommentService';
import { ImageCustomEditorProvider } from './ImageCustomEditor';

const IMAGE_ASSETS = ['omniImageAnnotations.js', 'omniImageAnnotations.css'];
const IMAGE_VSCODE_SHIM =
  '<script>(function(){var o=window.acquireVsCodeApi;if(typeof o==="function"){window.acquireVsCodeApi=function(){if(!window.__omniVscodeApi)window.__omniVscodeApi=o();return window.__omniVscodeApi;}}})();</script>';
const IMAGE_STYLE_TAG = '<link rel="stylesheet" href="./assets/omniImageAnnotations.css">';
const IMAGE_SCRIPT_TAG = '<script src="./assets/omniImageAnnotations.js"></script>';
const IMAGE_ROUTE_HOOK = 'd?(u="svg",Kfe(s,i)):Jj(c)&&($fe(s,i,o),u="image")';
const IMAGE_ROUTE_INJECTION =
  'd?(ade(s,i,this.context),u="svg",Kfe(s,i)):Jj(c)&&(ade(s,i,this.context),$fe(s,i,o),u="image")';

function copyImageAssets(srcDir: string, dstDir: string): void {
  for (const file of IMAGE_ASSETS) {
    const src = fs.readFileSync(path.join(srcDir, file), 'utf8');
    const dst = path.join(dstDir, file);
    if (!fs.existsSync(dst) || fs.readFileSync(dst, 'utf8') !== src) {
      fs.writeFileSync(dst, src, 'utf8');
    }
  }
}

// Invariant: Injects OmniComment's image annotation script/styles into vscode-office's webview
//            shell and registers image/svg custom editors with the shared webview handler set.
// Why: vscode-office renders images via out/webview/index.html; hooking image/svg routes lets
//      omniImageAnnotations.js overlay region selection and comments without a second viewer.
// Example: out/webview/index.html gains omniImageAnnotations.{js,css}; extension.js hooks image/svg.
export function syncImageViewerIntegration(extensionPath: string, officeExtPath: string): void {
  const srcDir = path.join(extensionPath, 'media', 'image-viewer');
  const webviewDir = path.join(officeExtPath, 'out', 'webview');
  const assetsDir = path.join(webviewDir, 'assets');
  if (!fs.existsSync(srcDir) || !fs.existsSync(assetsDir)) {
    return;
  }
  copyImageAssets(srcDir, assetsDir);

  const indexHtml = path.join(webviewDir, 'index.html');
  if (fs.existsSync(indexHtml)) {
    let html = fs.readFileSync(indexHtml, 'utf8');
    if (!html.includes('omniImageAnnotations.js')) {
      const shimPrefix = html.includes('window.__omniVscodeApi') ? '' : `${IMAGE_VSCODE_SHIM}\n  `;
      html = html.replace(
        '</head>',
        `  ${shimPrefix}${IMAGE_STYLE_TAG}\n  ${IMAGE_SCRIPT_TAG}\n</head>`
      );
      fs.writeFileSync(indexHtml, html, 'utf8');
    }
  }

  const hostJs = path.join(officeExtPath, 'out', 'extension.js');
  if (fs.existsSync(hostJs)) {
    const js = fs.readFileSync(hostJs, 'utf8');
    if (!js.includes(IMAGE_ROUTE_INJECTION) && js.includes(IMAGE_ROUTE_HOOK)) {
      fs.writeFileSync(hostJs, js.replace(IMAGE_ROUTE_HOOK, IMAGE_ROUTE_INJECTION), 'utf8');
    }
  }
}

// Invariant: Identifies image URIs supported by image preview annotation mode.
// Why: Binary images must route to the extension store rather than text-file comment blocks.
// Example: isImageUri(Uri.file('/w/diagram.png')) => true.
export function isImageUri(uri: vscode.Uri | undefined): boolean {
  return Boolean(uri && /\.(?:png|jpe?g|gif|webp|bmp|svg|ico|avif|tiff?)$/i.test(uri.path));
}

// Invariant: Adapts an image URI to the minimal TextDocument shape consumed by CommentService & sidebar.
// Why: Image custom editors have no TextDocument; sidebar and command handlers expect .uri/.fileName.
// Example: createImageDocumentAdapter(uri, commentService) -> { uri, languageId: 'image', getText: () => '' }.
export function createImageDocumentAdapter(
  uri: vscode.Uri,
  commentService: CommentService
): vscode.TextDocument {
  return {
    uri,
    fileName: uri.fsPath,
    languageId: 'image',
    version: 1,
    isDirty: false,
    isUntitled: false,
    isClosed: false,
    eol: vscode.EndOfLine.LF,
    lineCount: Math.max(
      1,
      commentService.getCommentsForUri(uri).reduce((m, c) => Math.max(m, (c.anchor.endLine ?? 0) + 1), 1)
    ),
    getText: () => '',
    save: async () => false,
    lineAt: () =>
      ({
        lineNumber: 0,
        text: '',
        range: new vscode.Range(0, 0, 0, 0),
        rangeIncludingLineBreak: new vscode.Range(0, 0, 0, 0),
        firstNonWhitespaceCharacterIndex: 0,
        isEmptyOrWhitespace: true
      }) as vscode.TextLine,
    offsetAt: () => 0,
    positionAt: () => new vscode.Position(0, 0),
    getWordRangeAtPosition: () => undefined,
    validateRange: (r: vscode.Range) => r,
    validatePosition: (p: vscode.Position) => p
  } as unknown as vscode.TextDocument;
}

async function emitToImageViewers(type: string, payload: unknown): Promise<void> {
  ImageCustomEditorProvider.postToAllPanels(type, payload);
  await vscode.commands.executeCommand('office.pdf.omniEmit', type, payload).then(undefined, () => undefined);
}

function collectOpenImageUris(): vscode.Uri[] {
  const seen = new Set<string>();
  const result: vscode.Uri[] = [];
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      const input = tab.input as { uri?: unknown } | undefined;
      const candidate = input?.uri;
      if (candidate instanceof vscode.Uri && isImageUri(candidate)) {
        const key = candidate.toString();
        if (!seen.has(key)) {
          seen.add(key);
          result.push(candidate);
        }
      }
    }
  }
  return result;
}

export async function pushConfigToImageViewers(config: CommentBoxConfig): Promise<void> {
  await emitToImageViewers('omniUpdateCommentBoxConfig', config);
}

export async function emitHostVoiceEventToImage(payload: {
  webviewId?: string;
  uri?: string;
  hostVoiceEvent: {
    status: 'recording' | 'stopped' | 'error';
    via?: 'os' | 'browser';
    clip?: import('../core/types').VoiceClip;
    error?: string;
  };
}): Promise<void> {
  await emitToImageViewers('omniSetComments', payload);
}

// Invariant: Image region comments always live in the extension store, keyed by the image URI.
// Why: Binary images cannot carry an inline comment block regardless of omnicomment.storage.
// Example: imageHello({ uri: 'file:///w/shot.png' }) -> omniSetComments({ comments: [...] }).
export function registerImageCommentBridge(
  context: vscode.ExtensionContext,
  commentService: CommentService,
  onImageCommentsChanged?: (uri: vscode.Uri) => Promise<void>,
  getCommentBoxConfig?: () => CommentBoxConfig
): void {
  const pushComments = async (uri: string, webviewId?: string) => {
    const parsed = vscode.Uri.parse(uri);
    await emitToImageViewers('omniSetComments', {
      webviewId,
      uri,
      comments: commentService.hydrateVoiceClips(commentService.getCommentsForUri(parsed)),
      author: await commentService.getAuthorForUri(parsed),
      commentBoxConfig: getCommentBoxConfig?.()
    });
  };

  const pushCommentsToAllOpenImages = async (webviewId?: string) => {
    for (const imageUri of collectOpenImageUris()) {
      await pushComments(imageUri.toString(), webviewId);
      await onImageCommentsChanged?.(imageUri);
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'omnicomment.imageHello',
      async (payload?: { webviewId?: string; uri?: string }) => {
        if (payload?.uri) {
          await pushComments(payload.uri, payload.webviewId);
          await onImageCommentsChanged?.(vscode.Uri.parse(payload.uri));
          return;
        }
        await pushCommentsToAllOpenImages(payload?.webviewId);
      }
    ),
    vscode.commands.registerCommand(
      'omnicomment.imageSaveComments',
      async (payload?: { uri?: string; comments?: Comment[] }) => {
        if (!payload?.uri || !Array.isArray(payload.comments)) {
          return false;
        }
        return commentService.saveCommentsForUri(vscode.Uri.parse(payload.uri), payload.comments);
      }
    ),
    vscode.commands.registerCommand('omnicomment.imageFocusComment', async (uri: string, commentId: string) => {
      await emitToImageViewers('omniFocusComment', { uri, commentId });
    }),
    vscode.commands.registerCommand('omnicomment.imageTriggerAddComment', async (uri: string) => {
      await emitToImageViewers('omniTriggerAddComment', { uri });
    }),
    commentService.onDidChangeComments(async uri => {
      if (isImageUri(uri)) {
        await pushComments(uri.toString());
        await onImageCommentsChanged?.(uri);
      }
    })
  );
}
