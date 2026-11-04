import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import { AnchorEngine } from './AnchorEngine';
import { findReplyTarget } from './replyThreading';
import {
  Comment,
  CommentAnchor,
  FileCommentVersionStatus,
  FileVersionInfo,
  PdfRect,
  Reply
} from './types';
import {
  computeFileVersion,
  ICommentStore,
  stampCommentsWithVersion
} from '../storage/CommentStore';
import { MarkdownStorageAdapter } from '../storage/MarkdownStorageAdapter';
import {
  openStoreForTarget,
  toCanonicalFileUri,
  toCanonicalFsPath
} from '../storage/WorkspaceDbRegistry';

export interface AgentStoreOptions {
  dbPath?: string;
  registryPath?: string;
  userDirs?: readonly string[];
  store?: ICommentStore;
}

export interface AgentFileSummary {
  uri: string;
  fsPath: string;
  totalCount: number;
  openCount: number;
  resolvedCount: number;
  isFileModifiedSinceLastSave: boolean;
  storedVersion?: FileVersionInfo;
  currentVersion?: FileVersionInfo;
  updatedAt?: string;
}

export interface AgentPostCommentArgs extends AgentStoreOptions {
  file: string;
  content: string;
  anchorText?: string;
  line?: number;
  page?: number;
  rects?: PdfRect[];
  author?: string;
}

export interface AgentReplyCommentArgs extends AgentStoreOptions {
  file: string;
  commentId: string;
  content: string;
  author?: string;
  inReplyTo?: string;
}

export interface AgentResolveCommentArgs extends AgentStoreOptions {
  file: string;
  commentId: string;
  resolved?: boolean;
}

export interface AgentDeleteCommentArgs extends AgentStoreOptions {
  file: string;
  commentId: string;
  replyId?: string;
}

const DEFAULT_PDF_RECT: PdfRect = { x: 0.1, y: 0.1, w: 0.8, h: 0.03 };

function formatAnchorLocation(anchor: CommentAnchor): string {
  if (anchor.pdf) {
    return `(PDF page ${anchor.pdf.page})`;
  }
  return `(lines ${anchor.startLine + 1}-${anchor.endLine + 1})`;
}

/**
 * Formats a list of comments into a compact, human- and LLM-friendly prompt context block
 */
export function exportContextForLLM(comments: Comment[]): string {
  if (!comments || comments.length === 0) {
    return 'No comments or review threads present in document.';
  }

  return comments
    .map(c => {
      const status = c.resolved ? '[RESOLVED]' : '[OPEN]';
      const replies = (c.replies || [])
        .map(r => {
          const targetSuffix = r.inReplyTo ? ` [replying to ${r.inReplyTo}]` : '';
          return `    - Reply by @${r.author} [ID: ${r.id}]${targetSuffix}: "${r.content}"`;
        })
        .join('\n');
      return [
        `### Comment Thread [ID: ${c.id}] ${status}`,
        `Anchored to: "${c.anchor.text}" ${formatAnchorLocation(c.anchor)}`,
        `Author: @${c.author}`,
        `Message: "${c.content}"`,
        replies ? `Replies:\n${replies}` : null
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n---\n\n');
}

function isPdfTarget(filePathOrUri: string, page?: number, rects?: PdfRect[]): boolean {
  if (/\.pdf$/i.test(filePathOrUri)) {
    return true;
  }
  return typeof page === 'number' || Boolean(rects && rects.length > 0);
}

function hasVersionDrift(stored?: FileVersionInfo, current?: FileVersionInfo): boolean {
  if (!stored?.fileHash || !current?.fileHash) {
    return false;
  }
  return stored.fileHash !== current.fileHash;
}

function readTextFileSafe(fsPath: string): string | undefined {
  try {
    return fs.readFileSync(fsPath, 'utf8');
  } catch {
    return undefined;
  }
}

// Invariant: Re-anchors text comments in-memory when the file on disk has drifted since last save.
// Why: External CLI/MCP readers should see up-to-date line numbers even after local edits or git pulls.
// Example: 2 lines inserted at top of notes.md -> startLine shifts +2 in returned Comment[].
function reconcileTextCommentsOnDisk(fsPath: string, comments: Comment[]): Comment[] {
  const fullText = readTextFileSafe(fsPath);
  if (typeof fullText !== 'string') {
    return comments;
  }
  const blockLoc = MarkdownStorageAdapter.findCommentBlock(fullText);
  const blockIdx = blockLoc ? blockLoc.index : -1;
  return comments.map(comment => {
    if (comment.anchor.pdf) {
      return comment;
    }
    const match = AnchorEngine.locateAnchor(fullText, comment.anchor.text, blockIdx);
    if (!match) {
      return { ...comment, orphaned: true };
    }
    return {
      ...comment,
      orphaned: false,
      anchor: {
        text: match.matchedText,
        startLine: match.startLine,
        startChar: match.startChar,
        endLine: match.endLine,
        endChar: match.endChar
      }
    };
  });
}

function withStore<T>(
  targetPathOrUri: string | undefined,
  options: AgentStoreOptions | undefined,
  fn: (store: ICommentStore) => T
): T {
  if (options?.store) {
    return fn(options.store);
  }
  const store = openStoreForTarget(targetPathOrUri, options);
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

function loadCommentsFromStoreOrFile(
  store: ICommentStore,
  uri: string,
  fsPath: string
): { comments: Comment[]; storedVersion?: FileVersionInfo; updatedAt?: string } {
  const record = store.loadRecord(uri);
  if (record) {
    const currentVersion = computeFileVersion(uri);
    const comments =
      !isPdfTarget(fsPath) && hasVersionDrift(record.fileVersion, currentVersion)
        ? reconcileTextCommentsOnDisk(fsPath, record.comments)
        : record.comments;
    return {
      comments,
      storedVersion: record.fileVersion,
      updatedAt: record.updatedAt
    };
  }
  if (!isPdfTarget(fsPath)) {
    const text = readTextFileSafe(fsPath);
    if (typeof text === 'string') {
      const adapter = new MarkdownStorageAdapter();
      const inFileComments = adapter.parseCommentsFromText(text);
      if (inFileComments.length > 0) {
        return { comments: inFileComments };
      }
    }
  }
  return { comments: [] };
}

function resolveAnchorForTextFile(
  fsPath: string,
  anchorText?: string,
  lineOneBased?: number
): CommentAnchor | null {
  const fullText = readTextFileSafe(fsPath);
  if (typeof fullText !== 'string') {
    return null;
  }
  if (anchorText && anchorText.trim()) {
    const blockLoc = MarkdownStorageAdapter.findCommentBlock(fullText);
    const match = AnchorEngine.locateAnchor(
      fullText,
      anchorText.trim(),
      blockLoc ? blockLoc.index : -1
    );
    if (!match) {
      return null;
    }
    return {
      text: match.matchedText,
      startLine: match.startLine,
      startChar: match.startChar,
      endLine: match.endLine,
      endChar: match.endChar
    };
  }
  if (typeof lineOneBased === 'number' && lineOneBased >= 1) {
    const lines = fullText.split('\n');
    const lineIdx = Math.min(lineOneBased - 1, Math.max(0, lines.length - 1));
    const lineContent = lines[lineIdx] ?? '';
    const trimmed = lineContent.trim() || lineContent;
    const startChar = trimmed ? Math.max(0, lineContent.indexOf(trimmed)) : 0;
    return {
      text: trimmed || `Line ${lineIdx + 1}`,
      startLine: lineIdx,
      startChar,
      endLine: lineIdx,
      endChar: startChar + trimmed.length
    };
  }
  return null;
}

function buildPdfCommentAnchor(
  anchorText: string | undefined,
  page?: number,
  rects?: PdfRect[]
): CommentAnchor {
  const pageNum = typeof page === 'number' && page >= 1 ? Math.floor(page) : 1;
  const effectiveRects = rects && rects.length > 0 ? rects : [DEFAULT_PDF_RECT];
  const hasAnchorText = Boolean(anchorText && anchorText.trim());
  const label = hasAnchorText ? anchorText!.trim() : `[Region on page ${pageNum}]`;
  return {
    text: label,
    startLine: pageNum - 1,
    startChar: 0,
    endLine: pageNum - 1,
    endChar: label.length,
    pdf: {
      page: pageNum,
      kind: hasAnchorText ? 'text' : 'region',
      rects: effectiveRects
    }
  };
}

function defaultAgentAuthor(explicitAuthor?: string): string {
  if (explicitAuthor && explicitAuthor.trim()) {
    return explicitAuthor.trim();
  }
  return process.env.OMNICOMMENT_AUTHOR || os.userInfo().username || 'agent';
}

// Invariant: Lists every file stored in the workspace SQLite database with comment counts and drift status.
// Why: Agents often start a review session by asking "which files in this workspace have open comments?".
// Example: agentListCommentedFiles({ dbPath }) => [{ uri: 'file:///w/a.md', openCount: 2, ... }].
export function agentListCommentedFiles(
  targetWorkspaceOrFile?: string,
  options?: AgentStoreOptions
): AgentFileSummary[] {
  return withStore(targetWorkspaceOrFile, options, store => {
    return store.listRecords().map(record => {
      const fsPath = toCanonicalFsPath(record.fileKey);
      const currentVersion = computeFileVersion(record.fileKey);
      const openCount = record.comments.filter(c => !c.resolved).length;
      const resolvedCount = record.comments.length - openCount;
      return {
        uri: record.fileKey,
        fsPath,
        totalCount: record.comments.length,
        openCount,
        resolvedCount,
        isFileModifiedSinceLastSave: hasVersionDrift(record.fileVersion, currentVersion),
        ...(record.fileVersion ? { storedVersion: record.fileVersion } : {}),
        ...(currentVersion ? { currentVersion } : {}),
        ...(record.updatedAt ? { updatedAt: record.updatedAt } : {})
      };
    });
  });
}

// Invariant: Returns the stored and current file version fingerprints alongside the file's comments.
// Why: Agents need to verify whether the file on disk has changed since comments were written.
// Example: agentGetFileVersion('/w/paper.pdf') => { uri, storedVersion, currentVersion, isFileModifiedSinceLastSave, comments }.
export function agentGetFileVersion(
  filePathOrUri: string,
  options?: { includeResolved?: boolean } & AgentStoreOptions
): FileCommentVersionStatus {
  const uri = toCanonicalFileUri(filePathOrUri);
  const fsPath = toCanonicalFsPath(filePathOrUri);
  const includeResolved = options?.includeResolved !== false;
  return withStore(fsPath, options, store => {
    const loaded = loadCommentsFromStoreOrFile(store, uri, fsPath);
    const currentVersion = computeFileVersion(uri);
    const comments = includeResolved
      ? loaded.comments
      : loaded.comments.filter(c => !c.resolved);
    return {
      uri,
      ...(loaded.storedVersion ? { storedVersion: loaded.storedVersion } : {}),
      ...(currentVersion ? { currentVersion } : {}),
      isFileModifiedSinceLastSave: hasVersionDrift(loaded.storedVersion, currentVersion),
      ...(loaded.updatedAt ? { updatedAt: loaded.updatedAt } : {}),
      comments
    };
  });
}

// Invariant: Reads comments for a text, Markdown, or PDF file directly from the workspace store.
// Why: External CLI and MCP agents run outside VS Code and need direct read access to comments.
// Example: agentGetComments('/w/notes.md', { includeResolved: false }) => [openComment1, ...].
export function agentGetComments(
  filePathOrUri: string,
  options?: { includeResolved?: boolean } & AgentStoreOptions
): Comment[] {
  return agentGetFileVersion(filePathOrUri, options).comments;
}

// Invariant: Posts a new comment anchored to text/line (for text/Markdown) or page/rects (for PDF).
// Why: Enables AI agents to leave inline code/document/PDF review comments stored in SQLite.
// Example: agentPostComment({ file: '/w/doc.md', anchorText: 'TODO', content: 'Fix this' }).
export function agentPostComment(args: AgentPostCommentArgs): Comment | null {
  if (!args.file || !args.content || !args.content.trim()) {
    return null;
  }
  const uri = toCanonicalFileUri(args.file);
  const fsPath = toCanonicalFsPath(args.file);
  const anchor = isPdfTarget(fsPath, args.page, args.rects)
    ? buildPdfCommentAnchor(args.anchorText, args.page, args.rects)
    : resolveAnchorForTextFile(fsPath, args.anchorText, args.line);
  if (!anchor) {
    return null;
  }
  return withStore(fsPath, args, store => {
    const existing = loadCommentsFromStoreOrFile(store, uri, fsPath).comments;
    const version = computeFileVersion(uri);
    const comment: Comment = {
      id: crypto.randomUUID(),
      anchor,
      content: args.content.trim(),
      author: defaultAgentAuthor(args.author),
      createdAt: new Date().toISOString(),
      ...(version?.fileHash ? { createdFileHash: version.fileHash, fileVersion: version } : {})
    };
    const updated = stampCommentsWithVersion([...existing, comment], version);
    store.save(uri, updated, version);
    return updated[updated.length - 1];
  });
}

// Invariant: Appends a reply to an existing comment thread, preserving mid-thread inReplyTo links.
// Why: Agents must be able to respond to user questions or specific replies inside a thread.
// Example: agentReplyComment({ file: '/w/doc.md', commentId: 'c1', inReplyTo: 'r1', content: 'Done' }).
export function agentReplyComment(args: AgentReplyCommentArgs): Reply | null {
  if (!args.file || !args.commentId || !args.content || !args.content.trim()) {
    return null;
  }
  const uri = toCanonicalFileUri(args.file);
  const fsPath = toCanonicalFsPath(args.file);
  return withStore(fsPath, args, store => {
    const comments = loadCommentsFromStoreOrFile(store, uri, fsPath).comments;
    const comment = comments.find(c => c.id === args.commentId);
    if (!comment) {
      return null;
    }
    const reply: Reply = {
      id: crypto.randomUUID(),
      content: args.content.trim(),
      author: defaultAgentAuthor(args.author),
      createdAt: new Date().toISOString()
    };
    if (findReplyTarget(comment, args.inReplyTo)) {
      reply.inReplyTo = args.inReplyTo;
    }
    if (!comment.replies) {
      comment.replies = [];
    }
    comment.replies.push(reply);
    comment.updatedAt = reply.createdAt;
    store.save(uri, comments, computeFileVersion(uri));
    return reply;
  });
}

// Invariant: Sets or toggles the resolved state of a comment thread in the workspace store.
// Why: After addressing review feedback, agents mark threads as resolved (or reopen them).
// Example: agentResolveComment({ file: '/w/doc.md', commentId: 'c1', resolved: true }).
export function agentResolveComment(args: AgentResolveCommentArgs): Comment | null {
  if (!args.file || !args.commentId) {
    return null;
  }
  const uri = toCanonicalFileUri(args.file);
  const fsPath = toCanonicalFsPath(args.file);
  return withStore(fsPath, args, store => {
    const comments = loadCommentsFromStoreOrFile(store, uri, fsPath).comments;
    const comment = comments.find(c => c.id === args.commentId);
    if (!comment) {
      return null;
    }
    comment.resolved =
      typeof args.resolved === 'boolean' ? args.resolved : !comment.resolved;
    comment.updatedAt = new Date().toISOString();
    store.save(uri, comments, computeFileVersion(uri));
    return comment;
  });
}

// Invariant: Deletes either an entire comment thread or a single reply (when replyId is given).
// Why: Agents and automated workflows need to clean up obsolete threads or individual responses.
// Example: agentDeleteComment({ file: '/w/doc.md', commentId: 'c1', replyId: 'r2' }).
export function agentDeleteComment(
  args: AgentDeleteCommentArgs
): { success: boolean; deletedType?: 'thread' | 'reply' } {
  if (!args.file || !args.commentId) {
    return { success: false };
  }
  const uri = toCanonicalFileUri(args.file);
  const fsPath = toCanonicalFsPath(args.file);
  return withStore(fsPath, args, store => {
    const comments = loadCommentsFromStoreOrFile(store, uri, fsPath).comments;
    const index = comments.findIndex(c => c.id === args.commentId);
    if (index === -1) {
      return { success: false };
    }
    if (args.replyId) {
      const targetThread = comments[index];
      const replyIdx = targetThread.replies?.findIndex(r => r.id === args.replyId) ?? -1;
      if (replyIdx === -1 || !targetThread.replies) {
        return { success: false };
      }
      targetThread.replies.splice(replyIdx, 1);
      targetThread.updatedAt = new Date().toISOString();
      store.save(uri, comments, computeFileVersion(uri));
      return { success: true, deletedType: 'reply' };
    }
    comments.splice(index, 1);
    store.save(uri, comments, computeFileVersion(uri));
    return { success: true, deletedType: 'thread' };
  });
}
