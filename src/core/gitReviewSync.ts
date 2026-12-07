import { Comment } from './types';

export interface GitRemoteTarget {
  provider: 'github' | 'gitlab';
  host: string;
  ownerRepo: string;
}

export interface GitHubReviewCommentPayload {
  id: number | string;
  path: string;
  line?: number | null;
  original_line?: number | null;
  body: string;
  user?: { login?: string };
  created_at?: string;
}

export interface GitLabNotePayload {
  id: number | string;
  body: string;
  author?: { username?: string; name?: string };
  created_at?: string;
  position?: {
    new_path?: string;
    old_path?: string;
    new_line?: number | null;
    old_line?: number | null;
  };
}

/**
 * Parses a git remote URL (HTTPS or SSH) into a GitHub or GitLab target.
 */
export function parseGitRemoteUrl(remoteUrl: string): GitRemoteTarget | null {
  const raw = String(remoteUrl || '').trim();
  const m = /^(?:https?:\/\/|ssh:\/\/git@|git@)([^/:]+)[:/](.+?)(?:\.git)?$/i.exec(raw);
  if (!m) return null;
  const host = m[1].toLowerCase();
  const ownerRepo = m[2].replace(/^\/+/, '');
  const provider = host.includes('gitlab') ? 'gitlab' : host.includes('github') ? 'github' : null;
  if (!provider || !ownerRepo.includes('/')) return null;
  return { provider, host, ownerRepo };
}

/**
 * Maps a GitHub pull request review comment JSON object into an OmniComment entry.
 */
export function mapGitHubReviewCommentToOmni(item: GitHubReviewCommentPayload): { file: string; comment: Comment } {
  const line = Math.max(0, Number((item.line ?? item.original_line ?? 1) || 1) - 1);
  return {
    file: item.path,
    comment: {
      id: `gh_${item.id}`,
      kind: 'comment',
      anchor: {
        text: `${item.path}:${line + 1}`,
        startLine: line,
        startChar: 0,
        endLine: line,
        endChar: 0
      },
      content: String(item.body || '').trim(),
      author: item.user?.login || 'github-reviewer',
      createdAt: item.created_at || new Date().toISOString()
    }
  };
}

/**
 * Maps a GitLab merge request diff note into an OmniComment entry (skips non-diff notes).
 */
export function mapGitLabNoteToOmni(note: GitLabNotePayload): { file: string; comment: Comment } | null {
  const file = note.position?.new_path || note.position?.old_path;
  if (!file) return null;
  const line = Math.max(0, Number((note.position?.new_line ?? note.position?.old_line ?? 1) || 1) - 1);
  return {
    file,
    comment: {
      id: `gl_${note.id}`,
      kind: 'comment',
      anchor: {
        text: `${file}:${line + 1}`,
        startLine: line,
        startChar: 0,
        endLine: line,
        endChar: 0
      },
      content: String(note.body || '').trim(),
      author: note.author?.username || note.author?.name || 'gitlab-reviewer',
      createdAt: note.created_at || new Date().toISOString()
    }
  };
}

/**
 * Formats an OmniComment thread as a PR/MR inline review comment payload.
 */
export function formatOmniCommentForPrReview(
  relPath: string,
  c: Comment
): { path: string; line: number; body: string } {
  const line = Math.max(1, (c.anchor?.startLine ?? 0) + 1);
  const parts = [c.content];
  if (c.voice?.transcript) parts.push(`> Voice transcript: ${c.voice.transcript}`);
  for (const r of c.replies || []) {
    parts.push(`- **${r.author}**: ${r.content}`);
  }
  return {
    path: relPath.replace(/\\/g, '/'),
    line,
    body: parts.filter(Boolean).join('\n\n')
  };
}
