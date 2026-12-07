import { Comment, CommentVisibility } from './types';

export interface CommentViewer {
  /** Authenticated user identifier/name for the current viewer */
  userId?: string;
  /** Whether the authenticated viewer has system admin privileges */
  isAdmin?: boolean;
}

/**
 * Normalizes any visibility value to a valid `CommentVisibility` (defaults to `'public'`).
 */
export function normalizeVisibility(raw?: string | null): CommentVisibility {
  if (raw === 'author_and_admin' || raw === 'private') {
    return raw;
  }
  return 'public';
}

/**
 * Evaluates whether `viewer` is permitted to view `comment` according to its `visibility`.
 * NOTE: On websites, servers MUST enforce this before sending comments over the network.
 */
export function canViewComment(comment: Pick<Comment, 'author' | 'visibility'>, viewer?: CommentViewer): boolean {
  const mode = normalizeVisibility(comment.visibility);
  if (mode === 'public') return true;
  if (!viewer) return false;
  const userId = typeof viewer.userId === 'string' ? viewer.userId.trim() : '';
  const isAuthor = Boolean(userId && comment.author && userId === comment.author);
  if (mode === 'private') return isAuthor;
  // author_and_admin
  return Boolean(viewer.isAdmin || isAuthor);
}

/**
 * Returns only the comments visible to `viewer`.
 */
export function filterVisibleComments<T extends Pick<Comment, 'author' | 'visibility'>>(
  comments: readonly T[],
  viewer?: CommentViewer
): T[] {
  return comments.filter(c => canViewComment(c, viewer));
}
