---
name: omnicomment
description: >-
  Read, post, reply to, resolve, and delete OmniComment inline comments and PDF
  annotations across all file types (.py, .ts, .cc, .go, .rs, .toml, .cfg, .md,
  .txt, .ipynb, .pdf) from AI agents via the MCP server (omnicomment-mcp) or CLI
  (omnicomment). Automatically discovers the workspace SQLite database
  (omnicomment.db), tracks SHA-256/Git file versions, and live-syncs with open
  VS Code editors and PDF viewers.
---

# OmniComment Agent Skill (`omnicomment`)

Use this skill whenever the user asks you to:
- Read, address, reply to, or resolve inline comments left by a human reviewer in VS Code (on source code, configuration files, Markdown, plain text, notebooks, Git diffs, or PDFs).
- Perform an AI code, documentation, or PDF paper review and post inline comment threads directly into the user's editor.
- Check whether a commented file has been modified since the comments were written (`storedVersion` vs. `currentVersion` SHA-256 / Git commit / Git blob).
- Clean up or delete resolved/obsolete comment threads or specific replies.

---

## 1. Where `omnicomment-mcp` and `omnicomment` Are Installed

After installing the OmniComment VS Code extension (`benquike.omnicomment`), the MCP server (`omnicomment-mcp`) and CLI (`omnicomment`) are located inside the installed extension folder:

- **Local VS Code (Desktop)**:
  - MCP Server: `~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp`
  - CLI Binary: `~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment`
- **VS Code Remote-SSH (`vscode-server`)**:
  - MCP Server: `~/.vscode-server/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp`
  - CLI Binary: `~/.vscode-server/extensions/benquike.omnicomment-0.3.8/bin/omnicomment`

### 1.1 Install the Skill (`SKILL.md`)

Copy or symlink `SKILL.md` from the installed extension directory into your agent's skills directory:

```bash
# Antigravity (Global User scope or Workspace .agent/skills scope):
mkdir -p ~/.gemini/antigravity/skills/omnicomment
cp ~/.vscode/extensions/benquike.omnicomment-0.3.8/SKILL.md ~/.gemini/antigravity/skills/omnicomment/SKILL.md
# Or for a single workspace:
mkdir -p .agent/skills/omnicomment
cp ~/.vscode/extensions/benquike.omnicomment-0.3.8/SKILL.md .agent/skills/omnicomment/SKILL.md

# Claude Code (User or Project scope):
mkdir -p ~/.claude/skills/omnicomment
cp ~/.vscode/extensions/benquike.omnicomment-0.3.8/SKILL.md ~/.claude/skills/omnicomment/SKILL.md

# Or on a Remote-SSH host (~/.vscode-server):
cp ~/.vscode-server/extensions/benquike.omnicomment-0.3.8/SKILL.md ~/.gemini/antigravity/skills/omnicomment/SKILL.md
cp ~/.vscode-server/extensions/benquike.omnicomment-0.3.8/SKILL.md ~/.claude/skills/omnicomment/SKILL.md
```

### 1.2 Configure the OmniComment MCP Server (`omnicomment-mcp`)

#### A. Antigravity (`~/.gemini/antigravity/mcp_config.json`)
Add `omnicomment` under `"mcpServers"` in `~/.gemini/antigravity/mcp_config.json` (or via **Agent Panel → `...` → MCP Servers → Manage MCP Servers → View raw config**):
```json
{
  "mcpServers": {
    "omnicomment": {
      "command": "node",
      "args": [
        "/home/<user>/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp"
      ]
    }
  }
}
```
*(In a Remote-SSH workspace, point `args` to `/home/<user>/.vscode-server/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp`.)*

#### B. Claude Code (`claude mcp add` or `.mcp.json`)
Run from the terminal (use `~/.vscode-server/extensions/...` when running on a Remote-SSH host):
```bash
claude mcp add --scope user omnicomment -- node ~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp
```
Or add to `.mcp.json` in your repository root (or `~/.claude.json`):
```json
{
  "mcpServers": {
    "omnicomment": {
      "command": "node",
      "args": [
        "~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp"
      ]
    }
  }
}
```

#### C. Claude Desktop (`claude_desktop_config.json`)
Add to `~/.config/Claude/claude_desktop_config.json` (Linux) or `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS):
```json
{
  "mcpServers": {
    "omnicomment": {
      "command": "node",
      "args": [
        "~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp"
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
        "~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp"
      ]
    }
  }
}
```

#### E. VS Code (`.vscode/mcp.json`)
```json
{
  "servers": {
    "omnicomment": {
      "type": "stdio",
      "command": "node",
      "args": [
        "~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment-mcp"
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
  ~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment list --workspace /abs/path/to/workspace
  ```

### Step 2: Read Open Comments & Check File Version Drift
Fetch all unresolved comments and check `isFileModifiedSinceLastSave`:
- **Via MCP**: Call `omnicomment_get_comments` with `{ "uri": "/abs/path/to/file", "includeResolved": false }`.
- **Via CLI**:
  ```bash
  # Structured JSON (includes storedVersion, currentVersion, isFileModifiedSinceLastSave, comments):
  ~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment get /abs/path/to/file --unresolved

  # Or compact Markdown formatted for LLM context:
  ~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment get /abs/path/to/file --unresolved --format llm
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

## 4. CLI Reference (`omnicomment`)

Installed binary path:
- Local VS Code: `~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment`
- Remote-SSH VS Code Server: `~/.vscode-server/extensions/benquike.omnicomment-0.3.8/bin/omnicomment`

```bash
OMNICOMMENT=~/.vscode/extensions/benquike.omnicomment-0.3.8/bin/omnicomment

# 1. List all commented files in a workspace:
$OMNICOMMENT list --workspace /path/to/repo

# 2. Get comments for a file (JSON, LLM Markdown, or ANSI TUI):
$OMNICOMMENT get /path/to/repo/src/main.py
$OMNICOMMENT get /path/to/repo/src/main.py --unresolved --format llm
$OMNICOMMENT get /path/to/repo/src/main.py --format tui

# 3. Check file version fingerprint & drift status:
$OMNICOMMENT version /path/to/repo/paper.pdf

# 4. Post a comment on any code/text/Markdown file:
$OMNICOMMENT post /path/to/repo/src/main.py \
  --anchor "def compute_loss(" \
  --content "Guard against empty batch tensor before reduction." \
  --author "agent"

$OMNICOMMENT post /path/to/repo/src/main.py \
  --line 42 \
  --content "Check for negative index on line 42." \
  --author "agent"

# 5. Post a comment on a PDF file (1-based page + optional normalized x,y,w,h rect):
$OMNICOMMENT post /path/to/repo/paper.pdf \
  --page 2 \
  --rect "0.12,0.25,0.75,0.04" \
  --anchor "Theorem 2.1" \
  --content "Verify boundary condition in Theorem 2.1." \
  --author "agent"

# 6. Reply to a comment thread (or a specific mid-thread reply via --in-reply-to):
$OMNICOMMENT reply /path/to/repo/src/main.py \
  --id "<comment-id>" \
  --in-reply-to "<target-reply-or-comment-id>" \
  --content "Fixed in commit 9c4e12." \
  --author "agent"

# 7. Resolve or reopen a comment thread:
$OMNICOMMENT resolve /path/to/repo/src/main.py --id "<comment-id>"
$OMNICOMMENT resolve /path/to/repo/src/main.py --id "<comment-id>" --reopen

# 8. Delete an entire comment thread or a single reply:
$OMNICOMMENT delete /path/to/repo/src/main.py --id "<comment-id>" --reply-id "<reply-id>"
$OMNICOMMENT delete /path/to/repo/src/main.py --id "<comment-id>"

# 9. Print the resolved SQLite database path (omnicomment.db) for a file or workspace:
$OMNICOMMENT db-path /path/to/repo/src/main.py
```
