import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Comment } from '../core/types';
import type { CommentService } from '../services/CommentService';

const PDF_ASSETS = ['omniPdfAnnotations.js', 'omniPdfAnnotations.css'];
const VIEWER_SCRIPT_TAG = '<script src="omniPdfAnnotations.js"></script>';
const VIEWER_STYLE_TAG = '<link rel="stylesheet" href="omniPdfAnnotations.css">';
const ADE_HOOK = 'function ade(t,e,r){';
// Registers the PDF webview handler with OmniComment and relays its 'omniCommand' messages.
const ADE_INJECTION =
  'function ade(t,e,r){try{const S=(globalThis.__omniPdfHandlers=globalThis.__omniPdfHandlers||new Set);S.add(t);' +
  't.panel&&t.panel.onDidDispose&&t.panel.onDidDispose(()=>S.delete(t));' +
  't.on("omniCommand",M=>{Array.isArray(M)&&require("vscode").commands.executeCommand(...M)})}catch{}';
const CONFIG_REGISTRATION = 'zS("updateOmniCommentConfig",t||{})})';
const PDF_BROADCAST =
  ';xP.commands.registerCommand("office.pdf.omniEmit",(t,e)=>{for(const h of (globalThis.__omniPdfHandlers||[]))try{h.emit(t,e)}catch{}})';

// Invariant: Injects OmniComment's PDF script/styles into vscode-office's pdf.js viewer and patches
//            its host so the viewer can talk to OmniComment.
// Why: Same integration model as the Markdown Editor (vscode-office owns the PDF custom editor).
// Example: viewer.html gains <script src="omniPdfAnnotations.js">; host gains office.pdf.omniEmit.
export function syncPdfViewerIntegration(extensionPath: string, officeExtPath: string): void {
  const srcDir = path.join(extensionPath, 'media', 'pdf-viewer');
  const pdfDir = path.join(officeExtPath, 'resource', 'pdf');
  if (!fs.existsSync(srcDir) || !fs.existsSync(pdfDir)) {
    return;
  }
  for (const file of PDF_ASSETS) {
    const src = fs.readFileSync(path.join(srcDir, file), 'utf8');
    const dst = path.join(pdfDir, file);
    if (!fs.existsSync(dst) || fs.readFileSync(dst, 'utf8') !== src) {
      fs.writeFileSync(dst, src, 'utf8');
    }
  }

  const viewerHtml = path.join(pdfDir, 'viewer.html');
  if (fs.existsSync(viewerHtml)) {
    let html = fs.readFileSync(viewerHtml, 'utf8');
    if (!html.includes(VIEWER_SCRIPT_TAG)) {
      html = html.replace('</head>', `  ${VIEWER_STYLE_TAG}\n  ${VIEWER_SCRIPT_TAG}\n</head>`);
      fs.writeFileSync(viewerHtml, html, 'utf8');
    }
  }

  const hostJs = path.join(officeExtPath, 'out', 'extension.js');
  if (fs.existsSync(hostJs)) {
    let js = fs.readFileSync(hostJs, 'utf8');
    let changed = false;
    if (!js.includes('__omniPdfHandlers') && js.includes(ADE_HOOK)) {
      js = js.replace(ADE_HOOK, ADE_INJECTION);
      changed = true;
    }
    if (!js.includes('office.pdf.omniEmit') && js.includes(CONFIG_REGISTRATION)) {
      js = js.replace(CONFIG_REGISTRATION, CONFIG_REGISTRATION + PDF_BROADCAST);
      changed = true;
    }
    if (changed) {
      fs.writeFileSync(hostJs, js, 'utf8');
    }
  }
}

// Invariant: True for documents whose comments can only live in the extension store.
// Example: isPdfUri(Uri.file('/w/paper.pdf')) => true.
export function isPdfUri(uri: vscode.Uri | undefined): boolean {
  return Boolean(uri && /\.pdf$/i.test(uri.path));
}

// Invariant: A read-only, text-less stand-in for a PDF so URI-based comment operations
//            (sidebar reply/resolve/delete) can reuse the TextDocument-shaped service API.
// Why: PDFs open in a webview custom editor and never become vscode.TextDocuments.
// Example: commentService.addReply(createPdfDocumentAdapter(uri), id, 'ok').
export function createPdfDocumentAdapter(uri: vscode.Uri): vscode.TextDocument {
  const fileName = uri.fsPath;
  return {
    uri,
    fileName,
    isUntitled: false,
    languageId: 'pdf',
    version: 1,
    isDirty: false,
    isClosed: false,
    eol: vscode.EndOfLine.LF,
    lineCount: 1,
    encoding: 'utf8',
    save: async () => false,
    getText: () => '',
    lineAt: (line: number | vscode.Position) =>
      ({ lineNumber: typeof line === 'number' ? line : line.line, text: '', isEmptyOrWhitespace: true }) as vscode.TextLine,
    offsetAt: () => 0,
    positionAt: () => new vscode.Position(0, 0),
    getWordRangeAtPosition: () => undefined,
    validateRange: (r: vscode.Range) => r,
    validatePosition: (p: vscode.Position) => p
  } as unknown as vscode.TextDocument;
}

async function emitToPdfViewers(event: string, payload: unknown): Promise<void> {
  await vscode.commands.executeCommand('office.pdf.omniEmit', event, payload).then(undefined, () => undefined);
}

// Invariant: PDF comments always live in the extension store, keyed by the PDF's URI.
// Why: A PDF cannot carry an in-file comment block, regardless of omnicomment.storage.
// Example: pdfHello({ uri: 'file:///w/paper.pdf' }) -> omniSetComments({ comments: [...] }).
export function registerPdfCommentBridge(
  context: vscode.ExtensionContext,
  commentService: CommentService,
  onPdfCommentsChanged?: (uri: vscode.Uri) => Promise<void>
): void {
  const pushComments = async (uri: string, webviewId?: string) => {
    const parsed = vscode.Uri.parse(uri);
    await emitToPdfViewers('omniSetComments', {
      webviewId,
      uri,
      comments: commentService.getCommentsForUri(parsed),
      author: await commentService.getAuthorForUri(parsed)
    });
  };

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'omnicomment.pdfHello',
      async (payload?: { webviewId?: string; uri?: string }) => {
        if (payload?.uri) {
          await pushComments(payload.uri, payload.webviewId);
        }
      }
    ),
    vscode.commands.registerCommand(
      'omnicomment.pdfSaveComments',
      async (payload?: { uri?: string; comments?: Comment[] }) => {
        if (!payload?.uri || !Array.isArray(payload.comments)) {
          return false;
        }
        return commentService.saveCommentsForUri(vscode.Uri.parse(payload.uri), payload.comments);
      }
    ),
    vscode.commands.registerCommand('omnicomment.pdfFocusComment', async (uri: string, commentId: string) => {
      await emitToPdfViewers('omniFocusComment', { uri, commentId });
    }),
    // Changes made elsewhere (sidebar, agent API) are pushed into open PDF viewers.
    commentService.onDidChangeComments(async uri => {
      if (isPdfUri(uri)) {
        await pushComments(uri.toString());
        await onPdfCommentsChanged?.(uri);
      }
    })
  );
}
