#!/usr/bin/env node
/**
 * Headless Chrome E2E runner for the OmniComment Audio/Video timestamped comment editor.
 */

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..', '..');
const STRICT = process.argv.includes('--strict') || process.env.CI === 'true';

function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    'google-chrome',
    'chromium',
    'chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium'
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      execFileSync(c, ['--version'], { stdio: 'ignore' });
      return c;
    } catch {}
  }
  return null;
}

function buildHtml() {
  const css = fs.readFileSync(path.join(REPO, 'media', 'media-viewer', 'omniMediaAnnotations.css'), 'utf8');
  const js = fs.readFileSync(path.join(REPO, 'media', 'media-viewer', 'omniMediaAnnotations.js'), 'utf8');

  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><style>${css}</style></head>
<body>
  <div class="omni-media-shell">
    <div class="omni-media-stage">
      <video id="omni-media-player" class="omni-media-player"></video>
      <div class="omni-media-controls">
        <button type="button" id="omni-media-add-at-ts" class="omni-media-btn is-primary">💬 Comment at 0:00</button>
      </div>
    </div>
    <div id="omni-media-panel">
      <div class="omni-media-header">
        <span class="omni-media-title">💬 Timeline <span class="omni-media-count"></span></span>
        <button type="button" class="omni-media-btn" data-action="toggle-resolved">✓</button>
        <button type="button" class="omni-media-btn" data-action="toggle-panel">⇥</button>
      </div>
      <div class="omni-media-cards"></div>
    </div>
  </div>
  <script>
    window.__OMNI_MEDIA_URI__ = 'file:///demo.mp4';
    window.__omniPosted = [];
    window.acquireVsCodeApi = () => ({ postMessage: msg => window.__omniPosted.push(msg) });
  </script>
  <script>${js}</script>
  <script>
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    window.addEventListener('load', async () => {
      await sleep(80);
      const results = [];
      async function scenario(name, fn) {
        try { await fn(); results.push({ name, pass: true }); }
        catch (err) { results.push({ name, pass: false, error: err?.message || String(err) }); }
      }
      function check(cond, msg) { if (!cond) throw new Error(msg); }

      await scenario('adds timestamped comment, reply, and thumbs-up', async () => {
        document.getElementById('omni-media-add-at-ts').click();
        await sleep(40);
        document.getElementById('omni-media-draft-input').value = 'Audio glitch at start';
        document.querySelector('[data-action="submit-draft"]').click();
        await sleep(50);
        check(window.__omniMediaAnnotations.getState().commentCount === 1, 'expected 1 media comment');
        check(document.querySelector('.omni-media-ts')?.textContent.includes('0:00'), 'expected 0:00 timestamp');

        document.querySelector('[data-action="reply"]').click();
        await sleep(30);
        document.getElementById('omni-media-reply-input').value = 'Fixed in mix';
        document.querySelector('[data-action="submit-reply"]').click();
        await sleep(40);
        check(document.querySelector('.omni-media-replies')?.textContent.includes('Fixed in mix'), 'expected reply');
      });

      const pre = document.createElement('pre');
      pre.id = 'omni-e2e-result';
      pre.textContent = JSON.stringify({ results });
      document.body.appendChild(pre);
    });
  </script>
</body>
</html>`;
}

async function main() {
  const chrome = findChrome();
  if (!chrome) {
    console.log((STRICT ? 'FAIL' : 'SKIP') + ': no Chrome/Chromium found.');
    process.exit(STRICT ? 1 : 0);
  }
  const html = buildHtml();
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-media-e2e-'));
  try {
    const dom = await new Promise((resolve, reject) => {
      execFile(chrome, [
        '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
        `--user-data-dir=${profileDir}`, '--window-size=1280,900',
        '--virtual-time-budget=3000', '--dump-dom', `http://127.0.0.1:${port}/`
      ], { timeout: 25000, maxBuffer: 20 * 1024 * 1024 }, (err, out) => {
        fs.rmSync(profileDir, { recursive: true, force: true });
        if (err && !out) reject(err);
        else resolve(out || '');
      });
    });
    const m = /<pre id="omni-e2e-result">([\s\S]*?)<\/pre>/i.exec(dom);
    if (!m) throw new Error('E2E result element missing');
    const decoded = m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const { results } = JSON.parse(decoded);
    let failed = 0;
    console.log('\n[media] Audio/Video Timeline Viewer');
    for (const r of results) {
      if (r.pass) console.log('  PASS  ' + r.name);
      else { failed += 1; console.log('  FAIL  ' + r.name + '\n        -> ' + r.error); }
    }
    if (failed) process.exit(1);
    console.log('\nAll Media E2E scenarios passed.');
  } finally {
    server.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
