import * as fs from 'fs';
import * as path from 'path';
import type { Comment, VoiceClip } from '../core/types';
import type { ICommentStore } from './CommentStore';

export type VoiceStorageMode = 'filesystem' | 'database' | 'url';

export const VOICE_DB_SCHEME = 'voice-db://';
export const VOICE_FS_PREFIX = '.omnicomment/voice/';

export interface VoiceUploadPayload {
  id: string;
  mimeType: string;
  durationSec: number;
  dataBase64: string;
}

export type VoiceFetchFn = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
  }
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface PersistVoiceOptions {
  mode: VoiceStorageMode;
  voiceDir?: string;
  store?: Pick<ICommentStore, 'saveVoiceBlob'>;
  uploadUrl?: string;
  uploadHeaders?: Record<string, string>;
  fetchFn?: VoiceFetchFn;
}

export interface HydrateVoiceOptions {
  voiceDir?: string;
  store?: Pick<ICommentStore, 'loadVoiceBlob'>;
}

const MIME_TO_EXT: ReadonlyArray<readonly [string, string]> = [
  ['audio/ogg', 'ogg'],
  ['audio/mp4', 'm4a'],
  ['audio/m4a', 'm4a'],
  ['audio/mpeg', 'mp3'],
  ['audio/mp3', 'mp3'],
  ['audio/wav', 'wav'],
  ['audio/x-wav', 'wav'],
  ['audio/webm', 'webm']
];

function sanitizeClipId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function isDataAudioUri(url: string): boolean {
  return /^data:audio\/[a-z0-9.+-]+(?:;[a-z0-9=._+-]+)*;base64,/i.test(url);
}

// Invariant: Extracts raw audio bytes and MIME type from a base64 data URI.
// Why: Recording APIs emit data:audio/...;base64,... URIs that must be decoded before saving to disk, DB, or HTTP.
// Example: 'data:audio/webm;codecs=opus;base64,GkXf' -> { mimeType: 'audio/webm;codecs=opus', buffer: <Buffer> }.
export function parseAudioDataUri(
  dataUri: string
): { mimeType: string; buffer: Buffer } | undefined {
  const match = dataUri.match(/^data:(audio\/[a-z0-9.+-]+(?:;[a-z0-9=._+-]+)*);base64,(.+)$/i);
  if (!match) {
    return undefined;
  }
  return {
    mimeType: match[1],
    buffer: Buffer.from(match[2], 'base64')
  };
}

function extensionForMimeType(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  for (const [prefix, ext] of MIME_TO_EXT) {
    if (lower.startsWith(prefix)) {
      return ext;
    }
  }
  return 'webm';
}

async function uploadVoiceBlob(
  id: string,
  mimeType: string,
  durationSec: number,
  buffer: Buffer,
  uploadUrl: string,
  uploadHeaders: Record<string, string> | undefined,
  fetchFn: VoiceFetchFn
): Promise<string> {
  const payload: VoiceUploadPayload = {
    id,
    mimeType,
    durationSec,
    dataBase64: buffer.toString('base64')
  };
  const response = await fetchFn(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(uploadHeaders || {})
    },
    body: JSON.stringify(payload)
  });
  if (!response.ok) {
    throw new Error(`Voice upload failed with HTTP ${response.status}`);
  }
  const body = (await response.json()) as Record<string, unknown> | null;
  const returnedUrl = body && (typeof body.url === 'string' ? body.url : body.audioUrl);
  if (typeof returnedUrl !== 'string' || !returnedUrl.trim()) {
    throw new Error('Voice upload response did not include a "url" or "audioUrl" string');
  }
  return returnedUrl.trim();
}

async function persistSingleVoiceClip(
  clip: VoiceClip,
  clipId: string,
  options: PersistVoiceOptions
): Promise<VoiceClip> {
  if (!isDataAudioUri(clip.audioUrl)) {
    return clip;
  }
  const decoded = parseAudioDataUri(clip.audioUrl);
  if (!decoded) {
    return clip;
  }

  const safeId = sanitizeClipId(clipId);
  const mimeType = clip.mimeType || decoded.mimeType;

  if (options.mode === 'database') {
    if (!options.store) {
      throw new Error('Database voice storage requires an ICommentStore instance');
    }
    options.store.saveVoiceBlob(safeId, mimeType, clip.durationSec, decoded.buffer);
    return { ...clip, mimeType, audioUrl: `${VOICE_DB_SCHEME}${safeId}` };
  }

  if (options.mode === 'url') {
    const uploadUrl = (options.uploadUrl || '').trim();
    if (!uploadUrl) {
      throw new Error('URL voice storage requires omnicomment.voiceUploadUrl to be configured');
    }
    const fetchImpl: VoiceFetchFn =
      options.fetchFn ?? ((url, init) => fetch(url, init));
    const uploadedUrl = await uploadVoiceBlob(
      safeId,
      mimeType,
      clip.durationSec,
      decoded.buffer,
      uploadUrl,
      options.uploadHeaders,
      fetchImpl
    );
    return { ...clip, mimeType, audioUrl: uploadedUrl };
  }

  // Default: 'filesystem'
  if (!options.voiceDir) {
    return clip;
  }
  fs.mkdirSync(options.voiceDir, { recursive: true });
  const ext = extensionForMimeType(mimeType);
  const fileName = `${safeId}.${ext}`;
  fs.writeFileSync(path.join(options.voiceDir, fileName), decoded.buffer);
  return { ...clip, mimeType, audioUrl: `${VOICE_FS_PREFIX}${fileName}` };
}

function hydrateSingleVoiceClip(clip: VoiceClip, options: HydrateVoiceOptions): VoiceClip {
  if (clip.audioUrl.startsWith(VOICE_DB_SCHEME)) {
    if (!options.store) {
      return clip;
    }
    const id = clip.audioUrl.slice(VOICE_DB_SCHEME.length);
    const blob = options.store.loadVoiceBlob(id);
    if (!blob) {
      return clip;
    }
    const mimeType = blob.mimeType || clip.mimeType || 'audio/webm';
    return {
      ...clip,
      mimeType,
      audioUrl: `data:${mimeType};base64,${blob.data.toString('base64')}`
    };
  }

  if (clip.audioUrl.startsWith(VOICE_FS_PREFIX)) {
    if (!options.voiceDir) {
      return clip;
    }
    const fileName = path.basename(clip.audioUrl.slice(VOICE_FS_PREFIX.length));
    const filePath = path.join(options.voiceDir, fileName);
    if (!fs.existsSync(filePath)) {
      return clip;
    }
    const buffer = fs.readFileSync(filePath);
    const mimeType = clip.mimeType || 'audio/webm';
    return {
      ...clip,
      mimeType,
      audioUrl: `data:${mimeType};base64,${buffer.toString('base64')}`
    };
  }

  return clip;
}

// Invariant: Persists inline base64 voice recordings to the configured backend before saving comments.
// Why: Keeps omnicomment.db JSON rows and in-file comment blocks small while supporting filesystem, DB BLOB, and remote URL backends.
// Example: data:audio/webm;base64,... -> '.omnicomment/voice/c1.webm' | 'voice-db://c1' | 'https://cdn.example/c1.webm'.
export async function persistVoiceClipsInComments(
  comments: Comment[],
  options: PersistVoiceOptions
): Promise<Comment[]> {
  const result: Comment[] = [];
  for (const comment of comments) {
    const nextVoice = comment.voice
      ? await persistSingleVoiceClip(comment.voice, comment.id, options)
      : undefined;
    let nextReplies = comment.replies;
    if (Array.isArray(comment.replies) && comment.replies.some(r => Boolean(r.voice))) {
      nextReplies = [];
      for (const reply of comment.replies) {
        const replyVoice = reply.voice
          ? await persistSingleVoiceClip(reply.voice, `${comment.id}__reply_${reply.id}`, options)
          : undefined;
        nextReplies.push(replyVoice ? { ...reply, voice: replyVoice } : reply);
      }
    }
    result.push({
      ...comment,
      ...(nextVoice ? { voice: nextVoice } : {}),
      ...(nextReplies ? { replies: nextReplies } : {})
    });
  }
  return result;
}

// Invariant: Resolves persisted local/DB voice references back to playable data URIs for webview <audio> elements.
// Why: VS Code webviews block direct file:// audio loads under CSP; hydrating to data:audio/... ensures instant playback while external https:// URLs pass through unchanged.
// Example: 'voice-db://c1' -> 'data:audio/webm;base64,...'; 'https://cdn.example/c1.webm' -> unchanged.
export function hydrateVoiceClipsInComments(
  comments: Comment[],
  options: HydrateVoiceOptions
): Comment[] {
  return comments.map(comment => {
    const nextVoice = comment.voice
      ? hydrateSingleVoiceClip(comment.voice, options)
      : undefined;
    const nextReplies = Array.isArray(comment.replies)
      ? comment.replies.map(reply =>
          reply.voice ? { ...reply, voice: hydrateSingleVoiceClip(reply.voice, options) } : reply
        )
      : comment.replies;
    return {
      ...comment,
      ...(nextVoice ? { voice: nextVoice } : {}),
      ...(nextReplies ? { replies: nextReplies } : {})
    };
  });
}
