#!/usr/bin/env node
/**
 * Headless Chrome E2E runner for the OmniComment Manifest V3 Chrome Extension (`dist/chrome-extension/`).
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..', '..');
const EXT_DIR = path.join(REPO, 'dist', 'chrome-extension');
const STRICT = process.argv.includes('--strict') || process.env.CI === 'true';

function findChrome() {
  for (const c of [process.env.CHROME_BIN, 'google-chrome', 'chromium', 'chromium-browser'].filter(Boolean)) {
    try { execFileSync(c, ['--version'], { stdio: 'ignore' }); return c; } catch {}
  }
  return null;
}

function validateManifestAndFiles() {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes('storage'));
  assert.ok(manifest.permissions.includes('contextMenus'));
  assert.equal(manifest.action.default_popup, 'popup.html');
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.ok(manifest.content_scripts[0].js.includes('omnicomment-web.js'));
  assert.ok(manifest.content_scripts[0].js.includes('contentScript.js'));

  for (const f of ['background.js', 'contentScript.js', 'popup.js', 'omnicomment-web.js']) {
    execFileSync(process.execPath, ['--check', path.join(EXT_DIR, f)], { stdio: 'pipe' });
  }
}

function buildPopupHtml() {
  const html = fs.readFileSync(path.join(EXT_DIR, 'popup.html'), 'utf8');
  const popupJs = fs.readFileSync(path.join(EXT_DIR, 'popup.js'), 'utf8');
  const injected = `
  <script>
    window.__savedCfg = { authorName: 'Alice', apiBaseUrl: 'http://localhost:8000' };
    window.chrome = {
      storage: {
        sync: {
          get: (_keys, cb) => cb(Object.assign({}, window.__savedCfg)),
          set: (obj, cb) => { Object.assign(window.__savedCfg, obj); if (cb) cb(); }
        }
      }
    };
  </script>
  <script>${popupJs}</script>
  <script>
    window.addEventListener('load', () => {
      setTimeout(() => {
        const results = [];
        const check = (cond, msg) => { if (!cond) throw new Error(msg); };
        try {
          check(document.getElementById('authorName').value === 'Alice', 'expected prefilled authorName');
          check(document.getElementById('apiBaseUrl').value === 'http://localhost:8000', 'expected prefilled apiBaseUrl');
          document.getElementById('authorName').value = 'Bob';
          document.getElementById('apiBaseUrl').value = 'https://comments.example.com';
          document.getElementById('saveBtn').click();
          check(window.__savedCfg.authorName === 'Bob', 'expected saved authorName Bob');
          check(window.__savedCfg.apiBaseUrl === 'https://comments.example.com', 'expected saved apiBaseUrl');
          check(document.getElementById('status').textContent.includes('Saved!'), 'expected Saved status');
          results.push({ name: 'popup.html saves authorName and apiBaseUrl to chrome.storage.sync', pass: true });
        } catch (err) {
          results.push({ name: 'popup.html saves authorName and apiBaseUrl to chrome.storage.sync', pass: false, error: err.message });
        }
        const pre = document.createElement('pre');
        pre.id = 'omni-e2e-result';
        pre.textContent = JSON.stringify({ results });
        document.body.appendChild(pre);
      }, 60);
    });
  </script>`;
  return html.replace('<script src="popup.js"></script>', injected);
}

function buildContentPageHtml() {
  const css = fs.readFileSync(path.join(EXT_DIR, 'omnicomment-web.css'), 'utf8');
  const webJs = fs.readFileSync(path.join(EXT_DIR, 'omnicomment-web.js'), 'utf8');
  const contentJs = fs.readFileSync(path.join(EXT_DIR, 'contentScript.js'), 'utf8');
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><style>${css}</style></head>
<body>
  <main id="article">
    <h1>Chrome Extension Target Page</h1>
    <p>Annotated paragraph inside arbitrary webpage.</p>
  </main>
  <div id="ext-panel"></div>
  <script>
    window.chrome = {
      storage: {
        sync: {
          get: (_keys, cb) => cb({ authorName: 'ChromeTester', apiBaseUrl: '' })
        }
      }
    };
  </script>
  <script>${webJs}</script>
  <script>${contentJs}</script>
  <script>
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    window.addEventListener('load', async () => {
      await sleep(80);
      const results = [];
      try {
        if (!window.__omniCommentChromeLoaded || !window.__omniCommentInstance) {
          throw new Error('contentScript did not initialize __omniCommentInstance');
        }
        await window.__omniCommentInstance.addComment({
          anchor: { text: 'Annotated paragraph', startLine: 0, startChar: 0, endLine: 0, endChar: 19 },
          content: 'From Chrome extension',
          author: 'ChromeTester'
        });
        await sleep(50);
        if (!document.querySelector('mark.omni-web-highlight')) {
          throw new Error('expected inline <mark> highlight from contentScript');
        }
        results.push({ name: 'contentScript initializes __omniCommentInstance and highlights page text', pass: true });
      } catch (err) {
        results.push({ name: 'contentScript initializes __omniCommentInstance and highlights page text', pass: false, error: err?.message || String(err) });
      }
      const pre = document.createElement('pre');
      pre.id = 'omni-e2e-result';
      pre.textContent = JSON.stringify({ results });
      document.body.appendChild(pre);
    });
  </script>
</body>
</html>`;
}

async function runChromePage(chrome, url) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-chrome-e2e-'));
  const dom = await new Promise((resolve, reject) => {
    execFile(chrome, [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      `--user-data-dir=${profileDir}`, '--window-size=1024,768',
      '--virtual-time-budget=3000', '--dump-dom', url
    ], { timeout: 25000, maxBuffer: 20 * 1024 * 1024 }, (err, out) => {
      fs.rmSync(profileDir, { recursive: true, force: true });
      if (err && !out) reject(err);
      else resolve(out || '');
    });
  });
  const m = /<pre id="omni-e2e-result">([\s\S]*?)<\/pre>/i.exec(dom);
  if (!m) throw new Error('E2E result element missing for ' + url);
  const decoded = m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return JSON.parse(decoded).results;
}

async function main() {
  validateManifestAndFiles();
  console.log('\n[chrome-extension] Manifest V3 Extension');
  console.log('  PASS  manifest.json MV3 schema and JS syntax checks');

  const chrome = findChrome();
  if (!chrome) {
    console.log((STRICT ? 'FAIL' : 'SKIP') + ': no Chrome/Chromium found.');
    process.exit(STRICT ? 1 : 0);
  }

  const popupHtml = buildPopupHtml();
  const contentHtml = buildContentPageHtml();
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(req.url === '/popup' ? popupHtml : contentHtml);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const allResults = [
      ...(await runChromePage(chrome, `http://127.0.0.1:${port}/popup`)),
      ...(await runChromePage(chrome, `http://127.0.0.1:${port}/content`))
    ];
    let failed = 0;
    for (const r of allResults) {
      if (r.pass) console.log('  PASS  ' + r.name);
      else { failed += 1; console.log('  FAIL  ' + r.name + '\n        -> ' + r.error); }
    }
    if (failed) process.exit(1);
    console.log('\nAll Chrome Extension E2E scenarios passed.');
  } finally {
    server.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
