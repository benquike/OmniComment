# OmniComment VS Code Editor Modes Guide

A detailed guide on utilizing **OmniComment** across all editor surfaces, custom editors, notebooks, diff viewers, and language modes in Visual Studio Code.

---

## Table of Contents

1. [Supported VS Code Editor Surfaces](#1-supported-vs-code-editor-surfaces)
2. [Standard Text &amp; Code Editor Mode (All File Types)](#2-standard-text--code-editor-mode-all-file-types)
   - [Zero-Config Universal Language Support](#zero-config-universal-language-support)
   - [4 Ways to Add a Comment in Any Text or Code File](#4-ways-to-add-a-comment-in-any-text-or-code-file)
   - [Cursor, Inline Thread &amp; Decoration Architecture](#cursor-inline-thread--decoration-architecture)
3. [Custom WYSIWYG Editors (&#34;Markdown Editor&#34; / Vditor)](#3-custom-wysiwyg-editors)
   - [Bidirectional Bridge Architecture](#bidirectional-bridge-architecture)
   - [Dynamic Vertical Margin Reservation](#dynamic-vertical-margin-reservation)
   - [In-Situ Zone Events &amp; Position Sync](#in-situ-zone-events--position-sync)
4. [PDF Viewer Mode (`vscode-pdf` &amp; `vscode-office`)](#4-pdf-viewer-mode-vscode-pdf--vscode-office)
   - [Supported PDF Extensions](#supported-pdf-extensions)
   - [Text Highlights &amp; Rectangular Region Annotations](#text-highlights--rectangular-region-annotations)
   - [Normalized Coordinate Storage in SQLite](#normalized-coordinate-storage-in-sqlite)
5. [Jupyter Notebooks (`.ipynb`)](#5-jupyter-notebooks-ipynb)
6. [Git Diff &amp; SCM Review Mode (Split &amp; Unified)](#6-git-diff--scm-review-mode-split--unified)
7. [Split Panes, External CLI/MCP &amp; Multi-Window Synchronization](#7-split-panes-external-climcp--multi-window-synchronization)
8. [Comprehensive Keyboard Shortcuts &amp; Commands](#8-comprehensive-keyboard-shortcuts--commands)

---

## 1. Supported VS Code Editor Surfaces

OmniComment operates seamlessly across **every** editing and viewing surface in Visual Studio Code on **all file types**:

```mermaid
flowchart TD
    CORE["OmniComment Unified Core Extension (extension.ts + omnicomment.db)"]

    TEXT["1. Standard Text and Code Editor (All languages: .py, .ts, .cc, .go, .rs, .json, .md, .txt, .log)"]
    CUSTOM["2. Custom WYSIWYG Editor (Vditor / cweijan.vscode-office)"]
    PDF["3. PDF Custom Editors (mathematic.vscode-pdf and cweijan.vscode-office)"]
    NOTEBOOK["4. Jupyter Notebooks (.ipynb Code and Markdown Cells)"]
    DIFF["5. Git Diff and SCM Review (Side-by-Side and Inline Diffs, git: to file: sync)"]
    PREVIEW["6. Built-in Markdown Preview (markdown-it plugin)"]

    CORE <--> TEXT
    CORE <--> CUSTOM
    CORE <--> PDF
    CORE <--> NOTEBOOK
    CORE <--> DIFF
    CORE <--> PREVIEW
```

| Surface | Schemes / View Types | File Types | Storage Backend |
| :--- | :--- | :--- | :--- |
| **Standard Text / Code Editor** | `file:`, `untitled:` | **All text & code files** (`.py`, `.ts`, `.js`, `.cc`, `.h`, `.go`, `.rs`, `.java`, `.json`, `.yaml`, `.toml`, `.html`, `.css`, `.sh`, `.sql`, `.md`, `.txt`, `.log`, `.skill`, etc.) | Extension-managed SQLite (`omnicomment.db`, default) or optional In-File HTML block |
| **Git Diff Editor** | `git:` ↔ `file:` | All Git-tracked text & code files | Canonicalized to the working-tree `file://` URI in `omnicomment.db` |
| **Jupyter Notebook Editor** | `vscode-notebook-cell:` | `.ipynb` (Code & Markdown cells) | Extension-managed SQLite (`omnicomment.db`) |
| **Custom WYSIWYG Markdown** | `cweijan.markdownViewer`, `office.markdown.preview` | `.md`, `.markdown` | Extension-managed SQLite (`omnicomment.db`, default) or In-File HTML block |
| **PDF Viewers** | `pdf.view` (`mathematic.vscode-pdf`), `cweijan.officeViewer` (`cweijan.vscode-office`) | `.pdf` | Always stored in `omnicomment.db` with normalized `[0, 1]` page coordinates |
| **Built-in Markdown Preview** | `vscode.markdown.preview.editor` | `.md`, `.markdown` | Live-synced from `omnicomment.db` |

---

## 2. Standard Text & Code Editor Mode (All File Types)

### Zero-Config Universal Language Support

Starting in `v0.3.4`, OmniComment supports **all text and source code files out of the box** with zero configuration—including Python (`.py`), TypeScript/JavaScript (`.ts`, `.tsx`, `.js`, `.jsx`), C/C++ (`.c`, `.cc`, `.cpp`, `.h`, `.hpp`), Go (`.go`), Rust (`.rs`), Java (`.java`), JSON/YAML/TOML, Shell scripts (`.sh`), SQL (`.sql`), HTML/CSS, Markdown (`.md`), plain text (`.txt`), and logs (`.log`).

Because comments are saved by default in OmniComment's extension-managed SQLite database (`"omnicomment.storage": "database"`), adding comments to source code, JSON, or configuration files **never modifies the file on disk** and never introduces syntax errors or dirty Git diffs.

### 4 Ways to Add a Comment in Any Text or Code File

1. **Selection CodeLens (`$(comment) Add Comment`)**: Highlight any text in any file—an inline **`💬 Add Comment`** CodeLens action appears directly above the first line of your selection. Click it to open the inline comment box.
2. **Gutter `+` Icon**: Hover or click the **`+`** icon in the editor line-number gutter on any line.
3. **Keyboard Shortcut**: Press `Ctrl+Shift+M` (Windows/Linux) or `Cmd+Shift+M` (macOS). If no text is selected, OmniComment automatically selects the word under the cursor or the current line.
4. **Right-Click Context Menu / Editor Title Bar**: Right-click selected text and choose **OmniComment: Add Comment**, or click the comment icon in the editor title bar.

### Cursor, Inline Thread & Decoration Architecture

- **Non-Destructive Highlighting**: Highlights are projected onto the editor using `vscode.window.createTextEditorDecorationType`. The underlying source file remains untouched on disk.
- **Collapsible Inline Comment Threads**: Every comment thread renders as an inline widget directly below the anchored line via VS Code's `CommentController` API, supporting nested replies (`inReplyTo`), one-click resolve/reopen, individual reply deletion, and zero-height collapse (`OmniComment: Collapse / Expand All Comments`).
- **Hover Tooltips**: Hovering over any highlighted span reveals a rich Markdown hover card displaying the author, timestamp, comment body, reply chain, and quick action links (`Reply`, `Resolve`, `Delete`).
- **Automatic File Version Tracking & Drift Re-Anchoring**: Each file save in `omnicomment.db` records `FileVersionInfo` (`fileHash` SHA-256, `fileSize`, `fileMtime`, `gitCommit`, `gitBlob`) and stamps new comments with `createdFileHash`. If the file is edited externally (e.g., `git pull` or a formatter), OmniComment automatically re-anchors `anchor.text` to its new line/column coordinates while preserving each comment's original `createdFileHash`.

---

## 3. Custom WYSIWYG Editors ("Markdown Editor" / Vditor)

When you open Markdown files using graphical WYSIWYG editors (such as the popular **Markdown Editor** extension `cweijan.vscode-office` powered by Vditor), OmniComment injects client assets to render inline comment zones directly beneath blocks.

### Bidirectional Bridge Architecture

```mermaid
sequenceDiagram
    participant VSCode as VS Code Extension Host
    participant Bridge as Webview Message Bridge
    participant Vditor as Vditor WYSIWYG Editor

    Note over VSCode,Vditor: Document Opened
    VSCode->>Bridge: Register office.markdown.queryOmniInlineState
    Bridge->>Vditor: Initialize omniAnnotations.js

    Note over Vditor: User clicks Comment or edits
    Vditor->>Bridge: emit omnicomment.editorCommentAction
    Bridge->>VSCode: Add Comment or Reply
    VSCode->>VSCode: Save to omnicomment.db SQLite store
    VSCode->>Vditor: syncFromExternalUpdate()
    Vditor->>Vditor: syncZonePositions() recalculates margins
```

### Dynamic Vertical Margin Reservation

In WYSIWYG mode, comments are positioned in an overlay layer (`.omni-inline-zones-layer`) above the content. To prevent the comment box from overlapping the following paragraph, OmniComment dynamically injects stylesheet rules:

```css
[data-omni-zone="omni-zone-0"] {
  margin-bottom: 142px !important;
}
```

When you collapse a comment thread via the chevron (`⌃`), the zone height drops to `0px` and the margin-bottom is removed, allowing text below to snap back smoothly!

### In-Situ Zone Events & Position Sync

- **ResizeObserver**: Automatically repositions all inline comment zones whenever the editor window is resized or panels are expanded.
- **Scroll Synchronization**: Zone positions are locked to the editor container's scroll offsets.
- **Auto-Focus**: Clicking any comment card in the sidebar immediately scrolls the WYSIWYG view to center on the target block.

---

## 4. PDF Viewer Mode (`vscode-pdf` & `vscode-office`)

OmniComment provides full interactive PDF annotation inside VS Code without modifying the binary `.pdf` file on disk.

### Supported PDF Extensions

OmniComment automatically instruments both of the most widely used VS Code PDF viewers via [`src/services/OfficeViewerInjector.ts`](../src/services/OfficeViewerInjector.ts) and [`media/pdfAnnotations.js`](../media/pdfAnnotations.js):

1. **`mathematic.vscode-pdf`** (`viewType: "pdf.view"`)
2. **`cweijan.vscode-office`** (`viewType: "cweijan.officeViewer"`)

### Text Highlights & Rectangular Region Annotations

- **Text Selection Highlight (`💬 Comment`)**: Select any text on a PDF page. A floating **`💬 Comment`** button appears near your selection. Click it (or press `Ctrl+Shift+M` / `Cmd+Shift+M`) to open an inline composer, enter your comment, and highlight the exact text lines on the PDF page.
- **Rectangular Region Annotation (`📐 Region comment`)**: Click **`📐 Region comment`** in the floating top-right OmniComment toolbar (or press `Ctrl+Shift+M` with no text selected to enter region-draw mode), then click and drag a rectangle over any figure, formula, chart, or table on any page.
- **Right-Margin Thread Cards & Mid-Thread Replies**: Comment threads appear in the right margin alongside their target page, supporting multi-turn replies (including replying to a specific message via `inReplyTo`), resolving/reopening, deleting individual replies or threads, and collapsing/expanding all cards.
- **Bidirectional Sidebar Navigation**: Clicking a PDF comment in the OmniComment Sidebar scrolls the PDF viewer directly to the annotated page and pulses the highlight box.

### Normalized Coordinate Storage in SQLite

PDF comments are always stored in `omnicomment.db` with `anchor.pdf` coordinates normalized to `[0, 1]` relative to each page's width and height, ensuring highlights stay aligned across zoom levels and window resizes:

```json
{
  "anchor": {
    "text": "Theorem 2.1",
    "startLine": 1,
    "startChar": 0,
    "endLine": 1,
    "endChar": 11,
    "pdf": {
      "page": 2,
      "kind": "text",
      "rects": [
        { "x": 0.12, "y": 0.25, "w": 0.75, "h": 0.04 }
      ]
    }
  }
}
```

---

## 5. Jupyter Notebooks (`.ipynb`)

OmniComment supports annotating both **Markdown Documentation Cells** and **Executable Code Cells** in Jupyter Notebooks:

```
┌─────────────────────────────────────────────────────────────┐
│ [Markdown Cell]                                             │
│ # Step 1: Data Preprocessing                                │
│ We normalize the training tensors to [-1, 1] range.         │
│   ┌─ 💬 @MLReviewer: Check for division by zero std dev ───┐│
│   └────────────────────────────────────────────────────────┘│
├─────────────────────────────────────────────────────────────┤
│ [Code Cell]                                                 │
│ def normalize(x):                                           │
│     return (x - x.mean()) / x.std()                         │
└─────────────────────────────────────────────────────────────┘
```

### Notebook Specifics:

- **Cell Metadata Anchoring**: Anchors operate inside `vscode-notebook-cell` documents with full CodeLens, gutter `+`, and inline thread support.
- **Clean Execution Output**: Because comments are stored in `omnicomment.db`, running `Execute All Cells` or committing `.ipynb` files is never disrupted by comment metadata.

---

## 6. Git Diff & SCM Review Mode (Split & Unified)

OmniComment provides first-class support for code review within VS Code's Git diff viewers:

### Automatic `git:` ↔ `file:` URI Canonicalization

When you open a file from the Source Control (SCM) sidebar, VS Code opens a side-by-side or inline diff editor where the original side uses the `git:` URI scheme and the modified side uses the `file:` URI scheme.

OmniComment's [`CommentService.toCanonicalStoreKey()`](../src/services/CommentService.ts) automatically canonicalizes `git:` URIs (extracting the underlying `fsPath` from the `git:` query payload or URI path) to the working-tree `file://` URI. As a result:

- Comments added on either side of a **Git Diff view** are saved under the same `file://` key in `omnicomment.db`.
- Switching between the Git Diff view and the normal file editor shows the exact same comment threads immediately.

---

## 7. Split Panes, External CLI/MCP & Multi-Window Synchronization

Developers often open the same document in split panes (e.g. Markdown source on the left, WYSIWYG or preview on the right) or run external AI agents (`bin/omnicomment` CLI or `bin/omnicomment-mcp` MCP server) in a terminal while viewing the file in VS Code:

```
┌──────────────────────────────┬──────────────────────────────┐
│ Left: TextEditor (Source)    │ Right: Vditor / PDF Viewer   │
│ 1 # Architecture             │ # Architecture               │
│ 2 The controller embeds...   │ The controller embeds...     │
│                              │   ┌─ 💬 Inline Zone ────────┐│
│                              │   └─────────────────────────┘│
└──────────────────────────────┴──────────────────────────────┘
```

### Synchronization Invariants:

1. **Zero Lag Across Split Panes**: When you add, edit, or resolve a comment in the left pane, the right pane updates its inline zones via `syncFromExternalUpdate()`.
2. **Live External CLI / MCP Sync (`omnicomment.sync.json`)**: When an external agent posts, replies, resolves, or deletes a comment via `bin/omnicomment` or `bin/omnicomment-mcp`, it writes a lightweight signal file (`omnicomment.sync.json`) next to `omnicomment.db`. The running VS Code extension detects the change via `fs.watch`, reloads the SQLite store, and refreshes all open TextEditors, WYSIWYG editors, PDF viewers, and the Sidebar in real time.
3. **Cursor Safety**: Background updates do not steal focus or alter cursor selection in the active editor.

---

## 8. Comprehensive Keyboard Shortcuts & Commands

### Default Keyboard Shortcuts

| Shortcut (macOS)   | Shortcut (Windows/Linux) | Action                                              | Command ID                    |
| :----------------- | :----------------------- | :-------------------------------------------------- | :---------------------------- |
| `Cmd + Shift + M`  | `Ctrl + Shift + M`       | Add Comment to selection / word / line / PDF region | `omnicomment.addComment`      |
| `Cmd + Enter`      | `Ctrl + Enter`           | Submit comment or reply in inline widget / sidebar  | —                             |
| `Escape`           | `Escape`                 | Cancel active comment or region selection           | —                             |

---

### Command Palette Actions (`Ctrl+Shift+P` / `Cmd+Shift+P`)

| Command Label                                    | Command ID                                  | Description                                                       |
| :----------------------------------------------- | :------------------------------------------ | :---------------------------------------------------------------- |
| `OmniComment: Add Comment`                       | `omnicomment.addComment`                    | Prompts for comment text and attaches to current selection        |
| `OmniComment: Toggle Comments Sidebar`           | `omnicomment.toggleSidebar`                 | Opens or focuses the OmniComment sidebar panel                    |
| `OmniComment: Collapse / Expand All Comments`    | `omnicomment.toggleCollapseAllComments`     | Toggles zero-height collapse for all inline comment threads       |
| `OmniComment: Export Comments to File`           | `omnicomment.exportCommentsToFile`          | Exports SQLite comments into an in-file `<!-- omnicomment -->` block |
| `OmniComment: Import Comments from File to Database` | `omnicomment.importCommentsFromFile`    | Imports an in-file `<!-- omnicomment -->` block into `omnicomment.db` and cleans the file |
| `OmniComment: Apply Preset Configuration...`     | `omnicomment.applyPreset`                   | Interactive selector for built-in configuration presets           |

<!-- omnicomment
{
  "version": 2,
  "comments": [
    {
      "id": "56c6fe62-fc4a-4361-a800-f55a79715ed5",
      "anchor": {
        "text": "Bidirectional Bridge Architecture",
        "startLine": 115,
        "startChar": 4,
        "endLine": 115,
        "endChar": 37
      },
      "content": "This mermaid diagram could not be rendered in browser, showing \"Syntax error in text mermaid version 10.9.8\", please fix it",
      "author": "Hui Peng",
      "createdAt": "2026-10-29T07:03:22.535Z",
      "resolved": true,
      "updatedAt": "2026-11-03T19:08:00.000Z",
      "replies": [
        {
          "id": "reply-fix-mermaid-modes-guide",
          "content": "Fixed! Removed literal `\\n` escapes inside flowchart node labels and unescaped quotes in sequenceDiagram messages so Mermaid 10.9.8 renders both diagrams cleanly.",
          "author": "Jetski",
          "createdAt": "2026-11-03T19:08:00.000Z"
        }
      ]
    }
  ]
}
-->
