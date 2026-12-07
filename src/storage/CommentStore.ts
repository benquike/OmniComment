import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { Comment, FileVersionInfo, StoredFileComments } from '../core/types';
import { CommentViewer, filterVisibleComments } from '../core/visibility';

/**
 * Extension-managed comment storage, kept outside the commented files.
 *
 * One store per workspace lives in VS Code's private extension storage (context.storageUri), so
 * comments never touch the document (no dirty state, no git noise). Each file's comment array and
 * its file version fingerprint (SHA-256, size, mtime, git commit/blob) are stored keyed by URI.
 */
export interface StoredVoiceBlob {
  id: string;
  mimeType: string;
  durationSec: number;
  data: Buffer;
}

export interface ICommentStore {
  readonly kind: 'sqlite' | 'json';
  readonly location: string;
  load(fileKey: string): Comment[];
  loadForViewer(fileKey: string, viewer: CommentViewer): Comment[];
  loadRecord(fileKey: string): StoredFileComments | undefined;
  listRecords(): StoredFileComments[];
  save(fileKey: string, comments: Comment[], version?: FileVersionInfo): void;
  rename(oldKey: string, newKey: string): void;
  saveVoiceBlob(id: string, mimeType: string, durationSec: number, data: Buffer): void;
  loadVoiceBlob(id: string): StoredVoiceBlob | undefined;
  close(): void;
}

export interface StoreSyncMarker {
  pid: number;
  fileKey: string;
  updatedAt: string;
}

export const STORE_SYNC_FILENAME = 'omnicomment.sync.json';

// Minimal typing for the built-in node:sqlite module (Node 22.5+; VS Code 1.9x+ ships Node 22/24).
interface SqliteStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
}
interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

const SCHEMA_VERSION = 2;
const HEX_SHA_REGEX = /^[0-9a-f]{40,64}$/i;

const VERSION_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ['file_hash', "TEXT NOT NULL DEFAULT ''"],
  ['file_size', 'INTEGER NOT NULL DEFAULT 0'],
  ['file_mtime', 'TEXT'],
  ['git_commit', 'TEXT'],
  ['git_blob', 'TEXT']
];

// Invariant: Comment arrays round-trip through the store as JSON; malformed rows read as empty.
// Why: A corrupt row must never take down highlighting for the whole workspace.
// Example: parseStoredComments('not json') => [].
export function parseStoredComments(json: unknown): Comment[] {
  if (typeof json !== 'string' || !json) {
    return [];
  }
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as Comment[]) : [];
  } catch {
    return [];
  }
}

// Invariant: Only file:// URIs or absolute paths map to local filesystem paths.
// Why: Untitled or virtual buffers do not have a disk path for stat/git inspection.
// Example: resolveLocalFsPath('file:///w/notes.txt') => '/w/notes.txt'.
function resolveLocalFsPath(fileKeyOrPath: string): string | undefined {
  if (!fileKeyOrPath) {
    return undefined;
  }
  if (fileKeyOrPath.startsWith('file://')) {
    try {
      return fileURLToPath(fileKeyOrPath);
    } catch {
      return undefined;
    }
  }
  return path.isAbsolute(fileKeyOrPath) ? fileKeyOrPath : undefined;
}

function readTargetBytes(
  fsPath: string | undefined,
  contentOverride?: string | Uint8Array
): Buffer | undefined {
  if (typeof contentOverride === 'string') {
    return Buffer.from(contentOverride, 'utf8');
  }
  if (contentOverride instanceof Uint8Array) {
    return Buffer.from(contentOverride);
  }
  if (!fsPath) {
    return undefined;
  }
  try {
    return fs.readFileSync(fsPath);
  } catch {
    return undefined;
  }
}

function readDiskMtimeIso(fsPath: string | undefined): string | undefined {
  if (!fsPath) {
    return undefined;
  }
  try {
    return fs.statSync(fsPath).mtime.toISOString();
  } catch {
    return undefined;
  }
}

function resolveGitDirFromMarker(repoDir: string, dotGitPath: string): string | undefined {
  try {
    if (fs.statSync(dotGitPath).isDirectory()) {
      return dotGitPath;
    }
    const content = fs.readFileSync(dotGitPath, 'utf8').trim();
    if (!content.startsWith('gitdir:')) {
      return undefined;
    }
    return path.resolve(repoDir, content.slice('gitdir:'.length).trim());
  } catch {
    return undefined;
  }
}

function findGitDirectory(startDir: string): string | undefined {
  let current = startDir;
  for (let depth = 0; depth < 64; depth++) {
    const dotGit = path.join(current, '.git');
    if (fs.existsSync(dotGit)) {
      return resolveGitDirFromMarker(current, dotGit);
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
  return undefined;
}

function readRefFromPackedRefs(gitDir: string, refName: string): string | undefined {
  try {
    const packed = fs.readFileSync(path.join(gitDir, 'packed-refs'), 'utf8');
    const suffix = ` ${refName}`;
    const matchLine = packed
      .split('\n')
      .map(l => l.trim())
      .find(l => !l.startsWith('#') && l.endsWith(suffix));
    const sha = matchLine?.split(/\s+/)[0];
    return sha && HEX_SHA_REGEX.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

function resolveGitRefSha(gitDir: string, refName: string): string | undefined {
  try {
    const loose = fs.readFileSync(path.join(gitDir, refName), 'utf8').trim();
    if (HEX_SHA_REGEX.test(loose)) {
      return loose;
    }
  } catch {
    // Fall back to packed-refs when the ref has been packed by git gc
  }
  return readRefFromPackedRefs(gitDir, refName);
}

function readGitHeadCommit(fsPath: string | undefined): string | undefined {
  if (!fsPath) {
    return undefined;
  }
  const gitDir = findGitDirectory(path.dirname(fsPath));
  if (!gitDir) {
    return undefined;
  }
  try {
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (head.startsWith('ref:')) {
      return resolveGitRefSha(gitDir, head.slice('ref:'.length).trim());
    }
    return HEX_SHA_REGEX.test(head) ? head : undefined;
  } catch {
    return undefined;
  }
}

// Invariant: Every saved comment row records a deterministic content fingerprint of the target file.
// Why: External SQLite storage decouples comments from the file; without a content hash, callers
//      cannot tell whether the file on disk has drifted since comments were authored.
// Example: computeFileVersion('file:///w/paper.pdf') => { fileHash: 'e3b0...', fileSize: 1420, ... }.
export function computeFileVersion(
  fileKeyOrPath: string,
  contentOverride?: string | Uint8Array
): FileVersionInfo | undefined {
  const fsPath = resolveLocalFsPath(fileKeyOrPath);
  const bytes = readTargetBytes(fsPath, contentOverride);
  if (!bytes) {
    return undefined;
  }
  const fileHash = crypto.createHash('sha256').update(bytes).digest('hex');
  const gitBlob = crypto
    .createHash('sha1')
    .update(`blob ${bytes.byteLength}\0`)
    .update(bytes)
    .digest('hex');
  const fileMtime = readDiskMtimeIso(fsPath);
  const gitCommit = readGitHeadCommit(fsPath);
  return {
    fileHash,
    fileSize: bytes.byteLength,
    ...(fileMtime ? { fileMtime } : {}),
    ...(gitCommit ? { gitCommit } : {}),
    gitBlob
  };
}

// Invariant: A comment's createdFileHash is stamped once on creation and preserved across later edits.
// Why: When a file is modified and comments are carried forward, readers need both the current file
//      hash (on the row) and the original file hash each comment was written against.
// Example: stampCommentVersion(newComment, v1) sets createdFileHash = v1.fileHash.
export function stampCommentsWithVersion(
  comments: Comment[],
  version?: FileVersionInfo
): Comment[] {
  if (!version?.fileHash) {
    return comments;
  }
  return comments.map(comment => {
    if (comment.createdFileHash) {
      return comment;
    }
    comment.createdFileHash = version.fileHash;
    comment.fileVersion = comment.fileVersion ?? version;
    return comment;
  });
}

function backfillCommentsFromRowVersion(
  comments: Comment[],
  rowVersion?: FileVersionInfo
): Comment[] {
  if (!rowVersion?.fileHash) {
    return comments;
  }
  return comments.map(comment => ({
    ...comment,
    createdFileHash: comment.createdFileHash || rowVersion.fileHash,
    fileVersion: comment.fileVersion ?? rowVersion
  }));
}

function rowToFileVersion(row: Record<string, unknown> | undefined): FileVersionInfo | undefined {
  const fileHash = typeof row?.file_hash === 'string' ? row.file_hash : '';
  if (!fileHash) {
    return undefined;
  }
  const fileSize = typeof row?.file_size === 'number' ? row.file_size : 0;
  const fileMtime = typeof row?.file_mtime === 'string' && row.file_mtime ? row.file_mtime : undefined;
  const gitCommit = typeof row?.git_commit === 'string' && row.git_commit ? row.git_commit : undefined;
  const gitBlob = typeof row?.git_blob === 'string' && row.git_blob ? row.git_blob : undefined;
  return {
    fileHash,
    fileSize,
    ...(fileMtime ? { fileMtime } : {}),
    ...(gitCommit ? { gitCommit } : {}),
    ...(gitBlob ? { gitBlob } : {})
  };
}

function rowToStoredFileComments(
  fileKey: string,
  row: Record<string, unknown> | undefined
): StoredFileComments | undefined {
  if (!row) {
    return undefined;
  }
  const fileVersion = rowToFileVersion(row);
  const comments = backfillCommentsFromRowVersion(parseStoredComments(row.comments), fileVersion);
  return {
    fileKey,
    comments,
    ...(fileVersion ? { fileVersion } : {}),
    ...(typeof row.updated_at === 'string' ? { updatedAt: row.updated_at } : {})
  };
}

// Invariant: Every store mutation writes a lightweight sync marker file alongside the database.
// Why: External CLI/MCP agents mutate SQLite in a separate OS process; the running VS Code window
//      watches omnicomment.sync.json to invalidate its cache and live-refresh open editors/viewers.
// Example: writeStoreSyncMarker('/dir/omnicomment.db', 'file:///w/doc.md') -> omnicomment.sync.json.
export function writeStoreSyncMarker(storeLocation: string, fileKey: string): void {
  try {
    const syncPath = path.join(path.dirname(storeLocation), STORE_SYNC_FILENAME);
    const marker: StoreSyncMarker = {
      pid: process.pid,
      fileKey,
      updatedAt: new Date().toISOString()
    };
    fs.writeFileSync(syncPath, JSON.stringify(marker), 'utf8');
  } catch {
    // Non-fatal if directory is read-only or torn down during test cleanup
  }
}

class SqliteCommentStore implements ICommentStore {
  readonly kind = 'sqlite' as const;
  private readonly db: SqliteDatabase;

  constructor(readonly location: string, DatabaseSync: new (file: string) => SqliteDatabase) {
    this.db = new DatabaseSync(location);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS file_comments (
        file_key   TEXT PRIMARY KEY,
        comments   TEXT NOT NULL,
        file_hash  TEXT NOT NULL DEFAULT '',
        file_size  INTEGER NOT NULL DEFAULT 0,
        file_mtime TEXT,
        git_commit TEXT,
        git_blob   TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS voice_clips (
        id           TEXT PRIMARY KEY,
        mime_type    TEXT NOT NULL,
        duration_sec REAL NOT NULL DEFAULT 0,
        data         BLOB NOT NULL,
        created_at   TEXT NOT NULL
      );
    `);
    this.migrateSchema();
  }

  // Invariant: Existing v1 databases gain the v2 file version columns without data loss.
  // Why: Users upgrading from v0.2.x/v0.3.0 already have omnicomment.db with the 3-column table.
  // Example: v1 file_comments -> ALTER TABLE adds file_hash, file_size, file_mtime, git_commit, git_blob.
  private migrateSchema(): void {
    const columns = this.db.prepare('PRAGMA table_info(file_comments)').all();
    const existing = new Set(columns.map(c => String(c.name)));
    for (const [colName, colDef] of VERSION_COLUMNS) {
      if (!existing.has(colName)) {
        this.db.exec(`ALTER TABLE file_comments ADD COLUMN ${colName} ${colDef}`);
      }
    }
    this.db
      .prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
      .run('schema_version', String(SCHEMA_VERSION));
  }

  loadRecord(fileKey: string): StoredFileComments | undefined {
    const row = this.db
      .prepare(
        `SELECT comments, file_hash, file_size, file_mtime, git_commit, git_blob, updated_at
         FROM file_comments WHERE file_key = ?`
      )
      .get(fileKey);
    return rowToStoredFileComments(fileKey, row);
  }

  listRecords(): StoredFileComments[] {
    const rows = this.db
      .prepare(
        `SELECT file_key, comments, file_hash, file_size, file_mtime, git_commit, git_blob, updated_at
         FROM file_comments ORDER BY updated_at DESC`
      )
      .all();
    const records: StoredFileComments[] = [];
    for (const row of rows) {
      const key = typeof row.file_key === 'string' ? row.file_key : '';
      const record = key ? rowToStoredFileComments(key, row) : undefined;
      if (record) {
        records.push(record);
      }
    }
    return records;
  }

  load(fileKey: string): Comment[] {
    return this.loadRecord(fileKey)?.comments ?? [];
  }

  loadForViewer(fileKey: string, viewer: CommentViewer): Comment[] {
    return filterVisibleComments(this.load(fileKey), viewer);
  }

  save(fileKey: string, comments: Comment[], version?: FileVersionInfo): void {
    if (comments.length === 0) {
      this.db.prepare('DELETE FROM file_comments WHERE file_key = ?').run(fileKey);
      writeStoreSyncMarker(this.location, fileKey);
      return;
    }
    const effectiveVersion = version ?? computeFileVersion(fileKey);
    const stamped = stampCommentsWithVersion(comments, effectiveVersion);
    this.db
      .prepare(
        `INSERT INTO file_comments (
           file_key, comments, file_hash, file_size, file_mtime, git_commit, git_blob, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(file_key) DO UPDATE SET
           comments   = excluded.comments,
           file_hash  = excluded.file_hash,
           file_size  = excluded.file_size,
           file_mtime = excluded.file_mtime,
           git_commit = excluded.git_commit,
           git_blob   = excluded.git_blob,
           updated_at = excluded.updated_at`
      )
      .run(
        fileKey,
        JSON.stringify(stamped),
        effectiveVersion?.fileHash ?? '',
        effectiveVersion?.fileSize ?? 0,
        effectiveVersion?.fileMtime ?? null,
        effectiveVersion?.gitCommit ?? null,
        effectiveVersion?.gitBlob ?? null,
        new Date().toISOString()
      );
    writeStoreSyncMarker(this.location, fileKey);
  }

  rename(oldKey: string, newKey: string): void {
    this.db.prepare('UPDATE OR REPLACE file_comments SET file_key = ? WHERE file_key = ?').run(newKey, oldKey);
    writeStoreSyncMarker(this.location, newKey);
  }

  saveVoiceBlob(id: string, mimeType: string, durationSec: number, data: Buffer): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO voice_clips (id, mime_type, duration_sec, data, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(id, mimeType, durationSec, data, new Date().toISOString());
  }

  loadVoiceBlob(id: string): StoredVoiceBlob | undefined {
    const row = this.db
      .prepare('SELECT id, mime_type, duration_sec, data FROM voice_clips WHERE id = ?')
      .get(id);
    if (!row || !row.data) {
      return undefined;
    }
    const raw = row.data;
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
    return {
      id: String(row.id || id),
      mimeType: String(row.mime_type || 'audio/webm'),
      durationSec: typeof row.duration_sec === 'number' ? row.duration_sec : 0,
      data
    };
  }

  close(): void {
    this.db.close();
  }
}

interface JsonStoredEntry {
  comments: Comment[];
  fileVersion?: FileVersionInfo;
  updatedAt?: string;
}

// Invariant: Same contract as the SQLite store, persisted as one JSON file.
// Why: Fallback for VS Code builds whose Node runtime lacks node:sqlite (older than ~1.9x).
// Example: { "file:///w/notes.txt": { comments: [...], fileVersion: {...} } } in omnicomment.json.
class JsonCommentStore implements ICommentStore {
  readonly kind = 'json' as const;
  private data: Record<string, Comment[] | JsonStoredEntry>;

  constructor(readonly location: string) {
    this.data = this.readFromDisk();
  }

  private readFromDisk(): Record<string, Comment[] | JsonStoredEntry> {
    try {
      return JSON.parse(fs.readFileSync(this.location, 'utf8'));
    } catch {
      return {};
    }
  }

  loadRecord(fileKey: string): StoredFileComments | undefined {
    this.data = this.readFromDisk();
    const raw = this.data[fileKey];
    if (!raw) {
      return undefined;
    }
    if (Array.isArray(raw)) {
      return { fileKey, comments: raw };
    }
    const comments = Array.isArray(raw.comments)
      ? backfillCommentsFromRowVersion(raw.comments, raw.fileVersion)
      : [];
    return {
      fileKey,
      comments,
      ...(raw.fileVersion ? { fileVersion: raw.fileVersion } : {}),
      ...(raw.updatedAt ? { updatedAt: raw.updatedAt } : {})
    };
  }

  listRecords(): StoredFileComments[] {
    this.data = this.readFromDisk();
    const records: StoredFileComments[] = [];
    for (const key of Object.keys(this.data)) {
      const record = this.loadRecord(key);
      if (record) {
        records.push(record);
      }
    }
    return records;
  }

  load(fileKey: string): Comment[] {
    return this.loadRecord(fileKey)?.comments ?? [];
  }

  loadForViewer(fileKey: string, viewer: CommentViewer): Comment[] {
    return filterVisibleComments(this.load(fileKey), viewer);
  }

  save(fileKey: string, comments: Comment[], version?: FileVersionInfo): void {
    this.data = this.readFromDisk();
    if (comments.length === 0) {
      delete this.data[fileKey];
    } else {
      const effectiveVersion = version ?? computeFileVersion(fileKey);
      const stamped = stampCommentsWithVersion(comments, effectiveVersion);
      this.data[fileKey] = {
        comments: stamped,
        ...(effectiveVersion ? { fileVersion: effectiveVersion } : {}),
        updatedAt: new Date().toISOString()
      };
    }
    this.flush(fileKey);
  }

  rename(oldKey: string, newKey: string): void {
    this.data = this.readFromDisk();
    if (!(oldKey in this.data)) {
      return;
    }
    this.data[newKey] = this.data[oldKey];
    delete this.data[oldKey];
    this.flush(newKey);
  }

  saveVoiceBlob(id: string, mimeType: string, durationSec: number, data: Buffer): void {
    const dir = path.join(path.dirname(this.location), 'voice-db');
    fs.mkdirSync(dir, { recursive: true });
    const safeId = id.replace(/[^a-zA-Z0-9._-]/g, '_');
    const filePath = path.join(dir, `${safeId}.json`);
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        id,
        mimeType,
        durationSec,
        dataBase64: data.toString('base64'),
        createdAt: new Date().toISOString()
      })
    );
  }

  loadVoiceBlob(id: string): StoredVoiceBlob | undefined {
    const safeId = id.replace(/[^a-zA-Z0-9._-]/g, '_');
    const filePath = path.join(path.dirname(this.location), 'voice-db', `${safeId}.json`);
    if (!fs.existsSync(filePath)) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!parsed || typeof parsed.dataBase64 !== 'string') {
        return undefined;
      }
      return {
        id: String(parsed.id || id),
        mimeType: String(parsed.mimeType || 'audio/webm'),
        durationSec: typeof parsed.durationSec === 'number' ? parsed.durationSec : 0,
        data: Buffer.from(parsed.dataBase64, 'base64')
      };
    } catch {
      return undefined;
    }
  }

  close(): void {
    // Writes are flushed eagerly
  }

  private flush(fileKey: string): void {
    const tmp = `${this.location}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.location);
    writeStoreSyncMarker(this.location, fileKey);
  }
}

// Invariant: Opens the workspace comment store in `storageDir`, preferring SQLite.
// Why: node:sqlite needs no native module, so the VSIX stays platform-independent; JSON is the
//      fallback when the runtime lacks it.
// Example: openCommentStore('/home/u/.config/Code/User/workspaceStorage/abc/benquike.omnicomment').
export function openCommentStore(storageDir: string): ICommentStore {
  fs.mkdirSync(storageDir, { recursive: true });
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { DatabaseSync } = require('node:sqlite');
    return new SqliteCommentStore(path.join(storageDir, 'omnicomment.db'), DatabaseSync);
  } catch {
    return new JsonCommentStore(path.join(storageDir, 'omnicomment.json'));
  }
}
