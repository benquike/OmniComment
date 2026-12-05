import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Comment } from '../core/types';
import type { CommentBoxConfig } from '../core/commentBoxConfig';
import type { CommentService } from '../services/CommentService';

const EPUB_ASSETS = ['omniEpubAnnotations.js', 'omniEpubAnnotations.css'];
const EPUB_VSCODE_SHIM =
  '<script>(function(){var o=window.acquireVsCodeApi;if(typeof o==="function"){window.acquireVsCodeApi=function(){if(!window.__omniVscodeApi)window.__omniVscodeApi=o();return window.__omniVscodeApi;}}})();</script>';
const EPUB_STYLE_TAG = '<link rel="stylesheet" href="./assets/omniEpubAnnotations.css">';
const EPUB_SCRIPT_TAG = '<script src="./assets/omniEpubAnnotations.js"></script>';
const EPUB_ROUTE_HOOK = 'case".epub":u="epub";break;';
const EPUB_ROUTE_INJECTION = 'case".epub":ade(s,i,this.context),u="epub";break;';

function copyEpubAssets(srcDir: string, dstDir: string): void {
  for (const file of EPUB_ASSETS) {
    const src = fs.readFileSync(path.join(srcDir, file), 'utf8');
    const dst = path.join(dstDir, file);
    if (!fs.existsSync(dst) || fs.readFileSync(dst, 'utf8') !== src) {
      fs.writeFileSync(dst, src, 'utf8');
    }
  }
}

// Invariant: Injects OmniComment's EPUB script/styles into vscode-office's webview shell and
//            attaches the EPUB custom editor to OmniComment's shared webview handler set.
// Why: vscode-office renders .epub via out/webview/index.html; hooking case ".epub" reuses ade()
//      for omniCommand relay and office.pdf.omniEmit broadcasts without a second extension host patch.
// Example: out/webview/index.html gains omniEpubAnnotations.{js,css}; extension.js hooks case ".epub".
export function syncEpubViewerIntegration(extensionPath: string, officeExtPath: string): void {
  const srcDir = path.join(extensionPath, 'media', 'epub-viewer');
  const webviewDir = path.join(officeExtPath, 'out', 'webview');
  const assetsDir = path.join(webviewDir, 'assets');
  if (!fs.existsSync(srcDir) || !fs.existsSync(assetsDir)) {
    return;
  }
  copyEpubAssets(srcDir, assetsDir);

  const indexHtml = path.join(webviewDir, 'index.html');
  if (fs.existsSync(indexHtml)) {
    let html = fs.readFileSync(indexHtml, 'utf8');
    if (!html.includes('omniEpubAnnotations.js')) {
      html = html.replace(
        '</head>',
        `  ${EPUB_VSCODE_SHIM}\n  ${EPUB_STYLE_TAG}\n  ${EPUB_SCRIPT_TAG}\n</head>`
      );
      fs.writeFileSync(indexHtml, html, 'utf8');
    }
  }

  const hostJs = path.join(officeExtPath, 'out', 'extension.js');
  if (fs.existsSync(hostJs)) {
    const js = fs.readFileSync(hostJs, 'utf8');
    if (!js.includes(EPUB_ROUTE_INJECTION) && js.includes(EPUB_ROUTE_HOOK)) {
      fs.writeFileSync(hostJs, js.replace(EPUB_ROUTE_HOOK, EPUB_ROUTE_INJECTION), 'utf8');
    }
  }
}

// Invariant: Identifies EPUB URIs across both file:// and custom-editor tab inputs.
// Why: EPUB files are binary ZIP archives and must route to the extension store, never text APIs.
// Example: isEpubUri(Uri.file('/w/book.epub')) => true.
export function isEpubUri(uri: vscode.Uri | undefined): boolean {
  return Boolean(uri && /\.epub$/i.test(uri.path));
}

// Invariant: Adapts an EPUB URI to the minimal TextDocument shape consumed by CommentService & sidebar.
// Why: Custom editors for .epub have no TextDocument; sidebar and command handlers expect .uri/.fileName.
// Example: createEpubDocumentAdapter(uri, commentService) -> { uri, languageId: 'epub', getText: () => '' }.
export function createEpubDocumentAdapter(
  uri: vscode.Uri,
  commentService: CommentService
): vscode.TextDocument {
  return {
    uri,
    fileName: uri.fsPath,
    languageId: 'epub',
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

async function emitToEpubViewers(type: string, payload: unknown): Promise<void> {
  await vscode.commands.executeCommand('office.pdf.omniEmit', type, payload).then(undefined, () => undefined);
}

function collectOpenEpubUris(): vscode.Uri[] {
  const seen = new Set<string>();
  const result: vscode.Uri[] = [];
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      const input = tab.input as { uri?: unknown } | undefined;
      const candidate = input?.uri;
      if (candidate instanceof vscode.Uri && isEpubUri(candidate)) {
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

export async function pushConfigToEpubViewers(config: CommentBoxConfig): Promise<void> {
  await emitToEpubViewers('omniUpdateCommentBoxConfig', config);
}

export async function emitHostVoiceEventToEpub(payload: {
  webviewId?: string;
  uri?: string;
  hostVoiceEvent: {
    status: 'recording' | 'stopped' | 'error';
    via?: 'os' | 'browser';
    clip?: import('../core/types').VoiceClip;
    error?: string;
  };
}): Promise<void> {
  await emitToEpubViewers('omniSetComments', payload);
}

// Invariant: EPUB comments always live in the extension store, keyed by the EPUB's URI.
// Why: An EPUB archive cannot carry an inline comment block regardless of omnicomment.storage.
// Example: epubHello({ uri: 'file:///w/book.epub' }) -> omniSetComments({ comments: [...] }).
export function registerEpubCommentBridge(
  context: vscode.ExtensionContext,
  commentService: CommentService,
  onEpubCommentsChanged?: (uri: vscode.Uri) => Promise<void>,
  getCommentBoxConfig?: () => CommentBoxConfig
): void {
  const pushComments = async (uri: string, webviewId?: string) => {
    const parsed = vscode.Uri.parse(uri);
    await emitToEpubViewers('omniSetComments', {
      webviewId,
      uri,
      comments: commentService.hydrateVoiceClips(commentService.getCommentsForUri(parsed)),
      author: await commentService.getAuthorForUri(parsed),
      commentBoxConfig: getCommentBoxConfig?.()
    });
  };

  const pushCommentsToAllOpenEpubs = async (webviewId?: string) => {
    for (const epubUri of collectOpenEpubUris()) {
      await pushComments(epubUri.toString(), webviewId);
      await onEpubCommentsChanged?.(epubUri);
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'omnicomment.epubHello',
      async (payload?: { webviewId?: string; uri?: string }) => {
        if (payload?.uri) {
          await pushComments(payload.uri, payload.webviewId);
          await onEpubCommentsChanged?.(vscode.Uri.parse(payload.uri));
          return;
        }
        await pushCommentsToAllOpenEpubs(payload?.webviewId);
      }
    ),
    vscode.commands.registerCommand(
      'omnicomment.epubSaveComments',
      async (payload?: { uri?: string; comments?: Comment[] }) => {
        if (!payload?.uri || !Array.isArray(payload.comments)) {
          return false;
        }
        return commentService.saveCommentsForUri(vscode.Uri.parse(payload.uri), payload.comments);
      }
    ),
    vscode.commands.registerCommand('omnicomment.epubFocusComment', async (uri: string, commentId: string) => {
      await emitToEpubViewers('omniFocusComment', { uri, commentId });
    }),
    vscode.commands.registerCommand('omnicomment.epubTriggerAddComment', async (uri: string) => {
      await emitToEpubViewers('omniTriggerAddComment', { uri });
    }),
    commentService.onDidChangeComments(async uri => {
      if (isEpubUri(uri)) {
        await pushComments(uri.toString());
        await onEpubCommentsChanged?.(uri);
      }
    })
  );
}
