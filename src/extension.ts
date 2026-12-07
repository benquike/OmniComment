import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { CommentService } from './services/CommentService';
import { CommentDecorator } from './decorators/CommentDecorator';
import { CommentSidebarProvider } from './providers/CommentSidebarProvider';
import {
  InlineCommentController,
  OmniCommentDraftReplyItem,
  OmniCommentInlineItem
} from './providers/InlineCommentController';
import { CommentCodeActionProvider } from './providers/CommentCodeActionProvider';
import { SelectionCodeLensProvider } from './providers/SelectionCodeLensProvider';
import { omniCommentPreviewPlugin } from './markdown/omniCommentPreviewPlugin';
import { findReplyTarget, formatReplySnippet } from './core/replyThreading';
import { openCommentStore } from './storage/CommentStore';
import {
  registerWorkspaceStorage,
  watchExternalStoreChanges
} from './storage/WorkspaceDbRegistry';
import { agentListCommentedFiles } from './core/AgentAPI';
import {
  createPdfDocumentAdapter,
  emitHostVoiceEventToPdf,
  isPdfUri,
  pushConfigToPdfViewers,
  registerPdfCommentBridge,
  syncPdfViewerIntegration,
  syncTomokiPdfIntegration,
  syncVscodePdfIntegration
} from './pdf/PdfIntegration';
import {
  createEpubDocumentAdapter,
  emitHostVoiceEventToEpub,
  isEpubUri,
  pushConfigToEpubViewers,
  registerEpubCommentBridge,
  syncEpubViewerIntegration
} from './epub/EpubIntegration';
import {
  createImageDocumentAdapter,
  emitHostVoiceEventToImage,
  isImageUri,
  pushConfigToImageViewers,
  registerImageCommentBridge,
  syncImageViewerIntegration
} from './image/ImageIntegration';
import {
  createOfficeDocumentAdapter,
  isOfficeUri,
  pushConfigToOfficeViewers,
  registerOfficeCommentBridge,
  syncOfficeViewerIntegration
} from './office/OfficeIntegration';
import { ImageCustomEditorProvider } from './image/ImageCustomEditor';
import { MediaCustomEditorProvider } from './media/MediaCustomEditor';
import { HostVoiceRecorder } from './audio/HostVoiceRecorder';
import { CommentStorageMode } from './services/CommentService';
import { CustomCommentBoxStyle, normalizeCustomStyle } from './core/commentBoxConfig';
import { openUiCustomizerPanel } from './ui/commentBoxCustomizerPanel';
import { extractSuggestionBlocks, formatAgentPrompt, formatPdfXfdf, formatReviewSummaryMarkdown, formatWorkspaceAgentPrompt, parsePdfXfdf } from './core/reviewSummary';
import { WorkspaceCommentsTreeProvider } from './providers/WorkspaceCommentsTreeProvider';
import {
  formatOmniCommentForPrReview,
  mapGitHubReviewCommentToOmni,
  mapGitLabNoteToOmni,
  parseGitRemoteUrl
} from './core/gitReviewSync';
import {
  CommentBoxConfig,
  CommentBoxWidthMode,
  DEFAULT_COMMENT_BOX_CONFIG,
  resolveCommentBoxDimensions,
  isSupportedCommentDocument,
  isSupportedCommentLanguage,
  isSupportedCommentUri,
  Reply,
  Comment as OmniComment
} from './core/types';

let commentService: CommentService;
let commentDecorator: CommentDecorator;
let sidebarProvider: CommentSidebarProvider;
let inlineCommentController: InlineCommentController;
let selectionCodeLensProvider: SelectionCodeLensProvider;
let lastActiveMarkdownUri: vscode.Uri | undefined;
let pendingInlineStateResolver: ((state: any) => void) | undefined;
let isTestMode = false;

// Invariant: Finds all installed instances of a peer extension across both local VS Code and Remote-SSH vscode-server.
// Why: When a machine hosts both ~/.vscode/extensions and ~/.vscode-server/extensions, syncing into every installed
//      copy ensures Custom Editors (vscode-office, vscode-pdf) have the latest bridge regardless of which host activates first.
// Example: findPeerExtensionPaths(extPath, 'cweijan.vscode-office', 'cweijan.vscode-office-') => ['~/.vscode-server/extensions/...', '~/.vscode/extensions/...'].
function findPeerExtensionPaths(
  extPath: string,
  extensionId: string,
  folderPrefix: string
): string[] {
  const found = new Set<string>();
  const activeExtPath = vscode.extensions.getExtension(extensionId)?.extensionPath;
  if (activeExtPath && fs.existsSync(activeExtPath)) {
    found.add(path.resolve(activeExtPath));
  }
  const candidateRoots = [
    path.dirname(extPath),
    path.join(os.homedir(), '.vscode-server', 'extensions'),
    path.join(os.homedir(), '.vscode', 'extensions')
  ];
  for (const extensionsDir of candidateRoots) {
    if (!fs.existsSync(extensionsDir)) {
      continue;
    }
    const matches = fs
      .readdirSync(extensionsDir)
      .filter(e => e.startsWith(folderPrefix))
      .sort();
    for (const match of matches) {
      const candidate = path.join(extensionsDir, match);
      if (fs.existsSync(candidate)) {
        found.add(path.resolve(candidate));
      }
    }
  }
  return Array.from(found);
}

/**
 * Automatically ensures any installed `cweijan.vscode-office` ("Markdown Editor") extension
 * has the latest inlined comment widget assets (`omniAnnotations.js`, `index.js`, `util.js`,
 * `imagePath.js`, `index.css`) synced into its `resource/markdown/` directory.
 */
function syncMarkdownEditorIntegration(extPath: string): void {
  try {
    const officeExtPaths = findPeerExtensionPaths(
      extPath,
      'cweijan.vscode-office',
      'cweijan.vscode-office-'
    );

    for (const officeExtPath of officeExtPaths) {
      syncSingleMarkdownEditorInstallation(extPath, officeExtPath);
    }
  } catch (err) {
    console.warn('OmniComment: Could not auto-sync Markdown Editor assets:', err);
  }
}

function hasFullOfficeHostCommands(content: string): boolean {
  const required = [
    'office.markdown.focusOmniComment',
    'office.markdown.focusMarkcoComment',
    'office.markdown.openAddCommentInEditor',
    'office.markdown.queryOmniInlineState',
    'office.markdown.queryMarkcoInlineState',
    'office.markdown.updateOmniCommentConfig',
    'office.markdown.toggleCollapseAllOmniComments',
    'office.markdown.setOmniComments',
    'for(const h of(globalThis.__omniPdfHandlers||[]))',
    'Gr.window.showTextDocument(i,{viewColumn:Q,preview:!1})'
  ];
  return required.every(cmd => content.includes(cmd));
}

// Invariant: Patches vscode-office's switchEditor and editInVSCode handlers to open VS Code's built-in text editor via showTextDocument.
// Why: When workbench.editorAssociations maps *.md to cweijan.markdownViewer, vscode.openWith(uri, "default") re-opens the custom viewer instead of the raw text editor.
// Example: Clicking the top-right Edit icon (office.markdown.switch or edit-in-vscode) opens the raw markdown source in VS Code's text editor.
function applyOfficeSwitchEditorPatch(source: string): string {
  const legacyEditInVscode =
    '.on("editInVSCode",M=>{let Q=M?Gr.ViewColumn.Active:Gr.ViewColumn.Beside;Gr.commands.executeCommand("vscode.openWith",i,"default",Q)})';
  const patchedEditInVscode =
    '.on("editInVSCode",M=>{let Q=M?Gr.ViewColumn.Active:Gr.ViewColumn.Beside;Gr.window.showTextDocument(i,{viewColumn:Q,preview:!1})})';
  const legacySwitchEditor =
    'switchEditor(e){let r=jd.window.activeTextEditor;e||(e=r?.document.uri);let n=r?"cweijan.markdownViewer":"default";jd.commands.executeCommand("vscode.openWith",e,n)}';
  const patchedSwitchEditor =
    'switchEditor(e){let r=jd.window.activeTextEditor;e||(e=r?.document.uri||GA.activeDocument?.uri);if(!e)return;let n=r&&r.document?.uri?.toString()===e.toString()?"cweijan.markdownViewer":"default";n==="default"?jd.window.showTextDocument(e,{preview:!1}):jd.commands.executeCommand("vscode.openWith",e,n)}';
  return source
    .replace(legacyEditInVscode, patchedEditInVscode)
    .replace(legacySwitchEditor, patchedSwitchEditor);
}

// Invariant: Normalizes the OmniComment command relay block inside cweijan.vscode-office/out/extension.js.
// Why: Older partial patches registered only legacy Markco commands or routed office.pdf.omniEmit to zS (Markdown map yP) instead of __omniPdfHandlers/bU.
// Example: Replaces any partial block between function zS(...) and function rj(t) with the complete relay block.
function ensureOfficeHostCommandRegistration(officeOutExt: string): void {
  if (!fs.existsSync(officeOutExt)) {
    return;
  }
  const content = fs.readFileSync(officeOutExt, 'utf8');
  if (hasFullOfficeHostCommands(content)) {
    return;
  }
  const hook = 'function zS(t,e){for(let r of yP.values())r.emit(t,e)}';
  const nextFn = 'function rj(t)';
  const fullInjection =
    'function zS(t,e){for(let r of yP.values())r.emit(t,e)}' +
    'var xP=mt(require("vscode"));try{' +
    'xP.commands.registerCommand("office.markdown.focusOmniComment",(t,e)=>{zS("focusOmniComment",{commentId:t,anchorText:e})});' +
    'xP.commands.registerCommand("office.markdown.focusMarkcoComment",(t,e)=>{zS("focusOmniComment",{commentId:t,anchorText:e})});' +
    'xP.commands.registerCommand("office.markdown.openAddCommentInEditor",t=>{zS("openAddCommentInEditor",{selectedText:t})});' +
    'xP.commands.registerCommand("office.markdown.queryOmniInlineState",t=>{zS("queryOmniInlineState",t||{})});' +
    'xP.commands.registerCommand("office.markdown.queryMarkcoInlineState",t=>{zS("queryOmniInlineState",t||{})});' +
    'xP.commands.registerCommand("office.markdown.updateOmniCommentConfig",t=>{zS("updateOmniCommentConfig",t||{})});' +
    'xP.commands.registerCommand("office.markdown.toggleCollapseAllOmniComments",t=>{zS("toggleCollapseAllOmniComments",t||{})});' +
    'xP.commands.registerCommand("office.markdown.setOmniComments",t=>{zS("setOmniComments",t||{})});' +
    'xP.commands.registerCommand("office.pdf.omniEmit",(t,e)=>{for(const h of(globalThis.__omniPdfHandlers||[]))try{h.emit(t,e)}catch{};if(typeof bU!=="undefined")for(const h of bU)try{if(!globalThis.__omniPdfHandlers||!globalThis.__omniPdfHandlers.has(h))h.emit(t,e)}catch{}})' +
    '}catch{}';
  const hookIdx = content.indexOf(hook);
  const nextIdx = content.indexOf(nextFn, hookIdx);
  let updated = content;
  if (hookIdx !== -1 && nextIdx !== -1) {
    updated = content.slice(0, hookIdx) + fullInjection + content.slice(nextIdx);
  }
  updated = applyOfficeSwitchEditorPatch(updated);
  if (updated !== content) {
    fs.writeFileSync(officeOutExt, updated, 'utf8');
  }
}

// Invariant: Ensures cweijan.vscode-office/package.json declares *.md and *.markdown with default priority.
// Why: Allows cweijan.markdownViewer to open both .md and .markdown files with full OmniComment support.
// Example: Adds {"filenamePattern": "*.markdown"} to cweijan.markdownViewer selector if missing.
function ensureOfficePackageJsonSelector(officeExtPath: string): void {
  const pkgPath = path.join(officeExtPath, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return;
  }
  try {
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const pkg = JSON.parse(raw);
    const editors = pkg?.contributes?.customEditors;
    if (!Array.isArray(editors)) {
      return;
    }
    const mdEditor = editors.find((e: any) => e?.viewType === 'cweijan.markdownViewer');
    if (!mdEditor || !Array.isArray(mdEditor.selector)) {
      return;
    }
    let changed = false;
    if (mdEditor.priority !== 'default') {
      mdEditor.priority = 'default';
      changed = true;
    }
    const hasMarkdown = mdEditor.selector.some((s: any) => s?.filenamePattern === '*.markdown');
    if (!hasMarkdown) {
      mdEditor.selector.push({ filenamePattern: '*.markdown' });
      changed = true;
    }
    if (changed) {
      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, '\t'), 'utf8');
    }
  } catch {
    // Ignore read-only or malformed package.json
  }
}

function syncSingleMarkdownEditorInstallation(extPath: string, officeExtPath: string): void {

    const srcDir = path.join(extPath, 'media', 'markdown-editor');
    const dstDir = path.join(officeExtPath, 'resource', 'markdown');
    if (!fs.existsSync(srcDir) || !fs.existsSync(dstDir)) {
      return;
    }

    for (const file of [
      'omniAnnotations.js',
      'index.js',
      'util.js',
      'imagePath.js',
      'index.css',
      'index.html'
    ]) {
      const s = path.join(srcDir, file);
      const d = path.join(dstDir, file);
      if (fs.existsSync(s)) {
        const srcContent = fs.readFileSync(s, 'utf8');
        const dstContent = fs.existsSync(d) ? fs.readFileSync(d, 'utf8') : '';
        if (srcContent !== dstContent) {
          fs.writeFileSync(d, srcContent, 'utf8');
        }
      }
    }

    // Clean up any legacy markcoAnnotations.js file to avoid obsolete script references
    const legacyAnnotations = path.join(dstDir, 'markcoAnnotations.js');
    if (fs.existsSync(legacyAnnotations)) {
      try {
        fs.unlinkSync(legacyAnnotations);
      } catch {
        // Ignore removal error
      }
    }

    const officeOutExt = path.join(officeExtPath, 'out', 'extension.js');
    ensureOfficeHostCommandRegistration(officeOutExt);
    ensureOfficePackageJsonSelector(officeExtPath);
    // Runs after the Markdown host patch: the PDF relay is registered next to its commands.
    syncPdfViewerIntegration(extPath, officeExtPath);
    syncEpubViewerIntegration(extPath, officeExtPath);
    syncImageViewerIntegration(extPath, officeExtPath);
    syncOfficeViewerIntegration(extPath, officeExtPath);
}

// Invariant: Syncs OmniComment PDF assets and host bridge into mathematic.vscode-pdf and tomoki1207.pdf independent of vscode-office.
// Why: Users who open PDFs with "PDF View" (pdf.view) or "Pdf Preview" (pdf.preview) may not use or activate vscode-office.
// Example: ~/.vscode/extensions/mathematic.vscode-pdf-0.2.6 and tomoki1207.pdf-1.2.2 receive omniPdfAnnotations.{js,css} and omniEmit.
function syncStandalonePdfViewerIntegration(extPath: string): void {
  try {
    const vscodePdfPaths = findPeerExtensionPaths(
      extPath,
      'mathematic.vscode-pdf',
      'mathematic.vscode-pdf-'
    );
    for (const vscodePdfPath of vscodePdfPaths) {
      syncVscodePdfIntegration(extPath, vscodePdfPath);
    }
    const tomokiPdfPaths = findPeerExtensionPaths(
      extPath,
      'tomoki1207.pdf',
      'tomoki1207.pdf-'
    );
    for (const tomokiPdfPath of tomokiPdfPaths) {
      syncTomokiPdfIntegration(extPath, tomokiPdfPath);
    }
  } catch (err) {
    console.warn('OmniComment: Could not auto-sync standalone PDF viewer assets:', err);
  }
}

const MARKDOWN_EXTENSIONS = [
  '.md',
  '.markdown',
  '.mdown',
  '.mkdn',
  '.mkd',
  '.mdwn',
  '.mdtxt',
  '.mdtext',
  '.skill',
  '.txt',
  '.text',
  '.log'
];

// Invariant: Checks whether the given language ID is supported for commenting.
// Why: Delegates to universal documentUtils to enable commenting across all supported languages.
// Example: isMarkdownCompatibleLanguage('plaintext') => true, isMarkdownCompatibleLanguage('python') => true.
export function isMarkdownCompatibleLanguage(languageId: string): boolean {
  return isSupportedCommentLanguage(languageId);
}

// Invariant: Checks whether the given URI is eligible for commenting.
// Why: Delegates to universal documentUtils scheme verification for workspace and virtual files.
// Example: isMarkdownCompatibleUri(vscode.Uri.file('/tmp/app.log')) => true.
export function isMarkdownCompatibleUri(uri: vscode.Uri): boolean {
  return isSupportedCommentUri(uri);
}

function toVscodeUri(candidate: unknown): vscode.Uri | undefined {
  // Invariant: Accept serialized URI strings (e.g. "file:///tmp/notes.txt").
  // Why: Hover markdown command links JSON-encode their args, so the Uri arrives as a string.
  // Example: toVscodeUri('file:///tmp/a.txt') => Uri(file, /tmp/a.txt).
  if (typeof candidate === 'string' && /^[a-z][\w+.-]*:/i.test(candidate)) {
    try {
      return vscode.Uri.parse(candidate, true);
    } catch {
      return undefined;
    }
  }
  if (!candidate || typeof candidate !== 'object') {
    return undefined;
  }
  if (candidate instanceof vscode.Uri) {
    return candidate;
  }
  const maybeUri = candidate as { scheme?: unknown; path?: unknown; fsPath?: unknown };
  if (typeof maybeUri.scheme === 'string' && typeof maybeUri.path === 'string') {
    try {
      if (maybeUri.scheme === 'file' && typeof maybeUri.fsPath === 'string') {
        return vscode.Uri.file(maybeUri.fsPath);
      }
      return vscode.Uri.from({
        scheme: maybeUri.scheme,
        path: maybeUri.path
      });
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Extracts a URI from a VS Code TabInput (supports standard text tabs, Custom Editors
 * such as "Markdown Editor", diff tabs, and notebook tabs).
 */
export function getUriFromTabInput(input: unknown): vscode.Uri | undefined {
  if (!input || typeof input !== 'object') {
    return undefined;
  }
  if ('uri' in input) {
    const uri = toVscodeUri((input as { uri?: unknown }).uri);
    if (uri) {
      return uri;
    }
  }
  if ('modified' in input) {
    const modified = toVscodeUri((input as { modified?: unknown }).modified);
    if (modified) {
      return modified;
    }
  }
  return undefined;
}

/**
 * Resolves the currently active Markdown/SKILL document and (if available) its TextEditor.
 * Works across standard text editors, custom editors (e.g. "Markdown Editor"), and previews.
 */
export async function getActiveMarkdownContext(preferredUri?: vscode.Uri): Promise<{
  document: vscode.TextDocument;
  editor?: vscode.TextEditor;
} | undefined> {
  // Invariant: PDFs (webview custom editor) resolve to a store-backed document adapter.
  // Why: Lets the sidebar list and act on PDF comments through the same context API.
  // Example: active tab paper.pdf -> { document: adapter(paper.pdf), editor: undefined }.
  if (isPdfUri(preferredUri)) {
    return { document: createPdfDocumentAdapter(preferredUri!) };
  }
  if (isEpubUri(preferredUri)) {
    return { document: createEpubDocumentAdapter(preferredUri!, commentService) };
  }
  if (isImageUri(preferredUri)) {
    return { document: createImageDocumentAdapter(preferredUri!, commentService) };
  }
  if (isOfficeUri(preferredUri)) {
    return { document: createOfficeDocumentAdapter(preferredUri!, commentService) };
  }
  // 0. If a preferred URI was passed (e.g. from editor/title menu command argument), check it first
  if (preferredUri && isMarkdownCompatibleUri(preferredUri)) {
    try {
      const existingDoc = vscode.workspace.textDocuments.find(
        d => d.uri.toString() === preferredUri.toString()
      );
      const document = existingDoc ?? (await vscode.workspace.openTextDocument(preferredUri));
      lastActiveMarkdownUri = document.uri;
      const matchingEditor = vscode.window.visibleTextEditors.find(
        e => e.document.uri.toString() === document.uri.toString()
      );
      return { document, editor: matchingEditor };
    } catch (err) {
      console.error('OmniComment: Failed to open preferred URI:', err);
    }
  }

  // 1. Check activeTextEditor first
  const activeEditor = vscode.window.activeTextEditor;
  if (activeEditor && isSupportedCommentDocument(activeEditor.document)) {
    lastActiveMarkdownUri = activeEditor.document.uri;
    return { document: activeEditor.document, editor: activeEditor };
  }

  // 2. Check active tab in tabGroups (handles Custom Editors like "Markdown Editor")
  const activeTab = vscode.window.tabGroups?.activeTabGroup?.activeTab;
  const tabUri = activeTab ? getUriFromTabInput(activeTab.input) : undefined;
  if (tabUri && isPdfUri(tabUri)) {
    lastActiveMarkdownUri = tabUri;
    return { document: createPdfDocumentAdapter(tabUri) };
  }
  if (tabUri && isEpubUri(tabUri)) {
    lastActiveMarkdownUri = tabUri;
    return { document: createEpubDocumentAdapter(tabUri, commentService) };
  }
  if (tabUri && isImageUri(tabUri)) {
    lastActiveMarkdownUri = tabUri;
    return { document: createImageDocumentAdapter(tabUri, commentService) };
  }
  if (tabUri && isOfficeUri(tabUri)) {
    lastActiveMarkdownUri = tabUri;
    return { document: createOfficeDocumentAdapter(tabUri, commentService) };
  }
  if (tabUri) {
    const existingDoc = vscode.workspace.textDocuments.find(
      d => d.uri.toString() === tabUri.toString()
    );
    if (
      isMarkdownCompatibleUri(tabUri) ||
      (existingDoc && isSupportedCommentDocument(existingDoc))
    ) {
      try {
        const document = existingDoc ?? (await vscode.workspace.openTextDocument(tabUri));
        lastActiveMarkdownUri = document.uri;
        const matchingEditor = vscode.window.visibleTextEditors.find(
          e => e.document.uri.toString() === document.uri.toString()
        );
        return { document, editor: matchingEditor };
      } catch (err) {
        console.error('OmniComment: Failed to open document from active tab:', err);
      }
    } else {
      // Active tab has a URI that is NOT markdown-compatible
      return undefined;
    }
  }

  // 3. Check visible text editors
  const visibleMdEditor = vscode.window.visibleTextEditors.find(e =>
    isSupportedCommentDocument(e.document)
  );
  if (visibleMdEditor) {
    lastActiveMarkdownUri = visibleMdEditor.document.uri;
    return { document: visibleMdEditor.document, editor: visibleMdEditor };
  }

  // 4. Fallback to last active markdown URI if its tab is still open in any tab group
  if (lastActiveMarkdownUri) {
    const allTabs = vscode.window.tabGroups?.all.flatMap(group => group.tabs) ?? [];
    const stillOpen = allTabs.some(tab => {
      const u = getUriFromTabInput(tab.input);
      return u && u.toString() === lastActiveMarkdownUri?.toString();
    });
    if (stillOpen) {
      if (isPdfUri(lastActiveMarkdownUri)) {
        return { document: createPdfDocumentAdapter(lastActiveMarkdownUri) };
      }
      if (isEpubUri(lastActiveMarkdownUri)) {
        return { document: createEpubDocumentAdapter(lastActiveMarkdownUri, commentService) };
      }
      if (isImageUri(lastActiveMarkdownUri)) {
        return { document: createImageDocumentAdapter(lastActiveMarkdownUri, commentService) };
      }
      if (isOfficeUri(lastActiveMarkdownUri)) {
        return { document: createOfficeDocumentAdapter(lastActiveMarkdownUri, commentService) };
      }
      try {
        const document = await vscode.workspace.openTextDocument(lastActiveMarkdownUri);
        const matchingEditor = vscode.window.visibleTextEditors.find(
          e => e.document.uri.toString() === document.uri.toString()
        );
        return { document, editor: matchingEditor };
      } catch {
        // Ignore
      }
    }
  }

  return undefined;
}

function cleanCopiedSelection(text: string): string {
  return text
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n/g, '\n')
    .trim();
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Checks if clipboard text exists as a valid anchor in the given document.
 */
async function getCandidateAnchorFromClipboard(
  document: vscode.TextDocument
): Promise<string | undefined> {
  try {
    const rawClip = await vscode.env.clipboard.readText();
    const clipText = cleanCopiedSelection(rawClip);
    if (!clipText || clipText.length > 2000) {
      return undefined;
    }
    const match = commentService.findAnchorTextInDocument(document, clipText);
    return match ? clipText : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Copies the current selection from an active Custom Editor / Webview (e.g. "Markdown Editor")
 * by ensuring the active editor group is focused before invoking `editor.action.clipboardCopyAction`
 * and waiting briefly for the asynchronous webview copy IPC to complete.
 */
async function captureSelectionFromCustomEditor(
  document: vscode.TextDocument
): Promise<string | undefined> {
  try {
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await delay(60);
    await vscode.commands.executeCommand('editor.action.clipboardCopyAction');
    await delay(150);
  } catch {
    // Ignore if focus or copy command is not supported in current view
  }
  return getCandidateAnchorFromClipboard(document);
}

async function saveDocumentIfCustomEditor(ctx: {
  document: vscode.TextDocument;
  editor?: vscode.TextEditor;
}): Promise<void> {
  // Invariant: In database mode comment actions never save the user's document.
  // Why: The document was not modified by the comment action; saving would also persist
  //      unrelated unsaved user edits behind their back.
  // Example: reply added while notes.txt has unsaved edits -> notes.txt stays unsaved.
  if (commentService.isDatabaseMode()) {
    return;
  }
  if (!ctx.document.isUntitled && ctx.document.isDirty) {
    try {
      await ctx.document.save();
    } catch {
      // Ignore save errors
    }
  }
}

// Invariant: Ensures editor.glyphMargin is active for supported documents so gutter icons are visible.
// Why: Standard text editors (like plaintext .txt) collapse the glyph margin by default if not explicitly enabled.
// Example: ensureGlyphMarginForDocument(doc) ensures glyphMargin: true in configuration.
export function ensureGlyphMarginForDocument(document?: vscode.TextDocument): void {
  if (!document || !isSupportedCommentDocument(document)) {
    return;
  }
  try {
    const docConfig = vscode.workspace.getConfiguration('editor', document);
    if (!docConfig.get<boolean>('glyphMargin')) {
      docConfig.update('glyphMargin', true, vscode.ConfigurationTarget.Global);
    }
  } catch {
    // Non-critical if settings update is denied in test sandbox
  }
}

const redirectingBuiltinMdUris = new Set<string>();

function isBuiltinMarkdownCustomTab(tab: vscode.Tab): boolean {
  const input = tab?.input as { viewType?: unknown; uri?: unknown } | undefined;
  return Boolean(input && input.viewType === 'vscode.markdown.editor' && input.uri instanceof vscode.Uri);
}

// Invariant: Ensures *.md and *.markdown open in cweijan.markdownViewer instead of VS Code 1.144's built-in vscode.markdown.editor.
// Why: VS Code 1.144 agentsWindow sets "*.md": "vscode.markdown.editor", which disables OmniComment inline annotations.
// Example: ensureMarkdownEditorAssociation(extPath) sets workbench.editorAssociations["*.md"] = "cweijan.markdownViewer".
function ensureMarkdownEditorAssociation(extPath: string): void {
  if (isTestMode) {
    return;
  }
  const officePaths = findPeerExtensionPaths(extPath, 'cweijan.vscode-office', 'cweijan.vscode-office-');
  if (officePaths.length === 0) {
    return;
  }
  try {
    const wbConfig = vscode.workspace.getConfiguration('workbench');
    const current = wbConfig.get<Record<string, string>>('editorAssociations') ?? {};
    const mdAssoc = current['*.md'];
    const markdownAssoc = current['*.markdown'];
    const needsMd = !mdAssoc || mdAssoc === 'vscode.markdown.editor';
    const needsMarkdown = !markdownAssoc || markdownAssoc === 'vscode.markdown.editor';
    if (!needsMd && !needsMarkdown) {
      return;
    }
    const next = { ...current };
    if (needsMd) {
      next['*.md'] = 'cweijan.markdownViewer';
    }
    if (needsMarkdown) {
      next['*.markdown'] = 'cweijan.markdownViewer';
    }
    wbConfig.update('editorAssociations', next, vscode.ConfigurationTarget.Global).then(undefined, () => {});
  } catch {
    // Non-critical if settings update is unavailable
  }
}

// Invariant: Automatically reopens any tab hijacked by vscode.markdown.editor in cweijan.markdownViewer when vscode-office is installed.
// Why: Tabs opened before OmniComment activated or via explicit vscode.markdown.editor default lack OmniComment's webview overlay.
// Example: Tab with viewType === 'vscode.markdown.editor' is reopened via vscode.openWith(uri, 'cweijan.markdownViewer').
async function redirectBuiltinMarkdownEditorTabs(extPath: string): Promise<void> {
  if (isTestMode || !vscode.window.tabGroups) {
    return;
  }
  const officePaths = findPeerExtensionPaths(extPath, 'cweijan.vscode-office', 'cweijan.vscode-office-');
  if (officePaths.length === 0) {
    return;
  }
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (!isBuiltinMarkdownCustomTab(tab)) {
        continue;
      }
      const uri = (tab.input as { uri: vscode.Uri }).uri;
      const key = uri.toString();
      if (redirectingBuiltinMdUris.has(key)) {
        continue;
      }
      redirectingBuiltinMdUris.add(key);
      try {
        await vscode.commands.executeCommand('vscode.openWith', uri, 'cweijan.markdownViewer', group.viewColumn);
        await vscode.window.tabGroups.close(tab, true).then(undefined, () => {});
      } catch {
        // Ignore if custom editor is unavailable
      } finally {
        setTimeout(() => redirectingBuiltinMdUris.delete(key), 1500);
      }
    }
  }
}

export function activate(context: vscode.ExtensionContext) {
  isTestMode = context.extensionMode === vscode.ExtensionMode.Test;
  console.log('OmniComment extension is now active');

  ensureGlyphMarginForDocument(vscode.window.activeTextEditor?.document);

  syncMarkdownEditorIntegration(context.extensionPath);
  syncStandalonePdfViewerIntegration(context.extensionPath);
  ensureMarkdownEditorAssociation(context.extensionPath);
  redirectBuiltinMarkdownEditorTabs(context.extensionPath).catch(() => {});

  // Initialize services
  // Invariant: Comments live in a per-workspace store in VS Code's private extension storage.
  // Why: Keeps commented files clean (no dirty state, no git diff); inFile stays available.
  // Example: ~/.config/Code/User/workspaceStorage/<id>/benquike.omnicomment/omnicomment.db.
  const noWorkspaceStorageDir = vscode.Uri.joinPath(context.globalStorageUri, 'no-workspace').fsPath;
  const storageDir = (context.storageUri ?? vscode.Uri.file(noWorkspaceStorageDir)).fsPath;
  const voiceDir = path.join(storageDir, 'voice');
  const commentStore = openCommentStore(storageDir);
  context.subscriptions.push({ dispose: () => commentStore.close() });
  commentService = new CommentService(
    commentStore,
    getCommentStorageMode,
    () => getVoiceStorageConfig(voiceDir)
  );
  // Invariant: Do not overwrite the user's real ~/.config/omnicomment/workspaces.json during e2e tests.
  // Why: Mocha e2e tests use ephemeral /tmp/omnicomment-e2e-* storage that would pollute the global registry.
  // Example: isTestMode && !process.env.OMNICOMMENT_REGISTRY_PATH => skip registerWorkspaceStorage.
  const syncWorkspaceRegistry = () => {
    if (isTestMode && !process.env.OMNICOMMENT_REGISTRY_PATH) {
      return;
    }
    const folders = (vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath);
    registerWorkspaceStorage(folders, storageDir, noWorkspaceStorageDir);
  };
  syncWorkspaceRegistry();
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => syncWorkspaceRegistry()),
    watchExternalStoreChanges(storageDir, async marker => {
      try {
        const changedUri = vscode.Uri.parse(marker.fileKey);
        commentService.reloadFromExternalStore(changedUri);
        const ctx = await resolveDocumentContext(changedUri);
        if (ctx) {
          await refreshForContext(ctx.document, ctx.editor);
        }
      } catch {
        // Ignore malformed external URIs
      }
    })
  );
  registerMarkdownEditorStorageBridge(context);
  registerPdfCommentBridge(
    context,
    commentService,
    async uri => {
      // Keep the sidebar in sync with comments edited inside the PDF viewer.
      const ctx = await getActiveMarkdownContext();
      if (ctx && ctx.document.uri.toString() === uri.toString()) {
        await refreshForContext(ctx.document, ctx.editor);
      }
    },
    getCommentBoxConfig
  );
  registerEpubCommentBridge(
    context,
    commentService,
    async uri => {
      const ctx = await getActiveMarkdownContext();
      if (ctx && ctx.document.uri.toString() === uri.toString()) {
        await refreshForContext(ctx.document, ctx.editor);
      }
    },
    getCommentBoxConfig
  );
  registerImageCommentBridge(
    context,
    commentService,
    async uri => {
      const ctx = await getActiveMarkdownContext();
      if (ctx && ctx.document.uri.toString() === uri.toString()) {
        await refreshForContext(ctx.document, ctx.editor);
      }
    },
    getCommentBoxConfig
  );
  registerOfficeCommentBridge(
    context,
    commentService,
    async uri => {
      const ctx = await getActiveMarkdownContext();
      if (ctx && ctx.document.uri.toString() === uri.toString()) {
        await refreshForContext(ctx.document, ctx.editor);
      }
    },
    getCommentBoxConfig
  );
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      ImageCustomEditorProvider.viewType,
      new ImageCustomEditorProvider(context.extensionUri),
      { webviewOptions: { retainContextWhenHidden: true } }
    ),
    vscode.window.registerCustomEditorProvider(
      MediaCustomEditorProvider.viewType,
      new MediaCustomEditorProvider(
        context.extensionUri,
        uri => commentService.getCommentsForUri(uri),
        (uri, comments) => {
          commentStore.save(uri.toString(), comments as any);
          sidebarProvider.refresh(commentService.hydrateVoiceClips(comments as any), 'Reviewer');
        },
        () => vscode.workspace.getConfiguration('omnicomment').get<string>('author') || 'Reviewer'
      ),
      { webviewOptions: { retainContextWhenHidden: true } }
    ),
    vscode.commands.registerCommand('omnicomment.openImageAnnotator', async (uri?: vscode.Uri) => {
      const activeTab = vscode.window.tabGroups?.activeTabGroup?.activeTab;
      const targetUri = uri ?? getUriFromTabInput(activeTab?.input);
      if (targetUri && isImageUri(targetUri)) {
        await vscode.commands.executeCommand('vscode.openWith', targetUri, ImageCustomEditorProvider.viewType);
      }
    }),
    vscode.commands.registerCommand('omnicomment.exportReviewSummary', async () => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx) {
        vscode.window.showInformationMessage('Open a document with OmniComment annotations first.');
        return;
      }
      const comments = commentService.getComments(ctx.document);
      const md = formatReviewSummaryMarkdown(path.basename(ctx.document.fileName || ctx.document.uri.path), comments);
      const doc = await vscode.workspace.openTextDocument({ content: md, language: 'markdown' });
      await vscode.window.showTextDocument(doc, { preview: false });
    }),
    vscode.commands.registerCommand('omnicomment.exportPdfXfdf', async () => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx || !isPdfUri(ctx.document.uri)) {
        vscode.window.showInformationMessage('Open a PDF with OmniComment annotations first.');
        return;
      }
      const comments = commentService.getCommentsForUri(ctx.document.uri);
      const xfdf = formatPdfXfdf(path.basename(ctx.document.fileName || ctx.document.uri.path), comments);
      const doc = await vscode.workspace.openTextDocument({ content: xfdf, language: 'xml' });
      await vscode.window.showTextDocument(doc, { preview: false });
    }),
    vscode.commands.registerCommand('omnicomment.importPdfXfdf', async () => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx || !isPdfUri(ctx.document.uri)) {
        vscode.window.showInformationMessage('Open a PDF with OmniComment first to import XFDF into it.');
        return;
      }
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { 'XFDF Annotations': ['xfdf', 'xml'] },
        openLabel: 'Import XFDF'
      });
      if (!picked || !picked.length) return;
      const bytes = await vscode.workspace.fs.readFile(picked[0]);
      const author = await commentService.getAuthorForUri(ctx.document.uri);
      const imported = parsePdfXfdf(Buffer.from(bytes).toString('utf8'), author);
      if (!imported.length) {
        vscode.window.showWarningMessage('No XFDF annotations found in selected file.');
        return;
      }
      const existing = commentService.getCommentsForUri(ctx.document.uri);
      const existingIds = new Set(existing.map(c => c.id));
      const merged = [...existing, ...imported.filter(c => !existingIds.has(c.id))];
      commentStore.save(ctx.document.uri.toString(), merged);
      const payload = { uri: ctx.document.uri.toString(), author, comments: merged };
      for (const emitCmd of ['office.pdf.omniEmit', 'vscodePdf.omniEmit', 'tomokiPdf.omniEmit']) {
        vscode.commands.executeCommand(emitCmd, 'omniSetComments', payload).then(undefined, () => {});
      }
      sidebarProvider.refresh(commentService.hydrateVoiceClips(merged), author);
      vscode.window.showInformationMessage(`Imported ${merged.length - existing.length} XFDF annotation(s).`);
    }),
    vscode.commands.registerCommand('omnicomment.copyPromptForAgent', async (commentId?: string) => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx) {
        vscode.window.showInformationMessage('Open a document with OmniComment comments first.');
        return;
      }
      const comments = commentService.getCommentsForUri(ctx.document.uri);
      const target = commentId ? comments.find(c => c.id === commentId) : comments.find(c => !c.resolved) || comments[0];
      if (!target) {
        vscode.window.showInformationMessage('No OmniComment thread found in the active document.');
        return;
      }
      const prompt = formatAgentPrompt(vscode.workspace.asRelativePath(ctx.document.uri), target);
      await vscode.env.clipboard.writeText(prompt);
      vscode.window.showInformationMessage('Copied AI agent prompt for comment thread to clipboard.');
    }),
    vscode.commands.registerCommand('omnicomment.exportTeamJson', async () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) {
        vscode.window.showInformationMessage('Open a workspace folder to export .omnicomment/comments.json.');
        return;
      }
      const records = commentStore.listRecords().map(rec => {
        const uri = vscode.Uri.parse(rec.fileKey);
        const rel = uri.scheme === 'file' ? path.relative(folder.uri.fsPath, uri.fsPath) : rec.fileKey;
        return {
          file: rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.replace(/\\/g, '/') : rec.fileKey,
          comments: rec.comments
        };
      });
      const outDir = vscode.Uri.joinPath(folder.uri, '.omnicomment');
      await vscode.workspace.fs.createDirectory(outDir);
      const outUri = vscode.Uri.joinPath(outDir, 'comments.json');
      const payload = JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), files: records }, null, 2);
      await vscode.workspace.fs.writeFile(outUri, Buffer.from(payload, 'utf8'));
      const doc = await vscode.workspace.openTextDocument(outUri);
      await vscode.window.showTextDocument(doc, { preview: false });
      vscode.window.showInformationMessage(`Exported ${records.length} file(s) to .omnicomment/comments.json.`);
    }),
    vscode.commands.registerCommand('omnicomment.importTeamJson', async () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) return;
      const inUri = vscode.Uri.joinPath(folder.uri, '.omnicomment', 'comments.json');
      let raw: string;
      try {
        raw = Buffer.from(await vscode.workspace.fs.readFile(inUri)).toString('utf8');
      } catch {
        vscode.window.showInformationMessage('No .omnicomment/comments.json found in workspace.');
        return;
      }
      const parsed = JSON.parse(raw) as { files?: Array<{ file: string; comments: any[] }> };
      let importedFiles = 0;
      for (const entry of parsed.files || []) {
        if (!entry.file || !Array.isArray(entry.comments)) continue;
        const targetUri = entry.file.includes('://')
          ? vscode.Uri.parse(entry.file)
          : vscode.Uri.file(path.resolve(folder.uri.fsPath, entry.file));
        const key = targetUri.toString();
        const existing = commentStore.load(key);
        const seen = new Set(existing.map(c => c.id));
        const merged = [...existing, ...entry.comments.filter(c => c && !seen.has(c.id))];
        commentStore.save(key, merged);
        importedFiles += 1;
      }
      vscode.window.showInformationMessage(`Merged .omnicomment/comments.json across ${importedFiles} file(s).`);
    }),
    vscode.commands.registerCommand('omnicomment.nextUnresolvedComment', async () => {
      const records = commentStore.listRecords();
      const openItems: Array<{ uri: vscode.Uri; comment: any }> = [];
      for (const rec of records) {
        const uri = vscode.Uri.parse(rec.fileKey);
        for (const c of rec.comments) {
          if (!c.resolved) openItems.push({ uri, comment: c });
        }
      }
      if (!openItems.length) {
        vscode.window.showInformationMessage('All OmniComment threads are resolved!');
        return;
      }
      const activeUri = (await getActiveMarkdownContext())?.document.uri.toString();
      const activeLine = vscode.window.activeTextEditor?.selection.active.line ?? -1;
      const idx = openItems.findIndex(
        x => x.uri.toString() === activeUri && (x.comment.anchor?.startLine ?? 0) > activeLine
      );
      const pick = openItems[idx >= 0 ? idx : 0];
      await vscode.commands.executeCommand('vscode.open', pick.uri);
      await vscode.commands.executeCommand('omnicomment.focusComment', pick.comment.id);
    }),
    vscode.commands.registerCommand('omnicomment.prevUnresolvedComment', async () => {
      const records = commentStore.listRecords();
      const openItems: Array<{ uri: vscode.Uri; comment: any }> = [];
      for (const rec of records) {
        const uri = vscode.Uri.parse(rec.fileKey);
        for (const c of rec.comments) {
          if (!c.resolved) openItems.push({ uri, comment: c });
        }
      }
      if (!openItems.length) {
        vscode.window.showInformationMessage('All OmniComment threads are resolved!');
        return;
      }
      const activeUri = (await getActiveMarkdownContext())?.document.uri.toString();
      const activeLine = vscode.window.activeTextEditor?.selection.active.line ?? Number.MAX_SAFE_INTEGER;
      let pickIdx = openItems.length - 1;
      for (let i = openItems.length - 1; i >= 0; i -= 1) {
        if (openItems[i].uri.toString() === activeUri && (openItems[i].comment.anchor?.startLine ?? 0) < activeLine) {
          pickIdx = i;
          break;
        }
      }
      const pick = openItems[pickIdx];
      await vscode.commands.executeCommand('vscode.open', pick.uri);
      await vscode.commands.executeCommand('omnicomment.focusComment', pick.comment.id);
    }),
    vscode.commands.registerCommand('omnicomment.copyMcpConfig', async () => {
      const mcpBin = path.join(context.extensionPath, 'bin', 'omnicomment-mcp');
      const snippet = JSON.stringify({
        mcpServers: {
          omnicomment: {
            command: 'node',
            args: [mcpBin]
          }
        }
      }, null, 2);
      await vscode.env.clipboard.writeText(snippet);
      vscode.window.showInformationMessage('Copied OmniComment MCP server config to clipboard!');
    }),
    vscode.commands.registerCommand('omnicomment.importGitPrComments', async () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) return;
      const cwd = folder.uri.fsPath;
      const execFileAsync = promisify(execFile);
      let remoteUrl = '';
      try {
        const res = await execFileAsync('git', ['remote', 'get-url', 'origin'], { cwd });
        remoteUrl = res.stdout.trim();
      } catch {
        vscode.window.showWarningMessage('No git origin remote found in workspace.');
        return;
      }
      const target = parseGitRemoteUrl(remoteUrl);
      if (!target) {
        vscode.window.showWarningMessage(`Unsupported git remote for PR/MR import: ${remoteUrl}`);
        return;
      }
      const prNum = await vscode.window.showInputBox({
        prompt: `Enter ${target.provider === 'github' ? 'GitHub PR' : 'GitLab MR'} number`,
        placeHolder: 'e.g. 42'
      });
      if (!prNum) return;
      try {
        const mapped: Array<{ file: string; comment: any }> = [];
        if (target.provider === 'github') {
          const { stdout } = await execFileAsync('gh', ['api', `repos/${target.ownerRepo}/pulls/${prNum.trim()}/comments`], { cwd });
          for (const item of JSON.parse(stdout || '[]')) mapped.push(mapGitHubReviewCommentToOmni(item));
        } else {
          const enc = encodeURIComponent(target.ownerRepo);
          const { stdout } = await execFileAsync('glab', ['api', `projects/${enc}/merge_requests/${prNum.trim()}/notes`], { cwd });
          for (const note of JSON.parse(stdout || '[]')) {
            const m = mapGitLabNoteToOmni(note);
            if (m) mapped.push(m);
          }
        }
        let added = 0;
        const byFile = new Map<string, any[]>();
        for (const m of mapped) {
          const arr = byFile.get(m.file) || [];
          arr.push(m.comment);
          byFile.set(m.file, arr);
        }
        for (const [rel, list] of byFile.entries()) {
          const fileUri = vscode.Uri.file(path.resolve(cwd, rel));
          const key = fileUri.toString();
          const existing = commentStore.load(key);
          const seen = new Set(existing.map(c => c.id));
          const fresh = list.filter(c => !seen.has(c.id));
          if (fresh.length) {
            commentStore.save(key, [...existing, ...fresh]);
            added += fresh.length;
          }
        }
        vscode.window.showInformationMessage(`Imported ${added} ${target.provider === 'github' ? 'GitHub PR' : 'GitLab MR'} comment(s).`);
      } catch (err: any) {
        vscode.window.showErrorMessage(`PR/MR import failed: ${err?.message || String(err)}`);
      }
    }),
    vscode.commands.registerCommand('omnicomment.exportGitPrComments', async () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) return;
      const cwd = folder.uri.fsPath;
      const execFileAsync = promisify(execFile);
      const records = commentStore.listRecords();
      const reviewPayload: Array<{ path: string; line: number; body: string }> = [];
      for (const rec of records) {
        const uri = vscode.Uri.parse(rec.fileKey);
        if (uri.scheme !== 'file') continue;
        const rel = path.relative(cwd, uri.fsPath);
        if (!rel || rel.startsWith('..')) continue;
        for (const c of rec.comments) {
          if (!c.resolved) reviewPayload.push(formatOmniCommentForPrReview(rel, c));
        }
      }
      if (!reviewPayload.length) {
        vscode.window.showInformationMessage('No unresolved workspace file comments to export.');
        return;
      }
      let remoteUrl = '';
      try {
        remoteUrl = (await execFileAsync('git', ['remote', 'get-url', 'origin'], { cwd })).stdout.trim();
      } catch {}
      const target = parseGitRemoteUrl(remoteUrl);
      const choice = await vscode.window.showQuickPick(
        [
          { label: '$(file-code) Open JSON Preview', value: 'preview' },
          ...(target ? [{ label: `$(cloud-upload) Post Review Summary to ${target.provider === 'github' ? 'GitHub PR' : 'GitLab MR'}`, value: 'post' }] : [])
        ],
        { placeHolder: `Export ${reviewPayload.length} unresolved comment(s)` }
      );
      if (!choice) return;
      if (choice.value === 'post' && target) {
        const prNum = await vscode.window.showInputBox({ prompt: `Enter ${target.provider === 'github' ? 'GitHub PR' : 'GitLab MR'} number` });
        if (!prNum) return;
        const body = reviewPayload.map(r => `- **${r.path}:${r.line}** — ${r.body}`).join('\n');
        try {
          if (target.provider === 'github') {
            await execFileAsync('gh', ['pr', 'review', prNum.trim(), '--comment', '--body', body], { cwd });
          } else {
            await execFileAsync('glab', ['mr', 'note', prNum.trim(), '--message', body], { cwd });
          }
          vscode.window.showInformationMessage(`Posted ${reviewPayload.length} comment(s) to ${target.provider} #${prNum.trim()}.`);
        } catch (err: any) {
          vscode.window.showErrorMessage(`PR/MR post failed: ${err?.message || String(err)}`);
        }
        return;
      }
      const doc = await vscode.workspace.openTextDocument({
        content: JSON.stringify({ provider: target?.provider || 'github/gitlab', comments: reviewPayload }, null, 2),
        language: 'json'
      });
      await vscode.window.showTextDocument(doc, { preview: false });
      vscode.window.showInformationMessage(`Prepared ${reviewPayload.length} unresolved comment(s) for PR/MR review.`);
    }),
    vscode.commands.registerCommand('omnicomment.copyAllOpenPrompts', async () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      const entries = commentStore.listRecords().map(rec => {
        const uri = vscode.Uri.parse(rec.fileKey);
        const rel = folder && uri.scheme === 'file' ? path.relative(folder.uri.fsPath, uri.fsPath) : rec.fileKey;
        return { filePath: rel || rec.fileKey, comments: rec.comments };
      });
      const text = formatWorkspaceAgentPrompt(entries);
      await vscode.env.clipboard.writeText(text);
      vscode.window.showInformationMessage('Copied all open workspace comment threads as an AI agent checklist.');
    }),
    (() => {
      const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
      statusBar.command = 'omnicomment.nextUnresolvedComment';
      statusBar.tooltip = 'OmniComment: Jump to next unresolved comment (Alt+])';
      const updateStatus = () => {
        let openCount = 0;
        for (const rec of commentStore.listRecords()) {
          for (const c of rec.comments) if (!c.resolved) openCount += 1;
        }
        statusBar.text = `$(comment-discussion) ${openCount} open`;
        if (openCount > 0) statusBar.show();
        else statusBar.hide();
      };
      updateStatus();
      const timer = setInterval(updateStatus, 4000);
      return { dispose: () => { clearInterval(timer); statusBar.dispose(); } };
    })(),
    (() => {
      const treeProvider = new WorkspaceCommentsTreeProvider(commentStore);
      const treeView = vscode.window.createTreeView('omnicomment.workspaceComments', {
        treeDataProvider: treeProvider,
        showCollapseAll: true
      });
      const timer = setInterval(() => treeProvider.refresh(), 5000);
      return { dispose: () => { clearInterval(timer); treeView.dispose(); } };
    })(),
    vscode.commands.registerCommand('omnicomment.openWorkspaceTreeComment', async (uri: vscode.Uri, commentId: string) => {
      await vscode.commands.executeCommand('vscode.open', uri);
      await vscode.commands.executeCommand('omnicomment.focusComment', commentId);
    }),
    vscode.commands.registerCommand('omnicomment.applySuggestion', async (commentId?: string) => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx) return;
      const comments = commentService.getCommentsForUri(ctx.document.uri);
      const target = commentId ? comments.find(c => c.id === commentId) : comments.find(c => extractSuggestionBlocks(c.content).length > 0);
      if (!target) {
        vscode.window.showInformationMessage('No ```suggestion block found in comment.');
        return;
      }
      const blocks = [
        ...extractSuggestionBlocks(target.content),
        ...(target.replies || []).flatMap(r => extractSuggestionBlocks(r.content))
      ];
      if (!blocks.length) {
        vscode.window.showInformationMessage('No ```suggestion block found.');
        return;
      }
      const range = new vscode.Range(
        target.anchor.startLine,
        target.anchor.startChar,
        target.anchor.endLine,
        target.anchor.endChar
      );
      const edit = new vscode.WorkspaceEdit();
      edit.replace(ctx.document.uri, range, blocks[0]);
      const applied = await vscode.workspace.applyEdit(edit);
      if (applied) {
        target.resolved = true;
        commentStore.save(ctx.document.uri.toString(), comments);
        sidebarProvider.refresh(commentService.hydrateVoiceClips(comments), target.author);
        vscode.window.showInformationMessage('Applied suggestion and resolved thread.');
      }
    }),
    vscode.commands.registerCommand('omnicomment.cleanupOrphaned', async () => {
      const records = commentStore.listRecords();
      let orphanCount = 0;
      for (const rec of records) {
        for (const c of rec.comments) if (c.orphaned && !c.resolved) orphanCount += 1;
      }
      if (!orphanCount) {
        vscode.window.showInformationMessage('No open orphaned OmniComment threads found.');
        return;
      }
      const pick = await vscode.window.showQuickPick(
        [
          { label: `$(check-all) Resolve ${orphanCount} orphaned thread(s)`, value: 'resolve' },
          { label: `$(trash) Delete ${orphanCount} orphaned thread(s)`, value: 'delete' }
        ],
        { placeHolder: `Cleanup ${orphanCount} orphaned comment thread(s)` }
      );
      if (!pick) return;
      for (const rec of records) {
        const next = pick.value === 'delete'
          ? rec.comments.filter(c => !(c.orphaned && !c.resolved))
          : rec.comments.map(c => (c.orphaned && !c.resolved ? { ...c, resolved: true } : c));
        commentStore.save(rec.fileKey, next);
      }
      vscode.window.showInformationMessage(`Cleaned up ${orphanCount} orphaned thread(s).`);
    }),
    vscode.commands.registerCommand('omnicomment.searchWorkspaceComments', async () => {
      const records = commentStore.listRecords();
      const items: Array<vscode.QuickPickItem & { uri: vscode.Uri; commentId: string }> = [];
      for (const rec of records) {
        const uri = vscode.Uri.parse(rec.fileKey);
        const fileName = path.basename(uri.fsPath || rec.fileKey);
        for (const c of rec.comments) {
          const extra = [c.anchor.text, c.voice?.transcript, ...(c.tags || [])].filter(Boolean).join(' · ');
          items.push({
            label: `${c.resolved ? '$(check)' : '$(comment)'} ${fileName}: ${c.content || c.anchor.text || '[Annotation]'}`,
            description: `${c.author} · ${c.kind || 'comment'}${c.visibility && c.visibility !== 'public' ? ` · ${c.visibility}` : ''}`,
            detail: extra,
            uri,
            commentId: c.id
          });
        }
      }
      if (!items.length) {
        vscode.window.showInformationMessage('OmniComment: no workspace comments found.');
        return;
      }
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'Search all OmniComment annotations across the workspace...',
        matchOnDescription: true,
        matchOnDetail: true
      });
      if (!picked) {
        return;
      }
      await vscode.commands.executeCommand('vscode.open', picked.uri);
      if (isPdfUri(picked.uri)) {
        await vscode.commands.executeCommand('omnicomment.pdfFocusComment', picked.uri.toString(), picked.commentId);
      } else if (isEpubUri(picked.uri)) {
        await vscode.commands.executeCommand('omnicomment.epubFocusComment', picked.uri.toString(), picked.commentId);
      } else if (isImageUri(picked.uri)) {
        await vscode.commands.executeCommand('omnicomment.imageFocusComment', picked.uri.toString(), picked.commentId);
      }
    })
  );
  commentDecorator = new CommentDecorator(context.extensionUri);
  inlineCommentController = new InlineCommentController();
  context.subscriptions.push(inlineCommentController);

  // Initialize sidebar provider with callbacks
  sidebarProvider = new CommentSidebarProvider(
    context.extensionUri,
    // Navigate callback
    async (commentId: string) => {
      console.log('OmniComment: Navigate to comment:', commentId);
      const ctx = await getActiveMarkdownContext();
      if (ctx) {
        const comment = commentService.findComment(ctx.document, commentId);
        console.log('OmniComment: Found comment:', comment);
        sidebarProvider.focusComment(commentId);
        if (comment && isPdfUri(ctx.document.uri)) {
          await vscode.commands.executeCommand(
            'omnicomment.pdfFocusComment',
            ctx.document.uri.toString(),
            comment.id
          );
        } else if (comment && isEpubUri(ctx.document.uri)) {
          await vscode.commands.executeCommand(
            'omnicomment.epubFocusComment',
            ctx.document.uri.toString(),
            comment.id
          );
        } else if (comment && isImageUri(ctx.document.uri)) {
          await vscode.commands.executeCommand(
            'omnicomment.imageFocusComment',
            ctx.document.uri.toString(),
            comment.id
          );
        } else if (comment && ctx.editor) {
          commentDecorator.navigateToComment(ctx.editor, comment);
          refreshDecorations(ctx.editor);
        } else if (comment) {
          vscode.commands
            .executeCommand(
              'office.markdown.focusOmniComment',
              comment.id,
              comment.anchor.text
            )
            .then(undefined, () => {});
        }
      } else {
        console.log('OmniComment: No markdown document active');
      }
    },
    // Delete callback
    async (commentId: string) => {
      const ctx = await getActiveMarkdownContext();
      if (ctx) {
        await commentService.deleteComment(ctx.document, commentId);
        await saveDocumentIfCustomEditor(ctx);
        await refreshForContext(ctx.document, ctx.editor);
      }
    },
    // Edit callback - now receives content directly from sidebar
    async (commentId: string, content: string) => {
      const ctx = await getActiveMarkdownContext();
      if (ctx) {
        await commentService.updateComment(ctx.document, commentId, content);
        await saveDocumentIfCustomEditor(ctx);
        await refreshForContext(ctx.document, ctx.editor);
        vscode.window.showInformationMessage('Comment updated');
      }
    },
    // Ready callback - sidebar is ready to receive data
    async () => {
      const ctx = await getActiveMarkdownContext();
      if (ctx) {
        await refreshForContext(ctx.document, ctx.editor);
      }
    },
    // Add reply callback - receives content directly from sidebar
    async (commentId: string, content: string, inReplyTo?: string) => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx) {
        return;
      }

      const reply = await commentService.addReply(ctx.document, commentId, content, inReplyTo);
      if (reply) {
        await saveDocumentIfCustomEditor(ctx);
        await refreshForContext(ctx.document, ctx.editor);
        vscode.window.showInformationMessage('Reply added');
      }
    },
    // Edit reply callback - receives content directly from sidebar
    async (commentId: string, replyId: string, content: string) => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx) {
        return;
      }

      await commentService.updateReply(ctx.document, commentId, replyId, content);
      await saveDocumentIfCustomEditor(ctx);
      await refreshForContext(ctx.document, ctx.editor);
      vscode.window.showInformationMessage('Reply updated');
    },
    // Delete reply callback
    async (commentId: string, replyId: string) => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx) {
        return;
      }

      const success = await commentService.deleteReply(ctx.document, commentId, replyId);
      if (success) {
        await saveDocumentIfCustomEditor(ctx);
        await refreshForContext(ctx.document, ctx.editor);
        vscode.window.showInformationMessage('Reply deleted');
      }
    },
    // Resolve comment callback
    async (commentId: string) => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx) {
        return;
      }

      const comment = await commentService.resolveComment(ctx.document, commentId);
      if (comment) {
        await saveDocumentIfCustomEditor(ctx);
        await refreshForContext(ctx.document, ctx.editor);
        const action = comment.resolved ? 'resolved' : 'reopened';
        vscode.window.showInformationMessage(`Comment ${action}`);
      }
    },
    // Add comment callback - triggered from sidebar button, shows form in sidebar
    async () => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx) {
        vscode.window.showErrorMessage('Please open a document to add comments');
        return;
      }

      if (ctx.editor) {
        // Standard text editor is available
        if (ctx.editor.selection.isEmpty) {
          ctx.editor.selection = expandSelectionAtCursor(
            ctx.editor.document,
            ctx.editor.selection.active
          );
        }
        const selectedText = ctx.editor.document.getText(ctx.editor.selection);
        sidebarProvider.showAddCommentForm(true, selectedText, false);
      } else {
        // Invariant: When a PDF custom editor is active, trigger the PDF overlay's draft composer or region selector.
        // Why: PDF webviews manage their own text-selection and region highlights inside the pdf.js DOM.
        // Example: Pressing Ctrl+Enter or Ctrl+Shift+M on paper.pdf invokes omnicomment.pdfTriggerAddComment.
        if (isPdfUri(ctx.document.uri)) {
          await vscode.commands
            .executeCommand('omnicomment.pdfTriggerAddComment', ctx.document.uri.toString())
            .then(undefined, () => {});
          return;
        }
        if (isEpubUri(ctx.document.uri)) {
          await vscode.commands
            .executeCommand('omnicomment.epubTriggerAddComment', ctx.document.uri.toString())
            .then(undefined, () => {});
          return;
        }
        if (isImageUri(ctx.document.uri)) {
          await vscode.commands
            .executeCommand('omnicomment.imageTriggerAddComment', ctx.document.uri.toString())
            .then(undefined, () => {});
          return;
        }

        // Custom editor / viewer mode (e.g., "Markdown Editor")
        const clipAnchor = await captureSelectionFromCustomEditor(ctx.document);
        sidebarProvider.showAddCommentForm(Boolean(clipAnchor), clipAnchor, true);
        vscode.commands
          .executeCommand('office.markdown.openAddCommentInEditor', clipAnchor || '')
          .then(undefined, () => {});
      }
    },
    // Submit new comment callback - receives content and optional anchorText from sidebar form
    async (content: string, anchorText?: string) => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx) {
        vscode.window.showErrorMessage('Please open a document to add comments');
        return;
      }

      let comment = null;
      const trimmedAnchor = anchorText?.trim();

      if (ctx.editor) {
        let selection = ctx.editor.selection;
        if (selection.isEmpty && !trimmedAnchor) {
          selection = expandSelectionAtCursor(ctx.document, selection.active);
          ctx.editor.selection = selection;
        }
        const selectedText = ctx.document.getText(selection).trim();
        if (!selection.isEmpty && (!trimmedAnchor || trimmedAnchor === selectedText)) {
          comment = await commentService.addComment(ctx.document, selection, content);
        } else if (trimmedAnchor) {
          comment = await commentService.addCommentByAnchorText(
            ctx.document,
            trimmedAnchor,
            content
          );
        }
      } else if (trimmedAnchor) {
        comment = await commentService.addCommentByAnchorText(
          ctx.document,
          trimmedAnchor,
          content
        );
      }

      if (comment) {
        await saveDocumentIfCustomEditor(ctx);
        await refreshForContext(ctx.document, ctx.editor);
        vscode.window.showInformationMessage('Comment added successfully');
      } else {
        vscode.window.showErrorMessage(
          trimmedAnchor
            ? 'Could not find the target text in the document to anchor the comment'
            : 'Please select or enter target text from the document to add a comment'
        );
      }
    },
    // Re-anchor callback - re-anchors an orphaned comment to current selection or entered text
    async (commentId: string) => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx) {
        vscode.window.showErrorMessage('Please open a document to re-anchor comments');
        return;
      }

      if (ctx.editor && !ctx.editor.selection.isEmpty) {
        const comment = await commentService.reAnchorComment(
          ctx.document,
          commentId,
          ctx.editor.selection
        );
        if (comment) {
          await refreshForContext(ctx.document, ctx.editor);
          vscode.window.showInformationMessage('Comment re-anchored successfully');
        } else {
          vscode.window.showErrorMessage('Failed to re-anchor comment');
        }
        return;
      }

      // Custom editor or empty selection: prompt for target text (pre-filled from selection/clipboard if valid)
      const clipAnchor = await captureSelectionFromCustomEditor(ctx.document);
      const targetText = await vscode.window.showInputBox({
        prompt: 'Enter or paste text from the document to re-anchor this comment',
        value: clipAnchor || '',
        placeHolder: 'Target text in document...'
      });
      if (!targetText) {
        return;
      }

      const comment = await commentService.reAnchorCommentByText(
        ctx.document,
        commentId,
        targetText
      );
      if (comment) {
        await saveDocumentIfCustomEditor(ctx);
        await refreshForContext(ctx.document, ctx.editor);
        vscode.window.showInformationMessage('Comment re-anchored successfully');
      } else {
        vscode.window.showErrorMessage('Could not find the specified text in the document');
      }
    },
    // Thumbs up comment callback - toggles thumbs up on a comment
    async (commentId: string) => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx) {
        return;
      }

      await commentService.toggleThumbsUpComment(ctx.document, commentId);
      await saveDocumentIfCustomEditor(ctx);
      await refreshForContext(ctx.document, ctx.editor);
    },
    // Thumbs up reply callback - toggles thumbs up on a reply
    async (commentId: string, replyId: string) => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx) {
        return;
      }

      await commentService.toggleThumbsUpReply(ctx.document, commentId, replyId);
      await saveDocumentIfCustomEditor(ctx);
      await refreshForContext(ctx.document, ctx.editor);
    }
  );

  // Register sidebar webview provider
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      CommentSidebarProvider.viewType,
      sidebarProvider
    )
  );

  // Register Code Action Provider for in-editor selection quick actions
  // Invariant: Presents a visible lightbulb quick action when text is selected in standard text editors.
  // Why: Users in TextEditor mode see a prominent interactive prompt equivalent to the WYSIWYG comment chip.
  // Example: Selecting "heading" displays lightbulb "💬 Add OmniComment on \"heading\"".
  const universalSelector: vscode.DocumentSelector = [
    { scheme: 'file' },
    { scheme: 'untitled' },
    { scheme: 'vscode-vfs' },
    { scheme: 'vscode-remote' },
    { scheme: 'git' },
    { scheme: 'vscode-notebook-cell' }
  ];
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      universalSelector,
      new CommentCodeActionProvider(),
      {
        providedCodeActionKinds: CommentCodeActionProvider.providedCodeActionKinds
      }
    )
  );

  // Status bar button for text editor commenting
  // Invariant: Displays an interactive status bar item when editing text/markdown documents.
  // Why: Gives an always-accessible clickable control to trigger OmniComment in any text editor.
  // Example: Clicking "$(comment) Add Comment" invokes omnicomment.addComment.
  const commentStatusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100
  );
  commentStatusBarItem.command = 'omnicomment.addComment';
  context.subscriptions.push(commentStatusBarItem);

  const updateStatusBar = (editor?: vscode.TextEditor): void => {
    if (!editor || !isSupportedCommentDocument(editor.document)) {
      commentStatusBarItem.hide();
      return;
    }
    const hasSelection = !editor.selection.isEmpty;
    if (hasSelection) {
      const selectedSnippet = editor.document.getText(editor.selection).slice(0, 30);
      commentStatusBarItem.text = '$(comment) Add Comment';
      commentStatusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      commentStatusBarItem.tooltip = `Add OmniComment on "${selectedSnippet}..." (Ctrl+Shift+M)`;
    } else {
      commentStatusBarItem.text = '$(comment) OmniComment';
      commentStatusBarItem.backgroundColor = undefined;
      commentStatusBarItem.tooltip = 'Add OmniComment at cursor (Ctrl+Shift+M)';
    }
    commentStatusBarItem.show();
  };

  // Invariant: A clickable CodeLens tracks the active selection in every supported TextEditor.
  // Why: Decoration gutter icons cannot receive clicks in VS Code; the lens is the clickable twin.
  // Example: select text in notes.txt -> "💬 Add Comment on ..." lens -> click -> comment prompt.
  selectionCodeLensProvider = new SelectionCodeLensProvider();
  context.subscriptions.push(
    selectionCodeLensProvider,
    vscode.languages.registerCodeLensProvider(
      universalSelector,
      selectionCodeLensProvider
    )
  );

  const handleEditorSelectionOrActiveChange = (editor?: vscode.TextEditor): void => {
    if (editor?.document) {
      ensureGlyphMarginForDocument(editor.document);
    }
    updateStatusBar(editor);
    commentDecorator.updateSelectionDecoration(editor);
    selectionCodeLensProvider.onSelectionChanged(editor);
  };

  handleEditorSelectionOrActiveChange(vscode.window.activeTextEditor);
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(handleEditorSelectionOrActiveChange),
    vscode.window.onDidChangeTextEditorSelection(e => {
      writeDebugLog(
        `selection kind=${e.kind} sel=${e.selections
          .map(s => `${s.anchor.line}:${s.anchor.character}->${s.active.line}:${s.active.character}`)
          .join(',')}`
      );
      handleEditorSelectionOrActiveChange(e.textEditor);
    })
  );

  // Register commands
  context.subscriptions.push(
    vscode.commands.registerCommand('omnicomment.addComment', addCommentCommand)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('omnicomment.deleteComment', deleteCommentCommand)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('omnicomment.editComment', editCommentCommand)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('omnicomment.toggleSidebar', async () => {
      try {
        await vscode.commands.executeCommand('omnicomment.commentSidebar.focus');
      } catch {
        const ctx = await getActiveMarkdownContext();
        if (ctx) {
          inlineCommentController.toggleAllThreads(ctx.document.uri);
        }
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('omnicomment.navigateToComment', async (commentId: string) => {
      const ctx = await getActiveMarkdownContext();
      if (ctx) {
        const comment = commentService.findComment(ctx.document, commentId);
        if (comment) {
          sidebarProvider.focusComment(commentId);
          inlineCommentController.focusCommentThread(ctx.document.uri, comment.id);
          if (ctx.editor) {
            commentDecorator.navigateToComment(ctx.editor, comment);
            refreshDecorations(ctx.editor);
          } else {
            vscode.commands
              .executeCommand(
                'office.markdown.focusOmniComment',
                comment.id,
                comment.anchor.text
              )
              .then(undefined, () => {});
          }
        }
      }
    })
  );

  // In-editor comment action handler for custom editors (e.g. "Markdown Editor")
  context.subscriptions.push(
    vscode.commands.registerCommand('omnicomment.editorCommentAction', async (payload: {
      type:
        | 'addComment'
        | 'addReply'
        | 'editComment'
        | 'resolveComment'
        | 'thumbsUpComment'
        | 'deleteComment'
        | 'deleteReply'
        | 'reportInlineState';
      anchorText?: string;
      commentId?: string;
      replyId?: string;
      content?: string;
      inReplyTo?: string;
      uri?: vscode.Uri;
      state?: unknown;
    }) => {
      if (!payload || !payload.type) {
        return;
      }
      if (payload.type === 'reportInlineState') {
        if (pendingInlineStateResolver) {
          const resolve = pendingInlineStateResolver;
          pendingInlineStateResolver = undefined;
          resolve(payload.state);
        }
        return;
      }
      const ctx = await getActiveMarkdownContext(toVscodeUri(payload.uri));
      if (!ctx) {
        return;
      }

      switch (payload.type) {
        case 'addComment': {
          const content = payload.content?.trim();
          if (!content) {
            return;
          }
          let anchorText = payload.anchorText?.trim();
          if (!anchorText) {
            // Fallback to first non-empty line in the document if no target text was specified
            for (let i = 0; i < ctx.document.lineCount; i++) {
              const line = ctx.document.lineAt(i).text.trim();
              if (line && !line.startsWith('<!-- omnicomment')) {
                anchorText = line;
                break;
              }
            }
          }
          if (anchorText) {
            const added = await commentService.addCommentByAnchorText(
              ctx.document,
              anchorText,
              content
            );
            if (added) {
              await saveDocumentIfCustomEditor(ctx);
              await refreshForContext(ctx.document, ctx.editor);
            } else {
              vscode.window.showErrorMessage(
                'Could not find the specified target text in the Markdown document'
              );
            }
          }
          break;
        }
        case 'addReply': {
          if (payload.commentId && payload.content?.trim()) {
            await commentService.addReply(
              ctx.document,
              payload.commentId,
              payload.content.trim(),
              payload.inReplyTo
            );
            await saveDocumentIfCustomEditor(ctx);
            await refreshForContext(ctx.document, ctx.editor);
          }
          break;
        }
        case 'editComment': {
          if (payload.commentId && payload.content?.trim()) {
            await commentService.updateComment(
              ctx.document,
              payload.commentId,
              payload.content.trim()
            );
            await saveDocumentIfCustomEditor(ctx);
            await refreshForContext(ctx.document, ctx.editor);
          }
          break;
        }
        case 'resolveComment': {
          if (payload.commentId) {
            await commentService.resolveComment(ctx.document, payload.commentId);
            await saveDocumentIfCustomEditor(ctx);
            await refreshForContext(ctx.document, ctx.editor);
          }
          break;
        }
        case 'thumbsUpComment': {
          if (payload.commentId) {
            await commentService.toggleThumbsUpComment(ctx.document, payload.commentId);
            await saveDocumentIfCustomEditor(ctx);
            await refreshForContext(ctx.document, ctx.editor);
          }
          break;
        }
        case 'deleteComment': {
          if (payload.commentId) {
            await commentService.deleteComment(ctx.document, payload.commentId);
            await saveDocumentIfCustomEditor(ctx);
            await refreshForContext(ctx.document, ctx.editor);
          }
          break;
        }
        case 'deleteReply': {
          if (payload.commentId && payload.replyId) {
            await commentService.deleteReply(
              ctx.document,
              payload.commentId,
              payload.replyId
            );
            await saveDocumentIfCustomEditor(ctx);
            await refreshForContext(ctx.document, ctx.editor);
          }
          break;
        }
      }
    })
  );

  // Native VS Code Inline Comment Thread commands (for standard text editor)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'omnicomment.inlineReplyComment',
      async (reply: vscode.CommentReply) => {
        if (!reply || !reply.text.trim()) {
          return;
        }
        const doc = await vscode.workspace.openTextDocument(reply.thread.uri);
        const existingId = inlineCommentController.getCommentIdForThread(reply.thread);
        const editor = vscode.window.visibleTextEditors.find(
          e => e.document.uri.toString() === doc.uri.toString()
        );
        if (existingId) {
          const pending = inlineCommentController.getPendingDraftReply(existingId);
          inlineCommentController.cancelDraftReply(existingId);
          await commentService.addReply(doc, existingId, reply.text.trim(), pending?.targetId);
          await saveDocumentIfCustomEditor({ document: doc, editor });
          await refreshForContext(doc, editor);
        } else {
          const draftRange = inlineCommentController.getDraftRangeForThread(reply.thread);
          const selection = resolveAnchorSelectionForThread(doc, draftRange);
          inlineCommentController.disposeDraftThread(reply.thread);
          const comment = await commentService.addComment(doc, selection, reply.text.trim());
          if (comment) {
            await saveDocumentIfCustomEditor({ document: doc, editor });
            await refreshForContext(doc, editor);
          }
        }
      }
    ),
    vscode.commands.registerCommand(
      'omnicomment.inlineToggleResolve',
      async (thread: vscode.CommentThread) => {
        if (!thread) {
          return;
        }
        const commentId = inlineCommentController.getCommentIdForThread(thread);
        if (!commentId) {
          return;
        }
        const doc = await vscode.workspace.openTextDocument(thread.uri);
        const editor = vscode.window.visibleTextEditors.find(
          e => e.document.uri.toString() === doc.uri.toString()
        );
        await commentService.resolveComment(doc, commentId);
        await saveDocumentIfCustomEditor({ document: doc, editor });
        await refreshForContext(doc, editor);
      }
    ),
    vscode.commands.registerCommand(
      'omnicomment.inlineToggleCollapseThread',
      (thread: vscode.CommentThread) => {
        if (!thread) {
          return;
        }
        inlineCommentController.toggleThreadCollapsibleState(thread);
      }
    ),
    vscode.commands.registerCommand(
      'omnicomment.inlineDeleteThread',
      async (thread: vscode.CommentThread) => {
        if (!thread) {
          return;
        }
        const commentId = inlineCommentController.getCommentIdForThread(thread);
        if (!commentId) {
          inlineCommentController.disposeDraftThread(thread);
          return;
        }
        const doc = await vscode.workspace.openTextDocument(thread.uri);
        const editor = vscode.window.visibleTextEditors.find(
          e => e.document.uri.toString() === doc.uri.toString()
        );
        await commentService.deleteComment(doc, commentId);
        await saveDocumentIfCustomEditor({ document: doc, editor });
        await refreshForContext(doc, editor);
      }
    ),
    vscode.commands.registerCommand(
      'omnicomment.inlineDeleteCommentItem',
      async (item: OmniCommentInlineItem) => {
        if (!item) {
          return;
        }
        const ctx = await getActiveMarkdownContext();
        if (!ctx) {
          return;
        }
        if (item.replyId) {
          await commentService.deleteReply(ctx.document, item.commentId, item.replyId);
        } else {
          await commentService.deleteComment(ctx.document, item.commentId);
        }
        await saveDocumentIfCustomEditor(ctx);
        await refreshForContext(ctx.document, ctx.editor);
      }
    ),
    vscode.commands.registerCommand(
      'omnicomment.inlineReplyToComment',
      // VS Code invokes comment title actions as (comment, thread); only a string 2nd arg is preset text.
      async (item: OmniCommentInlineItem, second?: unknown) => {
        try {
          return await replyToCommentItem(item, typeof second === 'string' ? second : undefined);
        } catch (err) {
          writeDebugLog(`replyToCommentItem failed: ${err instanceof Error ? err.stack : String(err)}`);
          vscode.window.showErrorMessage(`OmniComment: could not add reply (${String(err)})`);
          return undefined;
        }
      }
    ),
    vscode.commands.registerCommand(
      'omnicomment.inlineSubmitDraftReply',
      async (draftItem: OmniCommentDraftReplyItem) => {
        await submitInlineDraftReply(draftItem);
      }
    ),
    vscode.commands.registerCommand(
      'omnicomment.inlineCancelDraftReply',
      (draftItem: OmniCommentDraftReplyItem) => {
        if (draftItem?.commentId) {
          inlineCommentController.cancelDraftReply(draftItem.commentId);
        }
      }
    ),
    vscode.commands.registerCommand(
      'omnicomment.inlineCancelComment',
      async (arg?: vscode.CommentReply | vscode.CommentThread) => {
        const thread = extractThreadFromCommentArg(arg);
        const ctx = await getActiveMarkdownContext(thread?.uri);
        inlineCommentController.cancelOrDismissThread(
          thread,
          ctx?.document.uri,
          commentDecorator.getFocusedCommentId()
        );
      }
    ),
    vscode.commands.registerCommand('omnicomment.toggleCollapseAllComments', async () => {
      const ctx = await getActiveMarkdownContext();
      if (ctx) {
        inlineCommentController.toggleAllThreads(ctx.document.uri);
      }
      await vscode.commands
        .executeCommand('office.markdown.toggleCollapseAllOmniComments')
        .then(undefined, () => {});
    }),
    vscode.commands.registerCommand(
      'omnicomment.editInVSCode',
      async (arg?: { active?: boolean; uri?: string } | vscode.Uri) => {
        const preferredUri =
          arg instanceof vscode.Uri ? arg : toVscodeUri((arg as { uri?: unknown })?.uri);
        const ctx = await getActiveMarkdownContext(preferredUri);
        if (!ctx) {
          return;
        }
        const isBeside = Boolean(
          arg && typeof arg === 'object' && 'active' in arg && arg.active === false
        );
        const viewColumn = isBeside ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;
        await vscode.window.showTextDocument(ctx.document, { viewColumn, preview: false });
      }
    )
  );

  // Helper for agent API commands to locate target document
  const resolveDocumentContext = async (
    target?: string | vscode.Uri
  ): Promise<{ document: vscode.TextDocument; editor?: vscode.TextEditor } | undefined> => {
    if (target) {
      const uri =
        typeof target === 'string'
          ? target.startsWith('file://')
            ? vscode.Uri.parse(target)
            : vscode.Uri.file(target)
          : target;
      if (isPdfUri(uri)) {
        return { document: createPdfDocumentAdapter(uri) };
      }
      if (isEpubUri(uri)) {
        return { document: createEpubDocumentAdapter(uri, commentService) };
      }
      if (isImageUri(uri)) {
        return { document: createImageDocumentAdapter(uri, commentService) };
      }
      try {
        const doc = await vscode.workspace.openTextDocument(uri);
        const editor = vscode.window.visibleTextEditors.find(
          e => e.document.uri.toString() === doc.uri.toString()
        );
        return { document: doc, editor };
      } catch {
        return undefined;
      }
    }
    return getActiveMarkdownContext();
  };

  // Agent API Handlers (Programmatic access for AI agents and automation)
  const agentGetCommentsHandler = async (args?: {
    uri?: string | vscode.Uri;
    includeResolved?: boolean;
    includeVersion?: boolean;
  }) => {
    const ctx = await resolveDocumentContext(args?.uri);
    if (!ctx) {
      return args?.includeVersion ? null : [];
    }
    const includeResolved = args?.includeResolved !== false;
    if (args?.includeVersion) {
      return commentService.getFileVersionStatus(ctx.document, includeResolved);
    }
    const comments = commentService.getComments(ctx.document);
    return includeResolved ? comments : comments.filter(c => !c.resolved);
  };

  const agentGetFileVersionHandler = async (args?: {
    uri?: string | vscode.Uri;
    includeResolved?: boolean;
  }) => {
    const ctx = await resolveDocumentContext(args?.uri);
    if (!ctx) {
      return null;
    }
    return commentService.getFileVersionStatus(
      ctx.document,
      args?.includeResolved !== false
    );
  };

  const agentListFilesHandler = async () => {
    return agentListCommentedFiles(undefined, { store: commentStore });
  };

  const agentPostCommentHandler = async (args: {
    uri?: string | vscode.Uri;
    anchorText?: string;
    content: string;
    author?: string;
    page?: number;
    rects?: Array<{ x: number; y: number; w: number; h: number }>;
  }) => {
    const ctx = await resolveDocumentContext(args?.uri);
    if (!ctx || !args?.content) {
      return null;
    }
    if (isPdfUri(ctx.document.uri)) {
      const pdfComment = await commentService.addPdfComment(ctx.document.uri, args.content, {
        anchorText: args.anchorText,
        page: args.page,
        rects: args.rects,
        author: args.author
      });
      if (pdfComment) {
        await refreshForContext(ctx.document, ctx.editor);
      }
      return pdfComment;
    }
    if (!args.anchorText) {
      return null;
    }
    const comment = await commentService.addCommentByAnchorText(
      ctx.document,
      args.anchorText,
      args.content
    );
    if (comment && args.author) {
      comment.author = args.author;
      const comments = commentService.getComments(ctx.document);
      await commentService.saveComments(ctx.document, comments);
    }
    if (comment) {
      await saveDocumentIfCustomEditor(ctx);
      await refreshForContext(ctx.document, ctx.editor);
    }
    return comment;
  };

  const agentReplyCommentHandler = async (args: {
    uri?: string | vscode.Uri;
    commentId: string;
    content: string;
    author?: string;
    inReplyTo?: string;
  }) => {
    const ctx = await resolveDocumentContext(args?.uri);
    if (!ctx || !args?.commentId || !args?.content) {
      return null;
    }
    const reply = await commentService.addReply(
      ctx.document,
      args.commentId,
      args.content,
      args.inReplyTo
    );
    if (reply && args.author) {
      reply.author = args.author;
      const comments = commentService.getComments(ctx.document);
      await commentService.saveComments(ctx.document, comments);
    }
    if (reply) {
      await saveDocumentIfCustomEditor(ctx);
      await refreshForContext(ctx.document, ctx.editor);
    }
    return reply;
  };

  const agentResolveCommentHandler = async (args: {
    uri?: string | vscode.Uri;
    commentId: string;
    resolved?: boolean;
  }) => {
    const ctx = await resolveDocumentContext(args?.uri);
    if (!ctx || !args?.commentId) {
      return null;
    }
    const comment = commentService.findComment(ctx.document, args.commentId);
    if (!comment) {
      return null;
    }
    if (typeof args.resolved === 'boolean') {
      if (comment.resolved !== args.resolved) {
        comment.resolved = args.resolved;
        comment.updatedAt = new Date().toISOString();
        const comments = commentService.getComments(ctx.document);
        await commentService.saveComments(ctx.document, comments);
      }
    } else {
      await commentService.resolveComment(ctx.document, args.commentId);
    }
    await saveDocumentIfCustomEditor(ctx);
    await refreshForContext(ctx.document, ctx.editor);
    return commentService.findComment(ctx.document, args.commentId) || null;
  };

  const agentDeleteCommentHandler = async (args: {
    uri?: string | vscode.Uri;
    commentId: string;
    replyId?: string;
  }) => {
    const ctx = await resolveDocumentContext(args?.uri);
    if (!ctx || !args?.commentId) {
      return { success: false };
    }
    const success = args.replyId
      ? await commentService.deleteReply(ctx.document, args.commentId, args.replyId)
      : await commentService.deleteComment(ctx.document, args.commentId);
    if (success) {
      await saveDocumentIfCustomEditor(ctx);
      await refreshForContext(ctx.document, ctx.editor);
    }
    return {
      success,
      ...(success ? { deletedType: args.replyId ? 'reply' : 'thread' } : {})
    };
  };

  const applyPresetHandler = async (presetName?: string) => {
    const presets = [
      { label: 'default', description: 'Standard in-file Markdown storage, balanced UI' },
      { label: 'documentation-site', description: 'Clean reading, lightweight chips, minimal UI overhead' },
      { label: 'git-file-review', description: 'Strict line anchoring, side-by-side diff focus, VC friendly' },
      { label: 'browser-annotator', description: 'High-contrast highlights, floating thread panels' },
      { label: 'team-collaboration', description: 'Full threading, author avatars, resolution workflows' },
      { label: 'ai-agent-reviewer', description: 'Agent badges, structured JSON output, automated check hooks' }
    ];

    let selectedPreset = presetName;
    if (!selectedPreset) {
      const picked = await vscode.window.showQuickPick(presets, {
        placeHolder: 'Select OmniComment Preset Profile'
      });
      if (!picked) {
        return;
      }
      selectedPreset = picked.label;
    }

    const config = vscode.workspace.getConfiguration('omnicomment');
    await config.update('preset', selectedPreset, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`OmniComment preset applied: ${selectedPreset}`);
  };

  // Register Agent APIs under omnicomment.agent.* and configuration commands
  context.subscriptions.push(
    vscode.commands.registerCommand('omnicomment.agent.listFiles', agentListFilesHandler),
    vscode.commands.registerCommand('omnicomment.agent.getComments', agentGetCommentsHandler),
    vscode.commands.registerCommand('omnicomment.agent.getFileVersion', agentGetFileVersionHandler),
    vscode.commands.registerCommand('omnicomment.agent.postComment', agentPostCommentHandler),
    vscode.commands.registerCommand('omnicomment.agent.replyComment', agentReplyCommentHandler),
    vscode.commands.registerCommand('omnicomment.agent.resolveComment', agentResolveCommentHandler),
    vscode.commands.registerCommand('omnicomment.agent.deleteComment', agentDeleteCommentHandler),
    vscode.commands.registerCommand('omnicomment.applyPreset', applyPresetHandler),
    vscode.commands.registerCommand('omnicomment.configureCommentBox', configureCommentBoxHandler),
    vscode.commands.registerCommand('omnicomment.openUiCustomizer', () =>
      openUiCustomizerPanel(context, getCommentBoxConfig, saveCommentBoxConfigHandler)
    ),
    vscode.commands.registerCommand('omnicomment.saveCommentBoxConfig', saveCommentBoxConfigHandler)
  );

  // Invariant: Listen for OmniComment configuration updates and broadcast to all active providers.
  // Why: Guarantees that adjustments made in settings.json or Settings UI take effect immediately.
  // Example: toggling omnicomment.commentBox.enableMarkdown updates open threads and webview cards.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(async event => {
      if (
        event.affectsConfiguration('omnicomment.commentBox') ||
        event.affectsConfiguration('omnicomment.voice.enabled')
      ) {
        await broadcastCommentBoxConfig();
      }
      // Invariant: Switching storage mode reloads every document's comments from the new source.
      // Why: Cached comments came from the previous backend (file block vs database).
      // Example: storage "inFile" -> "database": highlights now come from omnicomment.db.
      if (event.affectsConfiguration('omnicomment.storage')) {
        commentService.clearAllCaches();
        const ctx = await getActiveMarkdownContext();
        if (ctx) {
          await refreshForContext(ctx.document, ctx.editor);
        }
      }
    }),
    // Invariant: Database rows follow files renamed/moved inside VS Code.
    // Example: Explorer rename notes.txt -> todo.txt keeps its comment threads.
    vscode.workspace.onDidRenameFiles(event => {
      for (const { oldUri, newUri } of event.files) {
        commentService.renameDocumentComments(oldUri, newUri);
      }
    }),
    vscode.commands.registerCommand('omnicomment.exportCommentsToFile', async () => {
      const ctx = await getActiveMarkdownContext();
      if (!ctx) {
        vscode.window.showErrorMessage('OmniComment: open a document to export its comments');
        return;
      }
      if (commentService.getComments(ctx.document).length === 0) {
        vscode.window.showInformationMessage('OmniComment: this document has no comments to export');
        return;
      }
      const ok = await commentService.exportCommentsToFile(ctx.document);
      vscode.window.showInformationMessage(
        ok
          ? 'OmniComment: comments written into the file as a <!-- omnicomment --> block (unsaved).'
          : 'OmniComment: export failed'
      );
    })
  );

  // Register backward compatibility aliases for OmniComment.* and OminiComment.*
  const aliasActionNames = [
    'addComment',
    'deleteComment',
    'editComment',
    'toggleSidebar',
    'navigateToComment',
    'editorCommentAction',
    'inlineReplyComment',
    'inlineToggleResolve',
    'inlineToggleCollapseThread',
    'inlineDeleteThread',
    'inlineDeleteCommentItem',
    'toggleCollapseAllComments'
  ];

  for (const action of aliasActionNames) {
    context.subscriptions.push(
      vscode.commands.registerCommand(`OmniComment.${action}`, (...args: any[]) =>
        vscode.commands.executeCommand(`omnicomment.${action}`, ...args)
      ),
      vscode.commands.registerCommand(`OminiComment.${action}`, (...args: any[]) =>
        vscode.commands.executeCommand(`omnicomment.${action}`, ...args)
      )
    );
  }

  // Listen for active editor changes
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(async editor => {
      if (editor && isSupportedCommentDocument(editor.document)) {
        lastActiveMarkdownUri = editor.document.uri;
        await refreshAll(editor);
      } else {
        const ctx = await getActiveMarkdownContext();
        if (ctx) {
          await refreshForContext(ctx.document, ctx.editor);
        }
      }
    })
  );

  // Listen for tab changes to support Custom Editors (e.g., "Markdown Editor") and previews
  if (vscode.window.tabGroups) {
    context.subscriptions.push(
      vscode.window.tabGroups.onDidChangeTabs(async () => {
        await redirectBuiltinMarkdownEditorTabs(context.extensionPath);
        const ctx = await getActiveMarkdownContext();
        if (ctx) {
          await refreshForContext(ctx.document, ctx.editor);
        }
      }),
      vscode.window.tabGroups.onDidChangeTabGroups(async () => {
        await redirectBuiltinMarkdownEditorTabs(context.extensionPath);
        const ctx = await getActiveMarkdownContext();
        if (ctx) {
          await refreshForContext(ctx.document, ctx.editor);
        }
      })
    );
  }

  // Listen for document opens
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument(async doc => {
      ensureGlyphMarginForDocument(doc);
      if (isSupportedCommentDocument(doc)) {
        const ctx = await getActiveMarkdownContext();
        if (ctx && ctx.document.uri.toString() === doc.uri.toString()) {
          await refreshForContext(ctx.document, ctx.editor);
        }
      }
    })
  );

  // Listen for document changes
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument(async event => {
      if (isSupportedCommentDocument(event.document)) {
        commentService.clearCache(event.document);
        const editor = vscode.window.activeTextEditor;
        if (editor && editor.document === event.document) {
          refreshDecorations(editor);
        } else {
          const ctx = await getActiveMarkdownContext();
          if (ctx && ctx.document.uri.toString() === event.document.uri.toString()) {
            await refreshForContext(ctx.document, ctx.editor);
          }
        }
      }
    })
  );

  // Listen for document saves to reconcile anchors
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(async document => {
      if (isSupportedCommentDocument(document)) {
        await commentService.reconcileAnchors(document);
        const ctx = await getActiveMarkdownContext();
        if (ctx && ctx.document.uri.toString() === document.uri.toString()) {
          await refreshForContext(ctx.document, ctx.editor);
        }
      }
    })
  );

  // Listen for cursor selection changes in text editors to focus or toggle active comments
  // Invariant: Tracks cursor movement and clicks across commented/draft ranges to synchronize sidebar and toggle thread boxes.
  // Why: Clicking on highlighted or selected text in the editor toggles showing/hiding the inline comment box.
  // Example: Mouse click on commented phrase "architecture" -> toggles thread between Expanded and Collapsed.
  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorSelection(event => {
      handleEditorSelectionCommentToggle(event);
    })
  );

  // Initial refresh if markdown file is already open in text editor or custom editor
  getActiveMarkdownContext().then(ctx => {
    if (ctx) {
      refreshForContext(ctx.document, ctx.editor);
    }
  });

  // Cleanup
  context.subscriptions.push({
    dispose: () => {
      commentDecorator.dispose();
    }
  });

  // Return markdown-it plugin for preview highlighting
  console.log('OmniComment: Returning extendMarkdownIt from activate()');
  return {
    extendMarkdownIt(md: any) {
      console.log('OmniComment: extendMarkdownIt called!');
      return md.use(omniCommentPreviewPlugin);
    }
  };
}

// Invariant: Extracts a CommentThread from either a CommentReply ({ thread, text }) or a direct CommentThread argument.
// Why: VS Code passes CommentReply from comments/commentThread/context buttons and CommentThread from thread title actions.
// Example: extractThreadFromCommentArg({ thread: t, text: '' }) => t; extractThreadFromCommentArg(t) => t.
export function extractThreadFromCommentArg(
  arg?: vscode.CommentReply | vscode.CommentThread
): vscode.CommentThread | undefined {
  if (!arg || typeof arg !== 'object') {
    return undefined;
  }
  if ('thread' in arg && arg.thread) {
    return (arg as vscode.CommentReply).thread;
  }
  if ('uri' in arg && 'comments' in arg) {
    return arg as vscode.CommentThread;
  }
  return undefined;
}

// Invariant: Toggles or focuses inline comment/draft boxes when the user clicks or moves onto commented/selected text.
// Why: Clicking on selected or commented text toggles showing/hiding the inline comment box directly in the editor.
// Example: Mouse click on commented word "alpha" -> toggles thread between Expanded and Collapsed.
function handleEditorSelectionCommentToggle(event: vscode.TextEditorSelectionChangeEvent): void {
  const editor = event.textEditor;
  if (!editor || !isSupportedCommentDocument(editor.document) || event.selections.length === 0) {
    return;
  }

  const primarySelection = event.selections[0];
  const activePos = primarySelection.active;
  const isMouseClick = event.kind === vscode.TextEditorSelectionChangeKind.Mouse;

  const draftThread = inlineCommentController.getDraftThread(editor.document.uri);
  if (draftThread && primarySelection.isEmpty) {
    const draftRange = inlineCommentController.getDraftRangeForThread(draftThread);
    if (draftRange && draftRange.contains(activePos)) {
      inlineCommentController.toggleDraftThreadCollapse(editor.document.uri);
      return;
    }
  }

  const comments = commentService.getComments(editor.document);
  const commentAtPos = commentDecorator.findCommentAtPosition(
    editor.document,
    activePos,
    comments
  );
  if (!commentAtPos) {
    return;
  }

  const isAlreadyFocused = commentAtPos.id === commentDecorator.getFocusedCommentId();
  if (isMouseClick || isAlreadyFocused) {
    commentDecorator.setFocusedComment(commentAtPos.id);
    refreshDecorations(editor);
    sidebarProvider.focusComment(commentAtPos.id);
    inlineCommentController.toggleCommentThreadById(editor.document.uri, commentAtPos.id);
    return;
  }

  commentDecorator.setFocusedComment(commentAtPos.id);
  refreshDecorations(editor);
  sidebarProvider.focusComment(commentAtPos.id);
  inlineCommentController.focusCommentThread(editor.document.uri, commentAtPos.id);
}

/**
 * Expands an empty selection to the containing word (including hyphens) or full line.
 * If cursor is at the beginning or end of the line, selects the entire line.
 * Otherwise, selects the word at the cursor position (including hyphenated words).
 */
function expandSelectionAtCursor(document: vscode.TextDocument, position: vscode.Position): vscode.Selection {
  const line = document.lineAt(position.line);
  const lineText = line.text;
  const charIndex = position.character;

  // If cursor is at beginning or end of line (or line is only whitespace), select entire line
  const trimmedLine = lineText.trim();
  if (charIndex === 0 || charIndex >= lineText.length || trimmedLine.length === 0) {
    return new vscode.Selection(line.range.start, line.range.end);
  }

  // Find word boundaries including hyphens
  // Word characters: letters, numbers, hyphens
  const wordPattern = /[\w-]+/g;
  let match: RegExpExecArray | null;
  
  while ((match = wordPattern.exec(lineText)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    
    // Check if cursor is within this word
    if (charIndex >= start && charIndex <= end) {
      return new vscode.Selection(
        new vscode.Position(position.line, start),
        new vscode.Position(position.line, end)
      );
    }
  }

  // If no word found at cursor, select entire line
  return new vscode.Selection(line.range.start, line.range.end);
}

// Invariant: Resolves a valid non-empty anchor selection for a newly created comment thread range.
// Why: When user clicks gutter (+) on empty or whitespace lines, standard selection is empty causing comment addition to fail.
// Example: Range on blank line 5 resolves to non-blank line 6 text selection.
export function resolveAnchorSelectionForThread(
  document: vscode.TextDocument,
  range?: vscode.Range
): vscode.Selection {
  if (range && !range.isEmpty) {
    const directText = document.getText(range).trim();
    if (directText.length > 0) {
      return new vscode.Selection(range.start, range.end);
    }
  }

  const baseLine = range ? range.start.line : 0;
  const clampedLine = Math.min(Math.max(0, baseLine), Math.max(0, document.lineCount - 1));

  // Check target line first
  const currentLineText = document.lineAt(clampedLine).text.trim();
  if (currentLineText.length > 0) {
    return expandSelectionAtCursor(document, new vscode.Position(clampedLine, 0));
  }

  // Scan downward, then upward for nearest non-empty line
  for (let offset = 1; offset < document.lineCount; offset++) {
    const downLine = clampedLine + offset;
    if (downLine < document.lineCount && document.lineAt(downLine).text.trim().length > 0) {
      return expandSelectionAtCursor(document, new vscode.Position(downLine, 0));
    }
    const upLine = clampedLine - offset;
    if (upLine >= 0 && document.lineAt(upLine).text.trim().length > 0) {
      return expandSelectionAtCursor(document, new vscode.Position(upLine, 0));
    }
  }

  return new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 0));
}

// Invariant: Reads comment box configuration parameters from workspace settings.
// Why: Provides unified configuration state for all editor modes (Markdown view, plain text, and sidebar).
// Example: getCommentBoxConfig() returns { widthMode: 'standard', minWidth: 320, maxWidth: 460, ... }
export function getCommentBoxConfig(): CommentBoxConfig {
  const config = vscode.workspace.getConfiguration('omnicomment');
  return {
    widthMode: config.get<CommentBoxWidthMode>('commentBox.widthMode', 'standard'),
    placement: config.get<CommentBoxConfig['placement']>('commentBox.placement', 'inline'),
    uiStyle: config.get<CommentBoxConfig['uiStyle']>('commentBox.uiStyle', 'default'),
    minWidth: config.get<number>('commentBox.minWidth', 320),
    maxWidth: config.get<number>('commentBox.maxWidth', 460),
    fontSize: config.get<number>('commentBox.fontSize', 12),
    enableMarkdown: config.get<boolean>('commentBox.enableMarkdown', true),
    showAvatars: config.get<boolean>('commentBox.showAvatars', true),
    showThreadGuide: config.get<boolean>('commentBox.showThreadGuide', true),
    showResolved: config.get<boolean>('commentBox.showResolved', true),
    voiceEnabled: config.get<boolean>('voice.enabled', true),
    defaultAuthor: config.get<string>('commentBox.defaultAuthor', ''),
    customStyle: normalizeCustomStyle(config.get<CustomCommentBoxStyle>('commentBox.customStyle', {}))
  };
}

// Invariant: Broadcasts comment box configuration changes to sidebar, inline controllers, and webviews.
// Why: Ensures all open comment cards across editors reflect user adjustments immediately without reload.
// Example: broadcastCommentBoxConfig() updates sidebar webview, inline comments, and Markdown Editor.
export async function broadcastCommentBoxConfig(customConfig?: CommentBoxConfig): Promise<void> {
  const cfg = customConfig || getCommentBoxConfig();
  if (sidebarProvider) {
    sidebarProvider.updateCommentBoxConfig(cfg);
  }
  if (inlineCommentController) {
    inlineCommentController.updateConfiguration();
  }
  try {
    await vscode.commands.executeCommand('office.markdown.updateOmniCommentConfig', cfg);
  } catch {
    // Office extension may not be active; ignore
  }
  try {
    await pushConfigToPdfViewers(cfg);
  } catch {
    // No active PDF viewer; ignore
  }
  try {
    await pushConfigToEpubViewers(cfg);
  } catch {
    // No active EPUB viewer; ignore
  }
  try {
    await pushConfigToImageViewers(cfg);
  } catch {
    // No active Image viewer; ignore
  }
  try {
    await pushConfigToOfficeViewers(cfg);
  } catch {
    // No active Office viewer; ignore
  }
}

// Invariant: Prompts the user with density presets or custom pixel dimensions for comment box width.
// Why: Enables easy switching between compact, standard, wide, and custom box sizes.
// Example: user picks 'Compact' -> updates omnicomment.commentBox.widthMode to 'compact'.
async function configureWidthSetting(config: vscode.WorkspaceConfiguration, current: CommentBoxConfig): Promise<void> {
  const modePick = await vscode.window.showQuickPick([
    { label: 'Compact', description: '280px min, 360px max — ultra-compact footprint for narrow screens', mode: 'compact' },
    { label: 'Standard', description: '320px min, 460px max — balanced ergonomic layout (Recommended)', mode: 'standard' },
    { label: 'Wide', description: '420px min, 640px max — spacious card for large code blocks & discussions', mode: 'wide' },
    { label: 'Custom...', description: 'Specify exact minWidth and maxWidth in pixels', mode: 'custom' }
  ], { placeHolder: 'Select width density preset:' });
  if (!modePick) return;

  if (modePick.mode !== 'custom') {
    await config.update('commentBox.widthMode', modePick.mode, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`Comment box width mode set to: ${modePick.label}`);
    return;
  }

  const minStr = await vscode.window.showInputBox({
    prompt: 'Enter minimum width in pixels (e.g. 350):',
    value: String(current.minWidth)
  });
  if (!minStr) return;
  const maxStr = await vscode.window.showInputBox({
    prompt: 'Enter maximum width in pixels (e.g. 550):',
    value: String(current.maxWidth)
  });
  if (!maxStr) return;
  const minW = parseInt(minStr, 10);
  const maxW = parseInt(maxStr, 10);
  if (!isNaN(minW) && !isNaN(maxW)) {
    await config.update('commentBox.widthMode', 'custom', vscode.ConfigurationTarget.Global);
    await config.update('commentBox.minWidth', minW, vscode.ConfigurationTarget.Global);
    await config.update('commentBox.maxWidth', maxW, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`Comment box width set to custom: ${minW}px - ${maxW}px`);
  }
}

// Invariant: Prompts the user to pick a text font size for the comment cards.
// Why: Lets users tune readability according to screen scaling and personal preference.
// Example: user picks '11px' -> updates omnicomment.commentBox.fontSize to 11.
async function configureFontSizeSetting(config: vscode.WorkspaceConfiguration): Promise<void> {
  const sizePick = await vscode.window.showQuickPick([
    { label: '11px', description: 'Compact text', size: 11 },
    { label: '12px', description: 'Standard text (Default)', size: 12 },
    { label: '13px', description: 'Medium text', size: 13 },
    { label: '14px', description: 'Large text', size: 14 },
    { label: '16px', description: 'Extra large text', size: 16 }
  ], { placeHolder: 'Select comment text font size:' });
  if (!sizePick) return;
  await config.update('commentBox.fontSize', sizePick.size, vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(`Comment box font size set to: ${sizePick.label}`);
}

// Invariant: Prompts the user for a preferred default author name.
// Why: Customizes author identity attached to new comments without modifying git globals.
// Example: user enters 'Alice' -> updates omnicomment.commentBox.defaultAuthor to 'Alice'.
async function configureAuthorSetting(config: vscode.WorkspaceConfiguration, current: CommentBoxConfig): Promise<void> {
  const authorInput = await vscode.window.showInputBox({
    prompt: 'Enter your preferred default author name (leave blank to use Git/System username):',
    value: current.defaultAuthor
  });
  if (authorInput !== undefined) {
    await config.update('commentBox.defaultAuthor', authorInput.trim(), vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`Default author set to: ${authorInput.trim() || '(Git / System user)'}`);
  }
}

async function configurePlacementSetting(config: vscode.WorkspaceConfiguration): Promise<void> {
  const placePick = await vscode.window.showQuickPick([
    { label: 'Inline', description: 'Directly below the anchored text or block', placement: 'inline' },
    { label: 'Right Margin', description: 'Google Docs-style right margin beside the document', placement: 'margin-right' },
    { label: 'Left Margin', description: 'Left margin beside the document', placement: 'margin-left' },
    { label: 'Sidebar', description: 'Docked full-height side panel on the right', placement: 'sidebar' },
    { label: 'Floating', description: 'Compact floating card at the bottom-right corner', placement: 'floating' }
  ], { placeHolder: 'Select comment box placement:' });
  if (!placePick) return;
  await config.update('commentBox.placement', placePick.placement, vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(`Comment box placement set to: ${placePick.label}`);
}

async function configureUiStyleSetting(config: vscode.WorkspaceConfiguration): Promise<void> {
  const stylePick = await vscode.window.showQuickPick([
    { label: 'Default', description: 'Standard VS Code editor widget card', uiStyle: 'default' },
    { label: 'Google Docs', description: 'Rounded elevated card with seamless header and pill buttons', uiStyle: 'google-docs' },
    { label: 'Notion', description: 'Airy flat card with hairline border and subtle chrome', uiStyle: 'notion' },
    { label: 'GitHub PR', description: 'Structured review card with tinted header and green CTA', uiStyle: 'github' },
    { label: 'Sticky Note', description: 'Warm amber post-it note card', uiStyle: 'sticky-note' },
    { label: 'Glass', description: 'Translucent frosted-glass card with backdrop blur', uiStyle: 'glass' },
    { label: 'Minimal', description: 'Flat, borderless inline card', uiStyle: 'minimal' },
    { label: 'Bordered', description: 'Crisp left accent stripe', uiStyle: 'bordered' },
    { label: 'High Contrast', description: 'Bold borders and high-legibility separation', uiStyle: 'high-contrast' }
  ], { placeHolder: 'Select comment box UI style preset:' });
  if (!stylePick) return;
  await config.update('commentBox.uiStyle', stylePick.uiStyle, vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(`Comment box UI style set to: ${stylePick.label}`);
}

// Invariant: Presents an interactive QuickPick allowing users to configure comment box dimensions, typography, and features.
// Why: Gives users a direct, frictionless way to configure the comment box without manual JSON editing.
// Example: user selects "Width / Density" to configure card size.
export async function configureCommentBoxHandler(): Promise<void> {
  const current = getCommentBoxConfig();
  const dims = resolveCommentBoxDimensions(current);

  const options: (vscode.QuickPickItem & { action: string })[] = [
    {
      label: '$(paintcan) Open WYSIWYG UI Customizer...',
      description: 'Live visual editor for presets, colors, border radius, and typography',
      detail: 'Preview and customize comment box appearance in real time',
      action: 'customizer'
    },
    {
      label: `$(symbol-ruler) Width / Density: ${current.widthMode.toUpperCase()}`,
      description: `Min ${dims.minWidth}px, Max ${dims.maxWidth}px`,
      detail: 'Switch between Compact (280-360px), Standard (320-460px), Wide (420-640px), or Custom width',
      action: 'width'
    },
    {
      label: `$(layout) Placement: ${current.placement}`,
      description: 'Inline, Right Margin, Left Margin, Sidebar, or Floating',
      detail: 'Choose where comment boxes appear relative to the document',
      action: 'placement'
    },
    {
      label: `$(paintcan) UI Style: ${current.uiStyle}`,
      description: 'Visual preset (Default, Google Docs, Minimal, Bordered, High Contrast)',
      detail: 'Switch comment box visual theme and card framing',
      action: 'uiStyle'
    },
    {
      label: `$(text-size) Font Size: ${dims.fontSize}px`,
      description: `Current: ${dims.fontSize}px`,
      detail: 'Adjust base text size for comment body and replies',
      action: 'fontSize'
    },
    {
      label: `$(markdown) Markdown Formatting: ${current.enableMarkdown ? 'Enabled' : 'Disabled'}`,
      description: current.enableMarkdown ? 'Formatting bold, code, quotes, lists' : 'Rendering plain text',
      detail: 'Toggle rich Markdown rendering inside comment cards',
      action: 'markdown'
    },
    {
      label: `$(account) Author Avatars: ${current.showAvatars ? 'Shown' : 'Hidden'}`,
      description: current.showAvatars ? 'Author initial circles visible' : 'Hidden',
      detail: 'Toggle author initial circle badges in headers and replies',
      action: 'avatars'
    },
    {
      label: `$(list-tree) Thread Connector Guide: ${current.showThreadGuide ? 'Shown' : 'Hidden'}`,
      description: current.showThreadGuide ? 'Vertical connector line visible' : 'Hidden',
      detail: 'Toggle vertical connector indent guide for discussion replies',
      action: 'threadGuide'
    },
    {
      label: `$(check) Resolved Comments: ${current.showResolved ? 'Shown' : 'Hidden'}`,
      description: current.showResolved ? 'Resolved comment boxes visible' : 'Hidden',
      detail: 'Show or hide resolved comments in the editor',
      action: 'showResolved'
    },
    {
      label: `$(person) Default Author Name: ${current.defaultAuthor ? current.defaultAuthor : '(Git / OS username)'}`,
      description: 'Display name attached to your comments and replies',
      detail: 'Customize default author identity',
      action: 'author'
    },
    {
      label: '$(gear) Open Full Settings in VS Code',
      description: 'Open OmniComment section in Settings Editor',
      detail: 'View and adjust all OmniComment configuration options',
      action: 'settings'
    }
  ];

  const picked = await vscode.window.showQuickPick(options, {
    placeHolder: 'Select a Comment Box option to configure:'
  });

  if (!picked) return;

  const config = vscode.workspace.getConfiguration('omnicomment');
  if (picked.action === 'customizer') {
    await vscode.commands.executeCommand('omnicomment.openUiCustomizer');
    return;
  } else if (picked.action === 'width') {
    await configureWidthSetting(config, current);
  } else if (picked.action === 'placement') {
    await configurePlacementSetting(config);
  } else if (picked.action === 'uiStyle') {
    await configureUiStyleSetting(config);
  } else if (picked.action === 'fontSize') {
    await configureFontSizeSetting(config);
  } else if (picked.action === 'markdown') {
    const nextVal = !current.enableMarkdown;
    await config.update('commentBox.enableMarkdown', nextVal, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`Comment Markdown formatting: ${nextVal ? 'Enabled' : 'Disabled'}`);
  } else if (picked.action === 'avatars') {
    const nextVal = !current.showAvatars;
    await config.update('commentBox.showAvatars', nextVal, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`Comment author avatars: ${nextVal ? 'Shown' : 'Hidden'}`);
  } else if (picked.action === 'threadGuide') {
    const nextVal = !current.showThreadGuide;
    await config.update('commentBox.showThreadGuide', nextVal, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`Thread connector guide: ${nextVal ? 'Shown' : 'Hidden'}`);
  } else if (picked.action === 'showResolved') {
    const nextVal = !current.showResolved;
    await config.update('commentBox.showResolved', nextVal, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`Resolved comments: ${nextVal ? 'Shown' : 'Hidden'}`);
  } else if (picked.action === 'author') {
    await configureAuthorSetting(config, current);
  } else if (picked.action === 'settings') {
    await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:benquike.omnicomment');
  }
  await broadcastCommentBoxConfig();
}

// Invariant: Saves comment box configuration parameters submitted from the webview into VS Code settings.
// Why: Synchronizes changes made via the in-editor gear popover with persistent workspace configuration.
// Example: saveCommentBoxConfigHandler({ widthMode: 'compact' }) updates omnicomment.commentBox.widthMode.
export async function saveCommentBoxConfigHandler(newConfig: Partial<CommentBoxConfig>): Promise<void> {
  if (!newConfig || typeof newConfig !== 'object') {
    return;
  }
  const config = vscode.workspace.getConfiguration('omnicomment');
  if (newConfig.widthMode !== undefined) {
    await config.update('commentBox.widthMode', newConfig.widthMode, vscode.ConfigurationTarget.Global);
  }
  if (newConfig.placement !== undefined) {
    await config.update('commentBox.placement', newConfig.placement, vscode.ConfigurationTarget.Global);
  }
  if (newConfig.uiStyle !== undefined) {
    await config.update('commentBox.uiStyle', newConfig.uiStyle, vscode.ConfigurationTarget.Global);
  }
  if (newConfig.minWidth !== undefined) {
    await config.update('commentBox.minWidth', newConfig.minWidth, vscode.ConfigurationTarget.Global);
  }
  if (newConfig.maxWidth !== undefined) {
    await config.update('commentBox.maxWidth', newConfig.maxWidth, vscode.ConfigurationTarget.Global);
  }
  if (newConfig.fontSize !== undefined) {
    await config.update('commentBox.fontSize', newConfig.fontSize, vscode.ConfigurationTarget.Global);
  }
  if (newConfig.enableMarkdown !== undefined) {
    await config.update('commentBox.enableMarkdown', newConfig.enableMarkdown, vscode.ConfigurationTarget.Global);
  }
  if (newConfig.showAvatars !== undefined) {
    await config.update('commentBox.showAvatars', newConfig.showAvatars, vscode.ConfigurationTarget.Global);
  }
  if (newConfig.showThreadGuide !== undefined) {
    await config.update('commentBox.showThreadGuide', newConfig.showThreadGuide, vscode.ConfigurationTarget.Global);
  }
  if (newConfig.showResolved !== undefined) {
    await config.update('commentBox.showResolved', newConfig.showResolved, vscode.ConfigurationTarget.Global);
  }
  if (newConfig.voiceEnabled !== undefined) {
    await config.update('voice.enabled', newConfig.voiceEnabled, vscode.ConfigurationTarget.Global);
  }
  if (newConfig.defaultAuthor !== undefined) {
    await config.update('commentBox.defaultAuthor', newConfig.defaultAuthor, vscode.ConfigurationTarget.Global);
  }
  if (newConfig.customStyle !== undefined) {
    await config.update(
      'commentBox.customStyle',
      normalizeCustomStyle(newConfig.customStyle),
      vscode.ConfigurationTarget.Global
    );
  }
  await broadcastCommentBoxConfig();
}

// Invariant: Reads omnicomment.storage; anything other than "inFile" means the database.
// Why: Database is the default so files stay clean; inFile keeps the legacy behaviour.
// Example: unset => 'database'; "inFile" => 'inFile'.
export function getCommentStorageMode(): CommentStorageMode {
  const value = vscode.workspace.getConfiguration('omnicomment').get<string>('storage', 'database');
  return value === 'inFile' ? 'inFile' : 'database';
}

export function getVoiceStorageConfig(voiceDir: string) {
  const config = vscode.workspace.getConfiguration('omnicomment');
  const rawMode = config.get<string>('voice.storage', 'filesystem');
  const mode: 'filesystem' | 'database' | 'url' =
    rawMode === 'database' || rawMode === 'url' ? rawMode : 'filesystem';
  return {
    enabled: config.get<boolean>('voice.enabled', true),
    mode,
    voiceDir,
    uploadUrl: config.get<string>('voice.uploadUrl', ''),
    uploadHeaders: config.get<Record<string, string>>('voice.uploadHeaders', {})
  };
}

// Invariant: Appends a line to $OMNICOMMENT_DEBUG_LOG only when that variable is set.
// Why: Real mouse interactions cannot be observed from tests; this records what VS Code reports.
// Example: OMNICOMMENT_DEBUG_LOG=/tmp/oc.log -> "selection kind=2 sel=1:0->1:5".
function writeDebugLog(message: string): void {
  const logPath = process.env.OMNICOMMENT_DEBUG_LOG;
  if (!logPath) {
    return;
  }
  try {
    fs.appendFileSync(logPath, `${new Date().toISOString()} ${message}\n`);
  } catch {
    // Debug logging must never break the extension
  }
}

// Invariant: Replies to one specific item (root or reply) of a native comment thread.
// Why: Clicking ↩ (curved left arrow) opens an inline reply editor inside the thread instead of a top-of-window modal.
// Example: click ↩ on bob's reply "use a mutex" -> inserts inline OmniCommentDraftReplyItem with targetId = bob's id.
export async function replyToCommentItem(
  item: OmniCommentInlineItem | undefined,
  presetContent?: string
): Promise<Reply | undefined> {
  if (!item) {
    return undefined;
  }
  const knownDoc = inlineCommentController.findDocumentForComment(item.commentId);
  if (!knownDoc) {
    return undefined;
  }
  const document = await vscode.workspace.openTextDocument(knownDoc.uri);
  const comment = commentService.findComment(document, item.commentId);
  const targetId = item.replyId ?? item.commentId;
  const target = comment ? findReplyTarget(comment, targetId) : undefined;
  if (!target) {
    return undefined;
  }
  const content = presetContent?.trim();
  if (!content) {
    inlineCommentController.openDraftReplyItem(
      document,
      item.commentId,
      targetId,
      target.author,
      formatReplySnippet(target.content, 50)
    );
    return undefined;
  }
  inlineCommentController.cancelDraftReply(item.commentId);
  const reply = await commentService.addReply(document, item.commentId, content, targetId);
  const editor = vscode.window.visibleTextEditors.find(
    e => e.document.uri.toString() === document.uri.toString()
  );
  await saveDocumentIfCustomEditor({ document, editor });
  await refreshForContext(document, editor);
  return reply ?? undefined;
}

// Invariant: Saves the text entered into an inline OmniCommentDraftReplyItem and clears the draft state.
// Why: Handles clicking "Submit Reply" on the inline reply editor opened by the curved left arrow (↩).
// Example: submitInlineDraftReply(draftItem) -> adds reply with inReplyTo = draftItem.targetId.
export async function submitInlineDraftReply(
  draftItem: OmniCommentDraftReplyItem | undefined
): Promise<Reply | undefined> {
  if (!draftItem || !draftItem.commentId) {
    return undefined;
  }
  const rawBody =
    typeof draftItem.body === 'string'
      ? draftItem.body
      : draftItem.body instanceof vscode.MarkdownString
      ? draftItem.body.value
      : '';
  const text = rawBody.trim();
  if (!text) {
    return undefined;
  }
  const knownDoc = inlineCommentController.findDocumentForComment(draftItem.commentId);
  if (!knownDoc) {
    return undefined;
  }
  const document = await vscode.workspace.openTextDocument(knownDoc.uri);
  inlineCommentController.cancelDraftReply(draftItem.commentId);
  const reply = await commentService.addReply(
    document,
    draftItem.commentId,
    text,
    draftItem.targetId
  );
  const editor = vscode.window.visibleTextEditors.find(
    e => e.document.uri.toString() === document.uri.toString()
  );
  await saveDocumentIfCustomEditor({ document, editor });
  await refreshForContext(document, editor);
  return reply ?? undefined;
}

export interface ParsedAddCommentOptions {
  preferredUri?: vscode.Uri;
  selectedText?: string;
  content?: string;
  targetRange?: vscode.Range;
  openSidebar: boolean;
}

// Invariant: Parses polymorphic arguments passed to omnicomment.addComment from menus, hover links, and gutter icons.
// Why: Unifies handling of Uri, CommentReply, LineNumberContext, hover parameter arrays, and object payloads.
// Example: parseAddCommentArgument({ thread: { uri, range } }) => extracts preferredUri and targetRange.
export function parseAddCommentArgument(arg?: unknown): ParsedAddCommentOptions {
  const result: ParsedAddCommentOptions = {
    openSidebar: false
  };

  if (!arg) {
    return result;
  }

  // Handle single Uri
  const directUri = toVscodeUri(arg);
  if (directUri) {
    result.preferredUri = directUri;
    return result;
  }

  // Handle array from markdown link command:command?args
  const candidate = Array.isArray(arg) && arg.length > 0 ? arg[0] : arg;
  if (!candidate || typeof candidate !== 'object') {
    return result;
  }

  const obj = candidate as Record<string, unknown>;

  // Check for VS Code native CommentReply (from gutter + comment range)
  if (obj.thread && typeof obj.thread === 'object') {
    const thread = obj.thread as { uri?: unknown; range?: unknown };
    result.preferredUri = toVscodeUri(thread.uri);
    if (thread.range instanceof vscode.Range) {
      result.targetRange = thread.range;
    }
    if (typeof obj.text === 'string' && obj.text.trim()) {
      result.content = obj.text.trim();
    }
  }

  // Check for line number context (from editor/lineNumber/context)
  if (typeof obj.lineNumber === 'number' && obj.uri) {
    result.preferredUri = toVscodeUri(obj.uri);
    const lineZero = Math.max(0, obj.lineNumber - 1);
    result.targetRange = new vscode.Range(lineZero, 0, lineZero, 0);
  }

  // Check for standard fields
  if (obj.uri && !result.preferredUri) {
    result.preferredUri = toVscodeUri(obj.uri);
  }
  if (typeof obj.selectedText === 'string' && obj.selectedText.trim()) {
    result.selectedText = cleanCopiedSelection(obj.selectedText);
  }
  if (typeof obj.content === 'string' && obj.content.trim()) {
    result.content = obj.content.trim();
  }
  if (typeof obj.openSidebar === 'boolean') {
    result.openSidebar = obj.openSidebar;
  }
  if (obj.range instanceof vscode.Range && !result.targetRange) {
    result.targetRange = obj.range;
  }

  return result;
}

// Invariant: The live, non-empty editor selection wins; a passed range is only a fallback.
// Why: CodeLens/hover/line-menu args are captured earlier and would reuse an old anchor,
//      making every new selection open the same comment box.
// Example: live "bravo" + stale range "alpha" => "bravo"; empty caret + range "alpha" => "alpha".
export function resolveTextEditorCommentSelection(
  editor: vscode.TextEditor,
  fallbackRange?: vscode.Range
): vscode.Selection {
  const live = editor.selection;
  if (!live.isEmpty && editor.document.getText(live).trim()) {
    return live;
  }
  if (fallbackRange && !fallbackRange.isEmpty) {
    return new vscode.Selection(fallbackRange.start, fallbackRange.end);
  }
  const caret = fallbackRange ? fallbackRange.start : live.active;
  return expandSelectionAtCursor(editor.document, caret);
}

async function addCommentCommand(arg?: unknown) {
  const options = parseAddCommentArgument(arg);

  const ctx = await getActiveMarkdownContext(options.preferredUri);
  if (!ctx) {
    vscode.window.showErrorMessage('Please open an active document to add comments');
    return;
  }

  await refreshForContext(ctx.document, ctx.editor);

  if (ctx.editor) {
    const selection = resolveTextEditorCommentSelection(ctx.editor, options.targetRange);
    ctx.editor.selection = selection;

    // Invariant: The anchor text always comes from the document at the resolved selection.
    // Why: Lens/hover args carry text captured at render time and go stale after reselection.
    // Example: lens built for "alpha", user selects "bravo" -> anchor "bravo".
    const selectedText = ctx.editor.document.getText(selection);

    if (options.openSidebar) {
      sidebarProvider.showAddCommentForm(true, selectedText, true);
      return;
    }

    // Invariant: Without preset content, open an in-editor draft CommentThread box directly below the selection.
    // Why: Gives all text/code editors (.txt, .py, .rs, .cfg, .toml, .java, .md source) a dedicated inline comment
    //      composer box matching WYSIWYG Markdown and PDF viewers instead of a top-of-window modal input box.
    // Example: Select text in notes.txt -> click CodeLens or press Ctrl+Shift+M -> inline comment box expands below line.
    if (!options.content) {
      inlineCommentController.toggleDraftThread(ctx.document, selection, selectedText);
      sidebarProvider.showAddCommentForm(true, selectedText, false);
      return;
    }

    inlineCommentController.disposeDraftThread(ctx.document.uri);
    const comment = await commentService.addComment(ctx.document, selection, options.content);
    if (comment) {
      await saveDocumentIfCustomEditor(ctx);
      await refreshForContext(ctx.document, ctx.editor);
      vscode.window.showInformationMessage('Comment added');
    }
  } else {
    // Invariant: When a PDF custom editor is active, trigger the PDF overlay's draft composer or region selector.
    // Why: PDF webviews manage their own text-selection and region highlights inside the pdf.js DOM.
    // Example: Pressing Ctrl+Enter or Ctrl+Shift+M on paper.pdf invokes omnicomment.pdfTriggerAddComment.
    if (isPdfUri(ctx.document.uri)) {
      await vscode.commands
        .executeCommand('omnicomment.pdfTriggerAddComment', ctx.document.uri.toString())
        .then(undefined, () => {});
      return;
    }
    if (isEpubUri(ctx.document.uri)) {
      await vscode.commands
        .executeCommand('omnicomment.epubTriggerAddComment', ctx.document.uri.toString())
        .then(undefined, () => {});
      return;
    }
    if (isImageUri(ctx.document.uri)) {
      await vscode.commands
        .executeCommand('omnicomment.imageTriggerAddComment', ctx.document.uri.toString())
        .then(undefined, () => {});
      return;
    }

    // Custom editor / viewer mode (e.g., "Markdown Editor")
    // Invariant: Do not run focusActiveEditorGroup / clipboardCopyAction when opening the inline webview composer.
    // Why: Stealing focus to the outer editor group and re-triggering openAddCommentInEditor 210ms later blurs the textarea.
    // Example: Pressing Ctrl+Enter in Markdown Editor opens and keeps focus inside #omni-inline-new-comment-input.
    let anchorCandidate = options.selectedText;
    if (!anchorCandidate && options.openSidebar) {
      anchorCandidate = await captureSelectionFromCustomEditor(ctx.document);
    }
    if (options.openSidebar || anchorCandidate) {
      sidebarProvider.showAddCommentForm(Boolean(anchorCandidate), anchorCandidate, true);
    }
    if (!options.openSidebar) {
      await vscode.commands
        .executeCommand(
          'office.markdown.openAddCommentInEditor',
          anchorCandidate || ''
        )
        .then(undefined, () => {});
    }
  }
}

async function deleteCommentCommand(commentId?: string) {
  const ctx = await getActiveMarkdownContext();
  if (!ctx) {
    return;
  }

  if (!commentId) {
    if (!ctx.editor) {
      return;
    }
    // If no ID provided, try to find comment at cursor position
    const comments = commentService.getComments(ctx.document);
    const comment = commentDecorator.findCommentAtPosition(
      ctx.document,
      ctx.editor.selection.active,
      comments
    );
    if (comment) {
      commentId = comment.id;
    } else {
      vscode.window.showErrorMessage('No comment found at cursor position');
      return;
    }
  }

  const success = await commentService.deleteComment(ctx.document, commentId);
  if (success) {
    await saveDocumentIfCustomEditor(ctx);
    await refreshForContext(ctx.document, ctx.editor);
    vscode.window.showInformationMessage('Comment deleted');
  }
}

async function editCommentCommand(commentId?: string) {
  const ctx = await getActiveMarkdownContext();
  if (!ctx) {
    return;
  }

  if (!commentId) {
    if (!ctx.editor) {
      return;
    }
    const comments = commentService.getComments(ctx.document);
    const comment = commentDecorator.findCommentAtPosition(
      ctx.document,
      ctx.editor.selection.active,
      comments
    );
    if (comment) {
      commentId = comment.id;
    } else {
      vscode.window.showErrorMessage('No comment found at cursor position');
      return;
    }
  }

  inlineCommentController.focusCommentThread(ctx.document.uri, commentId);
  sidebarProvider.focusComment(commentId);
}

async function refreshAll(editor: vscode.TextEditor) {
  await refreshForContext(editor.document, editor);
}

// Invariant: Pushes a document's comments (and the storage mode) to Markdown Editor webviews.
// Why: In database mode the webview cannot read comments from the markdown text any more.
// Example: { uri: 'file:///w/a.md', storageMode: 'database', comments: [...], author: 'alice' }.
async function pushCommentsToMarkdownEditor(
  document: vscode.TextDocument,
  webviewId?: string
): Promise<void> {
  const payload = {
    webviewId,
    uri: document.uri.toString(),
    storageMode: getCommentStorageMode(),
    comments: commentService.hydrateVoiceClips(commentService.getComments(document)),
    author: await commentService.getGitUserName(document),
    commentBoxConfig: getCommentBoxConfig()
  };
  await vscode.commands
    .executeCommand('office.markdown.setOmniComments', payload)
    .then(undefined, () => undefined);
}

// Invariant: Two commands let the Markdown Editor webview load and save comments via the extension.
// Why: Database mode keeps comments out of the document; the webview is the only UI that used to
//      write the comment block into the markdown itself.
// Example: webview -> omnicomment.webviewHello({ webviewId }) -> setOmniComments(...) -> webview.
function registerMarkdownEditorStorageBridge(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'omnicomment.webviewHello',
      async (payload?: { webviewId?: string; uri?: string }) => {
        // Prefer the URI the webview reports for itself; the active tab may not be it yet.
        const document = payload?.uri
          ? await vscode.workspace.openTextDocument(vscode.Uri.parse(payload.uri)).then(
              d => d,
              () => undefined
            )
          : (await getActiveMarkdownContext())?.document;
        if (document) {
          await pushCommentsToMarkdownEditor(document, payload?.webviewId);
        }
      }
    ),
    vscode.commands.registerCommand(
      'omnicomment.webviewSaveComments',
      async (payload?: { uri?: string; comments?: OmniComment[] }) => {
        if (!payload?.uri || !Array.isArray(payload.comments) || !commentService.isDatabaseMode()) {
          return false;
        }
        const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(payload.uri));
        const ok = await commentService.saveComments(document, payload.comments);
        const editor = vscode.window.visibleTextEditors.find(
          e => e.document.uri.toString() === document.uri.toString()
        );
        await refreshForContext(document, editor);
        return ok;
      }
    ),
    // Comments changed from any other UI (sidebar, text editor, agent API) -> refresh the webview.
    commentService.onDidChangeComments(async uri => {
      if (!commentService.isDatabaseMode()) {
        return;
      }
      const document = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
      if (document) {
        await pushCommentsToMarkdownEditor(document);
      }
    }),
    registerHostVoiceRecordCommand()
  );
}

const hostVoiceRecorder = new HostVoiceRecorder();

// Invariant: Provides host-side microphone capture when VS Code webview sandboxes block getUserMedia.
// Why: Electron webview iframes lack allow="microphone"; falling back to arecord/ffmpeg or localhost browser capture makes recording work everywhere.
// Example: webview -> omnicomment.hostVoiceRecord({ action: 'start' | 'stop', target: 'markdown' | 'pdf', webviewId, uri }).
function registerHostVoiceRecordCommand(): vscode.Disposable {
  const pushVoiceEvent = async (
    target: 'markdown' | 'pdf' | 'epub' | 'image' | undefined,
    webviewId: string | undefined,
    uri: string | undefined,
    hostVoiceEvent: {
      status: 'recording' | 'stopped' | 'error';
      via?: 'os' | 'browser';
      clip?: import('./core/types').VoiceClip;
      error?: string;
    }
  ) => {
    const payload = { webviewId, uri, hostVoiceEvent };
    if (target === 'pdf') {
      await emitHostVoiceEventToPdf(payload);
    } else if (target === 'epub') {
      await emitHostVoiceEventToEpub(payload);
    } else if (target === 'image') {
      await emitHostVoiceEventToImage(payload);
    } else {
      await vscode.commands
        .executeCommand('office.markdown.setOmniComments', payload)
        .then(undefined, () => undefined);
    }
  };

  return vscode.commands.registerCommand(
    'omnicomment.hostVoiceRecord',
    async (payload?: {
      action?: 'start' | 'stop';
      target?: 'markdown' | 'pdf' | 'epub' | 'image';
      webviewId?: string;
      uri?: string;
    }) => {
      const action = payload?.action || 'start';
      const target = payload?.target;
      const webviewId = payload?.webviewId;
      const uri = payload?.uri;

      if (action === 'stop') {
        try {
          const clip = await hostVoiceRecorder.stopOsRecording();
          await pushVoiceEvent(target, webviewId, uri, { status: 'stopped', clip });
        } catch (err) {
          await pushVoiceEvent(target, webviewId, uri, { status: 'error', error: String(err) });
        }
        return;
      }

      const osRes = await hostVoiceRecorder.startOsRecording();
      if (osRes.ok) {
        await pushVoiceEvent(target, webviewId, uri, { status: 'recording', via: 'os' });
        return;
      }

      // Remote/headless fallback: open a localhost secure-context recorder in the user's browser.
      const bridge = hostVoiceRecorder.startBrowserBridge();
      try {
        const localUrl = await bridge.externalUrlPromise;
        const externalUri = await vscode.env.asExternalUri(vscode.Uri.parse(localUrl));
        await vscode.env.openExternal(externalUri);
        await pushVoiceEvent(target, webviewId, uri, { status: 'recording', via: 'browser' });
        const clip = await bridge.clipPromise;
        await pushVoiceEvent(target, webviewId, uri, { status: 'stopped', clip });
      } catch (err) {
        bridge.close();
        await pushVoiceEvent(target, webviewId, uri, { status: 'error', error: String(err) });
      }
    }
  );
}

async function refreshForContext(
  document: vscode.TextDocument,
  editor?: vscode.TextEditor
) {
  const comments = commentService.parseComments(document);
  const matchingEditors = vscode.window.visibleTextEditors.filter(
    e => e.document.uri.toString() === document.uri.toString()
  );
  if (editor && !matchingEditors.some(e => e === editor)) {
    matchingEditors.push(editor);
  }
  for (const e of matchingEditors) {
    commentDecorator.applyDecorations(e, comments);
  }
  // PDFs, EPUBs, and images have no text editor; their comments render in their viewer's own margin.
  if (!isPdfUri(document.uri) && !isEpubUri(document.uri) && !isImageUri(document.uri) && !isOfficeUri(document.uri)) {
    inlineCommentController.syncDocumentComments(document, comments);
  }
  // Sort comments by line number for logical ordering
  const sortedComments = [...comments].sort((a, b) => {
    if (a.anchor.startLine !== b.anchor.startLine) {
      return a.anchor.startLine - b.anchor.startLine;
    }
    return a.anchor.startChar - b.anchor.startChar;
  });
  const currentUser = await commentService.getGitUserName(document);
  sidebarProvider.refresh(commentService.hydrateVoiceClips(sortedComments), currentUser);
}

function refreshDecorations(editor: vscode.TextEditor) {
  const comments = commentService.getComments(editor.document);
  commentDecorator.applyDecorations(editor, comments);
  inlineCommentController.syncDocumentComments(editor.document, comments);
}

export function getSidebarProviderForTesting(): CommentSidebarProvider {
  return sidebarProvider;
}

export function getCommentServiceForTesting(): CommentService {
  return commentService;
}

export function getInlineCommentControllerForTesting(): InlineCommentController {
  return inlineCommentController;
}

// Invariant: Exposes the active CommentDecorator instance for test verification.
// Why: Enables automated testing of gutter icons and text selection decorations.
// Example: getCommentDecoratorForTesting().updateSelectionDecoration(editor);
export function getCommentDecoratorForTesting(): CommentDecorator {
  return commentDecorator;
}

export function getSelectionCodeLensProviderForTesting(): SelectionCodeLensProvider {
  return selectionCodeLensProvider;
}

export async function queryMarkdownEditorInlineStateForTesting(
  clickSelector?: string,
  timeoutMs = 2000,
  inputSelector?: string,
  inputValue?: string
): Promise<{
  zoneCount: number;
  totalZoneCount?: number;
  threadCount: number;
  visibleThreadCount?: number;
  highlightCount?: number;
  gutterChipCount?: number;
  gutterChips?: Array<{
    top: string;
    left: string;
    className: string;
    isCollapsed: boolean;
    text: string;
  }>;
  activeBlockCountsSize?: number;
  activeBlocks?: any[];
  activeGutterTargetsSize?: number;
  activeGutterTargets?: any[];
  viewportRect?: any;
  commentRangesCount?: number;
  commentRangesDetails?: any[];
  commentRangesBlocks?: string[];
  threads: Array<{
    commentId: string;
    isCollapsed: boolean;
    isHidden?: boolean;
    isResolved: boolean;
    isEditing?: boolean;
    isConfigOpen?: boolean;
    text: string;
    replyCount: number;
    hasReplyBox: boolean;
    isBelowBlock: boolean;
  }>;
} | null> {
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      if (pendingInlineStateResolver) {
        pendingInlineStateResolver = undefined;
      }
      resolve(null);
    }, timeoutMs);
    pendingInlineStateResolver = (state: any) => {
      clearTimeout(timer);
      resolve(state);
    };
    const payload = {
      clickSelector,
      inputSelector,
      inputValue
    };
    (async () => {
      try {
        await vscode.commands.executeCommand('office.markdown.queryOmniInlineState', payload);
      } catch {
        clearTimeout(timer);
        pendingInlineStateResolver = undefined;
        resolve(null);
      }
    })();
  });
}

export function deactivate() {
  console.log('OmniComment extension deactivated');
}
