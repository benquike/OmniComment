# OmniComment AI Agent & Automation API

OmniComment provides first-class programmatic interfaces designed specifically for autonomous AI agents, language models (LLMs), continuous integration (CI) bots, and review tooling.

Rather than forcing AI assistants to generate diffs or inject arbitrary text directly into documents, agents can interact with the human author through native inline comment threads—proposing changes, asking clarifying questions, answering reviewer inquiries, and marking review findings as resolved once addressed.

---

## Table of Contents

1. [Overview &amp; 4 Agent Accessibility Surfaces](#overview--4-agent-accessibility-surfaces)
2. [Surface 1: Standalone CLI (`bin/omnicomment`) &amp; Live VS Code Sync](#surface-1-standalone-cli-binomnicomment--live-vs-code-sync)
   - [Automatic Workspace DB Discovery &amp; Live UI Sync](#automatic-workspace-db-discovery--live-ui-sync)
   - [CLI Subcommands (`list`, `get`, `version`, `post`, `reply`, `resolve`, `delete`, `db-path`)](#cli-subcommands)
3. [Surface 2: Built-in Model Context Protocol (MCP) Server (`bin/omnicomment-mcp`)](#surface-2-built-in-model-context-protocol-mcp-server-binomnicomment-mcp)
4. [Surface 3: VS Code Extension Host Command API (`omnicomment.agent.*`)](#surface-3-vs-code-extension-host-command-api-omnicommentagent)
   - [`omnicomment.agent.listFiles`](#0-list-commented-files-omnicommentagentlistfiles)
   - [`omnicomment.agent.getComments` &amp; `omnicomment.agent.getFileVersion`](#1-retrieve-comments--file-version-omnicommentagentgetcomments--omnicommentagentgetfileversion)
   - [`omnicomment.agent.postComment`](#2-post-a-comment-omnicommentagentpostcomment)
   - [`omnicomment.agent.replyComment`](#3-reply-to-a-thread-omnicommentagentreplycomment)
   - [`omnicomment.agent.resolveComment`](#4-resolve-or-reopen-a-thread-omnicommentagentresolvecomment)
   - [`omnicomment.agent.deleteComment`](#5-delete-a-comment-or-reply-omnicommentagentdeletecomment)
5. [Surface 4: Agent Skill (`skills/omnicomment/SKILL.md`)](#surface-4-agent-skill-skillsomnicommentskillmd)
6. [Prompt Context Injection (`exportContextForLLM`)](#prompt-context-injection-exportcontextforllm)
7. [End-to-End Code Examples](#end-to-end-code-examples)
   - [TypeScript (VS Code Extension Host)](#typescript-example)
   - [Python (MCP / Headless Automation)](#python-mcp-agent-example)

---

## Overview & 4 Agent Accessibility Surfaces

OmniComment exposes **4 complementary surfaces** so AI agents can read, post, reply to, resolve, and delete comments on **any file type** (source code, Markdown, plain text, notebooks, or PDFs) whether running inside or outside VS Code:

| Surface | Entry Point | Ideal For |
| :--- | :--- | :--- |
| **1. Standalone CLI** | [`bin/omnicomment`](../bin/omnicomment) (`~/.vscode/extensions/benquike.omnicomment-0.3.7/bin/omnicomment`) | Terminal agents (Claude Code, Codex, Cursor), shell scripts, CI pipelines |
| **2. MCP Server** | [`bin/omnicomment-mcp`](../bin/omnicomment-mcp) (`~/.vscode/extensions/benquike.omnicomment-0.3.7/bin/omnicomment-mcp`) | Any MCP-compatible client (Antigravity, Claude Desktop/Code, Cursor, Windsurf, VS Code) |
| **3. VS Code Commands** | `omnicomment.agent.*` | In-process VS Code extensions, Copilot/agent participants, automated extension tests |
| **4. Agent Skill** | [`skills/omnicomment/SKILL.md`](../skills/omnicomment/SKILL.md) (`~/.vscode/extensions/benquike.omnicomment-0.3.7/SKILL.md`) | Skill-aware coding agents (`~/.gemini/antigravity/skills/omnicomment/SKILL.md`, `.agent/skills/omnicomment/SKILL.md`, `~/.claude/skills/omnicomment/SKILL.md`) |

```
  +----------------------+                         +-------------------------+
  |                      |  1. list / getComments  |                         |
  |       AI Agent       | ----------------------> |   omnicomment.db (WAL)  |
  | (CLI / MCP / VSCode) | <---------------------- | + omnicomment.sync.json |
  |                      |  Active Threads + Hash  |                         |
  |                      |                         +------------+------------+
  |                      |                                      |
  |                      |  2. postComment / replyComment       | fs.watch live reload
  |                      | -----------------------------------> v
  |                      |                         +-------------------------+
  |  [Developer Edits / Responds in VS Code UI]    |   Open VS Code Editors  |
  |                      |                         | (Code, Diff, MD, PDF,   |
  |  [Fix Verified]      |  3. resolveComment      |  Notebook, Sidebar)     |
  |                      | ----------------------> +-------------------------+
  +----------------------+
```

---

## Surface 1: Standalone CLI (`bin/omnicomment`) & Live VS Code Sync

### Automatic Workspace DB Discovery & Live UI Sync

- **Zero-Config Workspace DB Discovery**: Whenever VS Code opens a workspace, OmniComment registers the mapping `workspaceRoot -> omnicomment.db` in `~/.config/omnicomment/workspaces.json` (and [`WorkspaceDbRegistry.ts`](../src/storage/WorkspaceDbRegistry.ts) also scans `~/.config/Code/User/workspaceStorage/*/workspace.json` as a fallback). You only pass a file path or `--workspace /path/to/repo`—the CLI automatically locates the right `omnicomment.db`.
- **Live VS Code UI Sync (`omnicomment.sync.json`)**: Every CLI or MCP write (`post`, `reply`, `resolve`, `delete`) touches `omnicomment.sync.json` next to `omnicomment.db`. An active `fs.watch` watcher in [`src/extension.ts`](../src/extension.ts) immediately reloads the SQLite store and refreshes all open TextEditors, WYSIWYG Markdown editors, PDF viewers (`vscode-pdf` & `vscode-office`), and the OmniComment Sidebar in real time.

### CLI Subcommands

```bash
# 1. List all files with stored comments in a workspace:
./bin/omnicomment list --workspace /path/to/repo

# 2. Read comments for any code, Markdown, or PDF file (JSON, LLM prompt block, or ANSI TUI):
./bin/omnicomment get /path/to/repo/src/main.py
./bin/omnicomment get /path/to/repo/notes.md --unresolved --format llm
./bin/omnicomment get /path/to/repo/notes.md --format tui

# 3. Inspect file version fingerprint (SHA-256, size, mtime, git commit/blob) & drift status:
./bin/omnicomment version /path/to/repo/paper.pdf

# 4. Post a comment on a source code or Markdown file (by anchor text or 1-based line):
./bin/omnicomment post /path/to/repo/src/main.py \
  --anchor "def compute_loss(" \
  --content "Guard against empty batch tensor before reduction." \
  --author "CodeReviewAgent"

./bin/omnicomment post /path/to/repo/src/main.py \
  --line 42 \
  --content "Check for negative index here." \
  --author "CodeReviewAgent"

# 5. Post a comment on a PDF file (by 1-based page and optional normalized x,y,w,h rect):
./bin/omnicomment post /path/to/repo/paper.pdf \
  --page 2 \
  --rect "0.12,0.25,0.75,0.04" \
  --anchor "Theorem 2.1" \
  --content "Double-check the constant factor in Equation (4)." \
  --author "PaperReviewAgent"

# 6. Reply to a thread (or to a specific mid-thread comment/reply via --in-reply-to):
./bin/omnicomment reply /path/to/repo/src/main.py \
  --id "<comment-id>" \
  --in-reply-to "<comment-or-reply-id>" \
  --content "Fixed in commit 9c4e12." \
  --author "Developer"

# 7. Resolve or reopen a comment thread:
./bin/omnicomment resolve /path/to/repo/src/main.py --id "<comment-id>"
./bin/omnicomment resolve /path/to/repo/src/main.py --id "<comment-id>" --reopen

# 8. Delete an entire comment thread or a single reply:
./bin/omnicomment delete /path/to/repo/src/main.py --id "<comment-id>" --reply-id "<reply-id>"
./bin/omnicomment delete /path/to/repo/src/main.py --id "<comment-id>"

# 9. Print the resolved omnicomment.db path for a file or workspace:
./bin/omnicomment db-path /path/to/repo/src/main.py
```

---

## Surface 2: Built-in Model Context Protocol (MCP) Server (`bin/omnicomment-mcp`)

OmniComment includes a zero-dependency stdio JSON-RPC 2.0 MCP server ([`bin/omnicomment-mcp`](../bin/omnicomment-mcp) / [`src/mcp/omnicommentMcpServer.ts`](../src/mcp/omnicommentMcpServer.ts)).

### How to Configure MCP Across Agent Clients

After installing the extension, `omnicomment-mcp` is located at:
- **Local VS Code (Desktop)**: `~/.vscode/extensions/benquike.omnicomment-0.3.7/bin/omnicomment-mcp`
- **VS Code Remote-SSH (`vscode-server`)**: `~/.vscode-server/extensions/benquike.omnicomment-0.3.7/bin/omnicomment-mcp`

#### 1. Antigravity (`~/.gemini/antigravity/mcp_config.json`)
Add `omnicomment` under `"mcpServers"` in `~/.gemini/antigravity/mcp_config.json` (or via **Agent Panel → `...` → MCP Servers → Manage MCP Servers → View raw config**):
```json
{
  "mcpServers": {
    "omnicomment": {
      "command": "node",
      "args": ["/home/<user>/.vscode/extensions/benquike.omnicomment-0.3.7/bin/omnicomment-mcp"]
    }
  }
}
```
*(In a Remote-SSH workspace, point `args` to `/home/<user>/.vscode-server/extensions/benquike.omnicomment-0.3.7/bin/omnicomment-mcp`.)*

And install the Agent Skill into Antigravity's skills folder:
```bash
# Global User skill:
mkdir -p ~/.gemini/antigravity/skills/omnicomment
cp ~/.vscode/extensions/benquike.omnicomment-0.3.7/SKILL.md ~/.gemini/antigravity/skills/omnicomment/SKILL.md

# Or Workspace-scoped skill:
mkdir -p .agent/skills/omnicomment
cp ~/.vscode/extensions/benquike.omnicomment-0.3.7/SKILL.md .agent/skills/omnicomment/SKILL.md
```

#### 2. Claude Code (`claude mcp add` or `.mcp.json`)
Register via CLI:
```bash
claude mcp add --scope user omnicomment -- node ~/.vscode/extensions/benquike.omnicomment-0.3.7/bin/omnicomment-mcp
```
Or add to `.mcp.json` in your repository root (or `~/.claude.json`):
```json
{
  "mcpServers": {
    "omnicomment": {
      "command": "node",
      "args": ["~/.vscode/extensions/benquike.omnicomment-0.3.7/bin/omnicomment-mcp"]
    }
  }
}
```

#### 2. Claude Desktop & Cursor
Add the same `mcpServers` entry to:
- **Cursor**: `~/.cursor/mcp.json` or `.cursor/mcp.json`
- **Claude Desktop**: `~/.config/Claude/claude_desktop_config.json` (Linux) or `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS)

#### 3. VS Code (`.vscode/mcp.json`)
```json
{
  "servers": {
    "omnicomment": {
      "type": "stdio",
      "command": "node",
      "args": ["~/.vscode/extensions/benquike.omnicomment-0.3.7/bin/omnicomment-mcp"]
    }
  }
}
```

#### Verifying the MCP Server from the Terminal
You can smoke-test the stdio server directly from a shell:
```bash
printf '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}\n' | node ~/.vscode/extensions/benquike.omnicomment-0.3.7/bin/omnicomment-mcp
```

### Exposed MCP Tools (7 Tools)

| Tool Name | Required Args | Optional Args | Description |
| :--- | :--- | :--- | :--- |
| `omnicomment_list_files` | — | `workspace`, `dbPath` | Lists every file in the workspace SQLite database that has comments, along with open/resolved counts and stored `FileVersionInfo`. |
| `omnicomment_get_comments` | `uri` | `includeResolved`, `format` (`json` \| `llm`), `workspace`, `dbPath` | Reads comments for any text, code, Markdown, or PDF file, along with `storedVersion`, `currentVersion`, and `isFileModifiedSinceLastSave`. |
| `omnicomment_get_file_version` | `uri` | `workspace`, `dbPath` | Returns the stored vs. current `FileVersionInfo` (`fileHash`, `fileSize`, `fileMtime`, `gitCommit`, `gitBlob`) and whether the file drifted since comments were last saved. |
| `omnicomment_post_comment` | `uri`, `content` | `anchorText`, `line` (1-based), `page` (1-based PDF), `rects` (`[{x,y,w,h}]`), `author`, `storage`, `workspace`, `dbPath` | Posts a new comment on a text/code/Markdown file (by `anchorText` or `line`) or on a PDF file (by `page` and optional normalized `rects`). |
| `omnicomment_reply_comment` | `uri`, `commentId`, `content` | `inReplyTo`, `author`, `storage`, `workspace`, `dbPath` | Appends a reply to an existing comment thread, optionally targeting a specific mid-thread comment or reply ID (`inReplyTo`). |
| `omnicomment_resolve_comment` | `uri`, `commentId` | `resolved` (`boolean`), `storage`, `workspace`, `dbPath` | Resolves (`resolved: true`), reopens (`resolved: false`), or toggles (`resolved` omitted) a comment thread. |
| `omnicomment_delete_comment` | `uri`, `commentId` | `replyId`, `storage`, `workspace`, `dbPath` | Deletes an entire comment thread, or deletes a single reply when `replyId` is provided. |

---

## Surface 3: VS Code Extension Host Command API (`omnicomment.agent.*`)

The following commands are registered in VS Code and can be executed via `vscode.commands.executeCommand(commandName, ...args)`:

### 0. List Commented Files (`omnicomment.agent.listFiles`)

Lists all files that currently have comments stored in the workspace's `omnicomment.db`.

```typescript
const files = await vscode.commands.executeCommand('omnicomment.agent.listFiles');
// files => [
//   {
//     uri: 'file:///abs/path/to/src/main.py',
//     fsPath: '/abs/path/to/src/main.py',
//     commentCount: 3,
//     unresolvedCount: 2,
//     updatedAt: '2026-11-03T...',
//     version: { fileHash: '...', fileSize: 4120, gitCommit: '...', gitBlob: '...' }
//   }
// ]
```

### 1. Retrieve Comments & File Version (`omnicomment.agent.getComments` / `omnicomment.agent.getFileVersion`)

Fetches all comments or a filtered subset from the active editor/PDF viewer tab or a specified document URI (including `.pdf`, `.py`, `.ts`, `.md`, `.txt`, and any other file), optionally including the stored and current file version fingerprints (`SHA-256`, `fileSize`, `fileMtime`, `gitCommit`, `gitBlob`).

#### Arguments
```typescript
interface GetCommentsArgs {
  /** Optional document path or URI string (e.g. "/path/to/paper.pdf" or "file:///path/to/doc.md"). Defaults to active editor/PDF tab. */
  uri?: string | vscode.Uri;
  /** Whether to include resolved threads. Defaults to true. */
  includeResolved?: boolean;
  /** When true, returns a FileCommentVersionStatus object with storedVersion, currentVersion, and isFileModifiedSinceLastSave. */
  includeVersion?: boolean;
}
```

#### Returns
`Promise<Comment[]>` (or `Promise<FileCommentVersionStatus | null>` when `includeVersion: true` or via `omnicomment.agent.getFileVersion`).

```typescript
// Active editor or PDF viewer tab:
const comments = await vscode.commands.executeCommand('omnicomment.agent.getComments', {
  includeResolved: false // Retrieve only unresolved/active comments
});

// Specific PDF or source code file by path:
const pdfComments = await vscode.commands.executeCommand('omnicomment.agent.getComments', {
  uri: '/abs/path/to/paper.pdf'
});

// Retrieve comments with stored vs. current file version & staleness status:
const versionStatus = await vscode.commands.executeCommand('omnicomment.agent.getFileVersion', {
  uri: '/abs/path/to/paper.pdf'
});
```

---

### 2. Post a Comment (`omnicomment.agent.postComment`)

Attaches a new inline comment thread to target anchor text within a text/code/Markdown document, or to a page/region on a PDF file.

#### Arguments
```typescript
interface PostCommentArgs {
  /** Optional document URI or path. Defaults to active editor or active PDF tab. */
  uri?: string | vscode.Uri;
  /** Exact or normalized text in the document where the comment should attach (optional for PDF region comments). */
  anchorText?: string;
  /** Comment content (supports Markdown). */
  content: string;
  /** Author display name (e.g., "ReviewerAgent", "SecurityAuditBot"). */
  author?: string;
  /** 1-based page number when posting a comment on a PDF file. */
  page?: number;
  /** Optional normalized [0, 1] bounding boxes ({ x, y, w, h }) for a PDF highlight or region comment. */
  rects?: Array<{ x: number; y: number; w: number; h: number }>;
}
```

#### Returns
`Promise<Comment | null>` (returns the newly created comment object with its generated UUID and `createdFileHash`).

```typescript
// Post on a source file:
const codeComment = await vscode.commands.executeCommand('omnicomment.agent.postComment', {
  uri: '/abs/path/to/src/auth.ts',
  anchorText: 'const apiKey = process.env.API_KEY;',
  content: '⚠️ **Security Notice**: Ensure API keys are validated against empty strings.',
  author: 'SecurityAuditAgent'
});

// Post on a PDF page:
const pdfComment = await vscode.commands.executeCommand('omnicomment.agent.postComment', {
  uri: '/abs/path/to/paper.pdf',
  page: 2,
  rects: [{ x: 0.12, y: 0.25, w: 0.75, h: 0.04 }],
  anchorText: 'Theorem 2.1',
  content: 'Verify whether Lemma 1.3 is required for this bound.',
  author: 'PaperReviewAgent'
});
```

---

### 3. Reply to a Thread (`omnicomment.agent.replyComment`)

Appends a new reply to an existing comment thread on any text, code, Markdown, or PDF file. Supports replying to a specific mid-thread comment or reply via `inReplyTo`.

#### Arguments
```typescript
interface ReplyCommentArgs {
  /** Optional document URI or path. Defaults to active editor or active PDF tab. */
  uri?: string | vscode.Uri;
  /** UUID of the parent comment thread. */
  commentId: string;
  /** Reply content (supports Markdown). */
  content: string;
  /** Author display name. */
  author?: string;
  /** Optional ID of the root comment or a specific earlier reply in the thread. */
  inReplyTo?: string;
}
```

#### Returns
`Promise<Reply | null>`

```typescript
const reply = await vscode.commands.executeCommand('omnicomment.agent.replyComment', {
  uri: '/abs/path/to/src/auth.ts',
  commentId: '5c903516-cf11-444e-9581-567a37228917',
  inReplyTo: 'r-91f2a3',
  content: 'I verified the updated check in commit 7a8b9c. Looking good!',
  author: 'SecurityAuditAgent'
});
```

---

### 4. Resolve or Reopen a Thread (`omnicomment.agent.resolveComment`)

Changes the resolution state of a comment thread on any text, code, Markdown, or PDF file.

#### Arguments
```typescript
interface ResolveCommentArgs {
  /** Optional document URI or path. Defaults to active editor or active PDF tab. */
  uri?: string | vscode.Uri;
  /** UUID of the target comment thread. */
  commentId: string;
  /**
   * Target status:
   * - `true`: Mark thread as resolved.
   * - `false`: Reopen thread.
   * - `undefined`: Toggle current resolution status.
   */
  resolved?: boolean;
}
```

#### Returns
`Promise<Comment | null>` (the updated comment with `resolved` set).

---

### 5. Delete a Comment or Reply (`omnicomment.agent.deleteComment`)

Permanently deletes an entire comment thread, or deletes a single reply when `replyId` is provided.

#### Arguments
```typescript
interface DeleteCommentArgs {
  /** Optional document URI or path. Defaults to active editor or active PDF tab. */
  uri?: string | vscode.Uri;
  /** UUID of the comment thread. */
  commentId: string;
  /** Optional UUID of a single reply to delete while keeping the parent thread intact. */
  replyId?: string;
}
```

#### Returns
`Promise<{ success: boolean }>`

```typescript
// Delete a single reply:
await vscode.commands.executeCommand('omnicomment.agent.deleteComment', {
  uri: '/abs/path/to/src/auth.ts',
  commentId: '5c903516-cf11-444e-9581-567a37228917',
  replyId: 'r-91f2a3'
});

// Delete the entire thread:
await vscode.commands.executeCommand('omnicomment.agent.deleteComment', {
  uri: '/abs/path/to/src/auth.ts',
  commentId: '5c903516-cf11-444e-9581-567a37228917'
});
```

---

## Surface 4: Agent Skill (`skills/omnicomment/SKILL.md`)

OmniComment ships a ready-to-use Agent Skill in [`SKILL.md`](../SKILL.md) and [`skills/omnicomment/SKILL.md`](../skills/omnicomment/SKILL.md) (installed at `~/.vscode/extensions/benquike.omnicomment-0.3.7/SKILL.md` and `~/.vscode-server/extensions/benquike.omnicomment-0.3.7/SKILL.md`) that teaches autonomous coding agents:

- How to discover commented files in any workspace (`omnicomment list --workspace <dir>`).
- How to inspect comments and verify whether a file has drifted since a comment was written (`omnicomment version <file>`).
- How to post inline review findings on code, Markdown, and PDF files, reply to specific messages (`--in-reply-to`), and resolve threads after verifying fixes.

---

## Prompt Context Injection (`exportContextForLLM`)

When preparing context for an LLM prompt, [`exportContextForLLM()`](../src/core/AgentAPI.ts) converts active comments (including PDF page coordinates, file version hashes, and reply IDs) into a compact, model-friendly representation:

```typescript
export function exportContextForLLM(comments: Comment[]): string {
  return comments
    .map(c => {
      const status = c.resolved ? '[RESOLVED]' : '[OPEN]';
      const locationLabel = c.anchor.pdf
        ? `PDF page ${c.anchor.pdf.page} (${c.anchor.pdf.kind})`
        : `lines ${c.anchor.startLine + 1}-${c.anchor.endLine + 1}`;
      const versionLabel = c.createdFileHash ? ` [fileHash: ${c.createdFileHash.slice(0, 12)}]` : '';
      const replies = (c.replies || [])
        .map(r => {
          const targetSuffix = r.inReplyTo ? ` (inReplyTo: ${r.inReplyTo})` : '';
          return `    - Reply by @${r.author} [ID: ${r.id}]${targetSuffix}: "${r.content}"`;
        })
        .join('\n');
      return [
        `### Comment [ID: ${c.id}] ${status}${versionLabel}`,
        `Anchored to: "${c.anchor.text}" (${locationLabel})`,
        `Author: @${c.author}`,
        `Message: "${c.content}"`,
        replies ? `Replies:\n${replies}` : null
      ].filter(Boolean).join('\n');
    })
    .join('\n\n---\n\n');
}
```

#### Output Sample
```markdown
### Comment [ID: 5c903516-cf11-444e-9581-567a37228917] [OPEN] [fileHash: 8a1f3c9b201e]
Anchored to: "function parseCommentsFromSource(src: string)" (lines 146-146)
Author: @CodeReviewer
Message: "Can we support both omnicomment and legacy markers here?"
Replies:
    - Reply by @OmniAgent [ID: r-91f2a3] (inReplyTo: 5c903516-cf11-444e-9581-567a37228917): "Updated in latest commit with dual-block detection."
```

---

## End-to-End Code Examples

### TypeScript Example

```typescript
import * as vscode from 'vscode';

export async function runAgentCodeReview(documentUri: vscode.Uri) {
  // 1. Fetch current document text
  const doc = await vscode.workspace.openTextDocument(documentUri);
  const text = doc.getText();

  // 2. Fetch existing unresolved comments
  const existingComments: any[] = await vscode.commands.executeCommand(
    'omnicomment.agent.getComments',
    { uri: documentUri, includeResolved: false }
  );

  // 3. Inspect text for potential improvements
  if (text.includes('TODO: implement caching')) {
    const alreadyCommented = existingComments.some(c =>
      c.anchor.text.includes('TODO: implement caching')
    );

    if (!alreadyCommented) {
      await vscode.commands.executeCommand('omnicomment.agent.postComment', {
        uri: documentUri,
        anchorText: 'TODO: implement caching',
        content: 'Consider using an LRU cache or Redis if this endpoint receives high throughput.',
        author: 'PerformanceReviewAgent'
      });
    }
  }
}
```

### Python MCP Agent Example

```python
import json
import urllib.request

def review_markdown_document(mcp_client, file_path: str):
    # 1. Fetch comments via MCP
    result = mcp_client.call_tool("omnicomment_get_comments", {
        "uri": file_path,
        "includeResolved": False
    })
    comments = json.loads(result["content"])

    # 2. Process developer questions
    for thread in comments:
        if "how should I fix this?" in thread["content"].lower():
            mcp_client.call_tool("omnicomment_reply_comment", {
                "uri": file_path,
                "commentId": thread["id"],
                "content": "You can replace the legacy loop with `items.findLast(...)`.",
                "author": "AIAssistant"
            })
```
