# OmniComment - Universal Comments & Annotations

[![Version](https://img.shields.io/badge/version-0.3.25-blue.svg?style=flat-square)](https://github.com/benquike/OmniComment)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg?style=flat-square)](LICENSE)
[![VS Code](https://img.shields.io/badge/VS%20Code-^1.85.0-007ACC.svg?style=flat-square&logo=visual-studio-code)](https://marketplace.visualstudio.com/items?itemName=benquike.omnicomment)
[![Open VSX](https://img.shields.io/badge/Open%20VSX-benquike.omnicomment-a60ee5.svg?style=flat-square&logo=eclipseide)](https://open-vsx.org/extension/benquike/omnicomment)
[![Buy Me A Coffee](https://img.shields.io/badge/Buy%20Me%20A%20Coffee-FFDD00?style=flat-square&logo=buy-me-a-coffee&logoColor=black)](https://www.buymeacoffee.com/benquike)

**The universal human-in-the-loop review layer for VS Code, Cursor, Windsurf, and AI agents.** Comment on **code, Git diffs, Markdown, PDFs, EPUBs, images, Word/Excel/PowerPoint, and audio/video** with voice notes, live transcription, stylus ink, and LaTeX math — and hand any thread to an AI coding agent via MCP, CLI, or 1-click prompt copy.

## See It in Action

| Universal Review (PDF, Image Region & Video) | Voice Notes, Stylus Ink & LaTeX Math | AI Agent MCP Review Loop |
| :---: | :---: | :---: |
| ![Universal Comments Demo](media/demos/demo-1-universal-comments.gif) | ![Voice Ink Math Demo](media/demos/demo-2-voice-ink-math.gif) | ![AI Agent MCP Demo](media/demos/demo-3-ai-agent-mcp.gif) |

## Key Highlights

- **Universal Multi-Surface & All-File Support**:
  - **Code, Diffs, Markdown & Notebooks**: Standard text/code editors on **any language**, Git side-by-side & inline diffs (`git:` URI canonicalization), Jupyter Notebook cells (`.ipynb`), WYSIWYG Markdown (`cweijan.vscode-office` / Vditor), and VS Code Markdown preview.
  - **PDF, EPUB, Images, Office & Audio/Video**: PDF viewers (`mathematic.vscode-pdf`, `tomoki1207.pdf`, `cweijan.vscode-office`) with text highlights, region boxes, stylus ink, and XFDF export/import; EPUB books; Image region & stylus annotator (`omnicomment.imageViewer`); Office (`.docx`/`.xlsx`/`.pptx`) overlay; and Audio/Video timeline commenting (`omnicomment.mediaViewer`).
  - **Voice Notes + Live Transcription + LaTeX**: Inline voice recording (`🎙`), host OS mic fallback, optional SpeechRecognition transcript, and `$...$` / `$$...$$` math rendering + handwriting math pad.
  - **Web & Browser**: Zero-dependency `<omni-comment>` web component and Chrome Manifest V3 extension.
- **First-Class AI Agent Accessibility (4 Surfaces + 1-Click Prompt)**:
  - **1-Click Agent Handoff**: Click the sparkle (`✨`) icon on any comment or run **OmniComment: Copy Comment Thread Prompt for AI Agent**; run **OmniComment: Copy MCP Server Config** to connect Claude, Cursor, or VS Code in seconds.
  - **Git-Friendly Team Sharing & Review Navigation**: Export/merge `.omnicomment/comments.json` for PR branches, and step through unresolved threads with `Alt+]` / `Alt+[`.
  - **VS Code Extension Host Commands**: `omnicomment.agent.*` (`listFiles`, `getComments`, `getFileVersion`, `postComment`, `replyComment`, `resolveComment`, `deleteComment`).
  - **Standalone CLI (`bin/omnicomment`)**: Zero-dependency CLI with automatic workspace SQLite discovery (`~/.config/omnicomment/workspaces.json`) and live VS Code UI sync (`omnicomment.sync.json`).
  - **MCP Server (`bin/omnicomment-mcp`)**: Stdio JSON-RPC 2.0 server exposing 7 `omnicomment_*` tools for Claude Code, Claude Desktop, Cursor, and VS Code.
  - **Agent Skill ([`skills/omnicomment/SKILL.md`](skills/omnicomment/SKILL.md))**: Ready-to-load workflow instructions for autonomous coding agents.
- **Ready-to-Use Preset Configurations**:
  - One-click configuration switching between `documentation-site`, `git-file-review`, `browser-annotator`, `team-collaboration`, and `ai-agent-reviewer`.
- **Clean Extension-Managed SQLite Storage with File Version Tracking**:
  - Stored by default in an extension-managed SQLite database (`omnicomment.db`, schema v2) so workspace files stay 100% clean on disk (no dirty indicator, no unwanted git diffs), with SHA-256 / Git commit / Git blob version fingerprinting (`FileVersionInfo`), per-comment `createdFileHash`, and automatic fuzzy re-anchoring when files change externally—or optionally exported in-file (`<!-- omnicomment ... -->`).

---

## Supported VS Code Editor Modes & File Types

OmniComment works out of the box across **all editor modes and all file types** without requiring per-language configuration:

| Editor Mode | File Types Supported | How to Add Comments | Where Comments Render & Persist |
| :--- | :--- | :--- | :--- |
| **Standard Text / Code Editor** (`file:`) | **All text & code files** (`.py`, `.ts`, `.tsx`, `.js`, `.cc`, `.h`, `.go`, `.rs`, `.java`, `.json`, `.yaml`, `.toml`, `.html`, `.css`, `.sh`, `.sql`, `.md`, `.txt`, `.log`, `.skill`, etc.) | Select text → click the **`$(comment) Add Comment`** CodeLens above the selection, click the gutter **`+`** icon, right-click → **OmniComment: Add Comment**, or press `Ctrl+Shift+M` / `Cmd+Shift+M` | Highlighted text range, collapsible inline comment thread widget below the line, hover card, and OmniComment Sidebar (`omnicomment.db`) |
| **Git Diff View** (Side-by-Side & Inline, `git:` ↔ `file:`) | **All tracked files** | Select text or click gutter **`+`** on either the original or modified side | Canonicalized to the working-tree `file://` URI so comments added in a diff view immediately appear in the normal editor and vice versa |
| **Jupyter Notebook Editor** (`vscode-notebook-cell:`) | `.ipynb` (Code & Markdown cells) | Select text inside any cell → `Ctrl+Shift+M` / CodeLens / gutter **`+`** | Inline comment widget inside the cell and Sidebar |
| **WYSIWYG Markdown Editor** (`cweijan.markdownViewer`, `office.markdown.preview`) | `.md`, `.markdown` | Select text → floating **Comment** chip or `Ctrl+Shift+M` | In-situ inline comment zones beneath Markdown blocks + Sidebar |
| **VS Code Built-in Markdown Preview** | `.md`, `.markdown` | Live-synced with source/WYSIWYG comments | Highlighted spans with hover tooltips and comment badges |
| **PDF Viewer (`mathematic.vscode-pdf`, `tomoki1207.pdf` & `cweijan.vscode-office`)** (`pdf.view`, `pdf.preview`, `cweijan.officeViewer`) | `.pdf` | Select PDF text → click **`💬 Comment`**, or click **`📐 Region comment`** in the top-right toolbar and drag a rectangle | Page-relative `[0, 1]` highlight overlays, right-margin thread cards with mid-thread reply/resolve/delete, and Sidebar (`omnicomment.db`) |

---

## Screenshots

### 1. In-Editor Comment Threads & Sidebar Navigation

Interactive sidebar listing active and resolved comment threads, author attributions, thumbs-up counters, two-way cursor synchronization, and gutter comment indicators.

![Comment Sidebar & Editor Highlights](media/screenshot1.png)

### 2. In-Situ Dynamic Annotation Zones (WYSIWYG & TextEditor)

Comments embed directly beneath the annotated block with resolution workflows, collapsible threaded responses, and quick reply actions.

![In-Situ Inline Comment Widget](media/screenshot-inline-widget.png)

### 3. Live Markdown Preview Highlighting

In-situ highlight rendering in the VS Code Markdown preview with hover tooltips, comment count badges, and reaction indicators.

![Markdown Preview Highlighting](media/preview-screenshot.png)

### 4. One-Click Configuration Presets

Quickly switch between pre-configured operational profiles via the VS Code Command Palette (`OmniComment: Apply Preset Configuration...`).

![Configuration Presets](media/screenshot-presets.png)

### 5. Autonomous AI Agent Review & Suggestion Diff

Headless Agent APIs (`omnicomment.agent.*`) empower automated review agents to post structured feedback and code suggestions directly into the editor.

![AI Agent Review & Suggestion Diff](media/screenshot-agent-review.png)

---

## Features

- **Inline Annotation Zones**: Comments attach directly under the annotated block or line, collapsing cleanly to 0 height when folded.
- **Smart Text Selection**: Automatically selects the word at the cursor or the entire line if no text is highlighted.
- **Comment Sidebar**: Dedicated collapsible panel showing all comments with instant jump-to-location.
- **Threaded Replies & Discussions**: Nested reply chains with timestamps and Git author attribution.
- **Resolution Workflow**: Mark comments as resolved with one click; toggle display between active and resolved threads.
- **Reactions & Thumbs Up**: React to comments and replies with author tracking.
- **Fuzzy Anchor Recovery**: Robust re-anchoring when the underlying document text changes or moves.

---

## Built-in Configuration Presets

OmniComment provides 5 purpose-built presets to minimize configuration effort:

| Preset                 | Target Use Case                    | UI Density & Features                                            |
| :--------------------- | :--------------------------------- | :--------------------------------------------------------------- |
| `default`              | Standard VS Code editing           | Balanced inline chips and sidebar panel                          |
| `documentation-site`   | Public docs, Docusaurus, VitePress | Floating bubbles, lightweight chips, non-distracting reading     |
| `git-file-review`      | Code reviews and git diffs         | Line-level anchoring, side-by-side threads, strict diff tracking |
| `browser-annotator`    | Chrome extension / Web research    | High-contrast highlights, floating thread overlay, browser sync  |
| `team-collaboration`   | Engineering teams                  | Full avatar badges, reaction counters, multi-user resolution     |
| `ai-agent-reviewer`    | AI agent workflows                 | Agent badges, automated check hooks, structured JSON output      |

To switch presets:

1. Run `OmniComment: Apply Preset Configuration...` (`omnicomment.applyPreset`) from the Command Palette.
2. Or set `"omnicomment.preset": "ai-agent-reviewer"` in your VS Code `settings.json`.

---

## Programmatic Agent APIs

OmniComment exposes first-class VS Code commands for autonomous AI agents and automated scripting:

### 1. Retrieve Comments (`omnicomment.agent.getComments`)

Works for **any** commented file (Markdown, plain text, code, or **PDF**), whether open in the active tab or referenced by file path / URI:

```typescript
// Read comments for the currently active editor or PDF viewer tab:
const activeComments = await vscode.commands.executeCommand('omnicomment.agent.getComments', {
  includeResolved: true
});

// Read comments for a specific file (including a PDF) by path or file:// URI:
const pdfComments = await vscode.commands.executeCommand('omnicomment.agent.getComments', {
  uri: '/abs/path/to/paper.pdf', // or 'file:///abs/path/to/paper.pdf'
  includeResolved: false         // Only unresolved threads (default: true)
});

// Read comments together with file version & drift/staleness status:
const versionStatus = await vscode.commands.executeCommand('omnicomment.agent.getFileVersion', {
  uri: '/abs/path/to/paper.pdf'
});
// versionStatus => { uri, storedVersion, currentVersion, isFileModifiedSinceLastSave, updatedAt, comments }
```

### 2. Post a New Comment (`omnicomment.agent.postComment`)

```typescript
const comment = await vscode.commands.executeCommand('omnicomment.agent.postComment', {
  uri?: string | vscode.Uri,
  anchorText: 'function calculateTax()',
  content: 'Consider checking for zero taxable income before computing rate.',
  author?: 'CodeReviewAgent'
});
```

### 3. Reply to a Thread (`omnicomment.agent.replyComment`)

Works on both text/Markdown documents and **PDF** comment threads. Pass `inReplyTo` to reply to a specific message in the middle of a thread (root `comment.id` or an earlier `reply.id`):

```typescript
const reply = await vscode.commands.executeCommand('omnicomment.agent.replyComment', {
  uri?: string | vscode.Uri,      // e.g. '/abs/path/to/paper.pdf'
  commentId: 'comment-uuid-here',
  content: 'Fixed in commit 4b2f1a.',
  author?: 'Developer',
  inReplyTo?: 'target-comment-or-reply-id'
});
```

### 4. Resolve or Reopen a Thread (`omnicomment.agent.resolveComment`)

```typescript
const updated = await vscode.commands.executeCommand('omnicomment.agent.resolveComment', {
  uri?: string | vscode.Uri,      // Works for text, Markdown, and PDF files
  commentId: 'comment-uuid-here',
  resolved: true                  // true = resolved, false = open, omitted = toggle
});
```

### 5. Delete a Comment or Reply (`omnicomment.agent.deleteComment`)

```typescript
const result = await vscode.commands.executeCommand('omnicomment.agent.deleteComment', {
  uri?: string | vscode.Uri,
  commentId: 'comment-uuid-here',
  replyId?: 'optional-reply-uuid-to-delete-only-one-reply'
});
```

### 6. External Agent CLI (`bin/omnicomment`) & Live VS Code Sync

External AI agents (Claude Code, Cursor, Codex, CI scripts) running **outside** the VS Code process can read, post, reply to, resolve, and delete comments on any text, Markdown, or PDF file using the installed `omnicomment` CLI (`~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment` or `~/.vscode-server/extensions/benquike.omnicomment-0.3.8/bin/omnicomment`):

- **Automatic Workspace DB Discovery**: OmniComment maintains `~/.config/omnicomment/workspaces.json` (and scans `~/.vscode-server/data/User/workspaceStorage` and `~/.config/Code/User/workspaceStorage` as fallback) so you only pass the file path—no need to look up VS Code's workspace hash.
- **Live VS Code UI Sync**: Every external mutation writes `omnicomment.sync.json` alongside `omnicomment.db`. An active `fs.watch` listener inside the VS Code extension immediately reloads the SQLite store and refreshes open text editors, Markdown editors, PDF viewers, and the sidebar in real time.

```bash
OMNICOMMENT=~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment

# List all files with stored comments in a workspace:
$OMNICOMMENT list --workspace /path/to/repo

# Read comments for a file (JSON, LLM prompt block, or ANSI TUI):
$OMNICOMMENT get /path/to/repo/notes.md
$OMNICOMMENT get /path/to/repo/notes.md --unresolved --format llm
$OMNICOMMENT version /path/to/repo/paper.pdf

# Post a comment on a text/Markdown file (by anchor text or 1-based line):
$OMNICOMMENT post /path/to/repo/notes.md \
  --anchor "important invariant" \
  --content "Please document why this invariant holds." \
  --author "agent"

# Post a comment on a PDF file (by 1-based page and optional x,y,w,h rect):
$OMNICOMMENT post /path/to/repo/paper.pdf \
  --page 2 \
  --rect "0.12,0.25,0.75,0.04" \
  --anchor "Theorem 2.1" \
  --content "Double-check the constant factor."

# Reply to a thread (or a specific mid-thread comment/reply via --in-reply-to):
$OMNICOMMENT reply /path/to/repo/notes.md \
  --id "<comment-id>" \
  --in-reply-to "<reply-or-comment-id>" \
  --content "Addressed in the latest commit."

# Resolve or reopen a comment thread:
$OMNICOMMENT resolve /path/to/repo/notes.md --id "<comment-id>"
$OMNICOMMENT resolve /path/to/repo/notes.md --id "<comment-id>" --reopen

# Delete a whole comment thread or a single reply:
$OMNICOMMENT delete /path/to/repo/notes.md --id "<comment-id>" --reply-id "<reply-id>"
$OMNICOMMENT delete /path/to/repo/notes.md --id "<comment-id>"
```

### 7. MCP Server (`bin/omnicomment-mcp`) & Agent Skill ([`SKILL.md`](SKILL.md))

OmniComment ships a zero-dependency **Model Context Protocol (MCP)** stdio server (`~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp`) and an **Agent Skill** ([`SKILL.md`](SKILL.md) / [`skills/omnicomment/SKILL.md`](skills/omnicomment/SKILL.md)).

#### Installing the Agent Skill (`SKILL.md`)

```bash
# Antigravity (Global User scope or Workspace .agent/skills scope):
mkdir -p ~/.gemini/antigravity/skills/omnicomment
cp ~/.vscode/extensions/benquike.omnicomment-0.3.8/SKILL.md ~/.gemini/antigravity/skills/omnicomment/SKILL.md
# Or for a single workspace:
mkdir -p .agent/skills/omnicomment
cp ~/.vscode/extensions/benquike.omnicomment-0.3.8/SKILL.md .agent/skills/omnicomment/SKILL.md

# Claude Code:
mkdir -p ~/.claude/skills/omnicomment
cp ~/.vscode/extensions/benquike.omnicomment-0.3.8/SKILL.md ~/.claude/skills/omnicomment/SKILL.md
```

#### Configuring the MCP Server

| Client | Configuration File / Command |
| :--- | :--- |
| **Antigravity** | `~/.gemini/antigravity/mcp_config.json` (under `"mcpServers"`, or via **Agent Panel → `...` → MCP Servers → Manage MCP Servers → View raw config**) |
| **Claude Code** | `claude mcp add --scope user omnicomment -- node ~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp` (or `.mcp.json` / `~/.claude.json`) |
| **Claude Desktop** | `~/.config/Claude/claude_desktop_config.json` (Linux) or `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) |
| **Cursor** | `~/.cursor/mcp.json` or `.cursor/mcp.json` |
| **VS Code** | `.vscode/mcp.json` (under `"servers"`) |

**Standard `mcpServers` JSON (`~/.gemini/antigravity/mcp_config.json`, `.mcp.json`, `~/.cursor/mcp.json`, `claude_desktop_config.json`):**
```json
{
  "mcpServers": {
    "omnicomment": {
      "command": "node",
      "args": ["/home/<user>/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp"]
    }
  }
}
```
*(In a Remote-SSH workspace, point `args` to `/home/<user>/.vscode-server/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp`.)*

**VS Code `.vscode/mcp.json`:**
```json
{
  "servers": {
    "omnicomment": {
      "type": "stdio",
      "command": "node",
      "args": ["/home/<user>/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp"]
    }
  }
}
```

#### Exposed MCP Tools (7 Tools)
- `omnicomment_list_files` — List all files in the workspace SQLite database with open/resolved counts and version status.
- `omnicomment_get_comments` — Read comments and file version drift status for any code, Markdown, plain text, or PDF file.
- `omnicomment_get_file_version` — Inspect `storedVersion` vs. `currentVersion` (`fileHash` SHA-256, `fileSize`, `fileMtime`, `gitCommit`, `gitBlob`).
- `omnicomment_post_comment` — Post a comment on any text/code/Markdown file (by `anchorText` or 1-based `line`) or PDF (by `page` and optional normalized `rects`).
- `omnicomment_reply_comment` — Reply to a thread (or a specific mid-thread message via `inReplyTo`).
- `omnicomment_resolve_comment` — Resolve, reopen, or toggle a comment thread.
- `omnicomment_delete_comment` — Delete an entire thread or a single reply (`replyId`).

### 8. Reading Comments Directly from SQLite (Python / Node.js / `sqlite3`)

Outside VS Code, any tool or script can read comments directly from OmniComment's SQLite database (`omnicomment.db`, WAL mode, read-safe while VS Code is running):

- **Workspace open in VS Code**:
  `~/.config/Code/User/workspaceStorage/<workspace-hash>/benquike.omnicomment/omnicomment.db`
- **Single file opened without a workspace folder**:
  `~/.config/Code/User/globalStorage/benquike.omnicomment/no-workspace/omnicomment.db`
  *(On macOS use `~/Library/Application Support/Code/User/...`; on Windows use `%APPDATA%\Code\User\...`.)*

**Node.js (built-in `node:sqlite`, zero dependencies):**
```javascript
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/path/to/omnicomment.db');

// Read comments + version fingerprint for a specific file URI:
const row = db
  .prepare(
    'SELECT comments, file_hash, file_size, file_mtime, git_commit, git_blob, updated_at FROM file_comments WHERE file_key = ?'
  )
  .get('file:///abs/path/to/paper.pdf');
const comments = row ? JSON.parse(row.comments) : [];
console.log(row?.file_hash, comments);
```

**Python (`sqlite3` standard library):**
```python
import json, sqlite3

conn = sqlite3.connect("/path/to/omnicomment.db")
for file_key, raw_comments, file_hash, git_commit, updated_at in conn.execute(
    "SELECT file_key, comments, file_hash, git_commit, updated_at FROM file_comments"
):
    comments = json.loads(raw_comments)
    print(file_key, f"sha256={file_hash[:12]}", len(comments), "threads")
```

**Shell (`sqlite3` CLI + `jq`):**
```bash
sqlite3 ~/.config/Code/User/globalStorage/benquike.omnicomment/no-workspace/omnicomment.db \
  "SELECT file_key, file_hash, file_size, git_commit, comments FROM file_comments;"
```

---

## Keyboard Shortcuts

| Shortcut                           | Action                                             |
| ---------------------------------- | -------------------------------------------------- |
| `Ctrl+Enter` / `Cmd+Enter`     | Add comment to selection (or submit inside comment box) |
| `Ctrl+Shift+M` / `Cmd+Shift+M` | Add comment to selection or word at cursor         |
| `Escape`                         | Cancel editing or dismiss active comment form      |

---

## Storage Specification

### 1. Extension-Managed SQLite Database (`"omnicomment.storage": "database"`, default)

By default, OmniComment stores comments in an extension-managed SQLite database (`omnicomment.db`) inside VS Code's private storage directory so commented files stay completely clean on disk (no dirty editor indicator, no git diffs).

#### SQLite Schema (`omnicomment.db`, Schema Version 2)

```sql
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE file_comments (
  file_key   TEXT PRIMARY KEY,              -- Document URI string, e.g. "file:///abs/path/to/paper.pdf"
  comments   TEXT NOT NULL,                 -- JSON-serialized Comment[] array
  file_hash  TEXT NOT NULL DEFAULT '',      -- SHA-256 hex digest of the file when comments were saved
  file_size  INTEGER NOT NULL DEFAULT 0,    -- File size in bytes
  file_mtime TEXT,                          -- File last-modified timestamp on disk (ISO-8601)
  git_commit TEXT,                          -- Git HEAD commit SHA if inside a Git repository
  git_blob   TEXT,                          -- Git blob SHA-1 ("git hash-object") of the file content
  updated_at TEXT NOT NULL                  -- ISO 8601 timestamp of last write
);
```

- **File Version Tracking & Carry-Forward**:
  - Every `file_comments` row stores the current file version fingerprint (`file_hash`, `file_size`, `file_mtime`, `git_commit`, `git_blob`), and each individual `Comment` records `createdFileHash` (and `fileVersion`) for the exact version of the file it was originally written on.
  - When a text or Markdown file is modified externally (`storedVersion.fileHash !== currentVersion.fileHash`), OmniComment carries existing comments forward by re-anchoring `anchor.text` in the updated document while preserving each comment's original `createdFileHash`.
- When a file is renamed or moved inside VS Code, OmniComment automatically updates its `file_key` in `file_comments`.
- When all comments on a file are deleted, its row is removed from `file_comments`.

#### How PDF Comments Are Saved

PDF files are binary documents opened in custom editors (`mathematic.vscode-pdf` / `pdf.view` or `cweijan.vscode-office` / `cweijan.officeViewer`), so **PDF comments are always saved in `omnicomment.db`** (keyed by the PDF's `file://` URI), regardless of the `omnicomment.storage` setting. The PDF file itself is never modified.

Each PDF comment uses the same `Comment` structure as text comments, with an additional `anchor.pdf` object that stores **page-relative normalized coordinates (`0..1`)** so highlights and region boxes survive zoom and rotation:

```json
[
  {
    "id": "b7c0d2a0-4e3a-4c6e-9c1a-8f5b9e2d1001",
    "anchor": {
      "text": "The cache layer needs a lock",
      "startLine": 0,
      "startChar": 0,
      "endLine": 0,
      "endChar": 0,
      "pdf": {
        "page": 1,
        "kind": "text",
        "rects": [
          { "x": 0.1176, "y": 0.1389, "w": 0.1842, "h": 0.0227 }
        ]
      }
    },
    "content": "Which lock? A mutex or an RW lock?",
    "author": "alex",
    "createdAt": "2026-11-02T12:00:00.000Z",
    "replies": [
      {
        "id": "r-91f2a3",
        "content": "A mutex is enough here",
        "author": "sam",
        "createdAt": "2026-11-02T12:02:00.000Z",
        "inReplyTo": "b7c0d2a0-4e3a-4c6e-9c1a-8f5b9e2d1001"
      }
    ]
  },
  {
    "id": "c4e91f88-1d2b-4a90-8b77-123456789abc",
    "anchor": {
      "text": "[Region on page 1]",
      "startLine": 0,
      "startChar": 0,
      "endLine": 0,
      "endChar": 0,
      "pdf": {
        "page": 1,
        "kind": "region",
        "rects": [
          { "x": 0.15, "y": 0.50, "w": 0.32, "h": 0.12 }
        ]
      }
    },
    "content": "This figure area needs a caption",
    "author": "alex",
    "createdAt": "2026-11-02T12:01:00.000Z"
  }
]
```

| Field | Type | Description |
| :--- | :--- | :--- |
| `anchor.text` | `string` | Selected text snippet, or `"[Region on page N]"` for rectangular region comments |
| `anchor.startLine` / `endLine` | `number` | `0`-based page index (`page - 1`) for compatibility with line-based views |
| `anchor.pdf.page` | `number` | `1`-based PDF page number |
| `anchor.pdf.kind` | `'text' \| 'region'` | `'text'` for text-selection highlights; `'region'` for drawn rectangular boxes |
| `anchor.pdf.rects` | `Array<{x, y, w, h}>` | Bounding boxes normalized to `[0, 1]` relative to the page's width and height |

### 2. In-File HTML Comment Block (`"omnicomment.storage": "inFile"` or `omnicomment.exportCommentsToFile`)

For text/Markdown files, you can optionally store or export comments directly inside the document in an HTML comment block at the end of the file (via `"omnicomment.storage": "inFile"` or the `OmniComment: Export Comments to File` command):

```markdown
<!-- omnicomment
{
  "version": 2,
  "comments": [
    {
      "id": "5c903516-cf11-444e-9581-567a37228917",
      "anchor": {
        "text": "Universal commenting, inline highlight, and thread annotation system",
        "startLine": 2,
        "startChar": 0,
        "endLine": 2,
        "endChar": 70
      },
      "content": "Add integration test for browser extension web components.",
      "author": "agent-reviewer",
      "createdAt": "2026-10-28T12:00:00.000Z",
      "resolved": false,
      "replies": []
    }
  ]
}
-->
```

---

## Building & Packaging (VS Code Extension, Chrome Extension, Web Module Component)

OmniComment can be built from a single repository into three deployment targets:

| Target | Build Command | Output Artifact / Directory |
| :--- | :--- | :--- |
| **1. VS Code Extension (`.vsix`)** | `npm run build:vscode` | `omnicomment-0.3.8.vsix` (`out/extension.js`, `bin/omnicomment`, `bin/omnicomment-mcp`) |
| **2. Chrome Extension (Manifest V3)** | `npm run build:chrome` | `dist/chrome-extension/` (`manifest.json`, `background.js`, `contentScript.js`, `popup.html`) |
| **3. Web Module Component (`<omni-comment>`)** | `npm run build:web` | `dist/web/omnicomment-web.js` (IIFE), `dist/web/omnicomment-web.esm.js` (ESM), `dist/web/omnicomment-web.css` |
| **All Targets** | `npm run build:all` | Compiles TypeScript (`out/`) + builds `dist/web/` and `dist/chrome-extension/` |

### 1. Building & Installing the VS Code Extension (`.vsix`)

```bash
# 1. Install dependencies and compile TypeScript to out/
npm install
npm run compile

# 2. Package the VSIX archive
npm run build:vscode
# (Equivalent to: npx --yes @vscode/vsce package --allow-missing-repository -o omnicomment-0.3.8.vsix)

# 3. Install into local VS Code
code --install-extension omnicomment-0.3.8.vsix --force
```

### 2. Building & Loading the Chrome Extension (Manifest V3)

```bash
# Build the unpacked Manifest V3 Chrome Extension into dist/chrome-extension/
npm run build:chrome
```

To load in Google Chrome / Chromium / Brave / Edge:
1. Open `chrome://extensions/` in your browser.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `dist/chrome-extension/` directory.
4. *(Optional)* Click the **OmniComment** toolbar icon and enter your Python SQLite Server URL (e.g. `http://localhost:8000`) to persist browser annotations directly into SQLite instead of local browser storage.

### 3. Building the Web Module Component (`<omni-comment>`)

```bash
# Build the standalone Web Component & ES Module bundle into dist/web/
npm run build:web
```

This produces:
- `dist/web/omnicomment-web.js` — Zero-dependency browser bundle registering `<omni-comment>` and `window.initOmniComment()`.
- `dist/web/omnicomment-web.esm.js` — Standard ES Module exporting `initOmniComment` and `OmniCommentElement` for Vite / Webpack / Next.js / Rollup.
- `dist/web/omnicomment-web.css` — Stylesheet for text highlights, the floating **`💬 Add Comment`** selection chip, and the inline comment composer box.

---

## How to Embed OmniComment into a Web App

You can embed OmniComment into any web application using **either** the declarative `<omni-comment>` custom HTML element **or** the programmatic `initOmniComment()` JavaScript/TypeScript API.

### Method 1: Declarative `<omni-comment>` Custom Element (HTML / Static Sites / Server-Rendered Apps)

Include `omnicomment-web.css` and `omnicomment-web.js`, wrap your annotatable content in any selector (e.g. `#article-content`), and drop `<omni-comment>` onto the page:

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <link rel="stylesheet" href="/omnicomment-web.css" />
</head>
<body>
  <!-- 1. The content container users can highlight and comment on -->
  <article id="article-content">
    <h1>System Design Proposal</h1>
    <p>Select any text in this article to open the inline comment box.</p>
  </article>

  <!-- 2. Declarative <omni-comment> Web Component -->
  <omni-comment
    target="#article-content"
    document-id="system-design-v1"
    preset="team-collaboration"
    storage="rest"
    api-endpoint="http://localhost:8000/api/documents/system-design-v1/comments"
    author="Alice"
  ></omni-comment>

  <!-- 3. Load Web Component bundle -->
  <script src="/omnicomment-web.js"></script>
</body>
</html>
```

### Method 2: Programmatic ES Module API (`initOmniComment`) for SPAs (React, Vue, Svelte, Angular)

```javascript
import { initOmniComment } from './dist/web/omnicomment-web.esm.js';
import './dist/web/omnicomment-web.css';

const omni = initOmniComment({
  target: '#article-content',
  documentId: 'system-design-v1',
  author: 'Alice',
  preset: 'team-collaboration',
  storage: {
    type: 'rest',
    endpoint: 'http://localhost:8000/api/documents/system-design-v1/comments',
    headers: {
      'Content-Type': 'application/json'
    }
  },
  panelContainer: document.getElementById('comments-sidebar'),
  onCommentAdded: (comment) => console.log('Saved to SQLite:', comment),
  onCommentResolved: (commentId) => console.log('Resolved thread:', commentId)
});

// Clean up listeners when unmounting component:
// omni.destroy();
```

#### React Wrapper Example (`OmniCommentEmbed.tsx`)
```tsx
import React, { useEffect, useRef } from 'react';
import { initOmniComment } from './omnicomment-web.esm.js';
import './omnicomment-web.css';

export function OmniCommentEmbed({ target, docId, apiBaseUrl, author = 'Alice' }: {
  target: string;
  docId: string;
  apiBaseUrl: string;
  author?: string;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const instance = initOmniComment({
      target,
      documentId: docId,
      author,
      apiEndpoint: `${apiBaseUrl}/api/documents/${encodeURIComponent(docId)}/comments`,
      panelContainer: panelRef.current
    });
    return () => instance.destroy();
  }, [target, docId, apiBaseUrl, author]);

  return <div ref={panelRef} />;
}
```

---

## Complete Example: Web App + Python SQLite Server

A complete, runnable, zero-dependency example is included in [`examples/python-sqlite-webapp/`](examples/python-sqlite-webapp/) (and an async FastAPI + `aiosqlite` implementation is in [`servers/python-fastapi/`](servers/python-fastapi/)).

### Run the Example in 2 Commands

```bash
# 1. Build the Web Component bundle (dist/web/omnicomment-web.js & .css)
npm run build:web

# 2. Launch the Python + SQLite server (uses only Python stdlib sqlite3 + http.server)
python3 examples/python-sqlite-webapp/server.py --port 8000 --db /tmp/comments.db
```

Now open **[http://127.0.0.1:8000](http://127.0.0.1:8000)** in your browser:
1. Select any text inside the article → click the floating **`💬 Add Comment`** button.
2. Type a comment inside the inline comment box and click **Add Comment** (or press `Ctrl+Enter`).
3. Add replies, resolve/reopen threads, or delete comments — all persisted in `/tmp/comments.db`.

### Minimal Python + `sqlite3` Backend (`examples/python-sqlite-webapp/server.py`)

Below is the core SQLite schema and REST handler logic used by [`examples/python-sqlite-webapp/server.py`](examples/python-sqlite-webapp/server.py):

```python
import json, sqlite3, uuid
from datetime import datetime, timezone

def init_db(db_path: str = "comments.db") -> None:
    with sqlite3.connect(db_path) as conn:
        conn.executescript("""
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS comments (
                id TEXT PRIMARY KEY,
                document_id TEXT NOT NULL,
                anchor_json TEXT NOT NULL,
                content TEXT NOT NULL,
                author TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                resolved INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS replies (
                id TEXT PRIMARY KEY,
                comment_id TEXT NOT NULL,
                content TEXT NOT NULL,
                author TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY(comment_id) REFERENCES comments(id) ON DELETE CASCADE
            );
        """)

def save_comment(db_path: str, doc_id: str, payload: dict) -> dict:
    now = datetime.now(timezone.utc).isoformat()
    comment_id = payload.get("id") or f"comment-{uuid.uuid4().hex[:12]}"
    anchor = payload["anchor"]
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT INTO comments VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
            (comment_id, doc_id, json.dumps(anchor), payload["content"], payload["author"], now, now),
        )
        conn.commit()
    return {
        "id": comment_id,
        "documentId": doc_id,
        "anchor": anchor,
        "content": payload["content"],
        "author": payload["author"],
        "createdAt": now,
        "updatedAt": now,
        "resolved": False,
        "replies": [],
    }
```

---

## Documentation

Comprehensive guides and tutorials are available in the [`docs/`](docs/README.md) directory:

- 🏠 **[Project Home Page](docs/HOME.md)**: Product overview, value propositions, cross-surface feature matrix, and quickstarts.
- 🎓 **[Hands-on Tutorial](docs/TUTORIAL.md)**: Step-by-step guide from zero to hero across VS Code, presets, web embedding, browser extensions, and AI reviewer agents.
- 💻 **[Web Applications Guide](docs/WEBAPP_GUIDE.md)**: React, Next.js, Vue 3, Nuxt, Svelte 5, SvelteKit, Web Component (`<omni-comment>`), real-time sync (Supabase, WebSockets), and offline IndexedDB.
- 🧩 **[Chrome Extension Guide](docs/CHROME_EXTENSION_GUIDE.md)**: Manifest V3 browser extension, live web page annotation with W3C TextQuoteSelector, Shadow DOM style isolation, and local VS Code bridge.
- 📟 **[Terminal &amp; TUI Apps Guide](docs/TUI_APPS_GUIDE.md)**: Headless CLI commands (`omnicomment-cli`), Neovim Lua plugin using `virt_lines` extmarks, Python Textual, Go Bubbletea, and Git pre-commit hooks.
- 📝 **[VS Code Editor Modes Guide](docs/VSCODE_MODES_GUIDE.md)**: Standard TextEditor, Vditor WYSIWYG Custom Editor, Jupyter Notebooks (`.ipynb`), Git split/unified diff reviews, and split panes.
- 📚 **[Comprehensive API Reference](docs/API_REFERENCE.md)**: Formal API specification for data structures (`Comment`, `Reply`, `CommentAnchor`), commands, TypeScript core classes, and `<omni-comment>`.
- 🤖 **[AI Agent API Guide](docs/AGENT_API.md)**: Programmatic APIs for AI agents, MCP tool schemas, automated review loops, and LLM prompt context builders.
- 🌐 **[Integration Guide](docs/INTEGRATION_GUIDE.md)**: Embedding OmniComment into static site generators (Docusaurus, VitePress, Hugo), documentation hubs, and external frameworks.
- ⚙️ **[Configuration &amp; Presets Guide](docs/CONFIGURATION_PRESETS.md)**: The 5 built-in presets (`documentation-site`, `git-file-review`, `browser-annotator`, `team-collaboration`, `ai-agent-reviewer`), UI design tokens, and storage backends.
- 🏗️ **[Architecture &amp; Data Model](docs/ARCHITECTURE.md)**: System design, W3C Web Annotation data models, and 3-tier robust anchoring engine.

---

## Rendering the Documentation Website

OmniComment includes a built-in static site generator ([`scripts/render-docs.js`](scripts/render-docs.js)) that compiles the Markdown guides into a responsive documentation website featuring sidebar navigation, Prism syntax highlighting, live Mermaid diagrams, GitHub callout alerts, and an active Table of Contents.

### 1. Build the Static Site

```bash
npm run docs:build
# or directly:
node scripts/render-docs.js
```

The compiled HTML site is output to `dist/site/index.html`.

### 2. Launch Local Preview Server

```bash
npm run docs:serve
# or with a custom port:
node scripts/render-docs.js --serve --port=8080
```

Open [http://localhost:3000](http://localhost:3000) in your browser to explore the rendered documentation portal.

### 3. Render a Single Markdown File

```bash
node scripts/render-docs.js path/to/file.md
```
