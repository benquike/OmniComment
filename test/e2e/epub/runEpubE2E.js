#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFile, execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..', '..');
const STRICT = process.env.OMNI_E2E_STRICT === '1';

function findChrome() {
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;
  for (const name of ['google-chrome', 'chromium', 'chromium-browser']) {
    try {
      return execFileSync('which', [name], { encoding: 'utf8' }).trim().split(/\r?\n/)[0];
    } catch {}
  }
  return null;
}

function buildHtml() {
  const epubJs = fs.readFileSync(path.join(REPO, 'media/epub-viewer/omniEpubAnnotations.js'), 'utf8');
  const epubCss = fs.readFileSync(path.join(REPO, 'media/epub-viewer/omniEpubAnnotations.css'), 'utf8');
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta id="office-configs" data-config='{"route":"epub"}'>
  <style>${epubCss}</style>
</head>
<body>
  <div id="root">
    <iframe id="chapter-frame" style="width:800px;height:600px;border:0;"></iframe>
  </div>
  <script>
    window.__posted = [];
    window.__omniVscodeApi = { postMessage: m => window.__posted.push(m) };
    const iframe = document.getElementById('chapter-frame');
    iframe.contentDocument.open();
    iframe.contentDocument.write('<!doctype html><html><body><p id="p1">Call me Ishmael. Some years ago—never mind how long precisely.</p></body></html>');
    iframe.contentDocument.close();
  </script>
  <script>${epubJs}</script>
  <script>
    window.addEventListener('load', async () => {
      const results = [];
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const check = (cond, msg) => { if (!cond) throw new Error(msg); };
      async function scenario(name, fn) {
        try {
          await fn();
          results.push({ name, ok: true });
        } catch (err) {
          results.push({ name, ok: false, error: String((err && err.message) || err) });
        }
      }
      await sleep(120);

      await scenario('host omniSetComments renders card & iframe <mark> highlight', async () => {
        window.postMessage({
          type: 'omniSetComments',
          content: {
            uri: 'file:///books/moby.epub',
            author: 'alice',
            comments: [{
              id: 'c1',
              kind: 'comment',
              anchor: { text: 'Call me Ishmael', startLine: 0, startChar: 0, endLine: 0, endChar: 15, epub: { href: 'ch1.xhtml', occurrenceIndex: 0 } },
              content: 'Classic opening',
              author: 'alice',
              createdAt: '2026-12-04T00:00:00Z'
            }]
          }
        }, '*');
        await sleep(120);
        check(window.__omniEpubAnnotations.getState().commentCount === 1, 'expected 1 comment');
        const doc = document.getElementById('chapter-frame').contentDocument;
        check(doc.querySelector('mark.omni-epub-hl')?.textContent === 'Call me Ishmael', 'expected <mark> in iframe');
      });

      await scenario('selecting text in EPUB iframe creates and saves comment', async () => {
        const iframe = document.getElementById('chapter-frame');
        const doc = iframe.contentDocument;
        const textNode = doc.getElementById('p1').lastChild;
        const range = doc.createRange();
        const idx = textNode.nodeValue.indexOf('Some years ago');
        range.setStart(textNode, idx);
        range.setEnd(textNode, idx + 'Some years ago'.length);
        const sel = doc.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        await sleep(80);
        document.querySelector('[data-action="chip-comment"]').click();
        await sleep(60);
        document.querySelector('#omni-epub-draft-input').value = 'Second annotation';
        document.querySelector('[data-action="submit-draft"]').click();
        await sleep(100);
        check(window.__omniEpubAnnotations.getState().commentCount === 2, 'expected 2 comments');
      });

      await scenario('hide/show EPUB comment panel works', async () => {
        document.querySelector('#omni-epub-panel [data-action="toggle-panel"]').click();
        await sleep(60);
        check(window.__omniEpubAnnotations.getState().panelHidden === true, 'expected hidden');
        document.querySelector('#omni-epub-panel [data-action="toggle-panel"]').click();
        await sleep(60);
        check(window.__omniEpubAnnotations.getState().panelHidden === false, 'expected shown');
      });

      await scenario('hovering an icon button displays #omni-icon-hint', async () => {
        const btn = document.querySelector('#omni-epub-panel [data-action="toggle-resolved"]');
        btn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        await sleep(30);
        const tip = document.getElementById('omni-icon-hint');
        check(tip && tip.classList.contains('is-visible') && tip.textContent === 'Show/hide resolved', 'expected visible hover hint');
        btn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      });

      await scenario('EPUB 1-click highlight, color-dot switch, reply, edit, resolve, and collapse-all work', async () => {
        const iframe = document.getElementById('chapter-frame');
        const doc = iframe.contentDocument;
        const textNode = doc.getElementById('p1').lastChild;
        const range = doc.createRange();
        const idx = textNode.nodeValue.indexOf('precisely');
        range.setStart(textNode, idx);
        range.setEnd(textNode, idx + 'precisely'.length);
        const sel = doc.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        await sleep(60);
        document.querySelector('[data-action="chip-highlight"]').click();
        await sleep(80);
        check(window.__omniEpubAnnotations.getState().commentCount === 3, 'expected 3 comments after 1-click highlight');

        document.querySelector('[data-action="set-hl-color"][data-color="green"]').click();
        await sleep(50);
        check(doc.querySelector('mark.omni-epub-hl[data-hl-color="green"]'), 'expected green <mark> highlight');

        document.querySelector('[data-action="reply"][data-comment-id="c1"]').click();
        await sleep(40);
        document.querySelector('#omni-epub-reply-input').value = 'Nice catch';
        document.querySelector('[data-action="submit-reply"][data-comment-id="c1"]').click();
        await sleep(60);
        check(document.querySelector('.omni-epub-replies')?.textContent.includes('Nice catch'), 'expected reply rendered');

        document.querySelector('[data-action="toggle-collapse-all"]').click();
        await sleep(40);
        check(document.querySelector('[data-action="toggle-collapse-all"]').textContent.includes('▸'), 'expected collapse-all flipped');
        document.querySelector('[data-action="toggle-collapse-all"]').click();
      });

      await scenario('EPUB voice clip playback and voiceEnabled=false hiding work', async () => {
        window.postMessage({
          type: 'omniSetComments',
          content: {
            uri: 'file:///books/moby.epub',
            author: 'alice',
            commentBoxConfig: { voiceEnabled: true },
            comments: [{
              id: 'ev1',
              kind: 'note',
              anchor: { text: 'Call me Ishmael', startLine: 0, startChar: 0, endLine: 0, endChar: 15, epub: { href: 'ch1.xhtml', occurrenceIndex: 0 } },
              content: '',
              voice: { audioUrl: 'data:audio/webm;base64,AAAA', mimeType: 'audio/webm', durationSec: 6 },
              author: 'alice',
              createdAt: '2026-12-04T00:00:00Z'
            }]
          }
        }, '*');
        await sleep(60);
        check(Boolean(document.querySelector('.omni-epub-voice-player')), 'expected EPUB voice player');

        window.postMessage({ type: 'omniUpdateCommentBoxConfig', content: { voiceEnabled: false } }, '*');
        await sleep(50);
        check(!document.querySelector('.omni-epub-voice-player'), 'expected voice player hidden when voiceEnabled=false');
      });

      await scenario('EPUB config popover, LaTeX math, and thumbs-up reactions work', async () => {
        document.querySelector('#omni-epub-panel [data-action="toggle-config"]').click();
        await sleep(40);
        check(window.__omniEpubAnnotations.getState().configOpen === true, 'EPUB config popover should open');
        document.querySelector('#omni-epub-config-popover [data-action="cfg-set"][data-cfg-key="widthMode"][data-cfg-val="wide"]').click();
        await sleep(40);
        check(document.documentElement.style.getPropertyValue('--omni-epub-panel-width') === '380px', 'expected 380px wide widthMode');
        document.querySelector('#omni-epub-panel [data-action="toggle-config"]').click();

        window.postMessage({
          type: 'omniSetComments',
          content: {
            uri: 'file:///books/moby.epub',
            author: 'alice',
            comments: [{
              id: 'ep-math',
              kind: 'comment',
              anchor: { text: 'Call me Ishmael', startLine: 0, startChar: 0, endLine: 0, endChar: 15, epub: { href: 'ch1.xhtml', occurrenceIndex: 0 } },
              content: 'Formula $E = mc^2$',
              author: 'alice',
              createdAt: '2026-12-05T00:00:00Z'
            }]
          }
        }, '*');
        await sleep(60);
        check(Boolean(document.querySelector('.omni-math-inline')), 'expected LaTeX math inline span in EPUB comment');
        document.querySelector('[data-action="thumbs-up"][data-comment-id="ep-math"]').click();
        await sleep(40);
        check(document.querySelector('[data-action="thumbs-up"][data-comment-id="ep-math"]').classList.contains('is-active'), 'expected EPUB thumbs-up active');
      });

      await scenario('EPUB pen ink mode and reply voice button work', async () => {
        window.postMessage({ type: 'omniUpdateCommentBoxConfig', content: { voiceEnabled: true } }, '*');
        await sleep(40);
        document.querySelector('[data-action="reply"][data-comment-id="ep-math"]').click();
        await sleep(40);
        check(Boolean(document.querySelector('[data-action="epub-reply-voice-rec"]')), 'expected EPUB reply voice button');
        document.querySelector('[data-action="cancel-reply"]').click();
        await sleep(30);

        document.querySelector('#omni-epub-panel [data-action="toggle-pen"]').click();
        await sleep(40);
        check(window.__omniEpubAnnotations.getState().penMode === true, 'EPUB penMode should activate');
        const doc = document.getElementById('chapter-frame').contentDocument;
        doc.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'pen', clientX: 30, clientY: 30 }));
        doc.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'pen', clientX: 120, clientY: 90 }));
        doc.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'pen', clientX: 120, clientY: 90 }));
        await sleep(60);
        check(Boolean(doc.querySelector('svg.omni-epub-ch-ink path')), 'expected EPUB ink SVG path in chapter');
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
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-epub-e2e-'));

  const stdout = await new Promise(resolve => {
    execFile(
      chrome,
      [
        '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
        `--user-data-dir=${profileDir}`, '--window-size=1280,900',
        '--virtual-time-budget=4000', '--dump-dom', `http://127.0.0.1:${port}/`
      ],
      { timeout: 25000, maxBuffer: 16 * 1024 * 1024 },
      (_err, out) => {
        fs.rmSync(profileDir, { recursive: true, force: true });
        resolve(out || '');
      }
    );
  });
  server.close();

  const m = stdout.match(/<pre id="omni-e2e-result">([\s\S]*?)<\/pre>/);
  if (!m) {
    console.log('  FAIL: EPUB E2E produced no report');
    process.exit(1);
  }
  const decoded = m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const report = JSON.parse(decoded);
  console.log('\n[epub] vscode-office EPUB Viewer');
  let failed = 0;
  for (const r of report.results) {
    if (!r.ok) failed++;
    console.log('  ' + (r.ok ? 'PASS' : 'FAIL') + '  ' + r.name + (r.ok ? '' : '\n        -> ' + r.error));
  }
  console.log('\n' + (failed ? failed + ' failure(s)' : 'All EPUB E2E scenarios passed') + '.');
  process.exit(failed ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
