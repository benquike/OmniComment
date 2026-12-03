#!/usr/bin/env node
/*
 * OmniComment Markdown E2E runner.
 *
 * Runs media/markdown-editor/{omniAnnotations.js,index.js,util.js,imagePath.js,index.css}
 * from THIS repo inside the real Vditor editor shipped by cweijan.vscode-office in headless
 * Chrome, executes test/e2e/markdown/markdownScenarios.js, and reports per-scenario pass/fail.
 *
 * Usage:   npm run test:e2e:markdown
 * Env:     CHROME_BIN=/path/to/chrome  (default: google-chrome / chromium on PATH)
 *          OMNI_E2E_STRICT=1           (fail instead of skip when Chrome/office ext are missing)
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFile, execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..', '..');
const OMNI_MD_DIR = path.join(REPO, 'media', 'markdown-editor');
const SCENARIOS = path.join(__dirname, 'markdownScenarios.js');
const STRICT = process.env.OMNI_E2E_STRICT === '1';
const DOC_URI = 'file:///omni-e2e/test.md';

const TEST_MARKDOWN = [
  '# Architecture Overview',
  '',
  'The greedy heap simulator plans buffer lifetimes across VMEM and HBM spaces.',
  '',
  '| Class / Struct | Primary Role |',
  '| :--- | :--- |',
  '| `HloBuffer` | Container of `HloValue*`s. These IDs are **only tie-breakers**. |',
  '',
  '1. **Creates a new dynamic-slice in VMEM** (`dynamic-slice.252`).',
  '2. **Leaves the consumer in HBM** (`copy.253`).',
  "3. **And copies it VMEM → HBM after it**, because the SparseCore `%transpose` **cannot read VMEM**. MSA's constraints reject alternate memory (VMEM) on a non-main thread: [lambda_collection.cc:833-847](file:///x/lambda_collection.cc#L833-L847) (`Fn`).",
  '',
  '- Bullet item alpha',
  '- [ ] Task item beta',
  '',
  '```mermaid',
  'flowchart LR',
  '  TensorNode --> HloValueNode --> HloBufferNode',
  '```',
  '',
  '```python',
  'def assign_vmem_buffer(buf):',
  '  return buf.color == "VMEM"',
  '```',
  '',
  '> Important architectural constraint: keep existing_out pinned in HBM.'
].join('\n');

function findChrome() {
  const candidates = [process.env.CHROME_BIN, 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  for (const c of candidates.filter(Boolean)) {
    try {
      execFileSync(c, ['--version'], { stdio: 'ignore' });
      return c;
    } catch {}
  }
  return null;
}

function findOfficeExtensionDir() {
  const roots = [path.join(os.homedir(), '.vscode', 'extensions'), path.join(os.homedir(), '.vscode-server', 'extensions')];
  const found = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const d of fs.readdirSync(root)) {
      if (d.startsWith('cweijan.vscode-office-')) found.push(path.join(root, d));
    }
  }
  found.sort().reverse();
  for (const ext of found) {
    const mdDir = path.join(ext, 'resource', 'markdown');
    const vscodeJs = path.join(ext, 'resource', 'lib', 'vscode.js');
    if (fs.existsSync(path.join(mdDir, 'dist', 'index.min.js')) && fs.existsSync(vscodeJs)) {
      return { mdDir, vscodeJs };
    }
  }
  return null;
}

function buildHtml(base) {
  let html = fs.readFileSync(path.join(OMNI_MD_DIR, 'index.html'), 'utf8');
  html = html.replace('<base href="{{baseUrl}}/">', '');
  const stubTag = '<script src="' + base + 'e2e/stub.js"></script>\n';
  html = html.replace('<script src="dist/index.min.js"></script>', stubTag + '<script src="dist/index.min.js"></script>');
  html = html.replace('</html>', '<script src="' + base + 'e2e/markdownScenarios.js"></script>\n</html>');
  return html;
}

const STUB_JS = `
window.__omniE2EErrors = [];
window.__omniE2EPosts = [];
window.__omniE2EDocUri = ${JSON.stringify(DOC_URI)};
window.__omniE2EMarkdown = ${JSON.stringify(TEST_MARKDOWN)};
window.addEventListener('error', e => window.__omniE2EErrors.push(e.message + ' @' + String(e.filename || '').split('/').pop() + ':' + e.lineno));
window.addEventListener('unhandledrejection', e => window.__omniE2EErrors.push('unhandledrejection: ' + (e.reason && e.reason.message || e.reason)));
(function () {
  let api = null;
  window.acquireVsCodeApi = function () {
    if (!api) {
      api = {
        postMessage(m) {
          window.__omniE2EPosts.push(JSON.parse(JSON.stringify(m)));
          if (m && m.type === 'init') {
            setTimeout(() => {
              window.postMessage({
                type: 'open',
                content: {
                  content: window.__omniE2EMarkdown,
                  rootPath: '.',
                  workspaceBaseUrl: '',
                  documentCacheId: 'md:' + window.__omniE2EDocUri,
                  config: {
                    language: 'en',
                    isWeb: false,
                    isDev: false,
                    isPro: true,
                    isProCancelled: false,
                    editMode: 'ir',
                    editorTheme: 'dark',
                    codeMirrorTheme: 'github',
                    mermaidTheme: 'default'
                  }
                }
              }, '*');
            }, 30);
          } else if (m && m.type === 'command' && Array.isArray(m.content) && m.content[0] === 'omnicomment.webviewHello') {
            const payload = m.content[1] || {};
            window.postMessage({
              type: 'setOmniComments',
              content: {
                webviewId: payload.webviewId,
                uri: window.__omniE2EDocUri,
                storageMode: 'database',
                author: 'tester',
                comments: window.__omniE2EInitialComments || []
              }
            }, '*');
          }
        },
        setState() {},
        getState() { return null; }
      };
    }
    return api;
  };
})();
`;

const MIME = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
};

function startServer(officePaths) {
  return new Promise(resolve => {
    let base = '';
    const repoFiles = new Set(['omniAnnotations.js', 'index.css', 'index.js', 'util.js', 'imagePath.js']);
    const server = http.createServer((req, res) => {
      const url = decodeURIComponent(req.url.split('?')[0]);
      const send = (body, type) => {
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        res.end(body);
      };
      if (url === '/h.html') return send(buildHtml(base), 'text/html');
      if (url === '/e2e/stub.js') return send(STUB_JS, 'text/javascript');
      if (url === '/e2e/markdownScenarios.js') return send(fs.readFileSync(SCENARIOS), 'text/javascript');
      if (url === '/lib/vscode.js') return send(fs.readFileSync(officePaths.vscodeJs), 'text/javascript');

      const rel = url.replace(/^\/+/, '');
      if (repoFiles.has(rel)) {
        const f = path.join(OMNI_MD_DIR, rel);
        return send(fs.readFileSync(f), MIME[path.extname(f)] || 'application/octet-stream');
      }
      const officeFile = path.join(officePaths.mdDir, rel);
      if (officeFile.startsWith(officePaths.mdDir) && fs.existsSync(officeFile) && !fs.statSync(officeFile).isDirectory()) {
        return send(fs.readFileSync(officeFile), MIME[path.extname(officeFile)] || 'application/octet-stream');
      }
      res.writeHead(404);
      res.end('not found');
    });
    server.listen(0, '127.0.0.1', () => {
      base = 'http://127.0.0.1:' + server.address().port + '/';
      resolve({ server, base });
    });
  });
}

function runChrome(chrome, url) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-md-e2e-chrome-'));
  const args = [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-extensions',
    '--user-data-dir=' + profileDir, '--window-size=1400,900', '--virtual-time-budget=60000', '--dump-dom', url
  ];
  return new Promise(resolve => {
    execFile(chrome, args, { timeout: 120000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      fs.rmSync(profileDir, { recursive: true, force: true });
      resolve({ err, stdout: stdout || '' });
    });
  });
}

function parseReport(dom) {
  const m = dom.match(/<pre id="omni-e2e-result">([\s\S]*?)<\/pre>/);
  if (!m) return null;
  const decoded = m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  return JSON.parse(decoded);
}

async function main() {
  const chrome = findChrome();
  if (!chrome) {
    console.log((STRICT ? 'FAIL' : 'SKIP') + ': no Chrome/Chromium found (set CHROME_BIN).');
    process.exit(STRICT ? 1 : 0);
  }
  const officePaths = findOfficeExtensionDir();
  if (!officePaths) {
    console.log((STRICT ? 'FAIL' : 'SKIP') + ': cweijan.vscode-office extension not installed.');
    process.exit(STRICT ? 1 : 0);
  }
  console.log('\n[markdown] cweijan.vscode-office Vditor\n  viewer: ' + officePaths.mdDir);
  const { server, base } = await startServer(officePaths);
  const { err, stdout } = await runChrome(chrome, base + 'h.html');
  server.close();
  const report = parseReport(stdout);
  if (!report) {
    console.log('  FAIL: no report produced' + (err ? ' (' + err.message + ')' : ''));
    process.exit(1);
  }
  let failed = 0;
  for (const r of report.results) {
    if (!r.ok) failed++;
    console.log('  ' + (r.ok ? 'PASS' : 'FAIL') + '  ' + r.name + (r.ok ? '' : '\n        -> ' + r.error));
  }
  const ownErrors = report.errors.filter(e => /omniAnnotations|markdownScenarios|util\.js|index\.js/.test(e));
  if (ownErrors.length) {
    failed++;
    console.log('  FAIL  uncaught OmniComment errors:\n        ' + ownErrors.join('\n        '));
  }
  console.log('\n' + (failed ? failed + ' failure(s)' : 'All Markdown E2E scenarios passed') + '.');
  process.exit(failed ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
