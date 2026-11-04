---
name: omnicomment
description: Read, post, reply to, resolve, and delete OmniComment inline comments and PDF annotations from the terminal or AI agents. Automatically discovers the workspace SQLite database (omnicomment.db), tracks SHA-256/git file versions, and live-syncs with open VS Code editors and PDF viewers.
---

# OmniComment Agent Skill

Use this skill whenever you need to inspect or act on inline review comments and annotations on text, Markdown (`.md`), source code, or PDF (`.pdf`) files managed by the **OmniComment** VS Code extension.

## CLI Binary Path

- Repository binary: `/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment`
- Installed VS Code extension binary: `~/.vscode/extensions/benquike.omnicomment-*/bin/omnicomment`

## Core CLI Commands

### 1. List All Files with Comments in a Workspace
```bash
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment list --workspace /path/to/workspace
```
Returns a JSON array of commented files with `openCount`, `resolvedCount`, `isFileModifiedSinceLastSave`, `storedVersion`, and `currentVersion`.

### 2. Read Comments for a File (`.md`, `.txt`, code, or `.pdf`)
```bash
# Structured JSON array of comments
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment get /path/to/file.md

# Only unresolved (open) comments
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment get /path/to/file.md --unresolved

# Compact LLM Markdown prompt context
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment get /path/to/file.md --format llm

# Include SHA-256 / Git commit version fingerprint and drift status
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment version /path/to/paper.pdf
```

### 3. Post a New Comment
```bash
# On a text or Markdown file (by anchor text snippet)
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment post /path/to/file.md \
  --anchor " exact phrase in document " \
  --content "Consider clarifying the error handling here." \
  --author "agent"

# On a text file by 1-based line number
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment post /path/to/file.md \
  --line 42 \
  --content "Edge case on line 42."

# On a PDF file (by 1-based page number and optional normalized x,y,w,h bounding box)
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment post /path/to/paper.pdf \
  --page 2 \
  --rect "0.12,0.25,0.75,0.04" \
  --anchor "Theorem 2.1" \
  --content "Verify boundary condition in Theorem 2.1." \
  --author "agent"
```

### 4. Reply to a Comment Thread (or a Specific Mid-Thread Reply)
```bash
# Reply to the thread
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment reply /path/to/file.md \
  --id "<comment-id>" \
  --content "Fixed in the latest revision." \
  --author "agent"

# Reply to a specific comment or reply in the middle of the thread
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment reply /path/to/file.md \
  --id "<comment-id>" \
  --in-reply-to "<target-reply-or-comment-id>" \
  --content "Replying specifically to this point."
```

### 5. Resolve or Reopen a Comment Thread
```bash
# Resolve a comment thread
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment resolve /path/to/file.md --id "<comment-id>"

# Reopen a resolved comment thread
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment resolve /path/to/file.md --id "<comment-id>" --reopen
```

### 6. Delete a Comment Thread or a Specific Reply
```bash
# Delete an entire comment thread
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment delete /path/to/file.md --id "<comment-id>"

# Delete only a specific reply inside a thread
/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment delete /path/to/file.md \
  --id "<comment-id>" \
  --reply-id "<reply-id>"
```

## MCP Server Configuration (`omnicomment-mcp`)

To register OmniComment as an MCP server (stdio JSON-RPC 2.0) in Claude Code, Gemini CLI, or Cursor:
```json
{
  "mcpServers": {
    "omnicomment": {
      "command": "node",
      "args": ["/usr/local/google/home/phui/src/tools/editor/Markco/bin/omnicomment-mcp"]
    }
  }
}
```
Exposed MCP tools:
- `omnicomment_list_files`
- `omnicomment_get_comments`
- `omnicomment_get_file_version`
- `omnicomment_post_comment`
- `omnicomment_reply_comment`
- `omnicomment_resolve_comment`
- `omnicomment_delete_comment`
