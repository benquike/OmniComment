import * as vscode from 'vscode';

export const SUPPORTED_COMMENT_EXTENSIONS = [
  '.md',
  '.markdown',
  '.mdown',
  '.mkdn',
  '.mkd',
  '.skill',
  '.txt',
  '.text',
  '.log'
];

const SUPPORTED_URI_SCHEMES = new Set([
  'file',
  'untitled',
  'vscode-vfs',
  'vscode-remote',
  'git',
  'vscode-notebook-cell'
]);

const INTERNAL_NON_EDITOR_LANGUAGES = new Set(['scminput']);

const NON_DOCUMENT_URI_SCHEMES = new Set([
  'comment',
  'output',
  'debug',
  'vscode',
  'webview-panel',
  'walkThrough',
  'walkThroughSnippet'
]);

// Invariant: Supports commenting in every standard VS Code editor language (code, config, prose, logs).
// Why: With SQLite database storage as the default, comments never dirty or alter source code files.
// Example: isSupportedCommentLanguage('python') => true, isSupportedCommentLanguage('typescript') => true.
export function isSupportedCommentLanguage(languageId?: string): boolean {
  if (!languageId) {
    return false;
  }
  const normalized = languageId.trim().toLowerCase();
  return normalized.length > 0 && !INTERNAL_NON_EDITOR_LANGUAGES.has(normalized);
}

// Invariant: Supports any workspace, untitled, virtual, git-diff, or notebook-cell URI.
// Why: Enables commenting across all file types (.py, .ts, .cc, .json, .md, .txt, .pdf, .ipynb) and editor modes.
// Example: isSupportedCommentUri(vscode.Uri.file('/w/src/index.ts')) => true.
export function isSupportedCommentUri(uri?: vscode.Uri): boolean {
  if (!uri) {
    return false;
  }
  return SUPPORTED_URI_SCHEMES.has(uri.scheme) && Boolean(uri.path);
}

// Invariant: Returns true if the document is a real editor document and not an embedded comment/output input.
// Why: VS Code comment input boxes use scheme 'comment' with languageId 'markdown' and must not be treated as host documents.
// Example: isSupportedCommentDocument(textDocument) => true for report.md; false for comment://input.
export function isSupportedCommentDocument(document?: vscode.TextDocument): boolean {
  if (!document) {
    return false;
  }
  if (document.uri && NON_DOCUMENT_URI_SCHEMES.has(document.uri.scheme)) {
    return false;
  }
  return isSupportedCommentLanguage(document.languageId) || isSupportedCommentUri(document.uri);
}
