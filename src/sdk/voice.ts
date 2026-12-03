import type { VoiceClip } from '../core/types';

export interface VoiceRecorderOptions {
  /** Optional custom MediaStream provider (defaults to navigator.mediaDevices.getUserMedia) */
  getStream?: () => Promise<any>;
  /** Optional MediaRecorder constructor override for testing */
  MediaRecorderCtor?: any;
  /** Preferred MIME type (default 'audio/webm') */
  mimeType?: string;
  onStart?: () => void;
  onStop?: (clip: VoiceClip) => void;
  onError?: (err: unknown) => void;
}

// Invariant: Formats non-negative audio durations as m:ss.
// Why: Keeps voice clip badges compact and consistent across Markdown, PDF, and SDK consumers.
// Example: formatAudioDuration(65) -> '1:05'
export function formatAudioDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '0:00';
  }
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

// Invariant: Accepts only safe audio data URLs, relative paths, or https URLs for VoiceClip.audioUrl.
// Why: Prevents javascript: or non-audio HTML injection when rendering <audio src="...">.
// Example: isValidVoiceClip({ audioUrl: 'data:audio/webm;base64,AAA', mimeType: 'audio/webm', durationSec: 3 }) -> true
export function isValidVoiceClip(clip: unknown): clip is VoiceClip {
  if (!clip || typeof clip !== 'object') return false;
  const c = clip as Partial<VoiceClip>;
  if (typeof c.audioUrl !== 'string' || !c.audioUrl.trim()) return false;
  const url = c.audioUrl.trim();
  const safeUrl =
    /^data:audio\/[a-zA-Z0-9.+-]+(?:;[a-zA-Z0-9=._+-]+)*;base64,/i.test(url) ||
    /^https:\/\//i.test(url) ||
    /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\//i.test(url) ||
    /^voice-db:\/\/[a-zA-Z0-9._-]+$/i.test(url) ||
    /^(?:\.?\/|assets\/|\.omnicomment\/voice\/)/.test(url);
  if (!safeUrl) return false;
  if (typeof c.mimeType !== 'string' || !c.mimeType.startsWith('audio/')) return false;
  if (typeof c.durationSec !== 'number' || !Number.isFinite(c.durationSec) || c.durationSec < 0) return false;
  return true;
}

// Invariant: Wraps browser MediaRecorder into a disposable voice-note capture controller.
// Why: Decouples microphone recording from VS Code so any webview or external tool can record voice comments.
// Example: const rec = createVoiceRecorder({ onStop: clip => attachVoice(clip) }); await rec.start();
export function createVoiceRecorder(options: VoiceRecorderOptions): {
  start(): Promise<void>;
  stop(): void;
  dispose(): void;
} {
  let recorder: any = null;
  let stream: any = null;
  let chunks: any[] = [];
  let startedAt = 0;

  const stopTracks = () => {
    if (stream && typeof stream.getTracks === 'function') {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {}
      }
    }
    stream = null;
  };

  return {
    async start() {
      try {
        const getStream =
          options.getStream ||
          (() => (globalThis as any).navigator?.mediaDevices?.getUserMedia({ audio: true }));
        stream = await getStream();
        if (!stream) {
          throw new Error('Microphone stream unavailable');
        }
        const RecCtor = options.MediaRecorderCtor || (globalThis as any).MediaRecorder;
        if (!RecCtor) {
          throw new Error('MediaRecorder unavailable');
        }
        const mimeType = options.mimeType || 'audio/webm';
        chunks = [];
        startedAt = Date.now();
        recorder = new RecCtor(stream, { mimeType });
        recorder.ondataavailable = (e: any) => {
          if (e && e.data && (!e.data.size || e.data.size > 0)) {
            chunks.push(e.data);
          }
        };
        recorder.onstop = async () => {
          const durationSec = Math.max(0.1, Number(((Date.now() - startedAt) / 1000).toFixed(1)));
          stopTracks();
          let audioUrl = `data:${mimeType};base64,`;
          try {
            if (typeof (globalThis as any).Blob === 'function' && typeof (globalThis as any).FileReader === 'function') {
              const blob = new (globalThis as any).Blob(chunks, { type: mimeType });
              audioUrl = await new Promise<string>(resolve => {
                const reader = new (globalThis as any).FileReader();
                reader.onloadend = () => resolve(String(reader.result || audioUrl));
                reader.readAsDataURL(blob);
              });
            }
          } catch {}
          options.onStop?.({ audioUrl, mimeType, durationSec });
        };
        recorder.start();
        options.onStart?.();
      } catch (err) {
        stopTracks();
        options.onError?.(err);
      }
    },
    stop() {
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {}
      }
    },
    dispose() {
      this.stop();
      stopTracks();
      recorder = null;
      chunks = [];
    }
  };
}
