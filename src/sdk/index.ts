/**
 * OmniComment Reusable Headless SDK
 *
 * Framework-agnostic annotation primitives (zero `vscode` dependency) for embedding
 * text/PDF anchoring, SQLite/JSON persistence, UI style presets, and the WYSIWYG
 * customizer into any editor, web app, browser extension, or CLI/MCP tool.
 */
export {
  canViewComment,
  CommentViewer,
  filterVisibleComments,
  normalizeVisibility
} from '../core/visibility';
export { extractSuggestionBlocks } from '../core/reviewSummary';
export { AnchorEngine } from '../core/AnchorEngine';
export {
  CommentBoxConfig,
  CommentBoxPaddingLevel,
  CommentBoxShadowLevel,
  CommentBoxStylePreset,
  CommentBoxWidthMode,
  CustomCommentBoxStyle,
  DEFAULT_COMMENT_BOX_CONFIG,
  normalizeCustomStyle,
  resolveCommentBoxDimensions,
  resolveCustomStyleCssVars
} from '../core/commentBoxConfig';
export { buildCustomizerHtml } from '../core/customizerHtml';
export { getAllPresets, getPresetConfig, OMNI_COMMENT_PRESETS } from '../core/Presets';
export { findReplyTarget, formatReplySnippet } from '../core/replyThreading';
export {
  AnnotationKind,
  AnnotationRecord,
  Comment,
  CommentAnchor,
  CommentData,
  CommentVisibility,
  FileVersionInfo,
  HighlightColor,
  InkPoint,
  InkStroke,
  OmniStorageAdapter,
  PdfCommentAnchor,
  PdfRect,
  Reply,
  StoredFileComments,
  VoiceClip
} from '../core/types';
export {
  computeInkBoundingRect,
  computePressureWidth,
  createStylusStrokeRecorder,
  inkStrokeToSvgPath,
  normalizePointerPoint,
  simplifyInkPoints,
  StylusRecorderOptions,
  SurfaceRect
} from './stylus';
export {
  extractLatexSegments,
  renderLatexMath,
  renderLatexTokens
} from './latexMath';
export {
  recognizeMathStrokesToLatex,
  recognizeSymbolFromStrokes,
  StrokeBox,
  StrokeGroup
} from './handwritingMath';
export {
  createVoiceRecorder,
  formatAudioDuration,
  isValidVoiceClip,
  VoiceRecorderOptions
} from './voice';
export { ICommentStore, openCommentStore, StoredVoiceBlob } from '../storage/CommentStore';
export {
  hydrateVoiceClipsInComments,
  HydrateVoiceOptions,
  parseAudioDataUri,
  persistVoiceClipsInComments,
  PersistVoiceOptions,
  VOICE_DB_SCHEME,
  VOICE_FS_PREFIX,
  VoiceFetchFn,
  VoiceStorageMode,
  VoiceUploadPayload
} from '../storage/VoiceStorage';

/**
 * Minimal host bridge contract implemented by any host (VS Code, Electron, Browser Extension, Web App)
 * to drive the reusable DOM (`media/markdown-editor/omniAnnotations.js`) or PDF
 * (`media/pdf-viewer/omniPdfAnnotations.js`) annotation overlays.
 */
export interface OmniCommentHostBridge {
  loadAnnotations(documentUri: string): Promise<import('../core/types').AnnotationRecord[]>;
  saveAnnotations(documentUri: string, annotations: import('../core/types').AnnotationRecord[]): Promise<void>;
  getConfig(): Promise<import('../core/commentBoxConfig').CommentBoxConfig>;
  saveConfig?(config: Partial<import('../core/commentBoxConfig').CommentBoxConfig>): Promise<void>;
}
