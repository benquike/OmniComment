/**
 * OmniComment Core Type Definitions
 * Aligned with W3C Web Annotation Data Model
 */

export interface PdfRect {
  /** Page-relative left offset in [0, 1] */
  x: number;
  /** Page-relative top offset in [0, 1] */
  y: number;
  /** Page-relative width in [0, 1] */
  w: number;
  /** Page-relative height in [0, 1] */
  h: number;
}

export interface InkPoint {
  /** Normalized horizontal coordinate in [0, 1] */
  x: number;
  /** Normalized vertical coordinate in [0, 1] */
  y: number;
  /** Stylus pressure in [0, 1] when reported by PointerEvent */
  pressure?: number;
  /** Stylus X tilt in degrees [-90, 90] */
  tiltX?: number;
  /** Stylus Y tilt in degrees [-90, 90] */
  tiltY?: number;
}

export interface InkStroke {
  color: string;
  width: number;
  points: InkPoint[];
  tool?: 'pen' | 'highlighter';
}

export interface PdfCommentAnchor {
  /** 1-based PDF page number */
  page: number;
  /** Highlighted text selection, drawn rectangular region, or stylus ink strokes */
  kind: 'text' | 'region' | 'ink';
  /** Normalized bounding boxes relative to the PDF page dimensions (0..1) */
  rects: PdfRect[];
  /** Stylus / pen strokes when kind === 'ink' */
  strokes?: InkStroke[];
}

/**
 * Fingerprint of a file's content at the time comments were created or last saved.
 */
export interface FileVersionInfo {
  /** SHA-256 hex digest of the file bytes (or in-editor document buffer) */
  fileHash: string;
  /** Byte length of the file content */
  fileSize: number;
  /** Last-modified timestamp on disk (ISO-8601) when backed by a local file */
  fileMtime?: string;
  /** Git HEAD commit SHA if the file resides inside a Git repository */
  gitCommit?: string;
  /** Git blob SHA-1 (`git hash-object`) of the file content */
  gitBlob?: string;
}

export interface StoredFileComments {
  fileKey: string;
  comments: Comment[];
  fileVersion?: FileVersionInfo;
  updatedAt?: string;
}

export interface FileCommentVersionStatus {
  uri: string;
  /** File version recorded in omnicomment.db when comments were last saved */
  storedVersion?: FileVersionInfo;
  /** Live file version computed from the active document buffer or file on disk */
  currentVersion?: FileVersionInfo;
  /** True when both storedVersion and currentVersion exist and their fileHash differs */
  isFileModifiedSinceLastSave: boolean;
  /** ISO-8601 timestamp when the stored row was last updated */
  updatedAt?: string;
  /** Comments for the file (each carrying its original createdFileHash / fileVersion) */
  comments: Comment[];
}

export interface EpubCommentAnchor {
  /** Chapter href / spine key within the EPUB archive */
  href?: string;
  /** Human-readable chapter title */
  chapterTitle?: string;
  /** Zero-based occurrence index of `anchor.text` within the chapter */
  occurrenceIndex?: number;
}

export interface ImageCommentAnchor {
  /** Normalized bounding rectangle relative to the rendered image (0..1) */
  rect: PdfRect;
}

export interface CommentAnchor {
  /** The highlighted text snippet (or "[Region on page N]" for PDF region comments) */
  text: string;
  /** Start line number (0-based; for PDFs, 0-based page index) */
  startLine: number;
  /** Start character offset within the start line */
  startChar: number;
  /** End line number (0-based; for PDFs, 0-based page index) */
  endLine: number;
  /** End character offset within the end line */
  endChar: number;
  /** Present when the comment is anchored on a PDF page */
  pdf?: PdfCommentAnchor;
  /** Present when the comment is anchored inside an EPUB chapter */
  epub?: EpubCommentAnchor;
  /** Present when the comment is anchored to a region on an image */
  image?: ImageCommentAnchor;
  /** Present when the comment is anchored to an audio/video timestamp */
  media?: { timestampSec: number };
  /** Present when the comment is anchored inside an Office document */
  office?: { kind: string; location?: string };
  /** Present when the comment is anchored to a web UI element (chart, card, table cell) */
  element?: { selector: string; label?: string };
  /** Arbitrary host-defined anchor metadata for custom applications */
  custom?: Record<string, unknown>;
  /** Stylus / pen ink strokes for non-PDF DOM surfaces */
  strokes?: InkStroke[];
}

export interface W3CTextQuoteSelector {
  type: 'TextQuoteSelector';
  exact: string;
  prefix?: string;
  suffix?: string;
}

export interface W3CTextPositionSelector {
  type: 'TextPositionSelector';
  start: number;
  end: number;
}

export interface Reply {
  id: string;
  content: string;
  /** Optional attached voice clip for this reply */
  voice?: VoiceClip;
  author: string;
  createdAt: string;
  updatedAt?: string;
  thumbsUp?: string[];
  /**
   * Id of the item this reply answers: the root comment id or another reply id in the same
   * thread. Absent for legacy replies and replies to the thread as a whole.
   */
  inReplyTo?: string;
}

export type AnnotationKind = 'comment' | 'highlight' | 'note' | 'bookmark' | 'ink';
export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple';
export type CommentVisibility = 'public' | 'author_and_admin' | 'private';

export interface VoiceClip {
  /** Base64 data URL (e.g. 'data:audio/webm;base64,...') or safe relative/https audio path */
  audioUrl: string;
  mimeType: string;
  durationSec: number;
  /** Optional speech-to-text transcript */
  transcript?: string;
}

export interface Comment {
  id: string;
  anchor: CommentAnchor;
  content: string;
  author: string;
  createdAt: string;
  updatedAt?: string;
  resolved?: boolean;
  orphaned?: boolean;
  /** Annotation kind: threaded 'comment' (default), 1-click 'highlight', margin 'note', or 'bookmark'. */
  kind?: AnnotationKind;
  /** Highlight color token for highlights, notes, and anchored spans. */
  highlightColor?: HighlightColor;
  /** Optional user-defined tags for filtering and export across tools. */
  tags?: string[];
  /** Visibility scope: 'public' (default), 'author_and_admin', or 'private'. */
  visibility?: CommentVisibility;
  /** Optional recorded voice clip attached to a comment or voice note. */
  voice?: VoiceClip;
  thumbsUp?: string[];
  replies?: Reply[];
  selector?: W3CTextQuoteSelector | W3CTextPositionSelector;
  /** SHA-256 hex digest of the file when this comment thread was originally created */
  createdFileHash?: string;
  /** File version metadata recorded when the comment was created or last re-anchored */
  fileVersion?: FileVersionInfo;
}

/** Alias for generalized annotations (comments, highlights, notes, bookmarks). */
export type AnnotationRecord = Comment;

export interface CommentData {
  version: number;
  comments: Comment[];
}

export type OmniCommentPresetId =
  | 'default'
  | 'documentation-site'
  | 'git-file-review'
  | 'browser-annotator'
  | 'team-collaboration'
  | 'ai-agent-reviewer';

export interface OmniCommentPresetConfig {
  id: OmniCommentPresetId;
  name: string;
  description: string;
  uiDensity: 'compact' | 'balanced' | 'full';
  defaultStorage: 'markdown' | 'local' | 'sync' | 'rest';
  allowReactions: boolean;
  enableAgentHooks: boolean;
  zeroDomCollapsing: boolean;
  highlightColor: string;
  highlightBorderColor: string;
}

export interface IOmniCommentAgentAPI {
  getComments(args?: { uri?: string; includeResolved?: boolean }): Promise<Comment[]>;
  postComment(args: {
    uri?: string;
    anchorText: string;
    content: string;
    author?: string;
  }): Promise<Comment | null>;
  replyComment(args: {
    uri?: string;
    commentId: string;
    content: string;
    author?: string;
  }): Promise<Reply | null>;
  resolveComment(args: {
    uri?: string;
    commentId: string;
    resolved?: boolean;
  }): Promise<Comment | null>;
  deleteComment(args: { uri?: string; commentId: string }): Promise<{ success: boolean }>;
}

export type SidebarMessage =
  | { type: 'refresh'; comments: Comment[] }
  | { type: 'focusComment'; commentId: string }
  | { type: 'navigateToComment'; commentId: string }
  | { type: 'deleteComment'; commentId: string }
  | { type: 'resolveComment'; commentId: string }
  | { type: 'reAnchorComment'; commentId: string }
  | { type: 'editComment'; commentId: string; content: string }
  | { type: 'addReply'; commentId: string; content: string; inReplyTo?: string }
  | { type: 'editReply'; commentId: string; replyId: string; content: string }
  | { type: 'deleteReply'; commentId: string; replyId: string }
  | { type: 'commentDeleted'; commentId: string }
  | { type: 'commentUpdated'; comment: Comment }
  | { type: 'ready' }
  | { type: 'addComment' }
  | { type: 'showAddCommentForm'; hasSelection: boolean; anchorText?: string; isCustomEditor?: boolean }
  | { type: 'submitNewComment'; content: string; anchorText?: string }
  | { type: 'toggleThumbsUpComment'; commentId: string }
  | { type: 'toggleThumbsUpReply'; commentId: string; replyId: string }
  | { type: 'getWebviewState' }
  | {
      type: 'webviewState';
      isFormOpen: boolean;
      anchorText: string;
      commentInput: string;
      renderedCount: number;
    }
  | { type: 'fillAndSubmitForm'; content: string; anchorText?: string }
  | { type: 'configureCommentBox' }
  | { type: 'copyAgentPrompt'; commentId: string }
  | { type: 'applySuggestion'; commentId: string }
  | { type: 'exportSummary' }
  | { type: 'setCommentBoxConfig'; config: import('./commentBoxConfig').CommentBoxConfig };

export interface OmniStorageAdapter {
  loadComments(): Promise<Comment[]>;
  createComment(payload: Partial<Comment> & { anchor: CommentAnchor; content: string; author: string }): Promise<Comment>;
  addReply?(commentId: string, payload: { content: string; author: string }): Promise<Reply | null>;
  toggleResolve?(commentId: string, resolved: boolean): Promise<Comment | null>;
  toggleThumbsUp?(commentId: string, userId: string, nextList?: string[]): Promise<Comment | null>;
  updateVisibility?(commentId: string, visibility: CommentVisibility): Promise<Comment | null>;
  deleteComment?(commentId: string): Promise<boolean>;
}

export * from './commentBoxConfig';
export * from './documentUtils';

