import * as vscode from 'vscode';
import { Comment, Reply, isSupportedCommentDocument } from '../types';
import { MarkdownStorageAdapter } from '../storage/MarkdownStorageAdapter';
import { findReplyTarget, formatReplySnippet } from '../core/replyThreading';

// Invariant: Builds the "Replying to @author: “snippet”" label for a reply, or undefined.
// Why: Only replies aimed at a specific item get a quote; plain thread replies stay unchanged.
// Example: reply.inReplyTo = 'r1' (bob: "use a mutex") => 'Replying to **@bob**: “use a mutex”'.
export function describeReplyTarget(comment: Comment, reply: Reply): string | undefined {
  const target = findReplyTarget(comment, reply.inReplyTo);
  if (!target) {
    return undefined;
  }
  const snippet = formatReplySnippet(target.content).replace(/[*_`[\]]/g, '\\$&');
  return `Replying to **@${target.author}**: “${snippet}”`;
}

export class OmniCommentInlineItem implements vscode.Comment {
  public body: vscode.MarkdownString;
  public mode: vscode.CommentMode = vscode.CommentMode.Preview;
  public author: vscode.CommentAuthorInformation;
  public label?: string;
  public contextValue?: string;

  constructor(
    public readonly commentId: string,
    public readonly replyId: string | undefined,
    public readonly rawContent: string,
    authorName: string,
    createdAt: string,
    anchorText?: string,
    lineLabel?: string,
    resolved?: boolean,
    replyTargetLabel?: string
  ) {
    const md = new vscode.MarkdownString('', true);
    md.isTrusted = true;
    if (!replyId && anchorText) {
      const escapedQuote = anchorText.replace(/\r?\n/g, ' ');
      md.appendMarkdown(`> **${lineLabel || 'Target'}:** \`${escapedQuote}\`\n\n`);
    }
    // Invariant: A reply to a specific earlier item starts with a quote naming that item.
    // Why: The native thread is a flat list; the quote shows which message is being answered.
    // Example: "> ↪ Replying to **@bob**: “use a mutex here”".
    if (replyId && replyTargetLabel) {
      md.appendMarkdown(`> ↪ ${replyTargetLabel}\n\n`);
    }
    // Invariant: Render comment content with rich markdown when enableMarkdown is true, or plain text when false.
    // Why: Allows users to configure whether inline comment boxes format markdown or preserve raw text.
    // Example: rawContent "**bold**" renders as bold text when enabled or as literal "**bold**" when disabled.
    const enableMarkdown = vscode.workspace
      .getConfiguration('omnicomment')
      .get<boolean>('commentBox.enableMarkdown', true);
    if (enableMarkdown) {
      md.appendMarkdown(rawContent);
    } else {
      md.appendText(rawContent);
    }
    this.body = md;
    this.author = { name: authorName };
    const dateStr = InlineCommentController.formatShortDate(createdAt);
    this.label = resolved && !replyId ? `${dateStr} · Resolved` : dateStr;
    this.contextValue = replyId ? 'omniReply' : 'omniComment';
  }
}

export interface PendingDraftReply {
  commentId: string;
  targetId: string;
  targetAuthor: string;
  targetSnippet: string;
  draftText?: string;
}

export class OmniCommentDraftReplyItem implements vscode.Comment {
  public body: string | vscode.MarkdownString = '';
  public mode: vscode.CommentMode = vscode.CommentMode.Editing;
  public author: vscode.CommentAuthorInformation;
  public label?: string;
  public contextValue = 'omniDraftReply';

  constructor(
    public readonly commentId: string,
    public readonly targetId: string,
    public readonly targetAuthor: string,
    public readonly targetSnippet: string,
    draftText?: string
  ) {
    this.author = { name: `↪ Replying to @${targetAuthor}` };
    this.label = `“${targetSnippet}”`;
    if (draftText) {
      this.body = draftText;
    }
  }
}

export class InlineCommentController implements vscode.Disposable {
  private readonly _controller: vscode.CommentController;
  private readonly _threadsByDoc = new Map<string, Map<string, vscode.CommentThread>>();
  private readonly _commentIdByThread = new WeakMap<vscode.CommentThread, string>();
  private readonly _draftRangeByThread = new WeakMap<vscode.CommentThread, vscode.Range>();
  private readonly _draftThreadByDoc = new Map<string, vscode.CommentThread>();
  private readonly _draftInputTextByDoc = new Map<string, string>();
  private readonly _draftReplyByCommentId = new Map<string, PendingDraftReply>();
  private readonly _collapsedByUser = new Map<string, vscode.CommentThreadCollapsibleState>();
  private readonly _lastDocComments = new Map<string, { doc: vscode.TextDocument; comments: Comment[] }>();
  private readonly _disposables: vscode.Disposable[] = [];
  private _allCollapsed = false;

  constructor() {
    this._controller = vscode.comments.createCommentController(
      'omnicomment-inline',
      'OmniComment In-Editor Comments'
    );
    this._controller.options = {
      prompt: 'Write a comment or response...',
      placeHolder: 'Type your comment or response here ( visible directly in the editor )'
    };

    // Invariant: Tracks user typing inside VS Code's comment input editors (scheme === 'comment').
    // Why: Allows Escape to distinguish an empty draft (dismiss) from a draft with unposted text (hide/collapse).
    // Example: User types "fix typo" in draft box -> _draftInputTextByDoc records "fix typo" for the active file.
    this._disposables.push(
      vscode.workspace.onDidChangeTextDocument(event => {
        if (event.document.uri.scheme !== 'comment') {
          return;
        }
        this._recordCommentInputChange(event.document.getText());
      })
    );

    this._controller.commentingRangeProvider = {
      provideCommentingRanges: (document: vscode.TextDocument) => {
        if (!isSupportedCommentDocument(document)) {
          return [];
        }
        // Invariant: The comment storage block at the bottom of the document should not be commented on.
        // Why: Prevents nesting comments inside the serialized comment JSON block itself.
        // Example: Comments allowed on lines 0..endLine, excluding the trailing <!-- omnicomment block.
        const text = document.getText();
        const loc = MarkdownStorageAdapter.findCommentBlock(text);
        const endLine =
          loc !== null
            ? Math.max(0, document.positionAt(loc.index).line - 1)
            : Math.max(0, document.lineCount - 1);
        const lastLineLength =
          document.lineCount > 0
            ? document.lineAt(Math.min(endLine, document.lineCount - 1)).text.length
            : 0;
        return [new vscode.Range(0, 0, endLine, lastLineLength)];
      }
    };
  }

  public static formatShortDate(iso: string): string {
    try {
      const d = new Date(iso);
      return d.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return '';
    }
  }

  public static formatLineLabel(comment: Comment): string {
    const start = comment.anchor.startLine + 1;
    const end = comment.anchor.endLine + 1;
    return start === end ? `Line ${start}` : `Lines ${start}–${end}`;
  }

  public syncDocumentComments(document: vscode.TextDocument, comments: Comment[]): void {
    const docKey = document.uri.toString();
    this._lastDocComments.set(docKey, { doc: document, comments });
    let docThreads = this._threadsByDoc.get(docKey);
    if (!docThreads) {
      docThreads = new Map<string, vscode.CommentThread>();
      this._threadsByDoc.set(docKey, docThreads);
    }

    const activeIds = new Set<string>();

    for (const comment of comments) {
      if (comment.orphaned) {
        continue;
      }
      activeIds.add(comment.id);

      const rawStart =
        typeof comment.anchor.startLine === 'number'
          ? comment.anchor.startLine
          : ((comment.anchor as any).line ?? 0);
      const rawEnd =
        typeof comment.anchor.endLine === 'number'
          ? comment.anchor.endLine
          : rawStart;
      const rawStartChar =
        typeof comment.anchor.startChar === 'number' ? comment.anchor.startChar : 0;
      const rawEndChar =
        typeof comment.anchor.endChar === 'number' ? comment.anchor.endChar : 0;

      const startLine = Math.min(
        Math.max(0, rawStart),
        Math.max(0, document.lineCount - 1)
      );
      const endLine = Math.min(
        Math.max(startLine, rawEnd),
        Math.max(0, document.lineCount - 1)
      );
      const range = new vscode.Range(
        startLine,
        Math.max(0, rawStartChar),
        endLine,
        Math.max(0, rawEndChar)
      );

      const lineLabel = InlineCommentController.formatLineLabel(comment);
      const pendingReply = this._draftReplyByCommentId.get(comment.id);
      const items: vscode.Comment[] = [];
      const rootItem = new OmniCommentInlineItem(
        comment.id,
        undefined,
        comment.content,
        comment.author,
        comment.createdAt,
        comment.anchor.text,
        lineLabel,
        comment.resolved
      );
      items.push(rootItem);
      if (pendingReply && pendingReply.targetId === comment.id) {
        items.push(
          new OmniCommentDraftReplyItem(
            comment.id,
            pendingReply.targetId,
            pendingReply.targetAuthor,
            pendingReply.targetSnippet,
            pendingReply.draftText
          )
        );
      }
      for (const r of comment.replies || []) {
        items.push(
          new OmniCommentInlineItem(
            comment.id,
            r.id,
            r.content,
            r.author,
            r.createdAt,
            undefined,
            undefined,
            undefined,
            describeReplyTarget(comment, r)
          )
        );
        if (pendingReply && pendingReply.targetId === r.id) {
          items.push(
            new OmniCommentDraftReplyItem(
              comment.id,
              pendingReply.targetId,
              pendingReply.targetAuthor,
              pendingReply.targetSnippet,
              pendingReply.draftText
            )
          );
        }
      }

      let thread = docThreads.get(comment.id);
      if (!thread) {
        thread = this._controller.createCommentThread(document.uri, range, items);
        docThreads.set(comment.id, thread);
        this._commentIdByThread.set(thread, comment.id);
      } else {
        thread.range = range;
        thread.comments = items;
      }

      thread.canReply = !pendingReply;
      thread.contextValue = comment.resolved ? 'resolved' : 'unresolved';
      thread.state = comment.resolved
        ? vscode.CommentThreadState.Resolved
        : vscode.CommentThreadState.Unresolved;
      thread.label = `${lineLabel} · "${comment.anchor.text}"${
        comment.resolved ? ' (Resolved)' : ''
      }`;

      const savedCollapse = this._collapsedByUser.get(comment.id);
      if (savedCollapse !== undefined) {
        thread.collapsibleState = savedCollapse;
      } else if (this._allCollapsed || comment.resolved) {
        thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
      } else {
        thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
      }
    }

    // Dispose removed threads
    for (const [id, thread] of docThreads.entries()) {
      if (!activeIds.has(id)) {
        thread.dispose();
        docThreads.delete(id);
      }
    }
  }

  public getCommentIdForThread(thread: vscode.CommentThread): string | undefined {
    return this._commentIdByThread.get(thread);
  }

  public getDraftRangeForThread(thread: vscode.CommentThread): vscode.Range | undefined {
    return this._draftRangeByThread.get(thread) ?? thread.range;
  }

  // Invariant: Opens or updates an inline draft CommentThread box directly below the selected text in any TextEditor.
  // Why: Matches the WYSIWYG Markdown and PDF comment composer UX instead of showing a top-of-window showInputBox modal.
  // Example: openDraftThread(doc, selection, 'alpha') => expands an empty CommentThread at selection with reply box ready.
  public openDraftThread(
    document: vscode.TextDocument,
    selection: vscode.Selection | vscode.Range,
    selectedText: string
  ): vscode.CommentThread {
    const docKey = document.uri.toString();
    const existingDraft = this._draftThreadByDoc.get(docKey);
    if (existingDraft) {
      existingDraft.dispose();
      this._draftThreadByDoc.delete(docKey);
    }
    this._draftInputTextByDoc.delete(docKey);
    const range = new vscode.Range(selection.start, selection.end);
    const startLine = range.start.line + 1;
    const endLine = range.end.line + 1;
    const lineLabel = startLine === endLine ? `Line ${startLine}` : `Lines ${startLine}–${endLine}`;
    const snippet = selectedText.trim().replace(/\s+/g, ' ').slice(0, 60);

    const draft = this._controller.createCommentThread(document.uri, range, []);
    draft.canReply = true;
    draft.contextValue = 'draft';
    draft.label = snippet ? `${lineLabel} · Add comment on "${snippet}"` : `${lineLabel} · Add comment`;
    draft.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    this._draftRangeByThread.set(draft, range);
    this._draftThreadByDoc.set(docKey, draft);
    vscode.commands.executeCommand('setContext', 'omnicomment.hasActiveCommentBox', true);
    return draft;
  }

  // Invariant: Toggles the inline draft CommentThread box for the given selection (hides if typed text exists, disposes if empty).
  // Why: Allows clicking on the selected text or Add Comment action to toggle show/hide without losing unposted draft text.
  // Example: toggleDraftThread(doc, sel, 'alpha') -> opens draft; calling again when empty -> disposes; when typed -> collapses.
  public toggleDraftThread(
    document: vscode.TextDocument,
    selection: vscode.Selection | vscode.Range,
    selectedText: string
  ): vscode.CommentThread | undefined {
    const docKey = document.uri.toString();
    const existingDraft = this._draftThreadByDoc.get(docKey);
    const range = new vscode.Range(selection.start, selection.end);
    if (existingDraft) {
      const existingRange = this._draftRangeByThread.get(existingDraft) ?? existingDraft.range;
      if (existingRange && existingRange.isEqual(range)) {
        if (existingDraft.collapsibleState === vscode.CommentThreadCollapsibleState.Collapsed) {
          existingDraft.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
          vscode.commands.executeCommand('setContext', 'omnicomment.hasActiveCommentBox', true);
          return existingDraft;
        }
        if (this.hasDraftThreadTypedText(document.uri)) {
          existingDraft.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
          vscode.commands.executeCommand('setContext', 'omnicomment.hasActiveCommentBox', false);
          return existingDraft;
        }
        this.disposeDraftThread(document.uri);
        return undefined;
      }
    }
    return this.openDraftThread(document, selection, selectedText);
  }

  // Invariant: Flips the collapsibleState of an active draft thread when the user clicks inside its selected range.
  // Why: Clicking on the selected text toggles showing/hiding the draft comment box without losing the draft anchor.
  // Example: toggleDraftThreadCollapse(uri) -> Expanded becomes Collapsed, Collapsed becomes Expanded.
  public toggleDraftThreadCollapse(
    documentUri: vscode.Uri
  ): vscode.CommentThreadCollapsibleState | undefined {
    const draft = this._draftThreadByDoc.get(documentUri.toString());
    if (!draft) {
      return undefined;
    }
    const nextState =
      draft.collapsibleState === vscode.CommentThreadCollapsibleState.Collapsed
        ? vscode.CommentThreadCollapsibleState.Expanded
        : vscode.CommentThreadCollapsibleState.Collapsed;
    draft.collapsibleState = nextState;
    vscode.commands.executeCommand(
      'setContext',
      'omnicomment.hasActiveCommentBox',
      nextState === vscode.CommentThreadCollapsibleState.Expanded
    );
    return nextState;
  }

  public disposeDraftThread(threadOrUri: vscode.CommentThread | vscode.Uri): void {
    if (threadOrUri instanceof vscode.Uri) {
      const docKey = threadOrUri.toString();
      const draft = this._draftThreadByDoc.get(docKey);
      if (draft) {
        draft.dispose();
        this._draftThreadByDoc.delete(docKey);
      }
      this._draftInputTextByDoc.delete(docKey);
      vscode.commands.executeCommand('setContext', 'omnicomment.hasActiveCommentBox', false);
      return;
    }
    const docKey = threadOrUri.uri.toString();
    if (this._draftThreadByDoc.get(docKey) === threadOrUri) {
      this._draftThreadByDoc.delete(docKey);
    }
    this._draftInputTextByDoc.delete(docKey);
    threadOrUri.dispose();
    vscode.commands.executeCommand('setContext', 'omnicomment.hasActiveCommentBox', false);
  }

  public setDraftInputText(documentUri: vscode.Uri, text: string): void {
    this._draftInputTextByDoc.set(documentUri.toString(), text);
  }

  public getDraftInputText(documentUri: vscode.Uri): string {
    return this._draftInputTextByDoc.get(documentUri.toString()) ?? '';
  }

  public hasDraftThreadTypedText(documentUri: vscode.Uri): boolean {
    const tracked = this._draftInputTextByDoc.get(documentUri.toString()) ?? '';
    if (tracked.trim().length > 0) {
      return true;
    }
    const activeEditor = vscode.window.activeTextEditor;
    if (activeEditor && activeEditor.document.uri.scheme === 'comment') {
      return activeEditor.document.getText().trim().length > 0;
    }
    return false;
  }

  private _recordCommentInputChange(text: string): void {
    for (const [docKey, draft] of this._draftThreadByDoc.entries()) {
      if (draft.collapsibleState === vscode.CommentThreadCollapsibleState.Expanded) {
        this._draftInputTextByDoc.set(docKey, text);
      }
    }
    for (const pending of this._draftReplyByCommentId.values()) {
      pending.draftText = text;
    }
  }

  // Invariant: Dismisses an empty draft thread or hides (collapses) a thread that has posted comments or unposted typed text.
  // Why: Pressing Esc dismisses when there is nothing, or hides when the thread has text (including unposted draft text).
  // Example: cancelOrDismissThread(undefined, docUri) -> disposes empty draft, or collapses draft/thread when text is present.
  public cancelOrDismissThread(
    thread?: vscode.CommentThread,
    fallbackDocUri?: vscode.Uri,
    focusedCommentId?: string | null
  ): boolean {
    if (thread) {
      const commentId = this._commentIdByThread.get(thread);
      if (!commentId) {
        this.disposeDraftThread(thread);
        return true;
      }
      this.cancelDraftReply(commentId);
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
      this._collapsedByUser.set(commentId, vscode.CommentThreadCollapsibleState.Collapsed);
      vscode.commands.executeCommand('setContext', 'omnicomment.hasActiveCommentBox', false);
      return true;
    }

    if (!fallbackDocUri) {
      return false;
    }

    if (this.hasDraftThread(fallbackDocUri)) {
      const draft = this._draftThreadByDoc.get(fallbackDocUri.toString());
      if (draft && this.hasDraftThreadTypedText(fallbackDocUri)) {
        draft.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
        vscode.commands.executeCommand('setContext', 'omnicomment.hasActiveCommentBox', false);
        return true;
      }
      this.disposeDraftThread(fallbackDocUri);
      return true;
    }

    const cached = this._lastDocComments.get(fallbackDocUri.toString());
    if (cached) {
      const hasLiveCommentInput = this.hasDraftThreadTypedText(fallbackDocUri);
      for (const c of cached.comments) {
        const pending = this._draftReplyByCommentId.get(c.id);
        if (pending && !(pending.draftText?.trim() || hasLiveCommentInput)) {
          this.cancelDraftReply(c.id);
        }
      }
    }

    return this._collapseFocusedOrExpandedThreads(fallbackDocUri, focusedCommentId);
  }

  private _collapseFocusedOrExpandedThreads(
    documentUri: vscode.Uri,
    focusedCommentId?: string | null
  ): boolean {
    const docThreads = this._threadsByDoc.get(documentUri.toString());
    if (!docThreads) {
      return false;
    }

    if (focusedCommentId) {
      const focusedThread = docThreads.get(focusedCommentId);
      if (
        focusedThread &&
        focusedThread.collapsibleState === vscode.CommentThreadCollapsibleState.Expanded
      ) {
        focusedThread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
        this._collapsedByUser.set(
          focusedCommentId,
          vscode.CommentThreadCollapsibleState.Collapsed
        );
        vscode.commands.executeCommand('setContext', 'omnicomment.hasActiveCommentBox', false);
        return true;
      }
    }

    let collapsedAny = false;
    for (const [id, itemThread] of docThreads.entries()) {
      if (itemThread.collapsibleState === vscode.CommentThreadCollapsibleState.Expanded) {
        itemThread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
        this._collapsedByUser.set(id, vscode.CommentThreadCollapsibleState.Collapsed);
        collapsedAny = true;
      }
    }
    if (collapsedAny) {
      vscode.commands.executeCommand('setContext', 'omnicomment.hasActiveCommentBox', false);
    }
    return collapsedAny;
  }

  public hasDraftThread(documentUri: vscode.Uri): boolean {
    return this._draftThreadByDoc.has(documentUri.toString());
  }

  public getDraftThread(documentUri: vscode.Uri): vscode.CommentThread | undefined {
    return this._draftThreadByDoc.get(documentUri.toString());
  }

  // Invariant: Opens or toggles an inline editable draft reply box right beneath the targeted comment/reply item.
  // Why: Clicking the curved left arrow (↩) opens an inline reply editor inside the thread instead of a top-of-window modal.
  // Example: openDraftReplyItem(doc, 'c1', 'r1', 'bob', 'use a mutex') -> inserts OmniCommentDraftReplyItem after r1.
  public openDraftReplyItem(
    document: vscode.TextDocument,
    commentId: string,
    targetId: string,
    targetAuthor: string,
    targetSnippet: string
  ): PendingDraftReply | undefined {
    const existing = this._draftReplyByCommentId.get(commentId);
    if (existing && existing.targetId === targetId) {
      this._draftReplyByCommentId.delete(commentId);
      const cached = this._lastDocComments.get(document.uri.toString());
      if (cached) {
        this.syncDocumentComments(cached.doc, cached.comments);
      }
      return undefined;
    }

    const pending: PendingDraftReply = {
      commentId,
      targetId,
      targetAuthor,
      targetSnippet
    };
    this._draftReplyByCommentId.set(commentId, pending);
    this._collapsedByUser.set(commentId, vscode.CommentThreadCollapsibleState.Expanded);
    vscode.commands.executeCommand('setContext', 'omnicomment.hasActiveCommentBox', true);
    const cached = this._lastDocComments.get(document.uri.toString());
    if (cached) {
      this.syncDocumentComments(cached.doc, cached.comments);
    }
    return pending;
  }

  public getPendingDraftReply(commentId: string): PendingDraftReply | undefined {
    return this._draftReplyByCommentId.get(commentId);
  }

  public cancelDraftReply(commentId: string): boolean {
    if (!this._draftReplyByCommentId.has(commentId)) {
      return false;
    }
    this._draftReplyByCommentId.delete(commentId);
    const doc = this.findDocumentForComment(commentId);
    if (doc) {
      const cached = this._lastDocComments.get(doc.uri.toString());
      if (cached) {
        this.syncDocumentComments(cached.doc, cached.comments);
      }
    }
    return true;
  }

  // Invariant: Maps a comment id back to the document it was last synced from.
  // Why: Per-comment actions (e.g. "Reply to this") receive only the vscode.Comment, not its URI.
  // Example: findDocumentForComment('c1') => TextDocument(notes.txt).
  public findDocumentForComment(commentId: string): vscode.TextDocument | undefined {
    for (const { doc, comments } of this._lastDocComments.values()) {
      if (comments.some(c => c.id === commentId)) {
        return doc;
      }
    }
    return undefined;
  }

  public focusCommentThread(documentUri: vscode.Uri, commentId: string): void {
    const docThreads = this._threadsByDoc.get(documentUri.toString());
    const thread = docThreads?.get(commentId);
    if (thread) {
      this._collapsedByUser.set(commentId, vscode.CommentThreadCollapsibleState.Expanded);
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
      vscode.commands.executeCommand('setContext', 'omnicomment.hasActiveCommentBox', true);
    }
  }

  // Invariant: Toggles the collapsibleState (show/hide) of an existing comment thread by its comment ID.
  // Why: Clicking on highlighted/commented text in the editor toggles showing or hiding its comment box.
  // Example: toggleCommentThreadById(uri, 'c1') -> Expanded becomes Collapsed, Collapsed becomes Expanded.
  public toggleCommentThreadById(
    documentUri: vscode.Uri,
    commentId: string
  ): vscode.CommentThreadCollapsibleState | undefined {
    const docThreads = this._threadsByDoc.get(documentUri.toString());
    const thread = docThreads?.get(commentId);
    if (!thread) {
      return undefined;
    }
    this.toggleThreadCollapsibleState(thread);
    return thread.collapsibleState;
  }

  public getCommentThreadState(
    documentUri: vscode.Uri,
    commentId: string
  ): vscode.CommentThreadCollapsibleState | undefined {
    return this._threadsByDoc.get(documentUri.toString())?.get(commentId)?.collapsibleState;
  }

  public toggleThreadCollapsibleState(thread: vscode.CommentThread): void {
    const commentId = this._commentIdByThread.get(thread);
    const nextState =
      thread.collapsibleState === vscode.CommentThreadCollapsibleState.Collapsed
        ? vscode.CommentThreadCollapsibleState.Expanded
        : vscode.CommentThreadCollapsibleState.Collapsed;
    thread.collapsibleState = nextState;
    if (commentId) {
      this._collapsedByUser.set(commentId, nextState);
    }
    vscode.commands.executeCommand(
      'setContext',
      'omnicomment.hasActiveCommentBox',
      nextState === vscode.CommentThreadCollapsibleState.Expanded
    );
  }

  public toggleAllThreads(documentUri: vscode.Uri): boolean {
    this._allCollapsed = !this._allCollapsed;
    const docThreads = this._threadsByDoc.get(documentUri.toString());
    if (docThreads) {
      const targetState = this._allCollapsed
        ? vscode.CommentThreadCollapsibleState.Collapsed
        : vscode.CommentThreadCollapsibleState.Expanded;
      for (const [id, thread] of docThreads.entries()) {
        this._collapsedByUser.set(id, targetState);
        thread.collapsibleState = targetState;
      }
    }
    return this._allCollapsed;
  }

  public getThreadCount(documentUri: vscode.Uri): number {
    return this._threadsByDoc.get(documentUri.toString())?.size ?? 0;
  }

  // Invariant: Re-renders all active comment threads to reflect updated configuration settings.
  // Why: Instantly updates markdown rendering, author labels, and placeholders when user changes settings.
  // Example: toggling enableMarkdown immediately re-renders comment bodies across open editors.
  public updateConfiguration(): void {
    for (const { doc, comments } of this._lastDocComments.values()) {
      this.syncDocumentComments(doc, comments);
    }
  }

  public dispose(): void {
    for (const d of this._disposables) {
      d.dispose();
    }
    this._disposables.length = 0;
    for (const draft of this._draftThreadByDoc.values()) {
      draft.dispose();
    }
    this._draftThreadByDoc.clear();
    for (const docThreads of this._threadsByDoc.values()) {
      for (const thread of docThreads.values()) {
        thread.dispose();
      }
    }
    this._threadsByDoc.clear();
    this._controller.dispose();
  }
}
