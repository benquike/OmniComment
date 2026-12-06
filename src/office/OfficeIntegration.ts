import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Comment } from '../core/types';
import type { CommentBoxConfig } from '../core/commentBoxConfig';
import type { CommentService } from '../services/CommentService';

const OFFICE_ASSETS = ['omniOfficeAnnotations.js', 'omniOfficeAnnotations.css'];
const OFFICE_STYLE_TAG = '<link rel="stylesheet" href="./assets/omniOfficeAnnotations.css">';
const OFFICE_SCRIPT_TAG = '<script src="./assets/omniOfficeAnnotations.js"></script>';
const OFFICE_VSCODE_SHIM =
  '<script>(function(){var o=window.acquireVsCodeApi;if(typeof o==="function"){window.acquireVsCodeApi=function(){if(!window.__omniVscodeApi)window.__omniVscodeApi=o();return window.__omniVscodeApi;}}})();</script>';

const ROUTE_PATCHES: ReadonlyArray<readonly [string, string]> = [
  ['u="excel";break;', 'ade(s,i,this.context),u="excel";break;'],
  ['u="word";break;', 'ade(s,i,this.context),u="word";break;'],
  ['u="ppt";break;', 'ade(s,i,this.context),u="ppt";break;']
];

function copyOfficeAssets(srcDir: string, dstDir: string): void {
  for (const file of OFFICE_ASSETS) {
    const src = fs.readFileSync(path.join(srcDir, file), 'utf8');
    const dst = path.join(dstDir, file);
    if (!fs.existsSync(dst) || fs.readFileSync(dst, 'utf8') !== src) {
      fs.writeFileSync(dst, src, 'utf8');
    }
  }
}

// Invariant: Injects OmniComment's Office overlay into vscode-office's webview shell and
//            hooks word/excel/ppt routes into OmniComment's shared webview handler set.
// Why: Binary Office documents (.docx, .xlsx, .pptx) cannot carry inline comment blocks.
// Example: out/webview/index.html loads omniOfficeAnnotations.{js,css} for routes word/excel/ppt.
export function syncOfficeViewerIntegration(extensionPath: string, officeExtPath: string): void {
  const srcDir = path.join(extensionPath, 'media', 'office-viewer');
  const webviewDir = path.join(officeExtPath, 'out', 'webview');
  const assetsDir = path.join(webviewDir, 'assets');
  if (!fs.existsSync(srcDir) || !fs.existsSync(assetsDir)) {
    return;
  }
  copyOfficeAssets(srcDir, assetsDir);

  const indexHtml = path.join(webviewDir, 'index.html');
  if (fs.existsSync(indexHtml)) {
    let html = fs.readFileSync(indexHtml, 'utf8');
    if (!html.includes('omniOfficeAnnotations.js')) {
      const shimPrefix = html.includes('window.__omniVscodeApi') ? '' : `${OFFICE_VSCODE_SHIM}\n  `;
      html = html.replace(
        '</head>',
        `  ${shimPrefix}${OFFICE_STYLE_TAG}\n  ${OFFICE_SCRIPT_TAG}\n</head>`
      );
      fs.writeFileSync(indexHtml, html, 'utf8');
    }
  }

  const hostJs = path.join(officeExtPath, 'out', 'extension.js');
  if (fs.existsSync(hostJs)) {
    let js = fs.readFileSync(hostJs, 'utf8');
    let changed = false;
    for (const [hook, inj] of ROUTE_PATCHES) {
      if (!js.includes(inj) && js.includes(hook)) {
        js = js.replace(hook, inj);
        changed = true;
      }
    }
    if (changed) {
      fs.writeFileSync(hostJs, js, 'utf8');
    }
  }
}

export function isOfficeUri(uri: vscode.Uri | undefined): boolean {
  return Boolean(uri && /\.(?:docx?|dotx|xlsx?|xlsm|ods|pptx?|pptm)$/i.test(uri.path));
}

export function createOfficeDocumentAdapter(
  uri: vscode.Uri,
  commentService: CommentService
): vscode.TextDocument {
  return {
    uri,
    fileName: uri.fsPath,
    languageId: 'office',
    version: 1,
    isDirty: false,
    isUntitled: false,
    isClosed: false,
    eol: vscode.EndOfLine.LF,
    lineCount: Math.max(1, commentService.getCommentsForUri(uri).length),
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

async function emitToOfficeViewers(type: string, payload: unknown): Promise<void> {
  await vscode.commands.executeCommand('office.pdf.omniEmit', type, payload).then(undefined, () => undefined);
}

export async function pushConfigToOfficeViewers(config: CommentBoxConfig): Promise<void> {
  await emitToOfficeViewers('omniUpdateCommentBoxConfig', config);
}

export function registerOfficeCommentBridge(
  context: vscode.ExtensionContext,
  commentService: CommentService,
  onOfficeCommentsChanged?: (uri: vscode.Uri) => Promise<void>,
  getCommentBoxConfig?: () => CommentBoxConfig
): void {
  const pushComments = async (uri: string, webviewId?: string) => {
    const parsed = vscode.Uri.parse(uri);
    await emitToOfficeViewers('omniSetComments', {
      webviewId,
      uri,
      comments: commentService.hydrateVoiceClips(commentService.getCommentsForUri(parsed)),
      author: await commentService.getAuthorForUri(parsed),
      commentBoxConfig: getCommentBoxConfig?.()
    });
  };

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'omnicomment.officeHello',
      async (payload?: { webviewId?: string; uri?: string }) => {
        if (payload?.uri) {
          await pushComments(payload.uri, payload.webviewId);
          await onOfficeCommentsChanged?.(vscode.Uri.parse(payload.uri));
        }
      }
    ),
    vscode.commands.registerCommand(
      'omnicomment.officeSaveComments',
      async (payload?: { uri?: string; comments?: Comment[] }) => {
        if (!payload?.uri || !Array.isArray(payload.comments)) {
          return false;
        }
        return commentService.saveCommentsForUri(vscode.Uri.parse(payload.uri), payload.comments);
      }
    ),
    vscode.commands.registerCommand('omnicomment.officeFocusComment', async (uri: string, commentId: string) => {
      await emitToOfficeViewers('omniFocusComment', { uri, commentId });
    }),
    vscode.commands.registerCommand('omnicomment.officeTriggerAddComment', async (uri: string) => {
      await emitToOfficeViewers('omniTriggerAddComment', { uri });
    }),
    commentService.onDidChangeComments(async uri => {
      if (isOfficeUri(uri)) {
        await pushComments(uri.toString());
        await onOfficeCommentsChanged?.(uri);
      }
    })
  );
}
