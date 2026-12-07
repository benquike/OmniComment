"""OmniComment Python FastAPI Persistence Server.

High-performance asynchronous REST API for persisting OmniComment threads,
replies, resolutions, and reactions with SQLite storage and Pydantic validation.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Set

import aiosqlite
from fastapi import FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

DATABASE_PATH = os.environ.get("OMNICOMMENT_DB_PATH", "comments.db")


# ------------------------------------------------------------------------------
# Pydantic Schemas (W3C Web Annotation & OmniComment Compatible)
# ------------------------------------------------------------------------------

class CamelModel(BaseModel):
    """Base model enforcing camelCase serialization for browser SDK compatibility."""
    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        from_attributes=True,
    )


class CommentAnchor(CamelModel):
    """Exact position and text coordinates of an anchored comment in a document."""
    text: str = Field(..., min_length=1, description="Highlighted text content")
    start_line: int = Field(..., ge=0, description="Start line number (0-based)")
    start_char: int = Field(..., ge=0, description="Start character offset")
    end_line: int = Field(..., ge=0, description="End line number (0-based)")
    end_char: int = Field(..., ge=0, description="End character offset")


class CommentReply(CamelModel):
    """A response or discussion message inside a comment thread."""
    id: str
    content: str
    author: str
    created_at: str
    updated_at: Optional[str] = None
    thumbs_up: List[str] = Field(default_factory=list)


class OmniComment(CamelModel):
    """Top-level comment thread entity."""
    id: str
    document_id: str
    anchor: CommentAnchor
    content: str
    author: str
    created_at: str
    updated_at: str
    resolved: bool = False
    orphaned: bool = False
    thumbs_up: List[str] = Field(default_factory=list)
    visibility: str = Field(default="public", pattern="^(public|author_and_admin|private)$")
    replies: List[CommentReply] = Field(default_factory=list)


class CreateCommentDto(CamelModel):
    """Payload for creating a new comment thread."""
    id: Optional[str] = None
    anchor: CommentAnchor
    content: str = Field(..., min_length=1, max_length=10000)
    author: str = Field(..., min_length=1, max_length=100)
    visibility: str = Field(default="public", pattern="^(public|author_and_admin|private)$")


class UpdateCommentDto(CamelModel):
    """Payload for editing comment content, status, or reactions."""
    content: Optional[str] = Field(None, min_length=1, max_length=10000)
    resolved: Optional[bool] = None
    orphaned: Optional[bool] = None
    thumbs_up: Optional[List[str]] = None
    visibility: Optional[str] = Field(None, pattern="^(public|author_and_admin|private)$")


class AddReplyDto(CamelModel):
    """Payload for appending a response to an existing thread."""
    id: Optional[str] = None
    content: str = Field(..., min_length=1, max_length=10000)
    author: str = Field(..., min_length=1, max_length=100)


# ------------------------------------------------------------------------------
# Database Lifecycle & Initialization (HC002, HC004)
# ------------------------------------------------------------------------------

# Invariant: Database tables and indexes must exist prior to processing requests.
# Why: Prevents 500 query failures on fresh service boot.
# Example: Schema creates `comments` and `replies` relational tables with foreign key indexing.
CREATE_COMMENTS_TABLE_SQL = """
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
    thumbs_up_json TEXT NOT NULL DEFAULT '[]',
    visibility TEXT NOT NULL DEFAULT 'public'
);
CREATE INDEX IF NOT EXISTS idx_comments_doc_id ON comments(document_id);
CREATE INDEX IF NOT EXISTS idx_comments_created_at ON comments(created_at);

CREATE TABLE IF NOT EXISTS replies (
    id TEXT PRIMARY KEY,
    comment_id TEXT NOT NULL,
    content TEXT NOT NULL,
    author TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT,
    thumbs_up_json TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY(comment_id) REFERENCES comments(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_replies_comment_id ON replies(comment_id);
"""


async def init_db() -> None:
    """Initializes the SQLite schema."""
    async with aiosqlite.connect(DATABASE_PATH) as db:
        await db.executescript(CREATE_COMMENTS_TABLE_SQL)
        await db.commit()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manages application startup and shutdown lifecycle."""
    await init_db()
    yield


app = FastAPI(
    title="OmniComment Persistence Server (FastAPI)",
    description="Universal in-context comment persistence API for web apps and editors",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_current_iso_time() -> str:
    """Generates an ISO 8601 UTC timestamp."""
    return datetime.now(timezone.utc).isoformat()


# ------------------------------------------------------------------------------
# Data Mapping Helpers
# ------------------------------------------------------------------------------

def map_comment_row(row: Any, replies: List[CommentReply]) -> OmniComment:
    """Constructs an OmniComment instance from a SQLite row tuple."""
    return OmniComment(
        id=row[0],
        document_id=row[1],
        anchor=CommentAnchor(**json.loads(row[2])),
        content=row[3],
        author=row[4],
        created_at=row[5],
        updated_at=row[6],
        resolved=bool(row[7]),
        orphaned=bool(row[8]),
        thumbs_up=json.loads(row[9]),
        visibility=row[10] if len(row) > 10 and row[10] else "public",
        replies=replies,
    )


def can_view_comment(comment: OmniComment, viewer_id: Optional[str], is_admin: bool) -> bool:
    """Server-side visibility gate: enforces public, author_and_admin, and private scopes."""
    vis = comment.visibility or "public"
    if vis == "public":
        return True
    is_author = bool(viewer_id and comment.author == viewer_id.strip())
    if vis == "private":
        return is_author
    return bool(is_admin or is_author)


def _b64url_decode(segment: str) -> bytes:
    pad = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + pad)


def resolve_viewer_from_request(
    authorization: Optional[str],
    x_omni_user: Optional[str],
    x_omni_admin: Optional[str],
) -> tuple[Optional[str], bool]:
    """Verifies HS256 Bearer JWT when OMNICOMMENT_JWT_SECRET is set; else reads proxy headers."""
    secret = os.environ.get("OMNICOMMENT_JWT_SECRET", "")
    if secret and authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1].strip()
        parts = token.split(".")
        if len(parts) != 3:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Malformed JWT")
        signing_input = f"{parts[0]}.{parts[1]}".encode("utf-8")
        expected_sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
        if not hmac.compare_digest(expected_sig, _b64url_decode(parts[2])):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid JWT signature")
        claims = json.loads(_b64url_decode(parts[1]).decode("utf-8"))
        exp = claims.get("exp")
        if exp is not None and datetime.now(timezone.utc).timestamp() > float(exp):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="JWT expired")
        uid = claims.get("sub") or claims.get("userId")
        is_adm = bool(claims.get("isAdmin") or claims.get("role") == "admin")
        return (str(uid) if uid else None, is_adm)
    is_admin = (x_omni_admin or "").lower() in ("1", "true", "yes")
    return (x_omni_user, is_admin)


WS_SUBSCRIBERS: Dict[str, Set[WebSocket]] = {}


async def broadcast_doc_update(doc_id: str, event_type: str = "comments_updated") -> None:
    """Broadcasts a real-time sync notification to all WebSocket clients watching doc_id."""
    clients = list(WS_SUBSCRIBERS.get(doc_id, set()))
    for ws in clients:
        try:
            await ws.send_json({"type": event_type, "documentId": doc_id})
        except Exception:
            WS_SUBSCRIBERS.get(doc_id, set()).discard(ws)


def map_reply_row(row: Any) -> CommentReply:
    """Constructs a CommentReply instance from a SQLite row tuple."""
    return CommentReply(
        id=row[0],
        content=row[1],
        author=row[2],
        created_at=row[3],
        updated_at=row[4],
        thumbs_up=json.loads(row[5]),
    )


# ------------------------------------------------------------------------------
# REST API Endpoints
# ------------------------------------------------------------------------------

@app.get("/health", tags=["System"])
async def health_check() -> Dict[str, Any]:
    """Health check endpoint for container orchestrators."""
    return {
        "status": "ok",
        "service": "omnicomment-python-fastapi",
        "timestamp": get_current_iso_time(),
    }


@app.get("/api/documents/{doc_id}/comments", response_model=Dict[str, Any], tags=["Comments"])
async def list_comments(
    doc_id: str,
    include_resolved: bool = Query(True, alias="includeResolved"),
    sort: str = Query("asc", regex="^(asc|desc)$"),
    authorization: Optional[str] = Header(default=None, alias="Authorization"),
    x_omni_user: Optional[str] = Header(default=None, alias="X-Omni-User"),
    x_omni_admin: Optional[str] = Header(default=None, alias="X-Omni-Admin"),
) -> Dict[str, Any]:
    """Retrieves comments visible to the authenticated viewer for a given document ID."""
    viewer_id, is_admin = resolve_viewer_from_request(authorization, x_omni_user, x_omni_admin)
    async with aiosqlite.connect(DATABASE_PATH) as db:
        query = "SELECT id, document_id, anchor_json, content, author, created_at, updated_at, resolved, orphaned, thumbs_up_json, visibility FROM comments WHERE document_id = ?"
        params: List[Any] = [doc_id]

        if not include_resolved:
            query += " AND resolved = 0"

        query += f" ORDER BY created_at {sort.upper()}"

        cursor = await db.execute(query, params)
        rows = await cursor.fetchall()

        comments: List[OmniComment] = []
        for row in rows:
            comment_id = row[0]
            reply_cursor = await db.execute(
                "SELECT id, content, author, created_at, updated_at, thumbs_up_json FROM replies WHERE comment_id = ? ORDER BY created_at ASC",
                (comment_id,),
            )
            reply_rows = await reply_cursor.fetchall()
            replies = [map_reply_row(r) for r in reply_rows]
            item = map_comment_row(row, replies)
            if can_view_comment(item, viewer_id, is_admin):
                comments.append(item)

        return {
            "success": True,
            "count": len(comments),
            "comments": [c.model_dump(by_alias=True) for c in comments],
        }


@app.get("/api/documents/{doc_id}/comments/{comment_id}", response_model=Dict[str, Any], tags=["Comments"])
async def get_comment(
    doc_id: str,
    comment_id: str,
    authorization: Optional[str] = Header(default=None, alias="Authorization"),
    x_omni_user: Optional[str] = Header(default=None, alias="X-Omni-User"),
    x_omni_admin: Optional[str] = Header(default=None, alias="X-Omni-Admin"),
) -> Dict[str, Any]:
    """Retrieves a single comment thread by ID."""
    viewer_id, is_admin = resolve_viewer_from_request(authorization, x_omni_user, x_omni_admin)
    async with aiosqlite.connect(DATABASE_PATH) as db:
        cursor = await db.execute(
            "SELECT id, document_id, anchor_json, content, author, created_at, updated_at, resolved, orphaned, thumbs_up_json, visibility FROM comments WHERE id = ? AND document_id = ?",
            (comment_id, doc_id),
        )
        row = await cursor.fetchone()
        if not row:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Comment not found")

        reply_cursor = await db.execute(
            "SELECT id, content, author, created_at, updated_at, thumbs_up_json FROM replies WHERE comment_id = ? ORDER BY created_at ASC",
            (comment_id,),
        )
        reply_rows = await reply_cursor.fetchall()
        replies = [map_reply_row(r) for r in reply_rows]
        comment = map_comment_row(row, replies)
        if not can_view_comment(comment, viewer_id, is_admin):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

        return {"success": True, "comment": comment.model_dump(by_alias=True)}


@app.post("/api/documents/{doc_id}/comments", status_code=status.HTTP_201_CREATED, tags=["Comments"])
async def create_comment(doc_id: str, payload: CreateCommentDto) -> Dict[str, Any]:
    """Creates a new comment thread anchored to a text selection."""
    now = get_current_iso_time()
    comment_id = payload.id if payload.id and payload.id.strip() else f"comment-{uuid.uuid4().hex[:12]}"

    new_comment = OmniComment(
        id=comment_id,
        document_id=doc_id,
        anchor=payload.anchor,
        content=payload.content,
        author=payload.author,
        created_at=now,
        updated_at=now,
        resolved=False,
        orphaned=False,
        thumbs_up=[],
        visibility=payload.visibility,
        replies=[],
    )

    async with aiosqlite.connect(DATABASE_PATH) as db:
        await db.execute(
            """
            INSERT INTO comments (id, document_id, anchor_json, content, author, created_at, updated_at, resolved, orphaned, thumbs_up_json, visibility)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                new_comment.id,
                new_comment.document_id,
                json.dumps(new_comment.anchor.model_dump(by_alias=True)),
                new_comment.content,
                new_comment.author,
                new_comment.created_at,
                new_comment.updated_at,
                int(new_comment.resolved),
                int(new_comment.orphaned),
                json.dumps(new_comment.thumbs_up),
                new_comment.visibility,
            ),
        )
        await db.commit()

    await broadcast_doc_update(doc_id, "comment_created")
    await notify_webhook(doc_id, new_comment)
    return {"success": True, "comment": new_comment.model_dump(by_alias=True)}


async def notify_webhook(doc_id: str, comment: OmniComment) -> None:
    """Sends a non-blocking JSON webhook notification when OMNICOMMENT_WEBHOOK_URL is configured."""
    url = os.environ.get("OMNICOMMENT_WEBHOOK_URL", "").strip()
    if not url:
        return
    try:
        import urllib.request
        body = json.dumps({
            "event": "comment_created",
            "documentId": doc_id,
            "comment": comment.model_dump(by_alias=True),
        }).encode("utf-8")
        req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
        urllib.request.urlopen(req, timeout=3)
    except Exception:
        pass


@app.websocket("/ws/documents/{doc_id}")
async def document_ws(websocket: WebSocket, doc_id: str) -> None:
    """Real-time WebSocket stream notifying connected clients when doc comments change."""
    await websocket.accept()
    WS_SUBSCRIBERS.setdefault(doc_id, set()).add(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        WS_SUBSCRIBERS.get(doc_id, set()).discard(websocket)


@app.patch("/api/documents/{doc_id}/comments/{comment_id}", tags=["Comments"])
async def update_comment(doc_id: str, comment_id: str, payload: UpdateCommentDto) -> Dict[str, Any]:
    """Updates comment content, resolved state, or thumbs-up reactions."""
    async with aiosqlite.connect(DATABASE_PATH) as db:
        cursor = await db.execute(
            "SELECT id, document_id, anchor_json, content, author, created_at, updated_at, resolved, orphaned, thumbs_up_json FROM comments WHERE id = ? AND document_id = ?",
            (comment_id, doc_id),
        )
        row = await cursor.fetchone()
        if not row:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Comment not found")

        updates: List[str] = ["updated_at = ?"]
        params: List[Any] = [get_current_iso_time()]

        if payload.content is not None:
            updates.append("content = ?")
            params.append(payload.content)
        if payload.resolved is not None:
            updates.append("resolved = ?")
            params.append(int(payload.resolved))
        if payload.orphaned is not None:
            updates.append("orphaned = ?")
            params.append(int(payload.orphaned))
        if payload.thumbs_up is not None:
            updates.append("thumbs_up_json = ?")
            params.append(json.dumps(payload.thumbs_up))
        if payload.visibility is not None:
            updates.append("visibility = ?")
            params.append(payload.visibility)

        params.extend([comment_id, doc_id])
        sql = f"UPDATE comments SET {', '.join(updates)} WHERE id = ? AND document_id = ?"
        await db.execute(sql, params)
        await db.commit()

    return await get_comment(doc_id, comment_id)


@app.post("/api/documents/{doc_id}/comments/{comment_id}/replies", status_code=status.HTTP_201_CREATED, tags=["Comments"])
async def add_reply(doc_id: str, comment_id: str, payload: AddReplyDto) -> Dict[str, Any]:
    """Appends a new reply to an existing comment thread."""
    async with aiosqlite.connect(DATABASE_PATH) as db:
        # Verify parent comment exists
        cursor = await db.execute(
            "SELECT id FROM comments WHERE id = ? AND document_id = ?",
            (comment_id, doc_id),
        )
        if not await cursor.fetchone():
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Comment thread not found")

        reply_id = payload.id if payload.id and payload.id.strip() else f"reply-{uuid.uuid4().hex[:12]}"
        now = get_current_iso_time()

        new_reply = CommentReply(
            id=reply_id,
            content=payload.content,
            author=payload.author,
            created_at=now,
            updated_at=now,
            thumbs_up=[],
        )

        await db.execute(
            """
            INSERT INTO replies (id, comment_id, content, author, created_at, updated_at, thumbs_up_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                new_reply.id,
                comment_id,
                new_reply.content,
                new_reply.author,
                new_reply.created_at,
                new_reply.updated_at,
                json.dumps(new_reply.thumbs_up),
            ),
        )
        # Update thread's updated_at timestamp
        await db.execute("UPDATE comments SET updated_at = ? WHERE id = ?", (now, comment_id))
        await db.commit()

    return {"success": True, "reply": new_reply.model_dump(by_alias=True)}


@app.delete("/api/documents/{doc_id}/comments/{comment_id}", tags=["Comments"])
async def delete_comment(doc_id: str, comment_id: str) -> Dict[str, Any]:
    """Deletes a comment thread and cascades to all its replies."""
    async with aiosqlite.connect(DATABASE_PATH) as db:
        cursor = await db.execute(
            "DELETE FROM comments WHERE id = ? AND document_id = ?",
            (comment_id, doc_id),
        )
        await db.execute("DELETE FROM replies WHERE comment_id = ?", (comment_id,))
        await db.commit()

        if cursor.rowcount == 0:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Comment not found")

    return {"success": True, "message": f"Comment {comment_id} deleted successfully"}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
