#!/usr/bin/env node
/**
 * Headless Chrome E2E runner for the OmniComment Web Bundle (`dist/web/omnicomment-web.js`).
 */

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..', '..');
const STRICT = process.argv.includes('--strict') || process.env.CI === 'true';

function findChrome() {
  for (const c of [process.env.CHROME_BIN, 'google-chrome', 'chromium', 'chromium-browser'].filter(Boolean)) {
    try { execFileSync(c, ['--version'], { stdio: 'ignore' }); return c; } catch {}
  }
  return null;
}

function buildHtml() {
  const css = fs.readFileSync(path.join(REPO, 'dist', 'web', 'omnicomment-web.css'), 'utf8');
  const js = fs.readFileSync(path.join(REPO, 'dist', 'web', 'omnicomment-web.js'), 'utf8');

  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><style>${css}</style></head>
<body>
  <article id="article-host">
    <h1>Web SDK Verification</h1>
    <p id="p1">OmniComment supports React, Vue, and Angular web apps cleanly.</p>
  </article>
  <div id="panel-admin"></div>
  <div id="panel-guest"></div>
  <script>${js}</script>
  <script>
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    window.addEventListener('load', async () => {
      await sleep(50);
      const results = [];
      async function scenario(name, fn) {
        try { await fn(); results.push({ name, pass: true }); }
        catch (err) { results.push({ name, pass: false, error: err?.message || String(err) }); }
      }
      function check(cond, msg) { if (!cond) throw new Error(msg); }

      await scenario('web bundle supports HTMLElement target, LaTeX math, and visibility scopes', async () => {
        const targetEl = document.getElementById('article-host');
        const adminInst = window.initOmniComment({
          target: targetEl,
          documentId: 'web-e2e-doc',
          author: 'alice',
          viewer: { userId: 'sysadmin', isAdmin: true },
          panelContainer: document.getElementById('panel-admin')
        });
        await adminInst.addComment({
          anchor: { text: 'React, Vue, and Angular', startLine: 0, startChar: 0, endLine: 0, endChar: 23 },
          content: 'Public formula $E=mc^2$',
          author: 'alice',
          visibility: 'public'
        });
        await adminInst.addComment({
          anchor: { text: 'Web SDK Verification', startLine: 0, startChar: 0, endLine: 0, endChar: 20 },
          content: 'Private bug for admin',
          author: 'alice',
          visibility: 'author_and_admin'
        });
        await sleep(50);
        check(document.querySelectorAll('#panel-admin .omni-card').length === 2, 'admin should see both comments');
        check(Boolean(document.querySelector('#panel-admin .omni-math-inline')), 'expected inline LaTeX math in web bundle');
        check(Boolean(document.querySelector('#article-host mark.omni-web-highlight')), 'expected inline <mark> highlight');

        // Simulate React/Vue VDOM re-render wiping <mark> and verify MutationObserver re-applies it
        document.getElementById('p1').textContent = 'OmniComment supports React, Vue, and Angular web apps cleanly.';
        await sleep(160);
        check(Boolean(document.querySelector('#article-host mark.omni-web-highlight')), 'expected <mark> restored after DOM re-render');

        // Thumbs-up reaction
        document.querySelector('#panel-admin [data-act="thumbs"]').click();
        await sleep(50);
        check(document.querySelector('#panel-admin [data-act="thumbs"]').textContent.includes('1'), 'expected thumbs-up count 1');

        const guestInst = window.initOmniComment({
          target: targetEl,
          documentId: 'web-e2e-doc',
          author: 'bob',
          viewer: { userId: 'bob', isAdmin: false },
          panelContainer: document.getElementById('panel-guest')
        });
        await guestInst.refresh();
        await sleep(50);
        check(document.querySelectorAll('#panel-guest .omni-card').length === 1, 'guest should only see public comment');

        // Admin triage filter: show only Admin-Only
        const triageSel = document.querySelector('#panel-admin .omni-triage-select');
        triageSel.value = 'admin';
        triageSel.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(40);
        check(document.querySelectorAll('#panel-admin .omni-card').length === 1, 'admin triage filter should show 1 admin-only comment');

        // Admin edits visibility of admin-only comment to public, then guest refreshes and sees both
        const cardVisSel = document.querySelector('#panel-admin .omni-card-vis-select');
        cardVisSel.value = 'public';
        cardVisSel.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(50);
        triageSel.value = 'all';
        triageSel.dispatchEvent(new Event('change', { bubbles: true }));
        await guestInst.refresh();
        await sleep(50);
        check(document.querySelectorAll('#panel-guest .omni-card').length === 2, 'guest should see comment after admin publishes it');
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
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-web-e2e-'));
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
    console.log('\n[web] Standalone Web Bundle (<omni-comment> / initOmniComment)');
    for (const r of results) {
      if (r.pass) console.log('  PASS  ' + r.name);
      else { failed += 1; console.log('  FAIL  ' + r.name + '\n        -> ' + r.error); }
    }
    if (failed) process.exit(1);
    console.log('\nAll Web Bundle E2E scenarios passed.');
  } finally {
    server.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
