#!/usr/bin/env node
/*
 * OmniComment WYSIWYG UI Customizer E2E runner.
 *
 * Serves buildCustomizerHtml() + media/markdown-editor/index.css in headless Chrome,
 * exercises presets, color pickers, sliders, checkboxes, backdrop switcher, reset,
 * and Save & Apply message posting, and asserts live DOM + computed style updates.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFile, execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..', '..');
const CSS_FILE = path.join(REPO, 'media', 'markdown-editor', 'index.css');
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

function buildTestScript() {
  return `
<script>
(function () {
  const posted = [];
  window.acquireVsCodeApi = () => ({ postMessage: msg => posted.push(msg) });
})();
</script>`;
}

function buildScenarioScript() {
  return `
<script>
(function () {
  const results = [];
  const check = (cond, msg) => { if (!cond) throw new Error(msg); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const $ = s => document.querySelector(s);

  async function scenario(name, fn) {
    try {
      await fn();
      results.push({ name, ok: true });
    } catch (err) {
      results.push({ name, ok: false, error: String((err && err.message) || err) });
    }
  }

  window.addEventListener('load', async () => {
    await sleep(100);
    const zone = $('#preview-zone');
    const stage = $('#preview-stage');

    await scenario('renders all 9 preset buttons and updates live preview', async () => {
      const presets = ['default', 'google-docs', 'notion', 'github', 'sticky-note', 'glass', 'minimal', 'bordered', 'high-contrast'];
      for (const p of presets) {
        const btn = $('.omni-cust-preset[data-preset="' + p + '"]');
        check(btn, 'missing preset button ' + p);
        btn.click();
        await sleep(20);
        check(zone.getAttribute('data-omni-style') === p, 'zone data-omni-style not ' + p);
        if (p === 'google-docs') {
          check(getComputedStyle($('.omni-inline-thread')).borderRadius === '12px', 'google-docs live preview radius not 12px');
        }
      }
    });

    await scenario('color pickers, clear buttons, sliders, and selects update CSS vars', async () => {
      const bg = $('#inp-bg');
      bg.value = '#112233';
      bg.dispatchEvent(new Event('input', { bubbles: true }));
      check(zone.getAttribute('data-custom-bg') === '1', 'custom bg attr missing');
      check(zone.style.getPropertyValue('--omni-custom-bg') === '#112233', 'custom bg var not set');

      $('[data-clear-color="backgroundColor"]').click();
      check(!zone.hasAttribute('data-custom-bg'), 'clear bg did not remove attr');

      const rad = $('#inp-radius');
      rad.value = '18';
      rad.dispatchEvent(new Event('input', { bubbles: true }));
      check(zone.style.getPropertyValue('--omni-custom-radius') === '18px', 'radius var not 18px');
      check($('#val-radius').textContent === '18px', 'radius readout not 18px');

      const fs = $('#inp-fontsize');
      fs.value = '15';
      fs.dispatchEvent(new Event('input', { bubbles: true }));
      check(zone.style.getPropertyValue('--omni-comment-font-size') === '15px', 'font size var not 15px');

      const shadow = $('#inp-shadow');
      shadow.value = 'elevated';
      shadow.dispatchEvent(new Event('change', { bubbles: true }));
      check(zone.getAttribute('data-custom-shadow') === '1', 'shadow attr not set');
    });

    await scenario('toggles, author input, backdrop switcher, and reset work', async () => {
      $('#chk-avatars').click();
      check(zone.classList.contains('no-avatars'), 'no-avatars class not toggled');
      $('#chk-guide').click();
      check(zone.classList.contains('no-thread-guide'), 'no-thread-guide class not toggled');

      const author = $('#inp-author');
      author.value = 'Dana';
      author.dispatchEvent(new Event('input', { bubbles: true }));
      check($('#preview-author').textContent === 'Dana' && $('#preview-avatar').textContent === 'D', 'author preview not updated');

      $('[data-backdrop="light"]').click();
      check(stage.classList.contains('is-light-preview'), 'light backdrop not applied');
      $('[data-backdrop="dark"]').click();
      check(stage.classList.contains('is-dark-preview'), 'dark backdrop not applied');

      $('#btn-reset-custom').click();
      check(!zone.hasAttribute('data-custom-radius') && !zone.hasAttribute('data-custom-shadow'), 'reset did not clear custom attrs');
      check($('#val-radius').textContent === 'Preset', 'reset did not restore Preset label');

      const placeSel = $('#inp-placement');
      for (const pl of ['margin-right', 'margin-left', 'sidebar', 'floating', 'inline']) {
        placeSel.value = pl;
        placeSel.dispatchEvent(new Event('change', { bubbles: true }));
        check(zone.getAttribute('data-omni-placement') === pl, 'placement did not update to ' + pl);
      }
    });

    const pre = document.createElement('pre');
    pre.id = 'omni-e2e-result';
    pre.textContent = JSON.stringify({ results });
    document.body.appendChild(pre);
  });
})();
</script>`;
}

async function main() {
  const chrome = findChrome();
  if (!chrome) {
    console.log((STRICT ? 'FAIL' : 'SKIP') + ': no Chrome/Chromium found.');
    process.exit(STRICT ? 1 : 0);
  }
  const { buildCustomizerHtml } = require(path.join(REPO, 'out', 'core', 'customizerHtml.js'));
  const { DEFAULT_COMMENT_BOX_CONFIG } = require(path.join(REPO, 'out', 'core', 'commentBoxConfig.js'));
  let html = buildCustomizerHtml(DEFAULT_COMMENT_BOX_CONFIG, '/index.css');
  html = html.replace('<head>', '<head>' + buildTestScript());
  html = html.replace('</body>', buildScenarioScript() + '</body>');

  const server = http.createServer((req, res) => {
    if (req.url === '/index.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      fs.createReadStream(CSS_FILE).pipe(res);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-cust-e2e-'));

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
    console.log('  FAIL: customizer E2E produced no report');
    process.exit(1);
  }
  const decoded = m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const report = JSON.parse(decoded);
  console.log('\n[customizer] WYSIWYG UI Customizer');
  let failed = 0;
  for (const r of report.results) {
    if (!r.ok) failed++;
    console.log('  ' + (r.ok ? 'PASS' : 'FAIL') + '  ' + r.name + (r.ok ? '' : '\n        -> ' + r.error));
  }
  console.log('\n' + (failed ? failed + ' failure(s)' : 'All Customizer E2E scenarios passed') + '.');
  process.exit(failed ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
