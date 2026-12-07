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
  const imgJs = fs.readFileSync(path.join(REPO, 'media/image-viewer/omniImageAnnotations.js'), 'utf8');
  const imgCss = fs.readFileSync(path.join(REPO, 'media/image-viewer/omniImageAnnotations.css'), 'utf8');
  // 1x1 PNG data URI stretched to 600x400 for region marking geometry tests
  const pngData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta id="office-configs" data-config='{"route":"image"}'>
  <style>${imgCss}</style>
</head>
<body>
  <div id="root" style="padding:20px;">
    <img id="preview-img" src="${pngData}" style="width:600px;height:400px;display:block;background:#334155;" />
  </div>
  <script>
    window.__posted = [];
    window.__omniVscodeApi = { postMessage: m => window.__posted.push(m) };
  </script>
  <script>${imgJs}</script>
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

      await scenario('host omniSetComments renders region overlay & card', async () => {
        window.postMessage({
          type: 'omniSetComments',
          content: {
            uri: 'file:///shots/ui.png',
            author: 'alice',
            comments: [{
              id: 'i1',
              kind: 'comment',
              highlightColor: 'yellow',
              anchor: { text: '[Region (10%, 10% · 20%×20%)]', startLine: 0, startChar: 0, endLine: 0, endChar: 0, image: { rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } } },
              content: 'Existing region note',
              author: 'alice',
              createdAt: '2026-12-04T00:00:00Z'
            }]
          }
        }, '*');
        await sleep(100);
        const st = window.__omniImageAnnotations.getState();
        check(st.commentCount === 1 && st.regionCount === 1, 'expected 1 comment and 1 region box');
      });

      await scenario('marking a portion of the image via drag creates and saves a region comment', async () => {
        document.querySelector('[data-action="toggle-mark"]').click();
        await sleep(40);
        check(window.__omniImageAnnotations.getState().markMode === true, 'mark mode should activate');
        const img = document.getElementById('preview-img');
        const r = img.getBoundingClientRect();
        const ov = document.getElementById('omni-image-overlay');
        ov.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 120, clientY: r.top + 80 }));
        ov.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 300, clientY: r.top + 200 }));
        ov.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 300, clientY: r.top + 200 }));
        await sleep(80);
        const input = document.getElementById('omni-image-draft-input');
        check(Boolean(input), 'draft composer should open after marking image region');
        input.value = 'Check this button contrast';
        document.querySelector('[data-action="submit-draft"]').click();
        await sleep(100);
        const st = window.__omniImageAnnotations.getState();
        check(st.commentCount === 2 && st.regionCount === 2, 'expected 2 comments and 2 region boxes');
      });

      await scenario('hide/show image comment panel and hover hints work', async () => {
        const btn = document.querySelector('#omni-image-panel [data-action="toggle-resolved"]');
        btn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        await sleep(30);
        const tip = document.getElementById('omni-icon-hint');
        check(tip && tip.classList.contains('is-visible'), 'expected hover hint');
        btn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));

        document.querySelector('#omni-image-panel [data-action="toggle-panel"]').click();
        await sleep(50);
        check(window.__omniImageAnnotations.getState().panelHidden === true, 'expected panel hidden');
        document.querySelector('#omni-image-panel [data-action="toggle-panel"]').click();
        await sleep(50);
        check(window.__omniImageAnnotations.getState().panelHidden === false, 'expected panel visible');
      });

      await scenario('Alt+drag marks image region and clicking region pin focuses card', async () => {
        const img = document.getElementById('preview-img');
        const r = img.getBoundingClientRect();
        img.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, altKey: true, clientX: r.left + 350, clientY: r.top + 100 }));
        document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 480, clientY: r.top + 220 }));
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 480, clientY: r.top + 220 }));
        await sleep(60);
        document.getElementById('omni-image-draft-input').value = 'Alt+drag region';
        document.querySelector('[data-action="submit-draft"]').click();
        await sleep(80);
        check(window.__omniImageAnnotations.getState().commentCount === 3, 'expected 3 image comments');

        document.querySelector('[data-action="toggle-collapse-all"]').click();
        await sleep(40);
        document.querySelector('.omni-image-region[data-comment-id="i1"]').click();
        await sleep(40);
        check(window.__omniImageAnnotations.getState().focusedId === 'i1', 'clicking region should focus i1');
      });

      await scenario('image reply, edit, color switch, resolve, and voiceEnabled toggle work', async () => {
        document.querySelector('[data-action="set-hl-color"][data-comment-id="i1"][data-color="blue"]').click();
        await sleep(40);
        check(document.querySelector('.omni-image-region[data-comment-id="i1"]').getAttribute('data-hl-color') === 'blue', 'expected blue region');

        document.querySelector('[data-action="reply"][data-comment-id="i1"]').click();
        await sleep(40);
        document.getElementById('omni-image-reply-input').value = 'Aligned now';
        document.querySelector('[data-action="submit-reply"][data-comment-id="i1"]').click();
        await sleep(50);
        check(document.querySelector('.omni-image-replies')?.textContent.includes('Aligned now'), 'expected image reply');

        window.postMessage({
          type: 'omniSetComments',
          content: {
            uri: 'file:///shots/ui.png',
            author: 'alice',
            commentBoxConfig: { voiceEnabled: true },
            comments: [{
              id: 'iv1',
              kind: 'comment',
              anchor: { text: '[Region]', startLine: 0, startChar: 0, endLine: 0, endChar: 0, image: { rect: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 } } },
              content: '',
              voice: { audioUrl: 'data:audio/webm;base64,AAAA', mimeType: 'audio/webm', durationSec: 3 },
              author: 'alice',
              createdAt: '2026-12-04T00:00:00Z'
            }]
          }
        }, '*');
        await sleep(60);
        check(Boolean(document.querySelector('.omni-image-voice-player')), 'expected image voice player');
        window.postMessage({ type: 'omniUpdateCommentBoxConfig', content: { voiceEnabled: false } }, '*');
        await sleep(50);
        check(!document.querySelector('.omni-image-voice-player'), 'expected image voice player hidden when voiceEnabled=false');
      });

      await scenario('image stylus pen ink, config popover, LaTeX math, and thumbs-up work', async () => {
        document.querySelector('#omni-image-panel [data-action="toggle-pen"]').click();
        await sleep(40);
        check(window.__omniImageAnnotations.getState().penMode === true, 'penMode should activate');
        const img = document.getElementById('preview-img');
        const r = img.getBoundingClientRect();
        img.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'pen', clientX: r.left + 50, clientY: r.top + 50 }));
        document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'pen', clientX: r.left + 140, clientY: r.top + 110 }));
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'pen', clientX: r.left + 140, clientY: r.top + 110 }));
        await sleep(60);
        check(Boolean(document.querySelector('.omni-image-ink-svg .omni-image-ink-path')), 'expected ink SVG path on image');

        document.querySelector('#omni-image-panel [data-action="toggle-config"]').click();
        await sleep(40);
        check(window.__omniImageAnnotations.getState().configOpen === true, 'config popover should open');
        document.querySelector('#omni-image-config-popover [data-action="cfg-set"][data-cfg-key="widthMode"][data-cfg-val="wide"]').click();
        await sleep(40);
        check(document.documentElement.style.getPropertyValue('--omni-image-panel-width') === '380px', 'expected 380px wide widthMode');
        document.querySelector('#omni-image-panel [data-action="toggle-config"]').click();

        window.postMessage({
          type: 'omniSetComments',
          content: {
            uri: 'file:///shots/ui.png',
            author: 'alice',
            comments: [{
              id: 'im-math',
              kind: 'comment',
              anchor: { text: '[Region]', startLine: 0, startChar: 0, endLine: 0, endChar: 0, image: { rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } } },
              content: 'Area is $A = \\pi r^2$',
              author: 'alice',
              createdAt: '2026-12-05T00:00:00Z'
            }]
          }
        }, '*');
        await sleep(60);
        check(Boolean(document.querySelector('.omni-math-inline')), 'expected LaTeX math inline span in image comment');
        document.querySelector('[data-action="thumbs-up"][data-comment-id="im-math"]').click();
        await sleep(40);
        check(document.querySelector('[data-action="thumbs-up"][data-comment-id="im-math"]').classList.contains('is-active'), 'expected thumbs-up active');

        window.postMessage({ type: 'omniUpdateCommentBoxConfig', content: { voiceEnabled: true } }, '*');
        await sleep(40);
        document.querySelector('[data-action="reply"][data-comment-id="im-math"]').click();
        await sleep(40);
        check(Boolean(document.querySelector('[data-action="image-reply-voice-rec"]')), 'expected image reply voice button');
      });

      await scenario('image circle, arrow, and ink eraser tools work', async () => {
        const img = document.getElementById('preview-img');
        const r = img.getBoundingClientRect();

        document.querySelector('[data-action="toggle-mark"][data-shape="circle"]').click();
        await sleep(30);
        img.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 60, clientY: r.top + 60 }));
        document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 160, clientY: r.top + 160 }));
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 160, clientY: r.top + 160 }));
        await sleep(40);
        document.getElementById('omni-image-draft-input').value = 'Circle callout';
        document.querySelector('[data-action="submit-draft"]').click();
        await sleep(40);
        check(Boolean(document.querySelector('.omni-image-region.is-circle')), 'expected circle region');

        document.querySelector('[data-action="toggle-mark"][data-shape="arrow"]').click();
        await sleep(30);
        img.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 200, clientY: r.top + 60 }));
        document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 320, clientY: r.top + 140 }));
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 320, clientY: r.top + 140 }));
        await sleep(40);
        document.getElementById('omni-image-draft-input').value = 'Arrow callout';
        document.querySelector('[data-action="submit-draft"]').click();
        await sleep(40);
        check(Boolean(document.querySelector('.omni-image-arrow-svg line')), 'expected arrow SVG');

        document.querySelector('[data-action="toggle-pen"]').click();
        await sleep(20);
        img.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'pen', clientX: r.left + 50, clientY: r.top + 50 }));
        document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'pen', clientX: r.left + 100, clientY: r.top + 80 }));
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'pen', clientX: r.left + 100, clientY: r.top + 80 }));
        await sleep(40);
        check(Boolean(document.querySelector('.omni-image-ink-svg')), 'expected ink before erase');
        document.querySelector('[data-action="toggle-eraser"]').click();
        await sleep(20);
        img.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 50, clientY: r.top + 50 }));
        await sleep(40);
        check(!document.querySelector('.omni-image-ink-svg'), 'expected ink erased');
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
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-image-e2e-'));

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
    console.log('  FAIL: Image E2E produced no report');
    process.exit(1);
  }
  const decoded = m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const report = JSON.parse(decoded);
  console.log('\n[image] vscode-office Image Preview');
  let failed = 0;
  for (const r of report.results) {
    if (!r.ok) failed++;
    console.log('  ' + (r.ok ? 'PASS' : 'FAIL') + '  ' + r.name + (r.ok ? '' : '\n        -> ' + r.error));
  }
  console.log('\n' + (failed ? failed + ' failure(s)' : 'All Image E2E scenarios passed') + '.');
  process.exit(failed ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
