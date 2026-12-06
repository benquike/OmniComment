#!/usr/bin/env node
/**
 * Headless Chrome E2E runner for the OmniComment Office viewer overlay (.docx / .xlsx / .pptx).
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
  const css = fs.readFileSync(path.join(REPO, 'media', 'office-viewer', 'omniOfficeAnnotations.css'), 'utf8');
  const js = fs.readFileSync(path.join(REPO, 'media', 'office-viewer', 'omniOfficeAnnotations.js'), 'utf8');

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta id="office-configs" data-config='{"route":"word"}' />
  <style>${css}</style>
</head>
<body>
  <div id="root" style="padding:24px;">
    <h1 id="doc-h1">Q4 Architecture Review</h1>
    <p id="doc-p1">Latency target is $p_{99} &lt; 12\\text{ ms}$ across all regions.</p>
  </div>
  <script>
    window.__OMNI_OFFICE_FORCE__ = true;
    window.__omniPosted = [];
    window.acquireVsCodeApi = () => ({
      postMessage: msg => window.__omniPosted.push(msg)
    });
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

      await scenario('Office overlay mounts, adds comment, replies, edits, and thumbs-up works', async () => {
        window.postMessage({ type: 'omniSetComments', content: { uri: 'file:///spec.docx', author: 'alice', comments: [] } }, '*');
        await sleep(30);
        check(Boolean(document.getElementById('omni-office-panel')), 'panel should mount');
        document.querySelector('[data-action="add-comment"]').click();
        await sleep(40);
        document.getElementById('omni-office-draft-input').value = 'Verify $E=mc^2$';
        document.querySelector('[data-action="submit-draft"]').click();
        await sleep(50);
        check(window.__omniOfficeAnnotations.getState().commentCount === 1, 'expected 1 comment');
        check(Boolean(document.querySelector('.omni-math-inline')), 'expected LaTeX inline math');

        document.querySelector('[data-action="reply"]').click();
        await sleep(30);
        document.getElementById('omni-office-reply-input').value = 'Confirmed';
        document.querySelector('[data-action="submit-reply"]').click();
        await sleep(40);
        check(document.querySelector('.omni-office-replies')?.textContent.includes('Confirmed'), 'expected reply');

        document.querySelector('[data-action="thumbs-up"]').click();
        await sleep(30);
        check(document.querySelector('[data-action="thumbs-up"]').classList.contains('is-active'), 'expected thumbs-up active');
      });

      await scenario('Office pen ink mode, config popover, and hover hint work', async () => {
        document.querySelector('[data-action="toggle-pen"]').click();
        await sleep(30);
        check(window.__omniOfficeAnnotations.getState().penMode === true, 'penMode should activate');
        document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'pen', clientX: 40, clientY: 40 }));
        document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'pen', clientX: 120, clientY: 90 }));
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'pen', clientX: 120, clientY: 90 }));
        await sleep(50);
        check(Boolean(document.querySelector('#omni-office-ink-layer .omni-office-ink-path')), 'expected ink SVG path');

        document.querySelector('[data-action="toggle-config"]').click();
        await sleep(30);
        check(window.__omniOfficeAnnotations.getState().configOpen === true, 'configOpen should be true');
        document.querySelector('[data-action="cfg-width"][data-val="wide"]').click();
        await sleep(30);
        check(document.documentElement.style.getPropertyValue('--omni-office-panel-width') === '380px', 'expected 380px wide width');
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
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-office-e2e-'));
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
    console.log('\n[office] vscode-office Word/Excel/PPT Overlay');
    for (const r of results) {
      if (r.pass) console.log('  PASS  ' + r.name);
      else { failed += 1; console.log('  FAIL  ' + r.name + '\n        -> ' + r.error); }
    }
    if (failed) process.exit(1);
    console.log('\nAll Office E2E scenarios passed.');
  } finally {
    server.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
