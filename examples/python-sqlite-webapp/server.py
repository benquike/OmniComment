#!/usr/bin/env python3
"""OmniComment Zero-Dependency Python + SQLite Server & Embedded Web App Host.

Runs with Python 3's standard library (`sqlite3` + `http.server`) with zero
external `pip` dependencies. Persists comments, replies, and resolved states
in a local SQLite database (`comments.db`) and serves the embedded web app
(`index.html`) plus the `<omni-comment>` web component bundle.

Usage:
  python3 examples/python-sqlite-webapp/server.py --port 8000 --db comments.db
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import sqlite3
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, unquote, urlparse
import uuid

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
DIST_WEB_DIR = REPO_ROOT / "dist" / "web"

SCHEMA_SQL = """
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS comments (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL,
    anchor_json TEXT NOT NULL,
    content TEXT NOT NULL,
    author TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0,
    orphaned INTEGER NOT NULL DEFAULT 0,
    thumbs_up_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_comments_doc_id ON comments(document_id);

CREATE TABLE IF NOT EXISTS replies (
    id TEXT PRIMARY KEY,
    comment_id TEXT NOT NULL,
    content TEXT NOT NULL,
    author TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    thumbs_up_json TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY(comment_id) REFERENCES comments(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_replies_comment_id ON replies(comment_id);
"""

COMMENTS_COLLECTION_RE = re.compile(r"^/api/documents/([^/]+)/comments/?$")
COMMENT_ITEM_RE = re.compile(r"^/api/documents/([^/]+)/comments/([^/]+)/?$")
COMMENT_REPLIES_RE = re.compile(
    r"^/api/documents/([^/]+)/comments/([^/]+)/replies/?$"
)


def utc_now_iso() -> str:
  """Returns the current UTC timestamp in ISO-8601 format."""
  return datetime.now(timezone.utc).isoformat()


def init_sqlite_db(db_path: str) -> None:
  """Creates the `comments` and `replies` tables in SQLite if missing."""
  # Invariant: SQLite schema must exist before serving any HTTP request.
  # Why: Prevents OperationalError when a client queries an uninitialized DB.
  # Example: `init_sqlite_db("comments.db")` creates `comments` & `replies`.
  with sqlite3.connect(db_path) as conn:
    conn.executescript(SCHEMA_SQL)
    conn.commit()


def format_reply_row(row: sqlite3.Row) -> Dict[str, Any]:
  """Serializes a `replies` SQLite row to camelCase JSON."""
  return {
      "id": row["id"],
      "content": row["content"],
      "author": row["author"],
      "createdAt": row["created_at"],
      "updatedAt": row["updated_at"],
      "thumbsUp": json.loads(row["thumbs_up_json"]),
  }


def format_comment_row(
    row: sqlite3.Row, replies: List[Dict[str, Any]]
) -> Dict[str, Any]:
  """Serializes a `comments` SQLite row and its replies to camelCase JSON."""
  return {
      "id": row["id"],
      "documentId": row["document_id"],
      "anchor": json.loads(row["anchor_json"]),
      "content": row["content"],
      "author": row["author"],
      "createdAt": row["created_at"],
      "updatedAt": row["updated_at"],
      "resolved": bool(row["resolved"]),
      "orphaned": bool(row["orphaned"]),
      "thumbsUp": json.loads(row["thumbs_up_json"]),
      "replies": replies,
  }


class SqliteCommentStore:
  """SQLite persistence store for OmniComment threads and replies."""

  def __init__(self, db_path: str) -> None:
    self.db_path = db_path
    init_sqlite_db(self.db_path)

  def _connect(self) -> sqlite3.Connection:
    conn = sqlite3.connect(self.db_path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn

  def list_comments(
      self, doc_id: str, include_resolved: bool = True
  ) -> List[Dict[str, Any]]:
    """Lists all comment threads for `doc_id` ordered by creation time."""
    with self._connect() as conn:
      sql = "SELECT * FROM comments WHERE document_id = ?"
      if not include_resolved:
        sql += " AND resolved = 0"
      sql += " ORDER BY created_at ASC"
      rows = conn.execute(sql, (doc_id,)).fetchall()
      result: List[Dict[str, Any]] = []
      for row in rows:
        reply_rows = conn.execute(
            "SELECT * FROM replies WHERE comment_id = ? ORDER BY created_at ASC",
            (row["id"],),
        ).fetchall()
        replies = [format_reply_row(r) for r in reply_rows]
        result.append(format_comment_row(row, replies))
      return result

  def get_comment(
      self, doc_id: str, comment_id: str
  ) -> Optional[Dict[str, Any]]:
    """Fetches a single comment thread by `doc_id` and `comment_id`."""
    with self._connect() as conn:
      row = conn.execute(
          "SELECT * FROM comments WHERE id = ? AND document_id = ?",
          (comment_id, doc_id),
      ).fetchone()
      if row is None:
        return None
      reply_rows = conn.execute(
          "SELECT * FROM replies WHERE comment_id = ? ORDER BY created_at ASC",
          (comment_id,),
      ).fetchall()
      replies = [format_reply_row(r) for r in reply_rows]
      return format_comment_row(row, replies)

  def create_comment(
      self, doc_id: str, payload: Dict[str, Any]
  ) -> Dict[str, Any]:
    """Inserts a new comment thread into SQLite and returns the record."""
    # Invariant: Every stored comment has a non-empty anchor and unique ID.
    # Why: Web clients rely on `id` and `anchor.text` for highlight rendering.
    # Example: POST `/api/documents/doc-1/comments` -> `comment-a1b2c3d4e5f6`.
    now = utc_now_iso()
    raw_id = str(payload.get("id") or "").strip()
    comment_id = raw_id if raw_id else f"comment-{uuid.uuid4().hex[:12]}"
    anchor = payload.get("anchor") or {
        "text": str(payload.get("anchorText") or "Selected text"),
        "startLine": 0,
        "startChar": 0,
        "endLine": 0,
        "endChar": 0,
    }
    content = str(payload.get("content") or "").strip()
    author = str(payload.get("author") or "Anonymous").strip()

    with self._connect() as conn:
      conn.execute(
          """
          INSERT INTO comments (
              id, document_id, anchor_json, content, author,
              created_at, updated_at, resolved, orphaned, thumbs_up_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, '[]')
          """,
          (
              comment_id,
              doc_id,
              json.dumps(anchor),
              content,
              author,
              now,
              now,
          ),
      )
      conn.commit()
    created = self.get_comment(doc_id, comment_id)
    return created or {}

  def update_comment(
      self, doc_id: str, comment_id: str, payload: Dict[str, Any]
  ) -> Optional[Dict[str, Any]]:
    """Updates `content`, `resolved`, `orphaned`, or `thumbsUp` on a thread."""
    existing = self.get_comment(doc_id, comment_id)
    if existing is None:
      return None

    now = utc_now_iso()
    content = payload.get("content", existing["content"])
    resolved = int(bool(payload.get("resolved", existing["resolved"])))
    orphaned = int(bool(payload.get("orphaned", existing["orphaned"])))
    thumbs_up = payload.get("thumbsUp", existing["thumbsUp"])

    with self._connect() as conn:
      conn.execute(
          """
          UPDATE comments
          SET content = ?, resolved = ?, orphaned = ?, thumbs_up_json = ?, updated_at = ?
          WHERE id = ? AND document_id = ?
          """,
          (
              content,
              resolved,
              orphaned,
              json.dumps(thumbs_up),
              now,
              comment_id,
              doc_id,
          ),
      )
      conn.commit()
    return self.get_comment(doc_id, comment_id)

  def add_reply(
      self, doc_id: str, comment_id: str, payload: Dict[str, Any]
  ) -> Optional[Dict[str, Any]]:
    """Appends a reply to an existing comment thread in SQLite."""
    existing = self.get_comment(doc_id, comment_id)
    if existing is None:
      return None

    now = utc_now_iso()
    raw_id = str(payload.get("id") or "").strip()
    reply_id = raw_id if raw_id else f"reply-{uuid.uuid4().hex[:12]}"
    content = str(payload.get("content") or "").strip()
    author = str(payload.get("author") or "Anonymous").strip()

    with self._connect() as conn:
      conn.execute(
          """
          INSERT INTO replies (
              id, comment_id, content, author, created_at, updated_at, thumbs_up_json
          ) VALUES (?, ?, ?, ?, ?, ?, '[]')
          """,
          (reply_id, comment_id, content, author, now, now),
      )
      conn.execute(
          "UPDATE comments SET updated_at = ? WHERE id = ?",
          (now, comment_id),
      )
      conn.commit()

    return {
        "id": reply_id,
        "content": content,
        "author": author,
        "createdAt": now,
        "updatedAt": now,
        "thumbsUp": [],
    }

  def delete_comment(self, doc_id: str, comment_id: str) -> bool:
    """Deletes a comment thread and its replies from SQLite."""
    with self._connect() as conn:
      cursor = conn.execute(
          "DELETE FROM comments WHERE id = ? AND document_id = ?",
          (comment_id, doc_id),
      )
      conn.execute("DELETE FROM replies WHERE comment_id = ?", (comment_id,))
      conn.commit()
      return cursor.rowcount > 0


def parse_route(path_str: str) -> Tuple[str, Optional[str], Optional[str]]:
  """Classifies an incoming URL path into a named route and parameters."""
  if path_str == "/health":
    return ("health", None, None)

  match_col = COMMENTS_COLLECTION_RE.match(path_str)
  if match_col:
    return ("collection", unquote(match_col.group(1)), None)

  match_replies = COMMENT_REPLIES_RE.match(path_str)
  if match_replies:
    return (
        "replies",
        unquote(match_replies.group(1)),
        unquote(match_replies.group(2)),
    )

  match_item = COMMENT_ITEM_RE.match(path_str)
  if match_item:
    return (
        "item",
        unquote(match_item.group(1)),
        unquote(match_item.group(2)),
    )

  return ("static", None, None)


def create_handler(store: SqliteCommentStore):
  """Creates an HTTP request handler bound to `store`."""

  class OmniCommentRequestHandler(BaseHTTPRequestHandler):
    """Serves both the SQLite REST API and the embedded Web App static files."""

    def _send_json(self, status_code: int, data: Dict[str, Any]) -> None:
      body = json.dumps(data).encode("utf-8")
      self.send_response(status_code)
      self.send_header("Content-Type", "application/json; charset=utf-8")
      self.send_header("Content-Length", str(len(body)))
      self.send_header("Access-Control-Allow-Origin", "*")
      self.send_header(
          "Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS"
      )
      self.send_header(
          "Access-Control-Allow-Headers", "Content-Type, Authorization"
      )
      self.end_headers()
      self.wfile.write(body)

    def _send_file(self, file_path: Path, content_type: str) -> None:
      if not file_path.is_file():
        self._send_json(404, {"success": False, "error": "File not found"})
        return
      raw = file_path.read_bytes()
      self.send_response(200)
      self.send_header("Content-Type", content_type)
      self.send_header("Content-Length", str(len(raw)))
      self.send_header("Access-Control-Allow-Origin", "*")
      self.end_headers()
      self.wfile.write(raw)

    def _read_json_body(self) -> Dict[str, Any]:
      length = int(self.headers.get("Content-Length") or "0")
      if length <= 0:
        return {}
      raw = self.rfile.read(length).decode("utf-8")
      return json.loads(raw) if raw.strip() else {}

    def do_OPTIONS(self) -> None:  # pylint: disable=invalid-name
      self._send_json(200, {"ok": True})

    def do_GET(self) -> None:  # pylint: disable=invalid-name
      parsed = urlparse(self.path)
      route, doc_id, comment_id = parse_route(parsed.path)

      if route == "health":
        self._send_json(
            200,
            {
                "status": "ok",
                "service": "omnicomment-python-sqlite",
                "dbPath": store.db_path,
                "timestamp": utc_now_iso(),
            },
        )
        return

      if route == "collection" and doc_id:
        qs = parse_qs(parsed.query)
        inc_res = qs.get("includeResolved", ["true"])[0].lower() != "false"
        comments = store.list_comments(doc_id, include_resolved=inc_res)
        self._send_json(
            200,
            {"success": True, "count": len(comments), "comments": comments},
        )
        return

      if route == "item" and doc_id and comment_id:
        comment = store.get_comment(doc_id, comment_id)
        if comment is None:
          self._send_json(404, {"success": False, "error": "Comment not found"})
          return
        self._send_json(200, {"success": True, "comment": comment})
        return

      self._serve_static(parsed.path)

    def _serve_static(self, req_path: str) -> None:
      if req_path in ("/", "/index.html"):
        self._send_file(SCRIPT_DIR / "index.html", "text/html; charset=utf-8")
        return
      if req_path in ("/omnicomment-web.js", "/dist/web/omnicomment-web.js"):
        self._send_file(
            DIST_WEB_DIR / "omnicomment-web.js",
            "application/javascript; charset=utf-8",
        )
        return
      if req_path in (
          "/omnicomment-web.esm.js",
          "/dist/web/omnicomment-web.esm.js",
      ):
        self._send_file(
            DIST_WEB_DIR / "omnicomment-web.esm.js",
            "application/javascript; charset=utf-8",
        )
        return
      if req_path in ("/omnicomment-web.css", "/dist/web/omnicomment-web.css"):
        self._send_file(
            DIST_WEB_DIR / "omnicomment-web.css", "text/css; charset=utf-8"
        )
        return
      self._send_json(404, {"success": False, "error": "Not found"})

    def do_POST(self) -> None:  # pylint: disable=invalid-name
      parsed = urlparse(self.path)
      route, doc_id, comment_id = parse_route(parsed.path)
      payload = self._read_json_body()

      if route == "collection" and doc_id:
        created = store.create_comment(doc_id, payload)
        self._send_json(201, {"success": True, "comment": created})
        return

      if route == "replies" and doc_id and comment_id:
        reply = store.add_reply(doc_id, comment_id, payload)
        if reply is None:
          self._send_json(404, {"success": False, "error": "Comment not found"})
          return
        self._send_json(201, {"success": True, "reply": reply})
        return

      self._send_json(404, {"success": False, "error": "Not found"})

    def do_PATCH(self) -> None:  # pylint: disable=invalid-name
      parsed = urlparse(self.path)
      route, doc_id, comment_id = parse_route(parsed.path)
      if route != "item" or not doc_id or not comment_id:
        self._send_json(404, {"success": False, "error": "Not found"})
        return

      payload = self._read_json_body()
      updated = store.update_comment(doc_id, comment_id, payload)
      if updated is None:
        self._send_json(404, {"success": False, "error": "Comment not found"})
        return
      self._send_json(200, {"success": True, "comment": updated})

    def do_DELETE(self) -> None:  # pylint: disable=invalid-name
      parsed = urlparse(self.path)
      route, doc_id, comment_id = parse_route(parsed.path)
      if route != "item" or not doc_id or not comment_id:
        self._send_json(404, {"success": False, "error": "Not found"})
        return

      deleted = store.delete_comment(doc_id, comment_id)
      if not deleted:
        self._send_json(404, {"success": False, "error": "Comment not found"})
        return
      self._send_json(200, {"success": True, "deletedId": comment_id})

    def log_message(self, fmt: str, *args: Any) -> None:
      if os.environ.get("OMNICOMMENT_QUIET") == "1":
        return
      super().log_message(fmt, *args)

  return OmniCommentRequestHandler


def main() -> None:
  parser = argparse.ArgumentParser(
      description="Run the OmniComment Python + SQLite Server and Web App Demo."
  )
  parser.add_argument("--host", default="127.0.0.1", help="Bind address")
  parser.add_argument("--port", type=int, default=8000, help="HTTP port")
  parser.add_argument(
      "--db",
      default=os.environ.get(
          "OMNICOMMENT_DB_PATH", str(SCRIPT_DIR / "comments.db")
      ),
      help="Path to SQLite database file",
  )
  args = parser.parse_args()

  store = SqliteCommentStore(args.db)
  server = ThreadingHTTPServer((args.host, args.port), create_handler(store))
  print(
      f"OmniComment Python + SQLite server listening on http://{args.host}:{args.port}"
  )
  print(f"SQLite database: {args.db}")
  try:
    server.serve_forever()
  except KeyboardInterrupt:
    pass
  finally:
    server.server_close()


if __name__ == "__main__":
  main()
