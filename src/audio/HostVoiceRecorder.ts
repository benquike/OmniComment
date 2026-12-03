import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type { VoiceClip } from '../core/types';

export interface ActiveRecordingSession {
  kind: 'process' | 'browser';
  startedAt: number;
  tmpFile?: string;
  proc?: ChildProcess;
  server?: http.Server;
  mimeType: string;
}

export interface BrowserBridgeResult {
  externalUrlPromise: Promise<string>;
  clipPromise: Promise<VoiceClip>;
  close: () => void;
}

const BROWSER_RECORDER_HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>OmniComment Voice Recorder</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #1e1e1e; color: #eee; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    .card { background: #252526; border: 1px solid #3c3c3c; border-radius: 12px; padding: 24px 28px; text-align: center; max-width: 360px; box-shadow: 0 8px 28px rgba(0,0,0,.35); }
    button { border: none; border-radius: 999px; padding: 10px 20px; font-size: 14px; font-weight: 600; cursor: pointer; background: #1a73e8; color: #fff; margin: 10px 4px 0; }
    button.stop { background: #d93025; }
    #status { margin-top: 10px; font-size: 13px; color: #bbb; }
  </style>
</head>
<body>
  <div class="card">
    <h3 style="margin:0 0 8px">🎙 OmniComment Voice</h3>
    <p style="margin:0 0 14px;font-size:13px;color:#bbb">Record a voice clip to attach to your VS Code comment.</p>
    <button id="btn">Start Recording</button>
    <div id="status">Ready</div>
  </div>
  <script>
    const btn = document.getElementById('btn');
    const status = document.getElementById('status');
    let rec = null, stream = null, chunks = [], startAt = 0;
    btn.onclick = async () => {
      if (rec && rec.state !== 'inactive') { rec.stop(); return; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/ogg';
        chunks = []; startAt = Date.now();
        rec = new MediaRecorder(stream, { mimeType });
        rec.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
        rec.onstop = async () => {
          stream.getTracks().forEach(t => t.stop());
          const durationSec = Math.max(0.1, Number(((Date.now() - startAt) / 1000).toFixed(1)));
          const blob = new Blob(chunks, { type: mimeType });
          const fr = new FileReader();
          fr.onloadend = async () => {
            await fetch('/submit', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ audioUrl: String(fr.result || ''), mimeType, durationSec })
            });
            status.textContent = 'Sent to VS Code! You can close this tab.';
            btn.disabled = true;
          };
          fr.readAsDataURL(blob);
        };
        rec.start();
        btn.textContent = '⏹ Stop & Attach';
        btn.className = 'stop';
        status.textContent = 'Recording...';
      } catch (err) {
        status.textContent = 'Microphone error: ' + String(err);
      }
    };
  </script>
</body>
</html>`;

// Invariant: Captures microphone audio from the host OS when VS Code webviews block getUserMedia.
// Why: VS Code's Electron webview iframe omits allow="microphone", so navigator.mediaDevices.getUserMedia always rejects.
// Example: startOsRecording() spawns arecord/ffmpeg -> stopOsRecording() returns { audioUrl: 'data:audio/wav;base64,...', mimeType: 'audio/wav', durationSec }.
export class HostVoiceRecorder {
  private session: ActiveRecordingSession | null = null;

  public isRecording(): boolean {
    return this.session !== null;
  }

  public async startOsRecording(
    spawnFn: typeof spawn = spawn
  ): Promise<{ ok: boolean; error?: string }> {
    if (this.session) {
      return { ok: true };
    }
    const tmpFile = path.join(
      os.tmpdir(),
      `omnicomment-voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`
    );

    const candidates: Array<{ cmd: string; args: string[] }> =
      process.platform === 'linux'
        ? [
            { cmd: 'arecord', args: ['-f', 'S16_LE', '-r', '16000', '-c', '1', '-t', 'wav', tmpFile] },
            { cmd: 'ffmpeg', args: ['-y', '-f', 'pulse', '-i', 'default', '-ac', '1', '-ar', '16000', tmpFile] }
          ]
        : process.platform === 'darwin'
          ? [{ cmd: 'ffmpeg', args: ['-y', '-f', 'avfoundation', '-i', ':0', '-ac', '1', '-ar', '16000', tmpFile] }]
          : [{ cmd: 'ffmpeg', args: ['-y', '-f', 'dshow', '-i', 'audio=Microphone', '-ac', '1', '-ar', '16000', tmpFile] }];

    for (const candidate of candidates) {
      const started = await this.trySpawnRecorder(candidate.cmd, candidate.args, tmpFile, spawnFn);
      if (started) {
        return { ok: true };
      }
    }
    try {
      fs.unlinkSync(tmpFile);
    } catch {}
    return { ok: false, error: 'No local OS audio capture device/tool available' };
  }

  private trySpawnRecorder(
    cmd: string,
    args: string[],
    tmpFile: string,
    spawnFn: typeof spawn
  ): Promise<boolean> {
    return new Promise(resolve => {
      let settled = false;
      let proc: ChildProcess;
      try {
        proc = spawnFn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      } catch {
        resolve(false);
        return;
      }
      const finish = (ok: boolean) => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(ok);
      };
      proc.once('error', () => finish(false));
      proc.once('exit', code => {
        if (!settled && code !== 0) {
          finish(false);
        }
      });
      setTimeout(() => {
        if (!settled) {
          this.session = {
            kind: 'process',
            startedAt: Date.now(),
            tmpFile,
            proc,
            mimeType: 'audio/wav'
          };
          finish(true);
        }
      }, 220);
    });
  }

  public async stopOsRecording(): Promise<VoiceClip> {
    const active = this.session;
    this.session = null;
    if (!active || active.kind !== 'process' || !active.proc || !active.tmpFile) {
      throw new Error('No active host voice recording');
    }

    const { proc, tmpFile, startedAt, mimeType } = active;
    await new Promise<void>(resolve => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      proc.once('close', finish);
      try {
        proc.kill('SIGINT');
      } catch {
        finish();
      }
      setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {}
        finish();
      }, 1500);
    });

    try {
      if (!fs.existsSync(tmpFile)) {
        throw new Error('Recorded audio file was not created');
      }
      const buf = fs.readFileSync(tmpFile);
      if (buf.length <= 44) {
        throw new Error('Recorded audio was empty');
      }
      const durationSec = Math.max(0.1, Number(((Date.now() - startedAt) / 1000).toFixed(1)));
      return {
        audioUrl: `data:${mimeType};base64,${buf.toString('base64')}`,
        mimeType,
        durationSec
      };
    } finally {
      try {
        fs.unlinkSync(tmpFile);
      } catch {}
    }
  }

  // Invariant: Opens an ephemeral localhost HTTP recorder for remote/sandboxed environments lacking local OS audio.
  // Why: Browser localhost pages are secure contexts where getUserMedia is permitted, and VS Code forwards localhost ports.
  // Example: startBrowserBridge() -> user records in browser tab -> POST /submit resolves VoiceClip.
  public startBrowserBridge(): BrowserBridgeResult {
    let resolveClip!: (clip: VoiceClip) => void;
    let rejectClip!: (err: Error) => void;
    const clipPromise = new Promise<VoiceClip>((res, rej) => {
      resolveClip = res;
      rejectClip = rej;
    });

    const server = http.createServer((req, res) => {
      if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(BROWSER_RECORDER_HTML);
        return;
      }
      if (req.method === 'POST' && req.url === '/submit') {
        let raw = '';
        req.on('data', chunk => {
          raw += chunk;
          if (raw.length > 25 * 1024 * 1024) {
            req.destroy();
          }
        });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed.audioUrl !== 'string' || !parsed.audioUrl.startsWith('data:audio/')) {
              res.writeHead(400);
              res.end('Invalid audio payload');
              return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{"ok":true}');
            server.close();
            resolveClip({
              audioUrl: parsed.audioUrl,
              mimeType: typeof parsed.mimeType === 'string' ? parsed.mimeType : 'audio/webm',
              durationSec: typeof parsed.durationSec === 'number' ? parsed.durationSec : 1
            });
          } catch (err) {
            res.writeHead(400);
            res.end(String(err));
          }
        });
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    const externalUrlPromise = new Promise<string>((resolve, reject) => {
      server.once('error', err => {
        rejectClip(err);
        reject(err);
      });
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (!addr || typeof addr === 'string') {
          const err = new Error('Failed to bind localhost recorder');
          rejectClip(err);
          reject(err);
          return;
        }
        resolve(`http://127.0.0.1:${addr.port}/`);
      });
    });

    return {
      externalUrlPromise,
      clipPromise,
      close: () => {
        try {
          server.close();
        } catch {}
      }
    };
  }
}
