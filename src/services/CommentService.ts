import * as vscode from 'vscode';
import * as crypto from 'crypto';
import {
  Comment,
  CommentAnchor,
  FileCommentVersionStatus,
  FileVersionInfo,
  PdfRect,
  Reply
} from '../core/types';
import { findReplyTarget } from '../core/replyThreading';
import {
  computeFileVersion,
  ICommentStore,
  stampCommentsWithVersion
} from '../storage/CommentStore';
import {
  hydrateVoiceClipsInComments,
  persistVoiceClipsInComments,
  VoiceStorageMode
} from '../storage/VoiceStorage';
import { AnchorEngine } from '../core/AnchorEngine';
import { MarkdownStorageAdapter, OMNI_COMMENT_MARKER } from '../storage/MarkdownStorageAdapter';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * OmniComment Core Comment Service
 * Manages comment parsing, anchoring, thread lifecycles, and document storage.
 */
export type CommentStorageMode = 'database' | 'inFile';

// Invariant: Binary documents (PDF, EPUB, images) and read-only Git diff buffers keep comments in the extension store.
// Why: Binary files and virtual git:/... diff panes cannot carry an in-file <!-- omnicomment --> block.
// Example: isStoreOnlyUri(Uri.file('/w/shot.png')) => true; isStoreOnlyUri(Uri.parse('git:/w/a.ts')) => true.
export function isStoreOnlyUri(uri: vscode.Uri): boolean {
  return (
    /\.(?:pdf|epub|png|jpe?g|gif|webp|bmp|svg|ico|avif|tiff?|docx?|dotx|xlsx?|xlsm|ods|pptx?|pptm|mp3|wav|ogg|m4a|mp4|webm)$/i.test(
      uri.path
    ) || uri.scheme === 'git'
  );
}

// Invariant: Normalizes git:/... diff URIs to their canonical file:// URI key in the store.
// Why: Comments viewed or added inside a Git Diff editor must share the same SQLite row as the working file.
// Example: toCanonicalStoreKey(Uri.parse('git:/w/a.ts?ref=HEAD')) => 'file:///w/a.ts'.
export function toCanonicalStoreKey(uri: vscode.Uri): string {
  if (uri.scheme === 'git' && uri.fsPath) {
    return vscode.Uri.file(uri.fsPath).toString();
  }
  return uri.toString();
}

// Invariant: Drift occurs only when both stored and current SHA-256 hashes exist and differ.
// Why: Missing hashes (e.g. untitled buffers) should not trigger false staleness alerts.
// Example: hasFileDriftedFromStoredVersion({ fileHash: 'a', fileSize: 1 }, { fileHash: 'b', fileSize: 2 }) => true.
function hasFileDriftedFromStoredVersion(
  stored?: FileVersionInfo,
  current?: FileVersionInfo
): boolean {
  if (!stored?.fileHash || !current?.fileHash) {
    return false;
  }
  return stored.fileHash !== current.fileHash;
}

function isTextDocumentTarget(
  target: vscode.TextDocument | vscode.Uri
): target is vscode.TextDocument {
  return typeof (target as vscode.TextDocument).getText === 'function';
}

export interface VoiceStorageConfig {
  enabled: boolean;
  mode: VoiceStorageMode;
  voiceDir?: string;
  uploadUrl?: string;
  uploadHeaders?: Record<string, string>;
}

const DEFAULT_VOICE_STORAGE_CONFIG: VoiceStorageConfig = {
  enabled: true,
  mode: 'filesystem'
};

export class CommentService {
  private commentCache: Map<string, Comment[]> = new Map();
  private storageAdapter = new MarkdownStorageAdapter();
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  /** Fires after comments of a document are saved (any storage mode). */
  public readonly onDidChangeComments = this.changeEmitter.event;

  // Invariant: Without a store the service keeps the legacy in-file behaviour.
  // Why: Unit tests and the inFile setting rely on comments living in the document itself.
  // Example: new CommentService() -> inFile; new CommentService(store, () => 'database') -> SQLite.
  constructor(
    private readonly store?: ICommentStore,
    private readonly getStorageMode: () => CommentStorageMode = () => 'inFile',
    private readonly getVoiceConfig: () => VoiceStorageConfig = () => DEFAULT_VOICE_STORAGE_CONFIG
  ) {}

  // Invariant: Persists inline base64 voice recordings to the configured backend before saving.
  // Why: Keeps DB rows and in-file comment blocks small while supporting filesystem, DB BLOB, and external URL backends.
  // Example: persistVoiceClips(comments) -> rewrites data:audio/... to .omnicomment/voice/..., voice-db://..., or https://...
  public async persistVoiceClips(comments: Comment[]): Promise<Comment[]> {
    const cfg = this.getVoiceConfig();
    if (!cfg.enabled) {
      return comments;
    }
    try {
      return await persistVoiceClipsInComments(comments, {
        mode: cfg.mode,
        voiceDir: cfg.voiceDir,
        store: this.store,
        uploadUrl: cfg.uploadUrl,
        uploadHeaders: cfg.uploadHeaders
      });
    } catch (err) {
      vscode.window.showWarningMessage(
        `OmniComment: voice storage fallback (${String(err)})`
      );
      return comments;
    }
  }

  // Invariant: Hydrates local/DB voice references into data URIs for webview playback.
  // Why: Webview CSP blocks direct file:// audio; external https:// URLs pass through unchanged.
  // Example: hydrateVoiceClips(comments) -> 'voice-db://c1' becomes 'data:audio/webm;base64,...'.
  public hydrateVoiceClips(comments: Comment[]): Comment[] {
    const cfg = this.getVoiceConfig();
    return hydrateVoiceClipsInComments(comments, {
      voiceDir: cfg.voiceDir,
      store: this.store
    });
  }

  // Invariant: Database mode needs both a store and the setting; otherwise comments live in-file.
  // Why: Lets users opt back into in-file storage (omnicomment.storage = "inFile").
  // Example: store present + storage "database" => true.
  public isDatabaseMode(): boolean {
    return Boolean(this.store) && this.getStorageMode() === 'database';
  }

  // Invariant: Comments for non-text documents (PDF) always come from the extension store.
  // Why: Binary files cannot carry an in-file comment block, whatever omnicomment.storage says.
  // Example: getCommentsForUri(Uri.file('/w/paper.pdf')) => comments saved from the PDF viewer.
  public getCommentsForUri(uri: vscode.Uri): Comment[] {
    const key = toCanonicalStoreKey(uri);
    if (!this.store) {
      return [];
    }
    if (!this.commentCache.has(key)) {
      this.commentCache.set(key, this.store.load(key));
    }
    return this.commentCache.get(key) || [];
  }

  public async saveCommentsForUri(uri: vscode.Uri, comments: Comment[]): Promise<boolean> {
    if (!this.store) {
      return false;
    }
    const persisted = await this.persistVoiceClips(comments);
    const key = toCanonicalStoreKey(uri);
    const version = computeFileVersion(key);
    const stamped = stampCommentsWithVersion(persisted, version);
    try {
      this.store.save(key, stamped, version);
    } catch (err) {
      vscode.window.showErrorMessage(`OmniComment: failed to save comments (${String(err)})`);
      return false;
    }
    this.commentCache.set(key, [...stamped]);
    this.changeEmitter.fire(uri);
    return true;
  }

  // Invariant: Reports both the stored file version and live file version for staleness detection.
  // Why: Allows callers and agents to check whether a file changed since comments were saved.
  // Example: getFileVersionStatus(doc) => { storedVersion, currentVersion, isFileModifiedSinceLastSave }.
  public getFileVersionStatus(
    target: vscode.TextDocument | vscode.Uri,
    includeResolved = true
  ): FileCommentVersionStatus {
    const uriObj = isTextDocumentTarget(target) ? target.uri : target;
    const uriStr = toCanonicalStoreKey(uriObj);
    const storedRecord = this.store?.loadRecord(uriStr);
    const currentVersion = isTextDocumentTarget(target)
      ? computeFileVersion(uriStr, target.getText())
      : computeFileVersion(uriStr);
    const allComments = isTextDocumentTarget(target)
      ? this.getComments(target)
      : this.getCommentsForUri(uriObj);
    const comments = includeResolved ? allComments : allComments.filter(c => !c.resolved);
    return {
      uri: uriStr,
      ...(storedRecord?.fileVersion ? { storedVersion: storedRecord.fileVersion } : {}),
      ...(currentVersion ? { currentVersion } : {}),
      isFileModifiedSinceLastSave: hasFileDriftedFromStoredVersion(
        storedRecord?.fileVersion,
        currentVersion
      ),
      ...(storedRecord?.updatedAt ? { updatedAt: storedRecord.updatedAt } : {}),
      comments
    };
  }

  public getAuthorForUri(uri: vscode.Uri): Promise<string> {
    return this.getGitUserName({ uri });
  }

  public getStoreDescription(): string {
    return this.store ? `${this.store.kind}: ${this.store.location}` : 'none';
  }

  // Invariant: Invalidates the in-memory cache for `uri` and notifies listeners after an external DB write.
  // Why: CLI and MCP agents mutate omnicomment.db from outside VS Code; this keeps open views in sync.
  // Example: reloadFromExternalStore(Uri.parse('file:///w/doc.md')) refreshes decorations and sidebar.
  public reloadFromExternalStore(uri: vscode.Uri): void {
    this.commentCache.delete(uri.toString());
    this.changeEmitter.fire(uri);
  }

  // Invariant: Creates a PDF comment anchored to a page and normalized rectangles in the extension store.
  // Why: PDFs are binary files without TextDocument content, so agent postComment needs a PDF path.
  // Example: addPdfComment(Uri.file('/w/paper.pdf'), 'Check eq. 2', { page: 2 }) -> Comment.
  public async addPdfComment(
    uri: vscode.Uri,
    content: string,
    options?: {
      anchorText?: string;
      page?: number;
      rects?: PdfRect[];
      author?: string;
    }
  ): Promise<Comment | null> {
    if (!content.trim()) {
      return null;
    }
    const pageNum = typeof options?.page === 'number' && options.page >= 1 ? Math.floor(options.page) : 1;
    const rects =
      options?.rects && options.rects.length > 0
        ? options.rects
        : [{ x: 0.1, y: 0.1, w: 0.8, h: 0.03 }];
    const hasAnchorText = Boolean(options?.anchorText?.trim());
    const label = hasAnchorText ? options!.anchorText!.trim() : `[Region on page ${pageNum}]`;
    const author = options?.author?.trim() || (await this.getAuthorForUri(uri));
    const comment: Comment = {
      id: crypto.randomUUID(),
      anchor: {
        text: label,
        startLine: pageNum - 1,
        startChar: 0,
        endLine: pageNum - 1,
        endChar: label.length,
        pdf: { page: pageNum, kind: hasAnchorText ? 'text' : 'region', rects }
      },
      content: content.trim(),
      author,
      createdAt: new Date().toISOString()
    };
    const existing = [...this.getCommentsForUri(uri), comment];
    const saved = await this.saveCommentsForUri(uri, existing);
    return saved ? existing[existing.length - 1] : null;
  }

  /**
   * Get the Git username from git config, with fallback to 'user'
   */
  // Invariant: Return explicitly configured defaultAuthor, falling back to git user.name or 'user'.
  // Why: Allows users to configure their author identity directly in comment box settings.
  // Example: omnicomment.commentBox.defaultAuthor = 'Alice' -> returns 'Alice'.
  public async getGitUserName(document: { uri: vscode.Uri }): Promise<string> {
    const omniConfig = vscode.workspace.getConfiguration('omnicomment');
    const configuredAuthor = omniConfig.get<string>('commentBox.defaultAuthor')?.trim();
    if (configuredAuthor) {
      return configuredAuthor;
    }
    try {
      const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri);
      const cwd = workspaceFolder?.uri.fsPath ?? require('path').dirname(document.uri.fsPath);
      const { stdout } = await execAsync('git config user.name', { cwd });
      const name = stdout.trim();
      return name || 'user';
    } catch {
      return 'user';
    }
  }

  // Invariant: When a text/md file on disk drifted since comments were saved, carry comments forward by text.
  // Why: External edits (git pull, formatter) shift line numbers while preserving each comment's createdFileHash.
  // Example: 3 lines prepended to notes.txt -> anchor.startLine shifts +3, createdFileHash stays original.
  private reconcileDriftedComments(document: vscode.TextDocument, comments: Comment[]): void {
    for (const comment of comments) {
      if (comment.anchor.pdf) {
        continue;
      }
      const newAnchor = this.findAnchorInDocument(document, comment.anchor);
      if (newAnchor) {
        comment.anchor = newAnchor;
        comment.orphaned = false;
      } else {
        comment.orphaned = true;
      }
    }
  }

  /**
   * Parse comments from a markdown document
   */
  parseComments(document: vscode.TextDocument): Comment[] {
    if (isStoreOnlyUri(document.uri)) {
      this.commentCache.delete(toCanonicalStoreKey(document.uri));
      return this.getCommentsForUri(document.uri);
    }
    const uri = toCanonicalStoreKey(document.uri);
    let comments: Comment[];
    if (this.isDatabaseMode()) {
      const record = this.store!.loadRecord(uri);
      comments = record?.comments ?? [];
      const currentVersion = computeFileVersion(uri, document.getText());
      if (hasFileDriftedFromStoredVersion(record?.fileVersion, currentVersion)) {
        this.reconcileDriftedComments(document, comments);
      }
    } else {
      comments = this.storageAdapter.parseCommentsFromText(document.getText());
    }
    this.commentCache.set(uri, comments);
    return comments;
  }

  /**
   * Get cached comments for a document
   */
  getComments(document: vscode.TextDocument): Comment[] {
    if (isStoreOnlyUri(document.uri)) {
      return this.getCommentsForUri(document.uri);
    }
    const uri = toCanonicalStoreKey(document.uri);
    if (!this.commentCache.has(uri)) {
      return this.parseComments(document);
    }
    return this.commentCache.get(uri) || [];
  }

  /**
   * Save comments for a document: to the extension store (database mode) or into the file.
   */
  async saveComments(document: vscode.TextDocument, comments: Comment[]): Promise<boolean> {
    if (isStoreOnlyUri(document.uri)) {
      return this.saveCommentsForUri(document.uri, comments);
    }
    const persisted = await this.persistVoiceClips(comments);
    if (!this.isDatabaseMode()) {
      return this.saveCommentsInFile(document, persisted);
    }
    // Invariant: Database mode never edits the document, so it never becomes dirty.
    // Why: Comments in the file made every comment action modify (and save) the user's file.
    // Example: add a reply in notes.txt -> row updated in omnicomment.db, notes.txt untouched.
    const key = toCanonicalStoreKey(document.uri);
    const version = computeFileVersion(key, document.getText());
    const stamped = stampCommentsWithVersion(persisted, version);
    try {
      this.store!.save(key, stamped, version);
    } catch (err) {
      vscode.window.showErrorMessage(`OmniComment: failed to save comments (${String(err)})`);
      return false;
    }
    this.commentCache.set(key, [...stamped]);
    this.changeEmitter.fire(document.uri);
    return true;
  }

  // Invariant: Writes the comments as a <!-- omnicomment --> block inside the document.
  // Why: Legacy/inFile storage and the "Export Comments to File" command for sharing.
  // Example: exportCommentsToFile(doc) appends the block and leaves the store unchanged.
  async exportCommentsToFile(document: vscode.TextDocument): Promise<boolean> {
    return this.saveCommentsInFile(document, this.getComments(document), false);
  }

  private async saveCommentsInFile(
    document: vscode.TextDocument,
    comments: Comment[],
    updateCache = true
  ): Promise<boolean> {
    const uri = document.uri.toString();
    const text = document.getText();
    const version = computeFileVersion(uri, text);
    stampCommentsWithVersion(comments, version);

    const sanitizedComments = comments.map(c => ({
      ...c,
      anchor: {
        ...c.anchor,
        text: MarkdownStorageAdapter.sanitizeForStorage(c.anchor.text)
      },
      content: MarkdownStorageAdapter.sanitizeForStorage(c.content),
      replies: c.replies?.map(r => ({
        ...r,
        content: MarkdownStorageAdapter.sanitizeForStorage(r.content)
      }))
    }));

    const data = {
      version: 2,
      comments: sanitizedComments
    };

    const loc = MarkdownStorageAdapter.findCommentBlock(text);
    const activeMarker = loc ? loc.marker : OMNI_COMMENT_MARKER;
    const jsonBlock = `${activeMarker}\n${JSON.stringify(data, null, 2)}\n-->`;

    const edit = new vscode.WorkspaceEdit();

    if (!loc) {
      // Append at end
      const lastLine = document.lineCount - 1;
      const lastChar = document.lineAt(lastLine).text.length;
      const insertPosition = new vscode.Position(lastLine, lastChar);
      edit.insert(document.uri, insertPosition, '\n\n' + jsonBlock);
    } else {
      // Replace existing block only
      const endIndex = text.indexOf('-->', loc.index);
      if (endIndex !== -1) {
        const startPos = document.positionAt(loc.index);
        const endPos = document.positionAt(endIndex + '-->'.length);
        edit.replace(document.uri, new vscode.Range(startPos, endPos), jsonBlock);
      }
    }

    const success = await vscode.workspace.applyEdit(edit);
    if (success && updateCache) {
      this.commentCache.set(uri, [...comments]);
      this.changeEmitter.fire(document.uri);
    }
    return success;
  }

  // Invariant: Moves stored comments when a file is renamed or moved inside VS Code.
  // Why: Database rows are keyed by URI; without this a rename would orphan the comments.
  // Example: rename notes.txt -> todo.txt keeps its threads.
  renameDocumentComments(oldUri: vscode.Uri, newUri: vscode.Uri): void {
    if (!this.isDatabaseMode()) {
      return;
    }
    this.store!.rename(oldUri.toString(), newUri.toString());
    this.commentCache.delete(oldUri.toString());
    this.commentCache.delete(newUri.toString());
  }

  /**
   * Add a new comment anchored to an active selection
   */
  async addComment(
    document: vscode.TextDocument,
    selection: vscode.Selection,
    content: string
  ): Promise<Comment | null> {
    const selectedText = document.getText(selection);
    if (!selectedText.trim()) {
      return null;
    }

    const anchor: CommentAnchor = {
      text: selectedText,
      startLine: selection.start.line,
      startChar: selection.start.character,
      endLine: selection.end.line,
      endChar: selection.end.character
    };

    const author = await this.getGitUserName(document);

    const comment: Comment = {
      id: crypto.randomUUID(),
      anchor,
      content,
      author,
      createdAt: new Date().toISOString()
    };

    const comments = this.getComments(document);
    comments.push(comment);

    const success = await this.saveComments(document, comments);
    return success ? comment : null;
  }

  /**
   * Add a new comment using anchor text
   */
  async addCommentByAnchorText(
    document: vscode.TextDocument,
    anchorText: string,
    content: string
  ): Promise<Comment | null> {
    const trimmedAnchor = anchorText.trim();
    if (!trimmedAnchor) {
      return null;
    }

    const anchor = this.findAnchorTextInDocument(document, trimmedAnchor);
    if (!anchor) {
      return null;
    }

    const author = await this.getGitUserName(document);

    const comment: Comment = {
      id: crypto.randomUUID(),
      anchor,
      content,
      author,
      createdAt: new Date().toISOString()
    };

    const comments = this.getComments(document);
    comments.push(comment);

    const success = await this.saveComments(document, comments);
    return success ? comment : null;
  }

  /**
   * Re-anchor a comment using anchor text
   */
  async reAnchorCommentByText(
    document: vscode.TextDocument,
    commentId: string,
    anchorText: string
  ): Promise<Comment | null> {
    const trimmedAnchor = anchorText.trim();
    if (!trimmedAnchor) {
      return null;
    }

    const comments = this.getComments(document);
    const comment = comments.find(c => c.id === commentId);
    if (!comment) {
      return null;
    }

    const newAnchor = this.findAnchorTextInDocument(document, trimmedAnchor);
    if (!newAnchor) {
      return null;
    }

    comment.anchor = newAnchor;
    comment.orphaned = false;
    comment.updatedAt = new Date().toISOString();

    const success = await this.saveComments(document, comments);
    return success ? comment : null;
  }

  /**
   * Locate arbitrary anchor text in the document
   */
  public findAnchorTextInDocument(
    document: vscode.TextDocument,
    searchText: string
  ): CommentAnchor | null {
    const fullText = document.getText();
    const commentBlockLoc = MarkdownStorageAdapter.findCommentBlock(fullText);
    const match = AnchorEngine.locateAnchor(
      fullText,
      searchText,
      commentBlockLoc ? commentBlockLoc.index : -1
    );

    if (match) {
      return {
        text: match.matchedText,
        startLine: match.startLine,
        startChar: match.startChar,
        endLine: match.endLine,
        endChar: match.endChar
      };
    }

    return null;
  }

  /**
   * Delete a comment by ID
   */
  async deleteComment(document: vscode.TextDocument, commentId: string): Promise<boolean> {
    const comments = this.getComments(document);
    const index = comments.findIndex(c => c.id === commentId);

    if (index === -1) {
      return false;
    }

    comments.splice(index, 1);
    return this.saveComments(document, comments);
  }

  /**
   * Update a comment's content
   */
  async updateComment(
    document: vscode.TextDocument,
    commentId: string,
    newContent: string
  ): Promise<Comment | null> {
    const comments = this.getComments(document);
    const comment = comments.find(c => c.id === commentId);

    if (!comment) {
      return null;
    }

    comment.content = newContent;
    comment.updatedAt = new Date().toISOString();

    const success = await this.saveComments(document, comments);
    return success ? comment : null;
  }

  /**
   * Find a comment by ID
   */
  findComment(document: vscode.TextDocument, commentId: string): Comment | undefined {
    const comments = this.getComments(document);
    return comments.find(c => c.id === commentId);
  }

  /**
   * Add a reply to a comment
   */
  async addReply(
    document: vscode.TextDocument,
    commentId: string,
    content: string,
    inReplyTo?: string
  ): Promise<Reply | null> {
    const comments = this.getComments(document);
    const comment = comments.find(c => c.id === commentId);

    if (!comment) {
      return null;
    }

    const author = await this.getGitUserName(document);

    const reply: Reply = {
      id: crypto.randomUUID(),
      content,
      author,
      createdAt: new Date().toISOString()
    };
    // Invariant: Only keep inReplyTo when it names an item of this same thread.
    // Why: A dangling target would render a broken "replying to" quote.
    // Example: inReplyTo of a reply in another thread -> stored as a plain thread reply.
    if (findReplyTarget(comment, inReplyTo)) {
      reply.inReplyTo = inReplyTo;
    }

    if (!comment.replies) {
      comment.replies = [];
    }
    comment.replies.push(reply);

    const success = await this.saveComments(document, comments);
    return success ? reply : null;
  }

  /**
   * Delete a reply from a comment
   */
  async deleteReply(
    document: vscode.TextDocument,
    commentId: string,
    replyId: string
  ): Promise<boolean> {
    const comments = this.getComments(document);
    const comment = comments.find(c => c.id === commentId);

    if (!comment || !comment.replies) {
      return false;
    }

    const replyIndex = comment.replies.findIndex(r => r.id === replyId);
    if (replyIndex === -1) {
      return false;
    }

    comment.replies.splice(replyIndex, 1);
    return this.saveComments(document, comments);
  }

  /**
   * Update a reply's content
   */
  async updateReply(
    document: vscode.TextDocument,
    commentId: string,
    replyId: string,
    newContent: string
  ): Promise<Reply | null> {
    const comments = this.getComments(document);
    const comment = comments.find(c => c.id === commentId);

    if (!comment || !comment.replies) {
      return null;
    }

    const reply = comment.replies.find(r => r.id === replyId);
    if (!reply) {
      return null;
    }

    reply.content = newContent;
    reply.updatedAt = new Date().toISOString();

    const success = await this.saveComments(document, comments);
    return success ? reply : null;
  }

  /**
   * Find a reply by ID within a comment
   */
  findReply(
    document: vscode.TextDocument,
    commentId: string,
    replyId: string
  ): Reply | undefined {
    const comment = this.findComment(document, commentId);
    if (!comment || !comment.replies) {
      return undefined;
    }
    return comment.replies.find(r => r.id === replyId);
  }

  /**
   * Toggle thumbs up on a comment
   */
  async toggleThumbsUpComment(
    document: vscode.TextDocument,
    commentId: string
  ): Promise<Comment | null> {
    const comments = this.getComments(document);
    const comment = comments.find(c => c.id === commentId);

    if (!comment) {
      return null;
    }

    const author = await this.getGitUserName(document);

    if (!comment.thumbsUp) {
      comment.thumbsUp = [];
    }

    const index = comment.thumbsUp.indexOf(author);
    if (index === -1) {
      comment.thumbsUp.push(author);
    } else {
      comment.thumbsUp.splice(index, 1);
    }

    if (comment.thumbsUp.length === 0) {
      delete comment.thumbsUp;
    }

    const success = await this.saveComments(document, comments);
    return success ? comment : null;
  }

  /**
   * Toggle thumbs up on a reply
   */
  async toggleThumbsUpReply(
    document: vscode.TextDocument,
    commentId: string,
    replyId: string
  ): Promise<Reply | null> {
    const comments = this.getComments(document);
    const comment = comments.find(c => c.id === commentId);

    if (!comment || !comment.replies) {
      return null;
    }

    const reply = comment.replies.find(r => r.id === replyId);
    if (!reply) {
      return null;
    }

    const author = await this.getGitUserName(document);

    if (!reply.thumbsUp) {
      reply.thumbsUp = [];
    }

    const index = reply.thumbsUp.indexOf(author);
    if (index === -1) {
      reply.thumbsUp.push(author);
    } else {
      reply.thumbsUp.splice(index, 1);
    }

    if (reply.thumbsUp.length === 0) {
      delete reply.thumbsUp;
    }

    const success = await this.saveComments(document, comments);
    return success ? reply : null;
  }

  /**
   * Toggle the resolved status of a comment
   */
  async resolveComment(
    document: vscode.TextDocument,
    commentId: string
  ): Promise<Comment | null> {
    const comments = this.getComments(document);
    const comment = comments.find(c => c.id === commentId);

    if (!comment) {
      return null;
    }

    comment.resolved = !comment.resolved;
    comment.updatedAt = new Date().toISOString();

    const success = await this.saveComments(document, comments);
    return success ? comment : null;
  }

  /**
   * Re-anchor a comment to a new selection
   */
  async reAnchorComment(
    document: vscode.TextDocument,
    commentId: string,
    selection: vscode.Selection
  ): Promise<Comment | null> {
    const selectedText = document.getText(selection);
    if (!selectedText.trim()) {
      return null;
    }

    const comments = this.getComments(document);
    const comment = comments.find(c => c.id === commentId);

    if (!comment) {
      return null;
    }

    comment.anchor = {
      text: selectedText,
      startLine: selection.start.line,
      startChar: selection.start.character,
      endLine: selection.end.line,
      endChar: selection.end.character
    };
    comment.orphaned = false;
    comment.updatedAt = new Date().toISOString();

    const success = await this.saveComments(document, comments);
    return success ? comment : null;
  }

  /**
   * Reconcile comment anchors after document changes
   */
  async reconcileAnchors(document: vscode.TextDocument): Promise<void> {
    const comments = this.getComments(document);
    let modified = false;

    for (const comment of comments) {
      const newAnchor = this.findAnchorInDocument(document, comment.anchor);
      if (newAnchor) {
        if (
          newAnchor.startLine !== comment.anchor.startLine ||
          newAnchor.startChar !== comment.anchor.startChar ||
          newAnchor.endLine !== comment.anchor.endLine ||
          newAnchor.endChar !== comment.anchor.endChar ||
          comment.orphaned
        ) {
          comment.anchor = newAnchor;
          comment.orphaned = false;
          modified = true;
        }
      } else if (!comment.orphaned) {
        comment.orphaned = true;
        modified = true;
      }
    }

    if (modified) {
      await this.saveComments(document, comments);
    }
  }

  /**
   * Find anchor in document, excluding comment block
   */
  private findAnchorInDocument(
    document: vscode.TextDocument,
    anchor: CommentAnchor
  ): CommentAnchor | null {
    return this.findAnchorTextInDocument(document, anchor.text);
  }

  /**
   * Clear cache for a document
   */
  clearCache(document: vscode.TextDocument): void {
    this.commentCache.delete(toCanonicalStoreKey(document.uri));
  }

  clearAllCaches(): void {
    this.commentCache.clear();
  }
}
