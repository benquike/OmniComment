# OmniComment Embedded Web App + Python SQLite Server Example

This directory contains a complete, zero-external-dependency example demonstrating how to:
1. Build and embed the `<omni-comment>` Web Module Component into a web application ([`index.html`](index.html)).
2. Persist, reply to, resolve, and delete comments in a local SQLite database (`comments.db`) using a standalone Python server ([`server.py`](server.py)) built solely on Python's standard library (`sqlite3` + `http.server`).

---

## Quickstart

### 1. Build the Web Module Bundle
From the repository root:
```bash
npm run build:web
```
This outputs `dist/web/omnicomment-web.js`, `dist/web/omnicomment-web.esm.js`, and `dist/web/omnicomment-web.css`.

### 2. Start the Python SQLite Server
```bash
python3 examples/python-sqlite-webapp/server.py --port 8000 --db /tmp/omnicomment-demo.db
```

### 3. Open the Embedded Web App
Open [http://127.0.0.1:8000](http://127.0.0.1:8000) in your browser:
- Highlight any phrase inside the article and click **`💬 Add Comment`**.
- Type a comment in the inline composer box and press **`Add Comment`** (or `Ctrl+Enter` / `Cmd+Enter`).
- Reply to threads, toggle **Resolve / Reopen**, or **Delete** comments — every action persists directly to `/tmp/omnicomment-demo.db`.

---

## Testing the Python SQLite REST API via `curl`

```bash
# 1. Health check
curl -s http://127.0.0.1:8000/health | jq

# 2. Create a comment anchored to selected text
curl -s -X POST http://127.0.0.1:8000/api/documents/architecture-spec/comments \
  -H "Content-Type: application/json" \
  -d '{
    "anchor": {
      "text": "consistent hashing with virtual nodes",
      "startLine": 0,
      "startChar": 0,
      "endLine": 0,
      "endChar": 37
    },
    "content": "How many virtual nodes per physical shard do we configure by default?",
    "author": "Alice"
  }' | jq

# 3. List all comments for the document
curl -s http://127.0.0.1:8000/api/documents/architecture-spec/comments | jq

# 4. Add a reply to a comment thread
curl -s -X POST http://127.0.0.1:8000/api/documents/architecture-spec/comments/<comment-id>/replies \
  -H "Content-Type: application/json" \
  -d '{
    "content": "We default to 128 virtual nodes per physical shard.",
    "author": "Bob"
  }' | jq

# 5. Resolve a comment thread
curl -s -X PATCH http://127.0.0.1:8000/api/documents/architecture-spec/comments/<comment-id> \
  -H "Content-Type: application/json" \
  -d '{"resolved": true}' | jq
```
