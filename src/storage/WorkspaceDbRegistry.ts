import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { openCommentStore, STORE_SYNC_FILENAME, StoreSyncMarker } from './CommentStore';

export interface WorkspaceRegistryEntry {
  workspaceFolder: string;
  storageDir: string;
  dbPath: string;
  updatedAt: string;
}

export interface WorkspaceRegistryFile {
  version: 1;
  workspaces: Record<string, WorkspaceRegistryEntry>;
  globalStorageDir?: string;
}

const EXTENSION_STORAGE_FOLDER = 'benquike.omnicomment';

// Invariant: Resolves the path to the user-level workspace-to-DB registry JSON file.
// Why: External CLI and MCP processes need a fast, deterministic lookup table mapping workspace
//      directories to VS Code's hashed workspaceStorage/<hash>/benquike.omnicomment directory.
// Example: getWorkspaceRegistryPath() => '/home/u/.config/omnicomment/workspaces.json'.
export function getWorkspaceRegistryPath(): string {
  if (process.env.OMNICOMMENT_REGISTRY_PATH) {
    return process.env.OMNICOMMENT_REGISTRY_PATH;
  }
  const configRoot = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(configRoot, 'omnicomment', 'workspaces.json');
}

// Invariant: Normalizes any local file path or file:// URI into a canonical file:// URI string.
// Why: SQLite rows in file_comments are keyed by VS Code's canonical file:///... URI.
// Example: toCanonicalFileUri('/w/doc.md') => 'file:///w/doc.md'.
export function toCanonicalFileUri(filePathOrUri: string): string {
  if (filePathOrUri.startsWith('file://')) {
    try {
      return pathToFileURL(fileURLToPath(filePathOrUri)).toString();
    } catch {
      return filePathOrUri;
    }
  }
  return pathToFileURL(path.resolve(filePathOrUri)).toString();
}

// Invariant: Normalizes a file:// URI or relative/absolute path into an absolute filesystem path.
// Why: Prefix matching against workspace folders requires normalized POSIX/OS filesystem paths.
// Example: toCanonicalFsPath('file:///w/doc.md') => '/w/doc.md'.
export function toCanonicalFsPath(filePathOrUri: string): string {
  if (filePathOrUri.startsWith('file://')) {
    try {
      return path.resolve(fileURLToPath(filePathOrUri));
    } catch {
      return filePathOrUri;
    }
  }
  return path.resolve(filePathOrUri);
}

export function readWorkspaceRegistry(registryPath = getWorkspaceRegistryPath()): WorkspaceRegistryFile {
  try {
    const raw = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
    if (raw && typeof raw.workspaces === 'object') {
      return {
        version: 1,
        workspaces: raw.workspaces,
        ...(typeof raw.globalStorageDir === 'string' ? { globalStorageDir: raw.globalStorageDir } : {})
      };
    }
  } catch {
    // Missing or unreadable registry initializes as empty
  }
  return { version: 1, workspaces: {} };
}

// Invariant: Registers the active VS Code workspace folder(s) and storageDir in workspaces.json.
// Why: Keeps the external agent lookup table up to date whenever a workspace is opened in VS Code.
// Example: registerWorkspaceStorage(['/w/project'], '/cfg/workspaceStorage/abc/benquike.omnicomment').
export function registerWorkspaceStorage(
  workspaceFolders: readonly string[],
  storageDir: string,
  globalStorageDir?: string,
  registryPath = getWorkspaceRegistryPath()
): void {
  try {
    const registry = readWorkspaceRegistry(registryPath);
    const dbPath = path.join(storageDir, 'omnicomment.db');
    const now = new Date().toISOString();
    for (const folder of workspaceFolders) {
      const normalized = toCanonicalFsPath(folder);
      registry.workspaces[normalized] = {
        workspaceFolder: normalized,
        storageDir,
        dbPath,
        updatedAt: now
      };
    }
    if (globalStorageDir) {
      registry.globalStorageDir = globalStorageDir;
    }
    fs.mkdirSync(path.dirname(registryPath), { recursive: true });
    const tmpPath = `${registryPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(registry, null, 2), 'utf8');
    fs.renameSync(tmpPath, registryPath);
  } catch {
    // Registry persistence is best-effort and must never block extension activation
  }
}

function isTargetInsideFolder(targetFsPath: string, folderFsPath: string): boolean {
  const normalizedFolder = path.resolve(folderFsPath);
  const normalizedTarget = path.resolve(targetFsPath);
  if (normalizedTarget === normalizedFolder) {
    return true;
  }
  return normalizedTarget.startsWith(normalizedFolder + path.sep);
}

function findLongestPrefixMatch(
  targetFsPath: string,
  candidates: ReadonlyArray<{ folder: string; storageDir: string }>
): string | undefined {
  let bestMatch: { folder: string; storageDir: string } | undefined;
  for (const candidate of candidates) {
    if (!isTargetInsideFolder(targetFsPath, candidate.folder)) {
      continue;
    }
    if (!bestMatch || candidate.folder.length > bestMatch.folder.length) {
      bestMatch = candidate;
    }
  }
  return bestMatch?.storageDir;
}

function isEphemeralTestStorageDir(dir: string | undefined): boolean {
  if (!dir || Boolean(process.env.OMNICOMMENT_REGISTRY_PATH)) {
    return false;
  }
  return dir.includes('omnicomment-e2e-');
}

function getVscodeUserDirs(): string[] {
  const home = os.homedir();
  const dirs: string[] = [];
  if (process.env.VSCODE_USER_DATA_DIR) {
    dirs.push(process.env.VSCODE_USER_DATA_DIR);
  }
  // Invariant: Include Remote-SSH server User directories ahead of local desktop directories.
  // Why: On remote Linux hosts, VS Code Remote-SSH stores workspaceStorage under ~/.vscode-server/data/User.
  // Example: ~/.vscode-server/data/User/workspaceStorage/<hash>/benquike.omnicomment/omnicomment.db.
  for (const serverDir of ['.vscode-server', '.vscode-server-insiders', '.cursor-server', '.vscodium-server']) {
    dirs.push(path.join(home, serverDir, 'data', 'User'));
  }
  const configRoot = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  for (const product of ['Code', 'Code - Insiders', 'Cursor', 'VSCodium']) {
    dirs.push(path.join(configRoot, product, 'User'));
  }
  if (process.platform === 'darwin') {
    dirs.push(path.join(home, 'Library', 'Application Support', 'Code', 'User'));
  }
  if (process.platform === 'win32' && process.env.APPDATA) {
    dirs.push(path.join(process.env.APPDATA, 'Code', 'User'));
  }
  return dirs.filter(d => fs.existsSync(d));
}

function readWorkspaceFolderFromJson(workspaceJsonPath: string): string | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(workspaceJsonPath, 'utf8'));
    if (typeof parsed?.folder === 'string') {
      return toCanonicalFsPath(parsed.folder);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

// Invariant: Infers candidate workspace folders from existing file_comments keys inside omnicomment.db.
// Why: VS Code Remote-SSH workspaceStorage/<hash> directories may omit workspace.json when opened on a remote host.
// Example: file_key 'file:///home/u/repo/a.rs' yields parent folder '/home/u/repo' for prefix matching.
function readCandidateFoldersFromExistingStore(storageDir: string): string[] {
  const dbPath = path.join(storageDir, 'omnicomment.db');
  if (!fs.existsSync(dbPath)) {
    return [];
  }
  try {
    const store = openCommentStore(storageDir);
    const records = store.listRecords();
    store.close();
    const folders = new Set<string>();
    for (const rec of records) {
      if (rec.fileKey.startsWith('file://')) {
        const fsPath = toCanonicalFsPath(rec.fileKey);
        folders.add(path.dirname(fsPath));
      }
    }
    return Array.from(folders);
  } catch {
    return [];
  }
}

// Invariant: Scans VS Code's workspaceStorage/* directories for workspace matches via workspace.json or existing DB keys.
// Why: Allows CLI and MCP agents to locate a workspace's omnicomment.db across both local and Remote-SSH VS Code sessions.
// Example: scanVscodeWorkspaceStorage('/w/repo/a.rs') => '/home/u/.vscode-server/data/User/workspaceStorage/hash/benquike.omnicomment'.
export function scanVscodeWorkspaceStorage(
  targetFsPath: string,
  userDirs: readonly string[] = getVscodeUserDirs()
): string | undefined {
  const candidates: Array<{ folder: string; storageDir: string }> = [];
  const activeLockStores: Array<{ storageDir: string; mtimeMs: number }> = [];
  for (const userDir of userDirs) {
    const wsRoot = path.join(userDir, 'workspaceStorage');
    if (!fs.existsSync(wsRoot)) {
      continue;
    }
    for (const entry of fs.readdirSync(wsRoot)) {
      const wsDir = path.join(wsRoot, entry);
      const storageDir = path.join(wsDir, EXTENSION_STORAGE_FOLDER);
      const folder = readWorkspaceFolderFromJson(path.join(wsDir, 'workspace.json'));
      if (folder) {
        candidates.push({ folder, storageDir });
        continue;
      }
      for (const inferredFolder of readCandidateFoldersFromExistingStore(storageDir)) {
        candidates.push({ folder: inferredFolder, storageDir });
      }
      const dbPath = path.join(storageDir, 'omnicomment.db');
      const lockPath = path.join(wsDir, 'vscode.lock');
      if (fs.existsSync(dbPath) && fs.existsSync(lockPath)) {
        try {
          activeLockStores.push({ storageDir, mtimeMs: fs.statSync(dbPath).mtimeMs });
        } catch {
          // Ignore stat failures
        }
      }
    }
  }
  const matched = findLongestPrefixMatch(targetFsPath, candidates);
  if (matched) {
    return matched;
  }
  if (activeLockStores.length > 0) {
    activeLockStores.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return activeLockStores[0].storageDir;
  }
  return undefined;
}

function normalizeExplicitDbOption(explicitDbOrDir: string): string {
  const resolved = path.resolve(explicitDbOrDir);
  if (/\.(db|sqlite|json)$/i.test(resolved)) {
    return path.dirname(resolved);
  }
  return resolved;
}

// Invariant: Resolves the storage directory containing omnicomment.db for a given file or workspace path.
// Why: External CLI/MCP tools only know the target file path; this bridges the file path to VS Code's store.
// Example: resolveStorageDirForTarget('/w/project/notes.md') => '/cfg/.../benquike.omnicomment'.
export function resolveStorageDirForTarget(
  targetPathOrUri?: string,
  options?: { dbPath?: string; registryPath?: string; userDirs?: readonly string[] }
): string {
  const explicit = options?.dbPath || process.env.OMNICOMMENT_DB;
  if (explicit) {
    return normalizeExplicitDbOption(explicit);
  }
  const registry = readWorkspaceRegistry(options?.registryPath);
  const targetFsPath = toCanonicalFsPath(targetPathOrUri || process.cwd());
  const registryCandidates = Object.values(registry.workspaces)
    .filter(entry => !isEphemeralTestStorageDir(entry.storageDir))
    .map(entry => ({
      folder: entry.workspaceFolder,
      storageDir: entry.storageDir
    }));
  const fromRegistry = findLongestPrefixMatch(targetFsPath, registryCandidates);
  if (fromRegistry) {
    return fromRegistry;
  }
  const fromVscodeScan = scanVscodeWorkspaceStorage(targetFsPath, options?.userDirs);
  if (fromVscodeScan) {
    return fromVscodeScan;
  }
  if (registry.globalStorageDir && !isEphemeralTestStorageDir(registry.globalStorageDir)) {
    return registry.globalStorageDir;
  }
  const userDirs = options?.userDirs ?? getVscodeUserDirs();
  if (userDirs.length > 0) {
    return path.join(userDirs[0], 'globalStorage', EXTENSION_STORAGE_FOLDER, 'no-workspace');
  }
  const configRoot = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(configRoot, 'omnicomment', 'default-store');
}

export function openStoreForTarget(
  targetPathOrUri?: string,
  options?: { dbPath?: string; registryPath?: string; userDirs?: readonly string[] }
) {
  const storageDir = resolveStorageDirForTarget(targetPathOrUri, options);
  return openCommentStore(storageDir);
}

function readSyncMarker(syncFilePath: string): StoreSyncMarker | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(syncFilePath, 'utf8'));
    if (typeof parsed?.fileKey === 'string' && typeof parsed?.updatedAt === 'string') {
      return {
        pid: typeof parsed.pid === 'number' ? parsed.pid : 0,
        fileKey: parsed.fileKey,
        updatedAt: parsed.updatedAt
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

// Invariant: Watches storageDir for external process writes to omnicomment.sync.json and notifies VS Code.
// Why: When an external CLI or MCP agent posts/replies/resolves/deletes a comment, open VS Code editors,
//      PDF viewers, and the sidebar must update immediately without manual reload.
// Example: watchExternalStoreChanges(storageDir, marker => refresh(marker.fileKey)).
export function watchExternalStoreChanges(
  storageDir: string,
  onExternalChange: (marker: StoreSyncMarker) => void
): { dispose: () => void } {
  fs.mkdirSync(storageDir, { recursive: true });
  const syncFilePath = path.join(storageDir, STORE_SYNC_FILENAME);
  let lastSeenUpdatedAt = readSyncMarker(syncFilePath)?.updatedAt ?? '';
  let debounceTimer: NodeJS.Timeout | undefined;

  const checkSyncFile = () => {
    const marker = readSyncMarker(syncFilePath);
    if (!marker || marker.pid === process.pid) {
      return;
    }
    if (marker.updatedAt === lastSeenUpdatedAt) {
      return;
    }
    lastSeenUpdatedAt = marker.updatedAt;
    onExternalChange(marker);
  };

  let watcher: fs.FSWatcher | undefined;
  try {
    watcher = fs.watch(storageDir, (_eventType, filename) => {
      if (filename && filename !== STORE_SYNC_FILENAME && !filename.startsWith('omnicomment.db')) {
        return;
      }
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(checkSyncFile, 40);
    });
  } catch {
    // Fallback if fs.watch is unavailable on the host filesystem
  }

  return {
    dispose: () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      watcher?.close();
    }
  };
}
