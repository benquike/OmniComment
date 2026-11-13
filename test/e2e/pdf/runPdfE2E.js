#!/usr/bin/env node
/*
 * OmniComment PDF E2E runner.
 *
 * Runs media/pdf-viewer/omniPdfAnnotations.{js,css} from THIS repo inside real pdf.js viewers
 * (tomoki1207.pdf "Pdf Preview" = pdf.js 3, mathematic.vscode-pdf "PDF View" = pdf.js 5) in headless
 * Chrome, executes test/e2e/pdf/pdfScenarios.js, and reports per-scenario pass/fail.
 *
 * Usage:   npm run test:e2e:pdf
 * Env:     CHROME_BIN=/path/to/chrome          (default: google-chrome / chromium on PATH)
 *          OMNI_PDF_VIEWERS=tomoki,mathematic  (default: every viewer found)
 *          OMNI_E2E_STRICT=1                   (fail instead of skip when Chrome/viewers are missing)
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFile, execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..', '..');
const OMNI_DIR = path.join(REPO, 'media', 'pdf-viewer');
const SCENARIOS = path.join(__dirname, 'pdfScenarios.js');
const STRICT = process.env.OMNI_E2E_STRICT === '1';
const DOC_URI = 'file:///omni-e2e/test.pdf';

// ---------- test PDF ----------
// Invariant: A tiny, deterministic PDF with several distinct text lines (Helvetica, page 1).
// Why: Tests must not depend on user documents; pdf.js needs real text to build a selectable text layer.
// Example: buildTestPdf() => Buffer starting with "%PDF-1.4" containing 8 lines of text.
function buildTestPdf() {
  const lines = [
    'OmniComment PDF end to end test document',
    'Memory space assignment places buffers in VMEM',
    'SparseCore kernels may read TensorCore memory',
    'Colocation links keep aliased buffers together',
    'The scheduler orders async start and done pairs',
    'Buffer assignment reuses slices across lifetimes',
    'Live range analysis computes value intervals',
    'This line exists so the page has plenty of text'
  ];
  const content =
    'BT /F1 16 Tf 72 740 Td 22 TL\n' + lines.map(l => '(' + l + ') Tj T*').join('\n') + '\nET';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length ' + Buffer.byteLength(content) + ' >>\nstream\n' + content + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += i + 1 + ' 0 obj\n' + o + '\nendobj\n';
  });
  const xref = Buffer.byteLength(out);
  out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n';
  offsets.forEach(off => (out += String(off).padStart(10, '0') + ' 00000 n \n'));
  out += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(out, 'latin1');
}

// ---------- environment discovery ----------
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

function newestExtensionDir(prefix) {
  const roots = [path.join(os.homedir(), '.vscode', 'extensions'), path.join(os.homedir(), '.vscode-server', 'extensions')];
  const found = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const d of fs.readdirSync(root)) {
      if (d.startsWith(prefix)) found.push(path.join(root, d));
    }
  }
  const ver = p => path.basename(p).slice(prefix.length).split('.').map(n => parseInt(n, 10) || 0);
  found.sort((a, b) => {
    const va = ver(a), vb = ver(b);
    for (let i = 0; i < Math.max(va.length, vb.length); i++) if ((va[i] || 0) !== (vb[i] || 0)) return (vb[i] || 0) - (va[i] || 0);
    return 0;
  });
  return found[0] || null;
}

function escapeAttr(s) {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Removes the stock viewer's <script>/<stylesheet>/<l10n> tags from <head> so each profile injects its own,
// mirroring how the real VS Code extension builds its webview HTML.
function stripHeadAssets(viewerHtml) {
  const headEnd = viewerHtml.indexOf('</head>');
  const head = viewerHtml
    .slice(0, headEnd)
    .replace(/<script[^>]*><\/script>/g, '')
    .replace(/<link rel="(stylesheet|resource)"[^>]*>/g, '');
  return head + viewerHtml.slice(headEnd);
}

const COMMON_HEAD = base =>
  '<script>window.__omniE2EDocUri=' + JSON.stringify(DOC_URI) + ';</script>\n' +
  '<script src="' + base + 'e2e/stub.js"></script>\n';

// Each profile describes how one VS Code PDF extension loads pdf.js + OmniComment.
const PROFILES = {
  tomoki: {
    label: 'tomoki1207.pdf (pdf.js 3, Pdf Preview)',
    locate: () => {
      const ext = newestExtensionDir('tomoki1207.pdf-');
      return ext && fs.existsSync(path.join(ext, 'lib', 'web', 'viewer.html')) ? path.join(ext, 'lib') : null;
    },
    htmlPath: '/viewer/web/h.html',
    buildHtml(viewerRoot, base) {
      const cfg = {
        documentUri: DOC_URI,
        cMapUrl: base + 'viewer/web/cmaps/',
        path: base + 'doc/test.pdf',
        defaults: { cursor: 'select', scale: 'page-width', sidebar: false, scrollMode: 'vertical', spreadMode: 'none' }
      };
      const html = stripHeadAssets(fs.readFileSync(path.join(viewerRoot, 'web', 'viewer.html'), 'utf8'));
      const inject =
        '<meta id="pdf-preview-config" data-config="' + escapeAttr(JSON.stringify(cfg)) + '">\n' +
        COMMON_HEAD(base) +
        '<link rel="resource" type="application/l10n" href="' + base + 'viewer/web/locale/locale.properties">\n' +
        '<link rel="stylesheet" href="' + base + 'viewer/web/viewer.css">\n' +
        '<link rel="stylesheet" href="' + base + 'viewer/pdf.css">\n' +
        '<link rel="stylesheet" href="' + base + 'omni/omniPdfAnnotations.css">\n' +
        '<script src="' + base + 'viewer/build/pdf.js"></script>\n' +
        '<script src="' + base + 'viewer/build/pdf.worker.js"></script>\n' +
        '<script src="' + base + 'viewer/web/viewer.js"></script>\n' +
        '<script src="' + base + 'omni/omniPdfAnnotations.js"></script>\n' +
        '<script src="' + base + 'viewer/main.js"></script>\n' +
        '<script src="' + base + 'e2e/pdfScenarios.js"></script>\n';
      return html.replace('</head>', inject + '</head>');
    }
  },
  mathematic: {
    label: 'mathematic.vscode-pdf (pdf.js 5, PDF View)',
    locate: () => {
      const ext = newestExtensionDir('mathematic.vscode-pdf-');
      return ext && fs.existsSync(path.join(ext, 'assets', 'pdf.js', 'web', 'viewer.html')) ? path.join(ext, 'assets') : null;
    },
    htmlPath: '/viewer/h.html',
    buildHtml(viewerRoot, base) {
      const p = base + 'viewer/pdf.js/';
      const cfg = {
        documentUri: DOC_URI,
        url: base + 'doc/test.pdf',
        docBaseUrl: base + 'doc/test.pdf',
        resourceRoot: base + 'doc/',
        defaultZoomValue: 'page-width',
        sidebarViewOnLoad: 0,
        sandboxBundleSrc: p + 'build/pdf.sandbox.mjs',
        cMapUrl: p + 'web/cmaps/',
        iccUrl: p + 'web/iccs/',
        standardFontDataUrl: p + 'web/standard_fonts/',
        wasmUrl: p + 'web/wasm/',
        imageResourcesPath: p + 'web/images/'
      };
      const html = stripHeadAssets(fs.readFileSync(path.join(viewerRoot, 'pdf.js', 'web', 'viewer.html'), 'utf8'));
      const inject =
        '<meta id="pdf-view-config" data-config="' + escapeAttr(JSON.stringify(cfg)) + '">\n' +
        COMMON_HEAD(base) +
        '<link rel="stylesheet" href="' + p + 'web/viewer.css">\n' +
        '<link rel="stylesheet" href="' + base + 'viewer/main.css">\n' +
        '<link rel="stylesheet" href="' + base + 'omni/omniPdfAnnotations.css">\n' +
        '<script src="' + p + 'build/pdf.mjs" type="module"></script>\n' +
        '<script src="' + base + 'omni/omniPdfAnnotations.js"></script>\n' +
        '<script src="' + base + 'viewer/main.mjs" type="module"></script>\n' +
        '<script src="' + base + 'e2e/pdfScenarios.js"></script>\n' +
        '<link rel="resource" type="application/l10n" href="' + p + 'web/locale/locale.json">\n';
      return html.replace('</head>', inject + '</head>');
    }
  }
};

// Stub for the VS Code webview API: records everything OmniComment posts to the extension host.
const STUB_JS = `
window.__omniE2EErrors = [];
window.__omniE2EPosts = [];
window.addEventListener('error', e => window.__omniE2EErrors.push(e.message + ' @' + String(e.filename || '').split('/').pop() + ':' + e.lineno));
window.addEventListener('unhandledrejection', e => window.__omniE2EErrors.push('unhandledrejection: ' + (e.reason && e.reason.message || e.reason)));
(function () {
  let api = null;
  window.acquireVsCodeApi = function () {
    if (!api) api = { postMessage: m => window.__omniE2EPosts.push(JSON.parse(JSON.stringify(m))), setState() {}, getState() { return null; } };
    return api;
  };
})();
`;

// ---------- static server ----------
const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.properties': 'text/plain', '.ftl': 'text/plain' };

function startServer(viewerRoot, profile, pdfBuf) {
  return new Promise(resolve => {
    let base = '';
    const server = http.createServer((req, res) => {
      const url = decodeURIComponent(req.url.split('?')[0]);
      const send = (body, type) => {
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        res.end(body);
      };
      if (url === profile.htmlPath) return send(profile.buildHtml(viewerRoot, base), 'text/html');
      if (url === '/e2e/stub.js') return send(STUB_JS, 'text/javascript');
      if (url === '/e2e/pdfScenarios.js') return send(fs.readFileSync(SCENARIOS), 'text/javascript');
      if (url === '/doc/test.pdf') return send(pdfBuf, 'application/pdf');
      const map = [['/omni/', OMNI_DIR], ['/viewer/', viewerRoot]];
      for (const [prefix, dir] of map) {
        if (!url.startsWith(prefix)) continue;
        const file = path.join(dir, url.slice(prefix.length));
        if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) break;
        return send(fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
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
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-e2e-chrome-'));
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
  const wanted = (process.env.OMNI_PDF_VIEWERS || Object.keys(PROFILES).join(',')).split(',').map(s => s.trim());
  const pdfBuf = buildTestPdf();
  let ran = 0;
  let failed = 0;
  for (const key of wanted) {
    const profile = PROFILES[key];
    if (!profile) continue;
    const viewerRoot = profile.locate();
    if (!viewerRoot) {
      console.log('\n[' + key + '] SKIP: viewer extension not installed');
      continue;
    }
    ran++;
    console.log('\n[' + key + '] ' + profile.label + '\n  viewer: ' + viewerRoot);
    const { server, base } = await startServer(viewerRoot, profile, pdfBuf);
    const { err, stdout } = await runChrome(chrome, base + profile.htmlPath.slice(1));
    server.close();
    const report = parseReport(stdout);
    if (!report) {
      failed++;
      console.log('  FAIL: no report produced' + (err ? ' (' + err.message + ')' : ''));
      continue;
    }
    for (const r of report.results) {
      if (!r.ok) failed++;
      console.log('  ' + (r.ok ? 'PASS' : 'FAIL') + '  ' + r.name + (r.ok ? '' : '\n        -> ' + r.error));
    }
    const ownErrors = report.errors.filter(e => /omniPdfAnnotations|pdfScenarios/.test(e));
    if (ownErrors.length) {
      failed++;
      console.log('  FAIL  uncaught OmniComment errors:\n        ' + ownErrors.join('\n        '));
    }
  }
  if (!ran) {
    console.log((STRICT ? 'FAIL' : 'SKIP') + ': no supported PDF viewer extension installed (tomoki1207.pdf / mathematic.vscode-pdf).');
    process.exit(STRICT ? 1 : 0);
  }
  console.log('\n' + (failed ? failed + ' failure(s)' : 'All PDF E2E scenarios passed') + '.');
  process.exit(failed ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
