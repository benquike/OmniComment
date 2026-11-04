---
name: omnicomment
description: >-
  Read, post, reply to, resolve, and delete OmniComment inline comments and PDF
  annotations across all file types (.py, .ts, .cc, .go, .rs, .md, .txt, .ipynb,
  .pdf) from AI agents via the MCP server (omnicomment-mcp) or CLI (omnicomment).
  Automatically discovers the workspace SQLite database (omnicomment.db), tracks
  SHA-256/Git file versions, and live-syncs with open VS Code editors and PDF viewers.
---

# OmniComment Agent Skill (`omnicomment`)

Use this skill whenever the user asks you to:
- Read, address, reply to, or resolve inline comments left by a human reviewer in VS Code (on source code, Markdown, plain text, notebooks, Git diffs, or PDFs).
- Perform an AI code, documentation, or PDF paper review and post inline comment threads directly into the user's editor.
- Check whether a commented file has been modified since the comments were written (`storedVersion` vs. `currentVersion` SHA-256 / Git commit / Git blob).
- Clean up or delete resolved/obsolete comment threads or specific replies.

---

## 1. Installing This Skill & Configuring MCP

### 1.1 Install the Skill (`SKILL.md`)

Copy or symlink [`skills/omnicomment/SKILL.md`](skills/omnicomment/SKILL.md) (or this root [`SKILL.md`](SKILL.md)) into your agent's skills directory:

```bash
# Jetski / Antigravity:
mkdir -p ~/.gemini/jetski/skills/omnicomment
cp /usr/local/google/home/phui/src/tools/editor/Markco/SKILL.md ~/.gemini/jetski/skills/omnicomment/SKILL.md

# Global Gemini Config:
mkdir -p ~/.gemini/config/skills/omnicomment
cp /usr/local/google/home/phui/src/tools/editor/Markco/SKILL.md ~/.gemini/config/skills/omnicomment/SKILL.md

# Claude Code (User or Project scope):
mkdir -p ~/.claude/skills/omnicomment
cp /usr/local/google/home/phui/src/tools/editor/Markco/SKILL.md ~/.claude/skills/omnicomment/SKILL.md
```

### 1.2 Configure the OmniComment MCP Server (`bin/omnicomment-mcp`)

OmniComment includes a zero-dependency stdio JSON-RPC 2.0 MCP server at:
- **Repository path**: `/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment-mcp`
- **Installed VS Code extension path**: `~/.vscode/extensions/benquike.omnicomment-0.3.4/bin/omnicomment-mcp`

#### A. Jetski / Antigravity (`~/.gemini/config/mcp_config.json`)
Add `omnicomment` to `~/.gemini/config/mcp_config.json`:
```json
{
  "mcpServers": {
    "omnicomment": {
      "command": "node",
      "args": [
        "/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment-mcp"
      ]
    }
  }
}
```

#### B. Gemini CLI (`~/.gemini/settings.json`)
Add `omnicomment` under `mcpServers` in `~/.gemini/settings.json` (or `.gemini/settings.json` in your project root):
```json
{
  "mcpServers": {
    "omnicomment": {
      "command": "node",
      "args": [
        "/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment-mcp"
      ]
    }
  }
}
```

#### C. Claude Code (`claude mcp add` or `.mcp.json`)
Run from the terminal:
```bash
claude mcp add --scope user omnicomment -- node /usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment-mcp
```
Or add to `.mcp.json` in your repository root (or `~/.claude.json`):
```json
{
  "mcpServers": {
    "omnicomment": {
      "command": "node",
      "args": [
        "/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment-mcp"
      ]
    }
  }
}
```

#### D. Cursor (`~/.cursor/mcp.json` or `.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "omnicomment": {
      "command": "node",
      "args": [
        "/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment-mcp"
      ]
    }
  }
}
```

#### E. VS Code (`settings.json` or `.vscode/mcp.json`)
In `.vscode/mcp.json`:
```json
{
  "servers": {
    "omnicomment": {
      "type": "stdio",
      "command": "node",
      "args": [
        "/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment-mcp"
      ]
    }
  }
}
```

---

## 2. Standard Agent Workflow (Step-by-Step)

When asked to review or address comments in a workspace or file, follow this workflow:

### Step 1: Discover Commented Files in the Workspace
Find all files that currently have comments stored in the workspace's `omnicomment.db`:
- **Via MCP**: Call `omnicomment_list_files` with `{ "workspace": "/abs/path/to/workspace" }`.
- **Via CLI**:
  ```bash
  /usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment list --workspace /abs/path/to/workspace
  ```

### Step 2: Read Open Comments & Check File Version Drift
Fetch all unresolved comments and check `isFileModifiedSinceLastSave`:
- **Via MCP**: Call `omnicomment_get_comments` with `{ "uri": "/abs/path/to/file", "includeResolved": false }`.
- **Via CLI**:
  ```bash
  # Structured JSON (includes storedVersion, currentVersion, isFileModifiedSinceLastSave, comments):
  /usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment get /abs/path/to/file --unresolved

  # Or compact Markdown formatted for LLM context:
  /usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment get /abs/path/to/file --unresolved --format llm
  ```

### Step 3: Act on Comments (Edit Code, Reply, or Post New Findings)
1. If a human comment asks a question or requests a code/doc change:
   - Make the requested code/document edit if needed.
   - Reply to the comment thread explaining what was done (pass `inReplyTo` / `--in-reply-to` when answering a specific reply inside a multi-message thread).
   - Resolve the thread once the request is addressed.
2. If you are performing an AI review of a code file, Markdown doc, or PDF:
   - Post targeted inline comments anchored to the exact code snippet (`anchorText` / `--anchor`) or 1-based line (`line` / `--line`), or on a PDF page (`page` / `--page` and optional normalized `rects` / `--rect`).

> [!IMPORTANT]
> **Live VS Code UI Sync**: Every MCP tool call or CLI mutation automatically updates `omnicomment.sync.json` alongside `omnicomment.db`. Any open VS Code text editor, Git diff editor, WYSIWYG Markdown editor, PDF viewer (`vscode-pdf` or `vscode-office`), and the OmniComment Sidebar refresh immediately without reloading the window.

---

## 3. MCP Tools Reference (`omnicomment-mcp`)

| Tool | Parameters | Purpose |
| :--- | :--- | :--- |
| `omnicomment_list_files` | `{ workspace?: string, dbPath?: string }` | List all files with comments in the workspace SQLite database (`openCount`, `resolvedCount`, `isFileModifiedSinceLastSave`). |
| `omnicomment_get_comments` | `{ uri: string, includeResolved?: boolean, format?: 'json' \| 'llm', workspace?: string, dbPath?: string }` | Read comments and version status for any code, Markdown, plain text, or PDF file. |
| `omnicomment_get_file_version` | `{ uri: string, workspace?: string, dbPath?: string }` | Compare `storedVersion` vs. `currentVersion` (`fileHash` SHA-256, `fileSize`, `fileMtime`, `gitCommit`, `gitBlob`). |
| `omnicomment_post_comment` | `{ uri: string, content: string, anchorText?: string, line?: number, page?: number, rects?: Array<{x,y,w,h}>, author?: string }` | Post a new comment on a code/text/Markdown file (by `anchorText` or 1-based `line`) or on a PDF (by 1-based `page` and optional normalized `[0,1]` `rects`). |
| `omnicomment_reply_comment` | `{ uri: string, commentId: string, content: string, inReplyTo?: string, author?: string }` | Reply to an existing thread (or a specific mid-thread message via `inReplyTo`). |
| `omnicomment_resolve_comment` | `{ uri: string, commentId: string, resolved?: boolean }` | Resolve (`resolved: true`), reopen (`resolved: false`), or toggle (`resolved` omitted) a thread. |
| `omnicomment_delete_comment` | `{ uri: string, commentId: string, replyId?: string }` | Delete an entire comment thread, or delete a single reply when `replyId` is provided. |

---

## 4. CLI Reference (`bin/omnicomment`)

Binary path: `/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment`

```bash
# 1. List all commented files in a workspace:
omnicomment list --workspace /path/to/repo

# 2. Get comments for a file (JSON, LLM Markdown, or ANSI TUI):
omnicomment get /path/to/repo/src/main.py
omnicomment get /path/to/repo/src/main.py --unresolved --format llm
omnicomment get /path/to/repo/src/main.py --format tui

# 3. Check file version fingerprint & drift status:
omnicomment version /path/to/repo/paper.pdf

# 4. Post a comment on any code/text/Markdown file:
omnicomment post /path/to/repo/src/main.py \
  --anchor "def compute_loss(" \
  --content "Guard against empty batch tensor before reduction." \
  --author "agent"

omnicomment post /path/to/repo/src/main.py \
  --line 42 \
  --content "Check for negative index on line 42." \
  --author "agent"

# 5. Post a comment on a PDF file (1-based page + optional normalized x,y,w,h rect):
omnicomment post /path/to/repo/paper.pdf \
  --page 2 \
  --rect "0.12,0.25,0.75,0.04" \
  --anchor "Theorem 2.1" \
  --content "Verify boundary condition in Theorem 2.1." \
  --author "agent"

# 6. Reply to a comment thread (or a specific mid-thread reply via --in-reply-to):
omnicomment reply /path/to/repo/src/main.py \
  --id "<comment-id>" \
  --in-reply-to "<target-reply-or-comment-id>" \
  --content "Fixed in commit 9c4e12." \
  --author "agent"

# 7. Resolve or reopen a comment thread:
omnicomment resolve /path/to/repo/src/main.py --id "<comment-id>"
omnicomment resolve /path/to/repo/src/main.py --id "<comment-id>" --reopen

# 8. Delete an entire comment thread or a single reply:
omnicomment delete /path/to/repo/src/main.py --id "<comment-id>" --reply-id "<reply-id>"
omnicomment delete /path/to/repo/src/main.py --id "<comment-id>"

# 9. Print the resolved SQLite database path (omnicomment.db) for a file or workspace:
omnicomment db-path /path/to/repo/src/main.py
```
