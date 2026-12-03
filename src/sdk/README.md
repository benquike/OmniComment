# OmniComment Reusable SDK (`src/sdk`)

Zero-`vscode`-dependency annotation building blocks for embedding OmniComment into other tools (web readers, Electron apps, Chrome extensions, CLI/MCP tools).

## Exported Modules (`out/sdk/index.js`)
- **Anchoring (`AnchorEngine`)**: Exact, normalized Markdown, and occurrence-disambiguated text anchoring.
- **Generalized Annotation Model (`AnnotationRecord`, `AnnotationKind`, `HighlightColor`)**: Supports `'comment'`, 1-click `'highlight'` (`yellow`, `green`, `blue`, `pink`, `purple`), margin `'note'`, and `'bookmark'`.
- **Storage (`openCommentStore`, `ICommentStore`)**: Sidecar SQLite (`omnicomment.db`) or JSON store with file-version fingerprinting.
- **Theming & WYSIWYG Config (`CommentBoxConfig`, `resolveCustomStyleCssVars`, `buildCustomizerHtml`, `OMNI_COMMENT_PRESETS`)**: 9 preset UI styles + live custom style CSS variables.
- **Host Bridge (`OmniCommentHostBridge`)**: Minimal 4-method interface to plug `media/markdown-editor/omniAnnotations.js` or `media/pdf-viewer/omniPdfAnnotations.js` into any host.
