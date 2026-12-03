import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Comment } from '../core/types';
import type { CommentBoxConfig } from '../core/commentBoxConfig';
import type { CommentService } from '../services/CommentService';

const PDF_ASSETS = ['omniPdfAnnotations.js', 'omniPdfAnnotations.css'];
const VIEWER_SCRIPT_TAG = '<script src="omniPdfAnnotations.js"></script>';
const VIEWER_STYLE_TAG = '<link rel="stylesheet" href="omniPdfAnnotations.css">';
const ADE_HOOK = 'function ade(t,e,r){';
const LEGACY_ADE_INJECTION =
  'function ade(t,e,r){try{const S=(globalThis.__omniPdfHandlers=globalThis.__omniPdfHandlers||new Set);S.add(t);' +
  't.panel&&t.panel.onDidDispose&&t.panel.onDidDispose(()=>S.delete(t));' +
  't.on("omniCommand",M=>{Array.isArray(M)&&require("vscode").commands.executeCommand(...M)})}catch{}';
// Registers the PDF webview handler with OmniComment and relays its 'omniCommand' messages with URI fallback.
const ADE_INJECTION =
  'function ade(t,e,r){try{const S=(globalThis.__omniPdfHandlers=globalThis.__omniPdfHandlers||new Set);S.add(t);' +
  't.panel&&t.panel.onDidDispose&&t.panel.onDidDispose(()=>S.delete(t));' +
  't.on("omniCommand",M=>{if(Array.isArray(M)){if(M[1]&&typeof M[1]==="object"&&!M[1].uri&&e)M[1].uri=e.toString();require("vscode").commands.executeCommand(...M)}})}catch{}';
const CONFIG_REGISTRATION = 'zS("updateOmniCommentConfig",t||{})})';
const LEGACY_PDF_BROADCAST =
  'xP.commands.registerCommand("office.pdf.omniEmit",(t,e)=>{zS(t,e||{})})';
const PDF_BROADCAST_BODY =
  'xP.commands.registerCommand("office.pdf.omniEmit",(t,e)=>{for(const h of(globalThis.__omniPdfHandlers||[]))try{h.emit(t,e)}catch{};if(typeof bU!=="undefined")for(const h of bU)try{if(!globalThis.__omniPdfHandlers||!globalThis.__omniPdfHandlers.has(h))h.emit(t,e)}catch{}})';
const PDF_BROADCAST = ';' + PDF_BROADCAST_BODY;

const VSCODE_PDF_ADD_HOOK =
  'add(t,a){let i={resource:t.toString(),webviewPanel:a};this._webviews.add(i),a.onDidDispose(()=>{this._webviews.delete(i)})}';
const VSCODE_PDF_ADD_INJECTION =
  'add(t,a){let i={resource:t.toString(),webviewPanel:a};this._webviews.add(i),(globalThis.__omniVscodePdfPanels=globalThis.__omniVscodePdfPanels||new Set).add(a),a.onDidDispose(()=>{this._webviews.delete(i);globalThis.__omniVscodePdfPanels.delete(a)})}';
const VSCODE_PDF_MSG_HOOK = 'a.webview.onDidReceiveMessage(async s=>{';
const VSCODE_PDF_MSG_INJECTION =
  'a.webview.onDidReceiveMessage(async s=>{try{if(s&&s.type==="omniCommand"&&Array.isArray(s.content)){const[C,...A]=s.content;if(A[0]&&typeof A[0]==="object"&&!A[0].uri)A[0].uri=t.uri.toString();await l.commands.executeCommand(C,...A);return}}catch{}';
const VSCODE_PDF_CONFIG_HOOK = 'f={url:`${a.asWebviewUri(t.uri)}`';
const VSCODE_PDF_CONFIG_INJECTION = 'f={documentUri:`${t.uri}`,url:`${a.asWebviewUri(t.uri)}`';
const VSCODE_PDF_STYLE_HOOK = '<link rel="stylesheet" href="${s("main.css")}">';
const VSCODE_PDF_STYLE_INJECTION =
  '<link rel="stylesheet" href="${s("main.css")}">\n<link rel="stylesheet" href="${s("omniPdfAnnotations.css")}">';
const VSCODE_PDF_SCRIPT_HOOK = '<script src="${s("main.mjs")}" type="module"></script>';
const VSCODE_PDF_SCRIPT_INJECTION =
  '<script src="${s("omniPdfAnnotations.js")}"></script>\n<script src="${s("main.mjs")}" type="module"></script>';
const VSCODE_PDF_ACTIVATE_HOOK = 'e.subscriptions.push(m.register(e))';
const VSCODE_PDF_ACTIVATE_INJECTION =
  'e.subscriptions.push(m.register(e),l.commands.registerCommand("vscodePdf.omniEmit",(t,a)=>{for(const h of(globalThis.__omniVscodePdfPanels||[]))try{h.webview.postMessage({type:t,content:a})}catch{}}))';

const TOMOKI_PDF_MSG_HOOK = 'this._register(webviewEditor.webview.onDidReceiveMessage((message) => {';
const TOMOKI_PDF_MSG_INJECTION =
  'const __omniSet=(globalThis.__omniTomokiPdfPanels=globalThis.__omniTomokiPdfPanels||new Set);__omniSet.add(webviewEditor);' +
  'this._register(webviewEditor.onDidDispose(()=>{__omniSet.delete(webviewEditor)}));' +
  'this._register(webviewEditor.webview.onDidReceiveMessage(async (message) => {' +
  'try{if(message&&message.type==="omniCommand"&&Array.isArray(message.content)){const[C,...A]=message.content;' +
  'if(A[0]&&typeof A[0]==="object"&&!A[0].uri)A[0].uri=resource.toString();await vscode.commands.executeCommand(C,...A);return}}catch{}';
const TOMOKI_PDF_CONFIG_HOOK = 'const settings = {';
const TOMOKI_PDF_CONFIG_INJECTION = 'const settings = {\n            documentUri: this.resource.toString(),';
const TOMOKI_PDF_STYLE_HOOK = "<link rel=\"stylesheet\" href=\"${resolveAsUri('lib', 'pdf.css')}\">";
const TOMOKI_PDF_STYLE_INJECTION =
  "<link rel=\"stylesheet\" href=\"${resolveAsUri('lib', 'pdf.css')}\">\n" +
  "<link rel=\"stylesheet\" href=\"${resolveAsUri('lib', 'omniPdfAnnotations.css')}\">";
const TOMOKI_PDF_SCRIPT_HOOK = "<script src=\"${resolveAsUri('lib', 'main.js')}\"></script>";
const TOMOKI_PDF_SCRIPT_INJECTION =
  "<script src=\"${resolveAsUri('lib', 'omniPdfAnnotations.js')}\"></script>\n" +
  "<script src=\"${resolveAsUri('lib', 'main.js')}\"></script>";
const TOMOKI_PDF_ACTIVATE_HOOK = 'context.subscriptions.push(vscode.window.registerCustomEditorProvider(';
const TOMOKI_PDF_ACTIVATE_INJECTION =
  'context.subscriptions.push(vscode.commands.registerCommand("tomokiPdf.omniEmit",(t,a)=>{' +
  'for(const h of(globalThis.__omniTomokiPdfPanels||[]))try{h.webview.postMessage({type:t,content:a})}catch{}}),' +
  'vscode.window.registerCustomEditorProvider(';
const TOMOKI_MAIN_MSG_HOOK = "window.addEventListener('message', async function () {";
const TOMOKI_MAIN_MSG_INJECTION =
  "window.addEventListener('message', async function (event) {\n" +
  "      if (event && event.data && (event.data.type === 'omniSetComments' || event.data.type === 'omniFocusComment')) return;";

function copyPdfAssets(srcDir: string, dstDir: string): void {
  for (const file of PDF_ASSETS) {
    const src = fs.readFileSync(path.join(srcDir, file), 'utf8');
    const dst = path.join(dstDir, file);
    if (!fs.existsSync(dst) || fs.readFileSync(dst, 'utf8') !== src) {
      fs.writeFileSync(dst, src, 'utf8');
    }
  }
}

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
  copyPdfAssets(srcDir, pdfDir);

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
    if (js.includes(LEGACY_ADE_INJECTION)) {
      js = js.replace(LEGACY_ADE_INJECTION, ADE_INJECTION);
      changed = true;
    } else if (!js.includes('__omniPdfHandlers') && js.includes(ADE_HOOK)) {
      js = js.replace(ADE_HOOK, ADE_INJECTION);
      changed = true;
    }
    if (js.includes(LEGACY_PDF_BROADCAST)) {
      js = js.replace(LEGACY_PDF_BROADCAST, PDF_BROADCAST_BODY);
      changed = true;
    } else if (!js.includes('office.pdf.omniEmit') && js.includes(CONFIG_REGISTRATION)) {
      js = js.replace(CONFIG_REGISTRATION, CONFIG_REGISTRATION + PDF_BROADCAST);
      changed = true;
    }
    if (changed) {
      fs.writeFileSync(hostJs, js, 'utf8');
    }
  }
}

// Invariant: Injects OmniComment's PDF script/styles and message relay into mathematic.vscode-pdf (pdf.view).
// Why: mathematic.vscode-pdf is the default PDF previewer in VS Code; its HTML and host live in dist/extension.js.
// Example: assets/ gains omniPdfAnnotations.{js,css}; dist/extension.js gains vscodePdf.omniEmit and omniCommand relay.
export function syncVscodePdfIntegration(extensionPath: string, vscodePdfExtPath: string): void {
  const srcDir = path.join(extensionPath, 'media', 'pdf-viewer');
  const assetsDir = path.join(vscodePdfExtPath, 'assets');
  const hostJs = path.join(vscodePdfExtPath, 'dist', 'extension.js');
  if (!fs.existsSync(srcDir) || !fs.existsSync(assetsDir)) {
    return;
  }
  copyPdfAssets(srcDir, assetsDir);
  if (!fs.existsSync(hostJs)) {
    return;
  }
  let js = fs.readFileSync(hostJs, 'utf8');
  const patches: Array<[string, string, string]> = [
    ['__omniVscodePdfPanels', VSCODE_PDF_ADD_HOOK, VSCODE_PDF_ADD_INJECTION],
    ['omniCommand', VSCODE_PDF_MSG_HOOK, VSCODE_PDF_MSG_INJECTION],
    ['documentUri:', VSCODE_PDF_CONFIG_HOOK, VSCODE_PDF_CONFIG_INJECTION],
    ['omniPdfAnnotations.css', VSCODE_PDF_STYLE_HOOK, VSCODE_PDF_STYLE_INJECTION],
    ['omniPdfAnnotations.js', VSCODE_PDF_SCRIPT_HOOK, VSCODE_PDF_SCRIPT_INJECTION],
    ['vscodePdf.omniEmit', VSCODE_PDF_ACTIVATE_HOOK, VSCODE_PDF_ACTIVATE_INJECTION]
  ];
  let changed = false;
  for (const [marker, hook, injection] of patches) {
    if (!js.includes(marker) && js.includes(hook)) {
      js = js.replace(hook, injection);
      changed = true;
    }
  }
  if (changed) {
    fs.writeFileSync(hostJs, js, 'utf8');
  }
  const pkgPath = path.join(vscodePdfExtPath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    const rawPkg = fs.readFileSync(pkgPath, 'utf8');
    if (!rawPkg.includes('onCustomEditor:pdf.view')) {
      fs.writeFileSync(
        pkgPath,
        rawPkg.replace('"onStartupFinished"', '"onCustomEditor:pdf.view",\n\t\t"onStartupFinished"'),
        'utf8'
      );
    }
  }
}

// Invariant: Injects OmniComment's PDF script/styles and message relay into tomoki1207.pdf ("Pdf Preview" / pdf.preview).
// Why: tomoki1207.pdf registers custom editor viewType "pdf.preview" ("Pdf Preview") and renders PDFs via lib/ + out/src/pdfPreview.js.
// Example: lib/ gains omniPdfAnnotations.{js,css}; out/src/pdfPreview.js + extension.js gain tomokiPdf.omniEmit and omniCommand relay.
export function syncTomokiPdfIntegration(extensionPath: string, tomokiPdfExtPath: string): void {
  const srcDir = path.join(extensionPath, 'media', 'pdf-viewer');
  const libDir = path.join(tomokiPdfExtPath, 'lib');
  if (!fs.existsSync(srcDir) || !fs.existsSync(libDir)) {
    return;
  }
  copyPdfAssets(srcDir, libDir);

  const previewJs = path.join(tomokiPdfExtPath, 'out', 'src', 'pdfPreview.js');
  if (fs.existsSync(previewJs)) {
    let js = fs.readFileSync(previewJs, 'utf8');
    const patches: Array<[string, string, string]> = [
      ['__omniTomokiPdfPanels', TOMOKI_PDF_MSG_HOOK, TOMOKI_PDF_MSG_INJECTION],
      ['documentUri:', TOMOKI_PDF_CONFIG_HOOK, TOMOKI_PDF_CONFIG_INJECTION],
      ['omniPdfAnnotations.css', TOMOKI_PDF_STYLE_HOOK, TOMOKI_PDF_STYLE_INJECTION],
      ['omniPdfAnnotations.js', TOMOKI_PDF_SCRIPT_HOOK, TOMOKI_PDF_SCRIPT_INJECTION]
    ];
    let changed = false;
    for (const [marker, hook, injection] of patches) {
      if (!js.includes(marker) && js.includes(hook)) {
        js = js.replace(hook, injection);
        changed = true;
      }
    }
    if (changed) {
      fs.writeFileSync(previewJs, js, 'utf8');
    }
  }

  const extJs = path.join(tomokiPdfExtPath, 'out', 'src', 'extension.js');
  if (fs.existsSync(extJs)) {
    const js = fs.readFileSync(extJs, 'utf8');
    if (!js.includes('tomokiPdf.omniEmit') && js.includes(TOMOKI_PDF_ACTIVATE_HOOK)) {
      fs.writeFileSync(extJs, js.replace(TOMOKI_PDF_ACTIVATE_HOOK, TOMOKI_PDF_ACTIVATE_INJECTION), 'utf8');
    }
  }

  const mainJs = path.join(libDir, 'main.js');
  if (fs.existsSync(mainJs)) {
    const js = fs.readFileSync(mainJs, 'utf8');
    if (!js.includes('omniSetComments') && js.includes(TOMOKI_MAIN_MSG_HOOK)) {
      fs.writeFileSync(mainJs, js.replace(TOMOKI_MAIN_MSG_HOOK, TOMOKI_MAIN_MSG_INJECTION), 'utf8');
    }
  }

  patchTomokiPackageManifest(path.join(tomokiPdfExtPath, 'package.json'));
}

// Invariant: Ensures tomoki1207.pdf's package.json runs in the workspace extension host and activates on startup.
// Why: tomoki1207.pdf ships with `"extensionKind": ["ui"]`, which prevents its custom editor from running on Remote-SSH where OmniComment's SQLite store lives.
// Example: `"extensionKind": ["ui"]` -> `["workspace", "ui"]`; `"activationEvents"` gains `"onStartupFinished"`.
function patchTomokiPackageManifest(pkgPath: string): void {
  if (!fs.existsSync(pkgPath)) {
    return;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      activationEvents?: string[];
      extensionKind?: string[];
    };
    let changed = false;
    const events = Array.isArray(pkg.activationEvents) ? pkg.activationEvents : [];
    if (!events.includes('onCustomEditor:pdf.preview')) {
      events.push('onCustomEditor:pdf.preview');
      changed = true;
    }
    if (!events.includes('onStartupFinished')) {
      events.push('onStartupFinished');
      changed = true;
    }
    pkg.activationEvents = events;
    const kinds = Array.isArray(pkg.extensionKind) ? pkg.extensionKind : [];
    if (kinds[0] !== 'workspace') {
      pkg.extensionKind = ['workspace', 'ui'];
      changed = true;
    }
    if (changed) {
      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
    }
  } catch {
    // Ignore malformed manifest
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
  await Promise.all([
    vscode.commands.executeCommand('office.pdf.omniEmit', event, payload).then(undefined, () => undefined),
    vscode.commands.executeCommand('vscodePdf.omniEmit', event, payload).then(undefined, () => undefined),
    vscode.commands.executeCommand('tomokiPdf.omniEmit', event, payload).then(undefined, () => undefined)
  ]);
}

// Invariant: Collects URIs of all PDF tabs currently open across VS Code tab groups.
// Why: Allows OmniComment to answer early pdfHello handshakes and proactively push comments to open PDF tabs on startup.
// Example: collectOpenPdfUris() => [Uri.file('/workspace/paper.pdf')].
function collectOpenPdfUris(): vscode.Uri[] {
  const result: vscode.Uri[] = [];
  const seen = new Set<string>();
  const groups = vscode.window.tabGroups?.all ?? [];
  for (const group of groups) {
    for (const tab of group.tabs) {
      const input = tab.input as { uri?: unknown } | undefined;
      const candidate = input?.uri;
      if (candidate instanceof vscode.Uri && isPdfUri(candidate)) {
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

export async function pushConfigToPdfViewers(config: CommentBoxConfig): Promise<void> {
  await emitToPdfViewers('omniUpdateCommentBoxConfig', config);
}

export async function emitHostVoiceEventToPdf(payload: {
  webviewId?: string;
  uri?: string;
  hostVoiceEvent: {
    status: 'recording' | 'stopped' | 'error';
    via?: 'os' | 'browser';
    clip?: import('../core/types').VoiceClip;
    error?: string;
  };
}): Promise<void> {
  await emitToPdfViewers('omniSetComments', payload);
}

// Invariant: PDF comments always live in the extension store, keyed by the PDF's URI.
// Why: A PDF cannot carry an in-file comment block, regardless of omnicomment.storage.
// Example: pdfHello({ uri: 'file:///w/paper.pdf' }) -> omniSetComments({ comments: [...] }).
export function registerPdfCommentBridge(
  context: vscode.ExtensionContext,
  commentService: CommentService,
  onPdfCommentsChanged?: (uri: vscode.Uri) => Promise<void>,
  getCommentBoxConfig?: () => CommentBoxConfig
): void {
  const pushComments = async (uri: string, webviewId?: string) => {
    const parsed = vscode.Uri.parse(uri);
    await emitToPdfViewers('omniSetComments', {
      webviewId,
      uri,
      comments: commentService.hydrateVoiceClips(commentService.getCommentsForUri(parsed)),
      author: await commentService.getAuthorForUri(parsed),
      commentBoxConfig: getCommentBoxConfig?.()
    });
  };

  const pushCommentsToAllOpenPdfs = async (webviewId?: string) => {
    for (const pdfUri of collectOpenPdfUris()) {
      await pushComments(pdfUri.toString(), webviewId);
      await onPdfCommentsChanged?.(pdfUri);
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'omnicomment.pdfHello',
      async (payload?: { webviewId?: string; uri?: string }) => {
        if (payload?.uri) {
          await pushComments(payload.uri, payload.webviewId);
          await onPdfCommentsChanged?.(vscode.Uri.parse(payload.uri));
          return;
        }
        await pushCommentsToAllOpenPdfs(payload?.webviewId);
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
    vscode.commands.registerCommand('omnicomment.pdfTriggerAddComment', async (uri: string) => {
      await emitToPdfViewers('omniTriggerAddComment', { uri });
    }),
    // Changes made elsewhere (sidebar, agent API) are pushed into open PDF viewers.
    commentService.onDidChangeComments(async uri => {
      if (isPdfUri(uri)) {
        await pushComments(uri.toString());
        await onPdfCommentsChanged?.(uri);
      }
    })
  );

  // Proactively push comments to any PDF tab already open when OmniComment activates.
  void pushCommentsToAllOpenPdfs();
  setTimeout(() => {
    void pushCommentsToAllOpenPdfs();
  }, 600);
}
