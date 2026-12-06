/*
 * OmniComment for PDF viewers (cweijan.vscode-office, mathematic.vscode-pdf, & tomoki1207.pdf).
 *
 * Injected into the pdf.js viewer HTML by the OmniComment extension. Adds:
 *   - text-selection comments (floating "💬 Comment" chip) and rectangular region comments
 *     ("▭ Region" toggle in the margin header, or Alt+drag on a page)
 *   - highlights drawn in page-relative percentages, so they survive zoom/rotation re-renders
 *   - a Google-Docs-style comment margin on the right with threads, replies (incl. replying to a
 *     specific message), resolve/reopen, delete, collapse
 *
 * Storage: comments live in the OmniComment extension's database. Protocol (vscodeEvent or postMessage):
 *   webview -> host : 'omniCommand' ['omnicomment.pdfHello', { webviewId, uri }]
 *                     'omniCommand' ['omnicomment.pdfSaveComments', { uri, comments }]
 *   host -> webview : 'omniSetComments' { webviewId?, uri, comments, author }
 */
(function () {
  'use strict';
  if (window.__omniPdfLoaded) return;
  window.__omniPdfLoaded = true;
  // Share a single acquireVsCodeApi() instance with pdf.js (mathematic.vscode-pdf calls it in viewer.mjs).
  let vscodeApi = null;
  if (!window.vscodeEvent && typeof window.acquireVsCodeApi === 'function') {
    const rawAcquire = window.acquireVsCodeApi.bind(window);
    window.acquireVsCodeApi = function () {
      if (!vscodeApi) vscodeApi = rawAcquire();
      return vscodeApi;
    };
  }
  // Ensure requestAnimationFrame is never starved when the webview is in a background or headless window
  // (pdf.js 5+/6+ awaits window.requestAnimationFrame before setting the initial view and rendering pages).
  const nativeRAF = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : null;
  const nativeCAF = window.cancelAnimationFrame ? window.cancelAnimationFrame.bind(window) : null;
  if (nativeRAF && nativeCAF) {
    const rafTimers = new Map();
    window.requestAnimationFrame = function (cb) {
      let done = false;
      let id = 0;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        rafTimers.delete(id);
        nativeCAF(id);
        cb(performance.now());
      }, 200);
      id = nativeRAF(ts => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        rafTimers.delete(id);
        cb(ts);
      });
      rafTimers.set(id, timer);
      return id;
    };
    window.cancelAnimationFrame = function (id) {
      const timer = rafTimers.get(id);
      if (timer !== undefined) {
        clearTimeout(timer);
        rafTimers.delete(id);
      }
      return nativeCAF(id);
    };
  }
  // The script is injected in <head>; build the UI once <body> exists.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }

  function start() {

  const PANEL_WIDTH = 300;
  const CARD_GAP = 8;
  const webviewId = 'pdf-' + Math.random().toString(36).slice(2) + Date.now().toString(36);

  let documentUri = '';
  let author = 'user';
  let comments = [];
  let focusedId = null;
  let draft = null; // { page, kind, rects, text, draftText?, hidden? }
  let regionMode = false;
  let replyState = null; // { commentId, targetId, draftText? }
  let editState = null; // { commentId, replyId (null = root comment), draftText }
  let hoveredId = null; // comment whose card or highlight is under the pointer (Docs-style hover link)
  let showResolved = (() => {
    try {
      return localStorage.getItem('omnicomment.pdf.showResolved') !== '0';
    } catch {
      return true;
    }
  })();
  let voiceEnabled = (() => {
    try {
      return localStorage.getItem('omnicomment.pdf.voiceEnabled') !== '0';
    } catch {
      return true;
    }
  })();
  const PDF_UI_STYLES = [
    'default',
    'google-docs',
    'notion',
    'github',
    'sticky-note',
    'glass',
    'minimal',
    'bordered',
    'high-contrast'
  ];
  let uiStyle = (() => {
    try {
      const saved = localStorage.getItem('omnicomment.pdf.uiStyle');
      return PDF_UI_STYLES.includes(saved) ? saved : 'default';
    } catch {
      return 'default';
    }
  })();
  let hostConnected = false;
  const collapsed = new Set();
  let customStyle = {};
  let widthMode = (() => {
    try {
      const saved = localStorage.getItem('omnicomment.pdf.widthMode');
      return ['compact', 'standard', 'wide'].includes(saved) ? saved : 'standard';
    } catch {
      return 'standard';
    }
  })();
  let fontSize = (() => {
    try {
      const saved = Number(localStorage.getItem('omnicomment.pdf.fontSize'));
      return saved >= 10 && saved <= 18 ? saved : 12;
    } catch {
      return 12;
    }
  })();
  let showAvatars = (() => {
    try {
      return localStorage.getItem('omnicomment.pdf.showAvatars') !== '0';
    } catch {
      return true;
    }
  })();
  let configOpen = false;
  let kindFilter = 'all'; // 'all' | 'comment' | 'highlight' | 'note' | 'bookmark' | 'ink'
  const PDF_PLACEMENTS = ['margin-right', 'margin-left', 'floating', 'sidebar'];
  let placement = (() => {
    try {
      const saved = localStorage.getItem('omnicomment.pdf.placement');
      return PDF_PLACEMENTS.includes(saved) ? saved : 'margin-right';
    } catch {
      return 'margin-right';
    }
  })();
  let penMode = false;
  const draftReplies = new Map(); // commentId -> { text, targetId }
  const cardHeights = new Map();

  // ---------- helpers ----------
  function generateId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'c-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  const PDF_LATEX_SYMS = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', theta: 'θ',
    lambda: 'λ', mu: 'μ', pi: 'π', sigma: 'σ', phi: 'φ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω',
    sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇', infty: '∞',
    pm: '±', times: '×', div: '÷', cdot: '·', leq: '≤', le: '≤', geq: '≥', ge: '≥',
    neq: '≠', ne: '≠', approx: '≈', equiv: '≡', to: '→', rightarrow: '→',
    forall: '∀', exists: '∃', in: '∈', subset: '⊂', cup: '∪', cap: '∩', cdots: '⋯', ldots: '…'
  };
  function readPdfLatexArg(src, pos) {
    let p = pos;
    while (p < src.length && /\s/.test(src[p])) p++;
    if (p >= src.length) return { content: '', nextPos: p };
    if (src[p] === '{') {
      let depth = 0;
      for (let i = p; i < src.length; i++) {
        if (src[i] === '\\') { i++; continue; }
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) return { content: src.slice(p + 1, i), nextPos: i + 1 };
      }
    }
    if (src[p] === '\\') {
      const m = src.slice(p).match(/^\\[a-zA-Z]+/);
      if (m) return { content: m[0], nextPos: p + m[0].length };
    }
    return { content: src[p], nextPos: p + 1 };
  }
  function renderPdfLatexTokens(tex) {
    let out = '', i = 0;
    while (i < tex.length) {
      const ch = tex[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '^' || ch === '_') {
        const tag = ch === '^' ? 'sup' : 'sub';
        const arg = readPdfLatexArg(tex, i + 1);
        out += '<' + tag + ' class="omni-math-' + tag + '">' + renderPdfLatexTokens(arg.content) + '</' + tag + '>';
        i = arg.nextPos;
        continue;
      }
      if (ch === '{') {
        const g = readPdfLatexArg(tex, i);
        out += renderPdfLatexTokens(g.content);
        i = g.nextPos;
        continue;
      }
      if (ch === '\\') {
        const m = tex.slice(i).match(/^\\([a-zA-Z]+)/);
        if (m) {
          const cmd = m[1];
          let next = i + m[0].length;
          if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
            const num = readPdfLatexArg(tex, next);
            const den = readPdfLatexArg(tex, num.nextPos);
            out += '<span class="omni-math-frac"><span class="omni-math-frac__num">' + renderPdfLatexTokens(num.content) + '</span><span class="omni-math-frac__den">' + renderPdfLatexTokens(den.content) + '</span></span>';
            i = den.nextPos;
            continue;
          }
          if (cmd === 'sqrt') {
            const body = readPdfLatexArg(tex, next);
            out += '<span class="omni-math-sqrt"><span class="omni-math-sqrt__rad">√</span><span class="omni-math-sqrt__body">' + renderPdfLatexTokens(body.content) + '</span></span>';
            i = body.nextPos;
            continue;
          }
          if (PDF_LATEX_SYMS[cmd]) { out += PDF_LATEX_SYMS[cmd]; i = next; continue; }
          out += '<span class="omni-math-fn">' + escapeHtml(cmd) + '</span>';
          i = next;
          continue;
        }
        out += escapeHtml(tex[i + 1] || '');
        i += 2;
        continue;
      }
      if (/[a-zA-Z]/.test(ch)) out += '<var class="omni-math-var">' + ch + '</var>';
      else if (/[+\-=<>*/]/.test(ch)) out += '<span class="omni-math-bin">' + escapeHtml(ch === '-' ? '−' : ch) + '</span>';
      else out += escapeHtml(ch);
      i++;
    }
    return out;
  }
  function renderText(s) {
    const codeSpans = [];
    const mathSpans = [];
    let raw = String(s || '');
    raw = raw.replace(/`([^`]+)`/g, (_m, c) => {
      const idx = codeSpans.length;
      codeSpans.push('<code>' + escapeHtml(c) + '</code>');
      return '%%PDFCODE_' + idx + '%%';
    });
    raw = raw.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex) => {
      const idx = mathSpans.length;
      mathSpans.push('<div class="omni-math-block" data-latex="' + escapeHtml(tex.trim()) + '">' + renderPdfLatexTokens(tex.trim()) + '</div>');
      return '%%PDFMATH_' + idx + '%%';
    });
    raw = raw.replace(/(^|[^\\$])\$(?!\s)([^\n$]*?\S)\$(?!\d)/g, (m, prefix, tex) => {
      if (/^\d+(?:[.,]\d+)?$/.test(tex.trim())) return m;
      const idx = mathSpans.length;
      mathSpans.push('<span class="omni-math-inline" data-latex="' + escapeHtml(tex.trim()) + '">' + renderPdfLatexTokens(tex.trim()) + '</span>');
      return prefix + '%%PDFMATH_' + idx + '%%';
    });
    let html = escapeHtml(raw);
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
    html = html.replace(/\n/g, '<br>');
    html = html.replace(/%%PDFCODE_(\d+)%%/g, (_m, i) => codeSpans[Number(i)] || '');
    html = html.replace(/%%PDFMATH_(\d+)%%/g, (_m, i) => mathSpans[Number(i)] || '');
    return html;
  }
  function renderPdfVoiceHtml(voice) {
    if (!voiceEnabled) return '';
    if (!voice || typeof voice !== 'object' || typeof voice.audioUrl !== 'string') return '';
    const url = voice.audioUrl.trim();
    const safe =
      /^data:audio\/[a-zA-Z0-9.+-]+(?:;[a-zA-Z0-9=._+-]+)*;base64,/i.test(url) ||
      /^https:\/\//i.test(url) ||
      /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\//i.test(url) ||
      /^(?:\.?\/|assets\/)/.test(url);
    if (!safe) return '';
    const sec = Math.max(0, Math.round(Number(voice.durationSec) || 0));
    const dur = Math.floor(sec / 60) + ':' + (sec % 60 < 10 ? '0' : '') + (sec % 60);
    return (
      '<div class="omni-pdf-voice-card">' +
      '<span class="omni-pdf-voice-dur">🎙 ' + dur + '</span>' +
      '<audio controls preload="metadata" class="omni-pdf-voice-player" src="' + escapeHtml(url) + '"></audio>' +
      (voice.transcript ? '<div class="omni-pdf-voice-tr">' + escapeHtml(voice.transcript) + '</div>' : '') +
      '</div>'
    );
  }

  function snippet(s, max) {
    const flat = String(s || '').replace(/\s+/g, ' ').trim();
    const limit = max || 60;
    return flat.length > limit ? flat.slice(0, limit - 1) + '…' : flat;
  }
  function formatTime(iso) {
    try {
      return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }
  function initial(name) {
    return (String(name || '?').trim()[0] || '?').toUpperCase();
  }
  function send(command, payload) {
    if (window.vscodeEvent) {
      window.vscodeEvent.emit('omniCommand', [command, payload]);
      return;
    }
    const api = vscodeApi || (typeof window.acquireVsCodeApi === 'function' ? window.acquireVsCodeApi() : null);
    if (api) api.postMessage({ type: 'omniCommand', content: [command, payload] });
  }
  function findThreadItem(comment, id) {
    if (!comment || !id) return null;
    if (id === comment.id) return { id: comment.id, author: comment.author, content: comment.content };
    const r = (comment.replies || []).find(x => x.id === id);
    return r ? { id: r.id, author: r.author, content: r.content } : null;
  }

  // ---------- DOM anchors ----------
  function viewerContainer() {
    return document.getElementById('viewerContainer');
  }
  function pageEl(pageNumber) {
    return document.querySelector('#viewer .page[data-page-number="' + pageNumber + '"]');
  }
  function pageOfNode(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    return el ? el.closest('#viewer .page[data-page-number]') : null;
  }

  // Invariant: Every rendered page carries one overlay for highlights and region drawing.
  // Why: pdf.js rebuilds canvas/text layers on zoom; percentages inside the page div keep
  //      highlights aligned without recomputing anything.
  function ensureOverlay(page) {
    let overlay = page.querySelector(':scope > .omni-pdf-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'omni-pdf-overlay';
      page.appendChild(overlay);
    }
    overlay.classList.toggle('is-region-mode', regionMode);
    overlay.classList.toggle('is-pen-mode', penMode);
    return overlay;
  }

  // ---------- highlights ----------
  function withL10nPaused(fn) {
    const l10n = (window.PDFViewerApplication && window.PDFViewerApplication.l10n) || document.l10n;
    if (l10n && typeof l10n.pause === 'function') l10n.pause();
    try {
      return fn();
    } finally {
      if (l10n && typeof l10n.resume === 'function') l10n.resume();
    }
  }

  function renderHighlights() {
    withL10nPaused(() => {
      document.querySelectorAll('#viewer .page[data-page-number]').forEach(page => {
        const overlay = ensureOverlay(page);
        overlay.querySelectorAll('.omni-pdf-hl, .omni-pdf-ink-svg').forEach(n => n.remove());
        const pageNumber = Number(page.getAttribute('data-page-number'));
        const items = comments.filter(c => !c.resolved && c.anchor && c.anchor.pdf && c.anchor.pdf.page === pageNumber);
        if (draft && draft.page === pageNumber) items.push({ id: '__draft', anchor: { pdf: draft } });
        for (const c of items) {
          if (c.anchor.pdf.strokes && c.anchor.pdf.strokes.length) {
            const inkSvg = document.createElementNS(svgNS, 'svg');
            inkSvg.setAttribute('class', 'omni-pdf-ink-svg');
            inkSvg.setAttribute('viewBox', '0 0 1000 1000');
            inkSvg.setAttribute('preserveAspectRatio', 'none');
            inkSvg.dataset.commentId = c.id;
            for (const s of c.anchor.pdf.strokes) {
              const pts = s.points || [];
              if (!pts.length) continue;
              let d = 'M ' + (pts[0].x * 1000).toFixed(1) + ' ' + (pts[0].y * 1000).toFixed(1);
              for (let i = 1; i < pts.length; i++) {
                d += ' L ' + (pts[i].x * 1000).toFixed(1) + ' ' + (pts[i].y * 1000).toFixed(1);
              }
              const path = document.createElementNS(svgNS, 'path');
              path.setAttribute('class', 'omni-pdf-ink-path' + (c.id === focusedId ? ' is-focused' : ''));
              path.setAttribute('d', d);
              path.setAttribute('stroke', s.color || '#ef4444');
              path.setAttribute('stroke-width', String((s.width || 2.5) * 1.5));
              inkSvg.appendChild(path);
            }
            overlay.appendChild(inkSvg);
            continue;
          }
          for (const r of c.anchor.pdf.rects || []) {
            const hl = document.createElement('div');
            hl.className =
              'omni-pdf-hl' +
              (c.anchor.pdf.kind === 'region' ? ' is-region' : '') +
              (c.id === focusedId ? ' is-focused' : '') +
              (c.id === hoveredId && c.id !== focusedId ? ' is-hovered' : '') +
              (c.id === '__draft' ? ' is-draft' : '');
            hl.dataset.commentId = c.id;
            hl.dataset.hlColor = c.highlightColor || 'yellow';
            hl.style.left = r.x * 100 + '%';
            hl.style.top = r.y * 100 + '%';
            hl.style.width = r.w * 100 + '%';
            hl.style.height = r.h * 100 + '%';
            overlay.appendChild(hl);
          }
        }
      });
    });
  }

  // Document-space y (relative to #viewerContainer scroll content) of a comment's first rect, or null if its page isn't laid out.
  function docTopInViewer(pdfAnchor) {
    const vc = viewerContainer();
    const page = pageEl(pdfAnchor.page);
    if (!vc || !page || !pdfAnchor.rects || !pdfAnchor.rects.length) return null;
    const pr = page.getBoundingClientRect();
    const vcr = vc.getBoundingClientRect();
    if (pr.height === 0) return null;
    const minY = Math.min(...pdfAnchor.rects.map(r => r.y));
    const pageDocTop = pr.top - vcr.top + vc.scrollTop;
    return Math.max(4, pageDocTop + minY * pr.height);
  }

  // ---------- selection -> rects ----------
  function selectionToAnchor() {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (!text) return null;
    const range = sel.getRangeAt(0);
    const page = pageOfNode(range.startContainer);
    if (!page || !page.querySelector('.textLayer')?.contains(range.startContainer)) return null;
    const pr = page.getBoundingClientRect();
    const rects = Array.from(range.getClientRects())
      .filter(r => r.width > 1 && r.height > 1)
      .filter(r => r.bottom > pr.top && r.top < pr.bottom)
      .map(r => ({
        x: (r.left - pr.left) / pr.width,
        y: (r.top - pr.top) / pr.height,
        w: r.width / pr.width,
        h: r.height / pr.height
      }));
    if (!rects.length) return null;
    return { page: Number(page.getAttribute('data-page-number')), kind: 'text', rects: mergeRects(rects), text };
  }

  // Merge rects on the same visual line so a selection renders as one band per line.
  function mergeRects(rects) {
    const sorted = rects.slice().sort((a, b) => a.y - b.y || a.x - b.x);
    const out = [];
    for (const r of sorted) {
      const last = out[out.length - 1];
      if (last && Math.abs(last.y - r.y) < r.h * 0.5 && r.x <= last.x + last.w + 0.01) {
        const right = Math.max(last.x + last.w, r.x + r.w);
        last.y = Math.min(last.y, r.y);
        last.h = Math.max(last.h, r.h);
        last.w = right - last.x;
      } else {
        out.push({ ...r });
      }
    }
    return out;
  }

  // ---------- selection chip bar (Comment, 1-click Highlight colors, Margin Note, Bookmark) ----------
  const chipBar = document.createElement('div');
  chipBar.className = 'omni-pdf-chip-bar';
  chipBar.hidden = true;

  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'omni-pdf-chip';
  chip.textContent = '💬 Comment';
  chip.addEventListener('mousedown', e => {
    e.preventDefault();
    e.stopPropagation();
    const anchor = selectionToAnchor();
    chipBar.hidden = true;
    if (anchor) startDraft(anchor, 'comment');
  });
  chipBar.appendChild(chip);

  for (const color of ['yellow', 'green', 'blue', 'pink']) {
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'omni-pdf-chip-swatch is-' + color;
    sw.title = '1-click ' + color + ' highlight';
    sw.setAttribute('data-action', 'quick-highlight');
    sw.setAttribute('data-color', color);
    sw.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
      const anchor = selectionToAnchor();
      chipBar.hidden = true;
      if (anchor) createInstantAnnotation(anchor, 'highlight', color, '');
    });
    chipBar.appendChild(sw);
  }

  const noteBtn = document.createElement('button');
  noteBtn.type = 'button';
  noteBtn.className = 'omni-pdf-chip-action';
  noteBtn.textContent = '📝 Note';
  noteBtn.title = 'Add margin note';
  noteBtn.addEventListener('mousedown', e => {
    e.preventDefault();
    e.stopPropagation();
    const anchor = selectionToAnchor();
    chipBar.hidden = true;
    if (anchor) startDraft(anchor, 'note');
  });
  chipBar.appendChild(noteBtn);

  const markBtn = document.createElement('button');
  markBtn.type = 'button';
  markBtn.className = 'omni-pdf-chip-action';
  markBtn.textContent = '🔖 Mark';
  markBtn.title = '1-click bookmark';
  markBtn.addEventListener('mousedown', e => {
    e.preventDefault();
    e.stopPropagation();
    const anchor = selectionToAnchor();
    chipBar.hidden = true;
    if (anchor) createInstantAnnotation(anchor, 'bookmark', 'purple', '');
  });
  chipBar.appendChild(markBtn);

  document.body.appendChild(chipBar);

  function updateChip() {
    const anchor = regionMode ? null : selectionToAnchor();
    if (!anchor) {
      chipBar.hidden = true;
      return;
    }
    const sel = document.getSelection();
    const rects = Array.from(sel.getRangeAt(0).getClientRects()).filter(r => r.width > 1);
    const last = rects[rects.length - 1];
    if (!last) {
      chipBar.hidden = true;
      return;
    }
    chipBar.hidden = false;
    chipBar.style.top = Math.max(4, last.top - 36) + 'px';
    chipBar.style.left = Math.min(window.innerWidth - PANEL_WIDTH - 240, Math.max(4, last.right - 40)) + 'px';
  }
  let chipTimer = null;
  document.addEventListener('selectionchange', () => {
    clearTimeout(chipTimer);
    chipTimer = setTimeout(updateChip, 60);
  });

  // ---------- stylus / pen ink drawing (pointerType === 'pen' or Pen toggle) ----------
  let inkDrawing = null; // { page, pr, overlay, svg, path, points, pointerId, captureEl }
  function isStylusPointer(e) {
    if (e.pointerType === 'pen') return true;
    if (e.pointerType === 'touch') {
      return (
        (typeof e.tiltX === 'number' && e.tiltX !== 0) ||
        (typeof e.tiltY === 'number' && e.tiltY !== 0) ||
        (typeof e.twist === 'number' && e.twist !== 0)
      );
    }
    return false;
  }
  document.addEventListener(
    'pointerdown',
    e => {
      const targetEl = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement;
      if (!targetEl || targetEl.closest('#omni-pdf-panel') || targetEl.closest('.omni-pdf-chip-bar')) return;
      const isStylus = isStylusPointer(e);
      if (!isStylus && !penMode) return;
      if (!isStylus && e.button !== 0) return;
      const page = targetEl.closest('#viewer .page[data-page-number]');
      if (!page) return;
      e.preventDefault();
      e.stopPropagation();
      document.body.classList.add('omni-pen-drawing');
      const overlay = ensureOverlay(page);
      try {
        overlay.setPointerCapture(e.pointerId);
      } catch {}
      const pr = page.getBoundingClientRect();
      const clamp01 = v => Math.max(0, Math.min(1, v));
      const pt = {
        x: Number(clamp01((e.clientX - pr.left) / pr.width).toFixed(5)),
        y: Number(clamp01((e.clientY - pr.top) / pr.height).toFixed(5))
      };
      if (typeof e.pressure === 'number' && e.pressure > 0) pt.pressure = Number(clamp01(e.pressure).toFixed(3));
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('class', 'omni-pdf-ink-svg is-draft');
      svg.setAttribute('viewBox', '0 0 1000 1000');
      svg.setAttribute('preserveAspectRatio', 'none');
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('class', 'omni-pdf-ink-path');
      path.setAttribute('stroke', '#ef4444');
      path.setAttribute('stroke-width', '3.5');
      path.setAttribute('d', 'M ' + (pt.x * 1000).toFixed(1) + ' ' + (pt.y * 1000).toFixed(1));
      svg.appendChild(path);
      overlay.appendChild(svg);
      inkDrawing = { page, pr, overlay, svg, path, points: [pt], pointerId: e.pointerId };
    },
    true
  );
  document.addEventListener(
    'pointermove',
    e => {
      if (!inkDrawing) return;
      if (e.cancelable) e.preventDefault();
      const { pr, path, points } = inkDrawing;
      const clamp01 = v => Math.max(0, Math.min(1, v));
      const pt = {
        x: Number(clamp01((e.clientX - pr.left) / pr.width).toFixed(5)),
        y: Number(clamp01((e.clientY - pr.top) / pr.height).toFixed(5))
      };
      if (typeof e.pressure === 'number' && e.pressure > 0) pt.pressure = Number(clamp01(e.pressure).toFixed(3));
      points.push(pt);
      const d = points
        .map((p, idx) => (idx === 0 ? 'M ' : 'L ') + (p.x * 1000).toFixed(1) + ' ' + (p.y * 1000).toFixed(1))
        .join(' ');
      path.setAttribute('d', d);
    },
    { capture: true, passive: false }
  );
  const finishInkDrawing = () => {
    if (!inkDrawing) return;
    document.body.classList.remove('omni-pen-drawing');
    const { page, overlay, svg, points, pointerId } = inkDrawing;
    inkDrawing = null;
    try {
      overlay.releasePointerCapture(pointerId);
    } catch {}
    svg.remove();
    if (!points.length) return;
    const pageNumber = Number(page.getAttribute('data-page-number'));
    const xs = points.map(p => p.x);
    const ys = points.map(p => p.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const bbox = {
      x: minX,
      y: minY,
      w: Math.max(0.01, Math.max(...xs) - minX),
      h: Math.max(0.01, Math.max(...ys) - minY)
    };
    const stroke = { color: '#ef4444', width: 2.5, tool: 'pen', points };
    const c = {
      id: generateId(),
      kind: 'ink',
      highlightColor: 'pink',
      anchor: {
        text: '[Ink annotation on page ' + pageNumber + ']',
        startLine: pageNumber - 1,
        startChar: 0,
        endLine: pageNumber - 1,
        endChar: 0,
        pdf: { page: pageNumber, kind: 'ink', rects: [bbox], strokes: [stroke] }
      },
      content: '',
      author,
      createdAt: new Date().toISOString()
    };
    comments.push(c);
    focusedId = c.id;
    render();
    ensureCardVisibleInPanel(c.id);
    save();
  };
  document.addEventListener('pointerup', finishInkDrawing);
  document.addEventListener('pointercancel', finishInkDrawing);

  // ---------- region drawing ----------
  let drawing = null; // { page, overlay, startX, startY, box }
  document.addEventListener(
    'mousedown',
    e => {
      if (e.button !== 0) return;
      if (!(regionMode || e.altKey)) return;
      const page = e.target.closest && e.target.closest('#viewer .page[data-page-number]');
      if (!page) return;
      e.preventDefault();
      e.stopPropagation();
      const overlay = ensureOverlay(page);
      const pr = page.getBoundingClientRect();
      const box = document.createElement('div');
      box.className = 'omni-pdf-hl is-region is-draft';
      overlay.appendChild(box);
      drawing = { page, pr, startX: (e.clientX - pr.left) / pr.width, startY: (e.clientY - pr.top) / pr.height, box };
    },
    true
  );
  document.addEventListener('mousemove', e => {
    if (!drawing) return;
    const { pr, startX, startY, box } = drawing;
    const x = Math.min(1, Math.max(0, (e.clientX - pr.left) / pr.width));
    const y = Math.min(1, Math.max(0, (e.clientY - pr.top) / pr.height));
    const r = { x: Math.min(startX, x), y: Math.min(startY, y), w: Math.abs(x - startX), h: Math.abs(y - startY) };
    Object.assign(box.style, { left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' });
    drawing.rect = r;
  });
  document.addEventListener('mouseup', () => {
    if (!drawing) return;
    const { page, rect, box } = drawing;
    drawing = null;
    box.remove();
    if (!rect || rect.w < 0.01 || rect.h < 0.01) return;
    const pageNumber = Number(page.getAttribute('data-page-number'));
    startDraft({ page: pageNumber, kind: 'region', rects: [rect], text: '' });
  });

  // ---------- click on highlighted text focuses its thread ----------
  document.addEventListener('click', e => {
    if (drawing || e.target.closest('#omni-pdf-panel') || e.target === chip) return;
    const page = e.target.closest && e.target.closest('#viewer .page[data-page-number]');
    if (!page) return;
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed) return;
    const pr = page.getBoundingClientRect();
    const px = (e.clientX - pr.left) / pr.width;
    const py = (e.clientY - pr.top) / pr.height;
    const pageNumber = Number(page.getAttribute('data-page-number'));
    if (
      draft &&
      draft.page === pageNumber &&
      (draft.rects || []).some(r => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h)
    ) {
      draft.hidden = !draft.hidden;
      focusedId = draft.hidden ? null : '__draft';
      render();
      if (!draft.hidden) {
        setTimeout(() => panel.querySelector('#omni-pdf-draft-input')?.focus(), 20);
      }
      return;
    }
    const hit = comments.find(
      c =>
        !c.resolved &&
        c.anchor?.pdf?.page === pageNumber &&
        (c.anchor.pdf.rects || []).some(r => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h)
    );
    if (hit) {
      revealComment(hit.id);
      return;
    }
    clearFocusOnBackgroundClick();
  });

  // Invariant: Clicking a highlight always opens (expands + focuses) its comment and scrolls the card into view.
  // Why: Toggling collapse on a second click, and not scrolling the side pane, made the comment box seem to vanish;
  //      Google Docs never hides a comment when you click its text.
  // Example: click highlight of collapsed/off-screen c1 -> collapsed.delete(c1), focusedId = c1, card scrolled into view.
  function revealComment(id) {
    focusedId = id;
    collapsed.delete(id);
    if (draft && !draft.draftText) draft = null;
    render();
    ensureCardVisibleInPanel(id);
    renderConnectors();
  }

  // Invariant: Clicking empty page area deselects the active comment, unless a composer/edit box is open.
  // Why: Matches Google Docs, where clicking away drops the active comment's link and emphasis.
  // Example: focusedId = 'c1', click blank margin -> focusedId = null, connector removed.
  function clearFocusOnBackgroundClick() {
    if (!focusedId || focusedId === '__draft' || replyState || editState) return;
    focusedId = null;
    render();
  }

  // ---------- comment panel ----------
  const svgNS = 'http://www.w3.org/2000/svg';
  const connectorsSvg = document.createElementNS(svgNS, 'svg');
  connectorsSvg.id = 'omni-pdf-connectors';
  connectorsSvg.setAttribute('class', 'omni-pdf-connectors');
  connectorsSvg.setAttribute('aria-hidden', 'true');
  document.body.appendChild(connectorsSvg);

  const panel = document.createElement('div');
  panel.id = 'omni-pdf-panel';
  panel.innerHTML =
    '<div class="omni-pdf-panel__header">' +
    '<span class="omni-pdf-panel__title">💬 Comments <span class="omni-pdf-count"></span></span>' +
    '<button type="button" class="omni-pdf-btn" data-action="cycle-kind-filter" title="Filter by kind (All / Comments / Highlights / Notes / Marks)">All</button>' +
    '<button type="button" class="omni-pdf-btn" data-action="toggle-resolved" title="Show or hide resolved comments">✓</button>' +
    '<button type="button" class="omni-pdf-btn" data-action="cycle-style" title="Cycle comment box UI style preset">◐</button>' +
    '<button type="button" class="omni-pdf-btn" data-action="cycle-placement" title="Cycle comment panel placement (Right / Left / Floating / Sidebar)">◫</button>' +
    '<button type="button" class="omni-pdf-btn" data-action="toggle-config" title="Configure PDF comment box UI">⚙</button>' +
    '<button type="button" class="omni-pdf-btn" data-action="toggle-collapse-all" title="Collapse or expand all comment cards">▾ All</button>' +
    '<button type="button" class="omni-pdf-btn" data-action="toggle-region" title="Comment on a rectangular region (or Alt+drag on a page)">▭ Region</button>' +
    '<button type="button" class="omni-pdf-btn" data-action="toggle-pen" title="Draw with stylus / pen on page">✒ Pen</button>' +
    '<button type="button" class="omni-pdf-btn" data-action="toggle-panel" title="Hide/show the comment margin">⇥</button>' +
    '</div><div id="omni-pdf-config-popover" class="omni-pdf-config-popover" hidden></div><div class="omni-pdf-warning">⚠ OmniComment is not connected yet. Restart VS Code once (fully quit and reopen) so comments on this PDF can be saved.</div>' +
    '<div class="omni-pdf-panel__cards"></div>';
  document.body.appendChild(panel);
  if (!document.getElementById('omni-icon-hint')) {
    const tip = document.createElement('div');
    tip.id = 'omni-icon-hint';
    tip.className = 'omni-icon-hint';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    let activeTarget = null;
    const showHint = el => {
      const text = el.getAttribute('title') || el.getAttribute('data-omni-hint');
      if (!text) return;
      if (el.hasAttribute('title')) {
        el.setAttribute('data-omni-hint', text);
        el.removeAttribute('title');
      }
      activeTarget = el;
      tip.textContent = text;
      tip.classList.add('is-visible');
      const rect = el.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();
      const left = Math.max(6, Math.min(window.innerWidth - tipRect.width - 6, rect.left + (rect.width - tipRect.width) / 2));
      let top = rect.top - tipRect.height - 6;
      if (top < 6) top = rect.bottom + 6;
      tip.style.left = Math.round(left) + 'px';
      tip.style.top = Math.round(top) + 'px';
    };
    const hideHint = () => {
      if (activeTarget && activeTarget.hasAttribute('data-omni-hint')) {
        activeTarget.setAttribute('title', activeTarget.getAttribute('data-omni-hint'));
      }
      activeTarget = null;
      tip.classList.remove('is-visible');
    };
    document.addEventListener('mouseover', e => {
      const btn = e.target?.closest?.('#omni-pdf-panel button[title], #omni-pdf-panel button[data-omni-hint], .omni-pdf-chip[title], .omni-pdf-chip[data-omni-hint]');
      if (btn) showHint(btn);
      else hideHint();
    });
    document.addEventListener('mouseout', e => {
      if (activeTarget && (!e.relatedTarget || !activeTarget.contains(e.relatedTarget))) hideHint();
    });
    document.addEventListener('mousedown', hideHint, true);
    window.addEventListener('scroll', hideHint, true);
  }
  try {
    if (localStorage.getItem('omnicomment.pdf.panelHidden') === '1') {
      panel.classList.add('is-hidden');
    }
  } catch {}
  const cardsEl = panel.querySelector('.omni-pdf-panel__cards');

  // Invariant: Hovering a comment card (or its highlight on the page) links and emphasizes that pair without re-rendering cards.
  // Why: Google Docs previews the text<->comment link on hover; a full render() would reset textareas mid-typing.
  // Example: pointer enters card c2 -> hoveredId = 'c2' -> its highlights get .is-hovered and an elbow connector is drawn.
  function setHoveredId(nextId) {
    if (hoveredId === nextId) return;
    hoveredId = nextId;
    document.querySelectorAll('.omni-pdf-hl').forEach(hl => {
      const id = hl.dataset.commentId;
      hl.classList.toggle('is-hovered', Boolean(nextId) && id === nextId && id !== focusedId);
    });
    cardsEl.querySelectorAll('.omni-pdf-card').forEach(card => {
      card.classList.toggle('is-hovered', card.getAttribute('data-comment-id') === nextId);
    });
    renderConnectors();
  }
  cardsEl.addEventListener('mouseover', e => {
    const card = e.target.closest && e.target.closest('.omni-pdf-card');
    setHoveredId(card ? card.getAttribute('data-comment-id') : null);
  });
  cardsEl.addEventListener('mouseleave', () => setHoveredId(null));
  document.addEventListener('mousemove', e => {
    if (e.target.closest && e.target.closest('#omni-pdf-panel')) return;
    const page = e.target.closest && e.target.closest('#viewer .page[data-page-number]');
    if (!page) {
      if (hoveredId) setHoveredId(null);
      return;
    }
    const pr = page.getBoundingClientRect();
    const px = (e.clientX - pr.left) / pr.width;
    const py = (e.clientY - pr.top) / pr.height;
    const pageNumber = Number(page.getAttribute('data-page-number'));
    const hit = comments.find(
      c =>
        !c.resolved &&
        c.anchor?.pdf?.page === pageNumber &&
        (c.anchor.pdf.rects || []).some(r => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h)
    );
    setHoveredId(hit ? hit.id : null);
  });

  function layoutViewer() {
    const vc = viewerContainer();
    if (!vc) return;
    const hidden = panel.classList.contains('is-hidden');
    document.body.classList.toggle('omni-pdf-panel-hidden', hidden);
    const offset = hidden ? '34px' : PANEL_WIDTH + 'px';
    if (placement === 'floating') {
      vc.style.left = '0px';
      vc.style.right = '0px';
      vc.style.insetInlineEnd = '0px';
    } else if (placement === 'margin-left') {
      vc.style.left = offset;
      vc.style.right = '0px';
      vc.style.insetInlineEnd = '0px';
    } else {
      vc.style.left = '0px';
      vc.style.right = offset;
      vc.style.insetInlineEnd = offset;
    }
    const top = vc.getBoundingClientRect().top;
    panel.style.top = Math.max(0, top) + 'px';
  }

  function createInstantAnnotation(anchor, annotationKind, highlightColor, content) {
    const pageIndex = anchor.page - 1;
    const c = {
      id: generateId(),
      kind: annotationKind,
      highlightColor: highlightColor || 'yellow',
      anchor: {
        text: anchor.kind === 'region' ? '[Region on page ' + anchor.page + ']' : anchor.text,
        startLine: pageIndex,
        startChar: 0,
        endLine: pageIndex,
        endChar: 0,
        pdf: { page: anchor.page, kind: anchor.kind, rects: anchor.rects }
      },
      content: content || '',
      author,
      createdAt: new Date().toISOString()
    };
    const sel = document.getSelection();
    if (sel) sel.removeAllRanges();
    comments.push(c);
    focusedId = c.id;
    render();
    ensureCardVisibleInPanel(c.id);
    renderConnectors();
    save();
  }

  function startDraft(anchor, annotationKind) {
    const existingText = draft && draft.draftText ? draft.draftText : '';
    draft = { ...anchor, annotationKind: annotationKind || 'comment', draftText: existingText, hidden: false };
    replyState = null;
    focusedId = '__draft';
    const sel = document.getSelection();
    if (sel) sel.removeAllRanges();
    render();
    // pdf.js moves focus to the viewer on mouseup; focus the draft after that gesture ends.
    const focusDraft = () =>
      setTimeout(() => {
        ensureCardVisibleInPanel('__draft');
        panel.querySelector('#omni-pdf-draft-input')?.focus();
      }, 0);
    focusDraft();
    document.addEventListener('mouseup', focusDraft, { once: true, capture: true });
    setTimeout(focusDraft, 150);
  }

  // Invariant: Returns true when editState targets this exact root comment (replyId null) or reply.
  // Why: Only one PDF comment/reply body is swapped for an inline edit box at a time.
  // Example: isEditingItem('c1', null) => true after clicking ✎ on comment c1's header.
  function isEditingItem(commentId, replyId) {
    if (!editState || editState.commentId !== commentId) return false;
    return (editState.replyId || null) === (replyId || null);
  }

  // Invariant: Renders the read-only body of a comment/reply, or its inline edit box when it is being edited.
  // Why: Lets users fix typos in posted PDF comments; previously cards had no edit path at all.
  // Example: bodyOrEditorHtml('c1', null, 'old text') => '<div class="omni-pdf-composer is-edit"><textarea ...>old text</textarea>...'.
  function bodyOrEditorHtml(commentId, replyId, content) {
    if (!isEditingItem(commentId, replyId)) {
      return '<div class="omni-pdf-text">' + renderText(content) + '</div>';
    }
    const replyAttr = replyId ? ' data-reply-id="' + escapeHtml(replyId) + '"' : '';
    return (
      '<div class="omni-pdf-composer is-edit">' +
      '<textarea id="omni-pdf-edit-input" rows="3" placeholder="Edit… (Ctrl+Enter to save, Esc to cancel)">' +
      escapeHtml(editState.draftText ?? content ?? '') +
      '</textarea>' +
      '<div class="omni-pdf-composer__actions"><button class="omni-pdf-btn" data-action="cancel-edit">Cancel</button>' +
      '<button class="omni-pdf-btn is-primary" data-action="save-edit" data-comment-id="' + escapeHtml(commentId) + '"' + replyAttr + '>Save</button></div></div>'
    );
  }

  function editButtonHtml(commentId, replyId) {
    const replyAttr = replyId ? ' data-reply-id="' + escapeHtml(replyId) + '"' : '';
    return '<button class="omni-pdf-icon" data-action="edit" data-comment-id="' + escapeHtml(commentId) + '"' + replyAttr + ' title="Edit">✎</button>';
  }

  function threadHtml(c, initialY) {
    const isCollapsed = collapsed.has(c.id);
    const kind = c.kind || 'comment';
    const hlColor = c.highlightColor || 'yellow';
    const replies = c.replies || [];
    const quote = c.anchor?.pdf?.kind === 'region'
      ? '▭ Region on page ' + c.anchor.pdf.page
      : '“' + escapeHtml(snippet(c.anchor?.text, 80)) + '” · p.' + (c.anchor?.pdf?.page ?? '?');
    const replyingHere = replyState && replyState.commentId === c.id;
    const target = replyingHere ? findThreadItem(c, replyState.targetId) : null;
    const styleAttr = typeof initialY === 'number'
      ? ' style="transform: translateY(' + Math.round(initialY) + 'px);"'
      : '';
    const kindBadge =
      kind === 'highlight'
        ? '<span class="omni-pdf-kind-badge is-highlight">🖍 Highlight</span>'
        : kind === 'note'
          ? '<span class="omni-pdf-kind-badge is-note">📝 Note</span>'
          : kind === 'bookmark'
            ? '<span class="omni-pdf-kind-badge is-bookmark">🔖 Mark</span>'
            : kind === 'ink'
              ? '<span class="omni-pdf-kind-badge is-ink">✒ Ink</span>'
              : '';
    return (
      '<div class="omni-pdf-card' + (c.id === focusedId ? ' is-focused' : '') + (c.resolved ? ' is-resolved' : '') +
      (isCollapsed ? ' is-collapsed' : '') + '" data-kind="' + escapeHtml(kind) + '" data-hl-color="' + escapeHtml(hlColor) + '" data-comment-id="' + escapeHtml(c.id) + '"' + styleAttr + '>' +
      '<div class="omni-pdf-card__head" data-action="focus" data-comment-id="' + escapeHtml(c.id) + '">' +
      '<span class="omni-pdf-avatar">' + escapeHtml(initial(c.author)) + '</span>' +
      '<span class="omni-pdf-author">' + escapeHtml(c.author) + '</span>' +
      '<span class="omni-pdf-time">' + escapeHtml(formatTime(c.createdAt)) + '</span>' +
      kindBadge +
      (c.resolved ? '<span class="omni-pdf-badge">Resolved</span>' : '') +
      '<span class="omni-pdf-actions">' +
      (kind === 'comment' ? '<button class="omni-pdf-icon" data-action="reply" data-comment-id="' + escapeHtml(c.id) + '" title="Reply">↩</button>' : '') +
      editButtonHtml(c.id, null) +
      (kind === 'comment' ? '<button class="omni-pdf-icon" data-action="resolve" data-comment-id="' + escapeHtml(c.id) + '" title="' + (c.resolved ? 'Reopen' : 'Resolve') + '">' + (c.resolved ? '↺' : '✓') + '</button>' : '') +
      '<button class="omni-pdf-icon is-danger" data-action="delete" data-comment-id="' + escapeHtml(c.id) + '" title="Delete">🗑</button>' +
      '<button class="omni-pdf-icon" data-action="collapse" data-comment-id="' + escapeHtml(c.id) + '" title="Collapse">' + (isCollapsed ? '▸' : '▾') + '</button>' +
      '</span></div>' +
      (isCollapsed
        ? ''
        : '<div class="omni-pdf-quote">' + quote + '</div>' +
          (c.content || isEditingItem(c.id, null) ? bodyOrEditorHtml(c.id, null, c.content) : '') +
          renderPdfVoiceHtml(c.voice) +
          (kind === 'highlight' || kind === 'note'
            ? '<div class="omni-pdf-color-row">' +
              ['yellow', 'green', 'blue', 'pink', 'purple']
                .map(col => '<button type="button" class="omni-pdf-color-dot is-' + col + (hlColor === col ? ' is-active' : '') + '" data-action="set-hl-color" data-comment-id="' + escapeHtml(c.id) + '" data-color="' + col + '" title="' + col + '"></button>')
                .join('') +
              '</div>'
            : '') +
          (replies.length
            ? '<div class="omni-pdf-replies-list">' +
              replies
                .map(r => {
                  const t = findThreadItem(c, r.inReplyTo);
                  return (
                    '<div class="omni-pdf-reply" data-reply-id="' + escapeHtml(r.id) + '">' +
                    '<div class="omni-pdf-reply__head"><span class="omni-pdf-avatar is-reply">' + escapeHtml(initial(r.author)) + '</span>' +
                    '<span class="omni-pdf-author">' + escapeHtml(r.author) + '</span>' +
                    '<span class="omni-pdf-time">' + escapeHtml(formatTime(r.createdAt)) + '</span>' +
                    '<span class="omni-pdf-actions">' +
                    '<button class="omni-pdf-icon" data-action="reply" data-comment-id="' + escapeHtml(c.id) + '" data-reply-to="' + escapeHtml(r.id) + '" title="Reply to ' + escapeHtml(r.author) + '">↩</button>' +
                    editButtonHtml(c.id, r.id) +
                    '<button class="omni-pdf-icon is-danger" data-action="delete-reply" data-comment-id="' + escapeHtml(c.id) + '" data-reply-id="' + escapeHtml(r.id) + '" title="Delete reply">🗑</button>' +
                    '</span></div>' +
                    (t ? '<div class="omni-pdf-reply-quote">↪ <b>@' + escapeHtml(t.author) + '</b>: “' + escapeHtml(snippet(t.content)) + '”</div>' : '') +
                    bodyOrEditorHtml(c.id, r.id, r.content) +
                    (r.voice ? renderPdfVoiceHtml(r.voice) : '') + '</div>'
                  );
                })
                .join('') +
              '</div>'
            : '') +
          (kind !== 'comment'
            ? ''
            : replyingHere
            ? '<div class="omni-pdf-composer">' +
              (target
                ? '<div class="omni-pdf-reply-quote">Replying to <b>@' + escapeHtml(target.author) + '</b>: “' + escapeHtml(snippet(target.content, 50)) + '” <button class="omni-pdf-icon" data-action="clear-target" data-comment-id="' + escapeHtml(c.id) + '" title="Reply to the whole thread">✕</button></div>'
                : '') +
              '<textarea id="omni-pdf-reply-input" rows="2" placeholder="Reply… (Ctrl+Enter to send, Esc to cancel)"></textarea>' +
              (replyState && replyState.voice ? renderPdfVoiceHtml(replyState.voice) : '') +
              '<div class="omni-pdf-composer__actions">' +
              (voiceEnabled ? '<button type="button" class="omni-pdf-btn" data-action="pdf-reply-voice-rec" title="Record voice for this reply">' + (pdfMediaRec || pdfHostRecording ? '⏹ Stop' : '🎙') + '</button>' : '') +
              '<button class="omni-pdf-btn" data-action="cancel-reply">Cancel</button>' +
              '<button class="omni-pdf-btn is-primary" data-action="submit-reply" data-comment-id="' + escapeHtml(c.id) + '">Reply</button></div></div>'
            : '<button class="omni-pdf-reply-trigger" data-action="reply" data-comment-id="' + escapeHtml(c.id) + '">↩ Reply…</button>')) +
      '</div>'
    );
  }

  function draftHtml(initialY) {
    const quote = draft.kind === 'region' ? '▭ Region on page ' + draft.page : '“' + escapeHtml(snippet(draft.text, 80)) + '” · p.' + draft.page;
    const styleAttr = typeof initialY === 'number'
      ? ' style="transform: translateY(' + Math.round(initialY) + 'px);"'
      : '';
    return (
      '<div class="omni-pdf-card is-focused is-draft" data-comment-id="__draft"' + styleAttr + '>' +
      '<div class="omni-pdf-quote">' + quote + '</div>' +
      '<textarea id="omni-pdf-draft-input" rows="3" placeholder="Add a comment… (Ctrl+Enter to save, Esc to cancel)"></textarea>' +
      (draft.voice ? renderPdfVoiceHtml(draft.voice) : '') +
      '<div class="omni-pdf-composer__actions">' +
      (voiceEnabled ? '<button type="button" class="omni-pdf-btn" data-action="pdf-voice-rec" title="Record voice for this comment/note">' + (pdfMediaRec || pdfHostRecording ? '⏹ Stop' : '🎙 Record') + '</button>' : '') +
      '<button class="omni-pdf-btn" data-action="cancel-draft">Cancel</button>' +
      '<button class="omni-pdf-btn is-primary" data-action="submit-draft">Comment</button></div></div>'
    );
  }

  // Invariant: Cards sit next to their document-space anchor; overlapping cards stack in page order inside a scrollable container.
  // Why: Prevents earlier pages' comments from piling up at y=0 and allows scrolling through unlimited comments when a page is full.
  // Example: 10 comments on page 1 stack cleanly; cardsEl scrolls independently or syncs with #viewerContainer.
  const cardLastY = new Map();
  const cardDocTop = new Map();
  function positionCards() {
    const cards = Array.from(cardsEl.querySelectorAll('.omni-pdf-card'));
    const entries = cards.map(el => {
      const id = el.getAttribute('data-comment-id');
      const c = id === '__draft' ? { anchor: { pdf: draft } } : comments.find(x => x.id === id);
      const docTop = c && c.anchor && c.anchor.pdf ? docTopInViewer(c.anchor.pdf) : null;
      return { el, id, docTop };
    });
    entries.sort((a, b) => (a.docTop ?? 1e9) - (b.docTop ?? 1e9));
    let cursor = 8;
    for (const e of entries) {
      if (e.docTop === null) {
        e.el.style.display = 'none';
        continue;
      }
      e.el.style.display = '';
      const h = e.el.offsetHeight || cardHeights.get(e.id) || 80;
      cardHeights.set(e.id, h);
      const y = Math.round(Math.max(e.docTop, cursor));
      cardLastY.set(e.id, y);
      cardDocTop.set(e.id, e.docTop);
      e.el.style.transform = 'translateY(' + y + 'px)';
      cursor = y + h + CARD_GAP;
    }
    const vc = viewerContainer();
    const spacer = cardsEl.querySelector('.omni-pdf-panel__spacer');
    if (spacer) {
      spacer.style.height = Math.max(vc ? vc.scrollHeight : 0, cursor + 24) + 'px';
    }
    renderConnectors();
  }

  // Invariant: Returns true when a bounding rect intersects the visible vertical band of a scroll container.
  // Why: Prevents drawing connector lines to off-screen PDF highlights or scrolled-out comment cards.
  // Example: isRectVerticallyVisible(hlRect, vcRect, 2) => true when hlRect is inside #viewerContainer.
  function isRectVerticallyVisible(rect, containerRect, margin) {
    if (!rect || !containerRect || rect.height <= 0) return false;
    return rect.bottom >= containerRect.top + margin && rect.top <= containerRect.bottom - margin;
  }

  // Invariant: Resolves the right-edge anchor point of a comment's highlight plus the right edge of its PDF page.
  // Why: The Google Docs-style elbow runs along the text line out to the page margin, then over to the card.
  // Example: resolveHighlightAnchorPoint('c-1', vcRect) => { x: 642, y: 318, pageRight: 780 }.
  function resolveHighlightAnchorPoint(commentId, vcRect) {
    if (!commentId) return null;
    const hls = Array.from(
      document.querySelectorAll('.omni-pdf-hl[data-comment-id="' + CSS.escape(commentId) + '"]')
    );
    if (hls.length === 0) return null;
    let chosen = null;
    for (const hl of hls) {
      const r = hl.getBoundingClientRect();
      if (!isRectVerticallyVisible(r, vcRect, 0)) continue;
      // Prefer the last visible line of the selection (where Docs attaches its line).
      if (!chosen || r.top > chosen.rect.top + 1 || (Math.abs(r.top - chosen.rect.top) <= 1 && r.right > chosen.rect.right)) {
        chosen = { rect: r, hl };
      }
    }
    if (!chosen) return null;
    const pageEl = chosen.hl.closest('.page');
    const pageRight = pageEl ? pageEl.getBoundingClientRect().right : chosen.rect.right;
    return {
      x: Math.round(chosen.rect.right),
      y: Math.round(chosen.rect.top + chosen.rect.height / 2),
      pageRight: Math.round(Math.min(pageRight, vcRect.right))
    };
  }

  // Invariant: Only the active (focused, hovered, or draft) comment is linked, like Google Docs.
  // Why: Drawing a line for every visible comment produced a tangle of dashed curves across the page.
  // Example: shouldLinkCard('c1') => true when c1 is focused or its card/highlight is hovered.
  function shouldLinkCard(id) {
    return id === '__draft' || id === focusedId || id === hoveredId;
  }

  // Invariant: Builds an orthogonal elbow path with small rounded corners: text -> page margin -> card.
  // Why: Matches Google Docs' thin straight connector instead of a floating Bezier curve.
  // Example: buildElbowPath({x:600,y:300,pageRight:760}, 920, 340) => 'M 600 300 H 772 ... H 920'.
  function buildElbowPath(startPt, endX, endY) {
    const elbowX = Math.min(endX - 6, Math.max(startPt.x + 6, startPt.pageRight + 12));
    const dy = endY - startPt.y;
    if (Math.abs(dy) < 2) {
      return 'M ' + startPt.x + ' ' + startPt.y + ' H ' + endX;
    }
    const radius = Math.min(6, Math.abs(dy) / 2, (endX - elbowX) / 2, (elbowX - startPt.x) / 2);
    const dir = dy > 0 ? 1 : -1;
    return (
      'M ' + startPt.x + ' ' + startPt.y +
      ' H ' + (elbowX - radius) +
      ' Q ' + elbowX + ' ' + startPt.y + ' ' + elbowX + ' ' + (startPt.y + dir * radius) +
      ' V ' + (endY - dir * radius) +
      ' Q ' + elbowX + ' ' + endY + ' ' + (elbowX + radius) + ' ' + endY +
      ' H ' + endX
    );
  }

  // Invariant: Draws one thin elbow connector from the active comment's highlight to its card in the side pane.
  // Why: Gives users a clear Google Docs-like visual link between the selected text/region and its comment.
  // Example: focused highlight at (640, 310) connects to card header at (928, 340) via <path class="omni-pdf-connector-line">.
  function renderConnectors() {
    if (!connectorsSvg) return;
    if (panel.classList.contains('is-hidden')) {
      connectorsSvg.replaceChildren();
      return;
    }
    const vc = viewerContainer();
    if (!vc) {
      connectorsSvg.replaceChildren();
      return;
    }
    const vcRect = vc.getBoundingClientRect();
    const cardsRect = cardsEl.getBoundingClientRect();
    const cards = Array.from(cardsEl.querySelectorAll('.omni-pdf-card'));
    const nodes = [];

    for (const cardEl of cards) {
      if (cardEl.style.display === 'none') continue;
      const id = cardEl.getAttribute('data-comment-id');
      if (!shouldLinkCard(id)) continue;
      const cardRect = cardEl.getBoundingClientRect();
      if (!isRectVerticallyVisible(cardRect, cardsRect, 4)) continue;
      const startPt = resolveHighlightAnchorPoint(id, vcRect);
      if (!startPt) continue;

      const endX = Math.round(cardRect.left);
      const rawEndY = cardRect.top + Math.min(16, cardRect.height / 2);
      const endY = Math.round(Math.min(cardsRect.bottom - 6, Math.max(cardsRect.top + 6, rawEndY)));

      const pathEl = document.createElementNS(svgNS, 'path');
      pathEl.setAttribute('class', 'omni-pdf-connector-line is-focused');
      pathEl.setAttribute('d', buildElbowPath(startPt, endX, endY));
      pathEl.setAttribute('data-comment-id', id);
      nodes.push(pathEl);
    }

    connectorsSvg.replaceChildren(...nodes);
  }

  // Invariant: Synchronizes the comment panel scroll position with #viewerContainer so visible page comments align with their highlights.
  // Why: When earlier pages have many stacked comments (cardY > docTop), offsetting scrollTop keeps the current page's cards aligned.
  // Example: Page 2 comment has docTop=900, cardY=1500; when vc.scrollTop=800 (offset 100), cardsEl.scrollTop becomes 1400.
  function syncPanelScrollToViewer() {
    const vc = viewerContainer();
    if (!vc) return;
    if (cardDocTop.size === 0) {
      cardsEl.scrollTop = vc.scrollTop;
      return;
    }
    const viewTop = vc.scrollTop;
    const viewBottom = viewTop + vc.clientHeight;
    let refId = null;
    if (focusedId && cardDocTop.has(focusedId)) {
      const fTop = cardDocTop.get(focusedId);
      if (fTop >= viewTop - 40 && fTop <= viewBottom) {
        refId = focusedId;
      }
    }
    if (!refId) {
      let bestTop = Infinity;
      for (const [id, dTop] of cardDocTop.entries()) {
        if (dTop >= viewTop - 20 && dTop < bestTop) {
          bestTop = dTop;
          refId = id;
        }
      }
    }
    if (refId && cardLastY.has(refId) && cardDocTop.has(refId)) {
      const cardY = cardLastY.get(refId);
      const dTop = cardDocTop.get(refId);
      const viewportOffset = dTop - viewTop;
      cardsEl.scrollTop = Math.max(0, Math.round(cardY - viewportOffset));
    } else {
      cardsEl.scrollTop = vc.scrollTop;
    }
    renderConnectors();
  }

  function ensureCardVisibleInPanel(id) {
    if (!id || !cardLastY.has(id)) return;
    const cardY = cardLastY.get(id);
    const h = cardHeights.get(id) || 110;
    const panelH = cardsEl.clientHeight || 400;
    const curScroll = cardsEl.scrollTop;
    if (cardY < curScroll + 8) {
      cardsEl.scrollTop = Math.max(0, cardY - 12);
    } else if (cardY + h > curScroll + panelH - 8) {
      cardsEl.scrollTop = Math.max(0, cardY + h - panelH + 16);
    }
  }

  function render() {
    renderHighlights();
    layoutViewer();
    const visible = comments
      .filter(c => (showResolved || !c.resolved) && (kindFilter === 'all' || (c.kind || 'comment') === kindFilter))
      .slice()
      .sort((a, b) => {
        const pa = a.anchor?.pdf, pb = b.anchor?.pdf;
        return (pa?.page || 0) - (pb?.page || 0) || (pa?.rects?.[0]?.y || 0) - (pb?.rects?.[0]?.y || 0);
      });
    const draftInput = panel.querySelector('#omni-pdf-draft-input');
    const replyInput = panel.querySelector('#omni-pdf-reply-input');
    const editInput = panel.querySelector('#omni-pdf-edit-input');
    if (editInput && editState) {
      editState.draftText = editInput.value;
    }
    const editHadFocus = Boolean(editInput && document.activeElement === editInput);
    if (draftInput && draft) {
      draft.draftText = draftInput.value;
    }
    if (replyInput && replyState) {
      replyState.draftText = replyInput.value;
      draftReplies.set(replyState.commentId, {
        text: replyInput.value,
        targetId: replyState.targetId
      });
    }
    const keepDraft = draft && draft.draftText ? draft.draftText : '';
    const keepReply =
      replyState
        ? (replyState.draftText ?? draftReplies.get(replyState.commentId)?.text ?? '')
        : '';
    const initialCardY = (id, pdfAnchor) => {
      if (cardLastY.has(id)) return cardLastY.get(id);
      if (pdfAnchor) {
        const t = docTopInViewer(pdfAnchor);
        if (typeof t === 'number') return Math.round(Math.max(0, t));
      }
      return undefined;
    };
    cardsEl.innerHTML =
      '<div class="omni-pdf-panel__spacer"></div>' +
      visible.map(c => threadHtml(c, initialCardY(c.id, c.anchor?.pdf))).join('') +
      (draft && !draft.hidden ? draftHtml(initialCardY('__draft', draft)) : '');
    if (keepDraft && panel.querySelector('#omni-pdf-draft-input')) panel.querySelector('#omni-pdf-draft-input').value = keepDraft;
    if (keepReply && panel.querySelector('#omni-pdf-reply-input')) panel.querySelector('#omni-pdf-reply-input').value = keepReply;
    if (editHadFocus) panel.querySelector('#omni-pdf-edit-input')?.focus({ preventScroll: true });
    const unresolvedCount = comments.filter(c => !c.resolved).length;
    panel.querySelector('.omni-pdf-count').textContent = '(' + unresolvedCount + ')';
    panel.querySelector('[data-action="toggle-region"]').classList.toggle('is-active', regionMode);
    const resolvedBtn = panel.querySelector('[data-action="toggle-resolved"]');
    if (resolvedBtn) {
      resolvedBtn.classList.toggle('is-active', showResolved);
      resolvedBtn.setAttribute('aria-pressed', showResolved ? 'true' : 'false');
      resolvedBtn.title = showResolved ? 'Hide resolved comments' : 'Show resolved comments';
    }
    panel.setAttribute('data-omni-style', uiStyle);
    panel.setAttribute('data-omni-placement', placement);
    const panelWidthPx = widthMode === 'compact' ? 260 : widthMode === 'wide' ? 380 : 300;
    document.documentElement.style.setProperty('--omni-pdf-panel-width', panelWidthPx + 'px');
    panel.style.fontSize = fontSize + 'px';
    panel.classList.toggle('no-avatars', !showAvatars);
    renderConfigPopover();
    const shadowMap = {
      none: 'none',
      subtle: '0 1px 4px rgba(0, 0, 0, 0.10)',
      medium: '0 3px 12px rgba(0, 0, 0, 0.18)',
      elevated: '0 6px 22px rgba(0, 0, 0, 0.28), 0 2px 6px rgba(0, 0, 0, 0.14)'
    };
    const padMap = { compact: '4px 8px', normal: '8px 12px', spacious: '12px 16px' };
    for (const [attr, cssVar, val] of [
      ['custom-bg', '--omni-custom-bg', customStyle.backgroundColor],
      ['custom-border', '--omni-custom-border', customStyle.borderColor],
      ['custom-accent', '--omni-custom-accent', customStyle.accentColor],
      ['custom-text', '--omni-custom-text', customStyle.textColor],
      ['custom-radius', '--omni-custom-radius', typeof customStyle.borderRadius === 'number' ? customStyle.borderRadius + 'px' : ''],
      ['custom-bw', '--omni-custom-border-width', typeof customStyle.borderWidth === 'number' ? customStyle.borderWidth + 'px' : ''],
      ['custom-shadow', '--omni-custom-shadow', customStyle.shadow && shadowMap[customStyle.shadow] ? shadowMap[customStyle.shadow] : ''],
      ['custom-padding', '--omni-custom-padding', customStyle.padding && padMap[customStyle.padding] ? padMap[customStyle.padding] : '']
    ]) {
      if (val) {
        panel.setAttribute('data-' + attr, '1');
        panel.style.setProperty(cssVar, String(val));
      } else {
        panel.removeAttribute('data-' + attr);
        panel.style.removeProperty(cssVar);
      }
    }
    const styleBtn = panel.querySelector('[data-action="cycle-style"]');
    if (styleBtn) {
      styleBtn.title = 'Comment box style: ' + uiStyle + ' (click to cycle)';
    }
    const collapseAllBtn = panel.querySelector('[data-action="toggle-collapse-all"]');
    if (collapseAllBtn) {
      const allCollapsed = comments.length > 0 && comments.every(c => collapsed.has(c.id));
      collapseAllBtn.textContent = allCollapsed ? '▸ All' : '▾ All';
    }
    const panelToggleBtn = panel.querySelector('[data-action="toggle-panel"]');
    if (panelToggleBtn) {
      const isHidden = panel.classList.contains('is-hidden');
      panelToggleBtn.textContent = isHidden ? '⇤' : '⇥';
      panelToggleBtn.title = isHidden ? 'Show comments' : 'Hide comments';
    }
    positionCards();
  }

  function save() {
    send('omnicomment.pdfSaveComments', { uri: documentUri, comments });
  }

  let pdfMediaRec = null;
  let pdfHostRecording = false;
  let pdfRecStream = null;
  let pdfRecChunks = [];
  let pdfRecStart = 0;

  function submitDraft() {
    const input = panel.querySelector('#omni-pdf-draft-input');
    const content = input ? input.value.trim() : '';
    if ((!content && !draft?.voice) || !draft) return;
    const pageIndex = draft.page - 1;
    const c = {
      id: generateId(),
      kind: draft.annotationKind || 'comment',
      highlightColor: draft.annotationKind === 'note' ? 'green' : 'yellow',
      ...(draft.voice ? { voice: draft.voice } : {}),
      anchor: {
        text: draft.kind === 'region' ? '[Region on page ' + draft.page + ']' : draft.text,
        startLine: pageIndex,
        startChar: 0,
        endLine: pageIndex,
        endChar: 0,
        pdf: { page: draft.page, kind: draft.kind, rects: draft.rects }
      },
      content,
      author,
      createdAt: new Date().toISOString()
    };
    const prevDraftY = cardLastY.get('__draft');
    cardLastY.delete('__draft');
    if (typeof prevDraftY === 'number') {
      cardLastY.set(c.id, prevDraftY);
    }
    comments.push(c);
    draft = null;
    focusedId = c.id;
    render();
    save();
  }

  function submitReply(commentId) {
    const input = panel.querySelector('#omni-pdf-reply-input');
    const content = input ? input.value.trim() : '';
    const voice = replyState && replyState.voice ? replyState.voice : undefined;
    const c = comments.find(x => x.id === commentId);
    if ((!content && !voice) || !c) return;
    const reply = { id: generateId(), content: content || '(voice reply)', author, createdAt: new Date().toISOString() };
    if (voice) reply.voice = voice;
    if (replyState && findThreadItem(c, replyState.targetId)) reply.inReplyTo = replyState.targetId;
    (c.replies = c.replies || []).push(reply);
    draftReplies.delete(commentId);
    replyState = null;
    render();
    save();
  }

  // Invariant: Returns the root comment or reply object that editState points at, or null if it no longer exists.
  // Why: Host refreshes (omniSetComments) can delete the target while its edit box is open.
  // Example: findEditTarget({ commentId: 'c1', replyId: 'r2' }) => reply r2 of comment c1.
  function findEditTarget(state) {
    if (!state) return null;
    const c = comments.find(x => x.id === state.commentId);
    if (!c) return null;
    if (!state.replyId) return c;
    return (c.replies || []).find(r => r.id === state.replyId) || null;
  }

  // Invariant: Opens the inline edit box for a root comment or reply and focuses it with the caret at the end.
  // Why: Posted PDF comments must stay editable, matching Markdown mode's ✎ action.
  // Example: startEdit('c1', null) swaps comment c1's body for #omni-pdf-edit-input prefilled with its text.
  function startEdit(commentId, replyId) {
    const target = findEditTarget({ commentId, replyId });
    if (!target) return;
    editState = { commentId, replyId: replyId || null, draftText: target.content || '' };
    replyState = null;
    focusedId = commentId;
    collapsed.delete(commentId);
    render();
    ensureCardVisibleInPanel(commentId);
    setTimeout(() => {
      const input = panel.querySelector('#omni-pdf-edit-input');
      if (!input) return;
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    }, 20);
  }

  // Invariant: Saves non-empty edited text into the target comment/reply, stamps updatedAt, and persists.
  // Why: Empty edits would silently blank the comment; keep the box open instead.
  // Example: saveEdit() with "fixed typo" => comments[i].content = "fixed typo"; save() posts pdfSaveComments.
  function saveEdit() {
    const input = panel.querySelector('#omni-pdf-edit-input');
    const content = input ? input.value.trim() : '';
    const target = findEditTarget(editState);
    if (!content || !target) return;
    target.content = content;
    target.updatedAt = new Date().toISOString();
    editState = null;
    render();
    save();
  }

  function cancelEdit() {
    editState = null;
    render();
  }

  panel.addEventListener('click', e => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');
    const id = btn.getAttribute('data-comment-id');
    const c = comments.find(x => x.id === id);
    switch (action) {
      case 'toggle-config':
        configOpen = !configOpen;
        renderConfigPopover();
        return;
      case 'open-ui-customizer':
        configOpen = false;
        renderConfigPopover();
        send('omnicomment.openUiCustomizer');
        return;
      case 'cfg-set': {
        const key = btn.getAttribute('data-cfg-key');
        const val = btn.getAttribute('data-cfg-val');
        if (key === 'placement' && PDF_PLACEMENTS.includes(val)) {
          placement = val;
          saveConfigPartial({ placement: val });
        } else if (key === 'uiStyle' && PDF_UI_STYLES.includes(val)) {
          uiStyle = val;
          saveConfigPartial({ uiStyle: val });
        } else if (key === 'widthMode' && ['compact', 'standard', 'wide'].includes(val)) {
          widthMode = val;
          saveConfigPartial({ widthMode: val });
        } else if (key === 'fontSize') {
          const sz = Number(val);
          if (sz >= 10 && sz <= 18) {
            fontSize = sz;
            saveConfigPartial({ fontSize: sz });
          }
        }
        render();
        return;
      }
      case 'cycle-kind-filter': {
        const order = ['all', 'comment', 'highlight', 'note', 'bookmark', 'ink'];
        kindFilter = order[(order.indexOf(kindFilter) + 1) % order.length];
        const filterBtn = panel.querySelector('[data-action="cycle-kind-filter"]');
        if (filterBtn) {
          const labels = { all: 'All', comment: '💬', highlight: '🖍', note: '📝', bookmark: '🔖', ink: '✒' };
          filterBtn.textContent = labels[kindFilter] || 'All';
        }
        render();
        return;
      }
      case 'pdf-voice-rec':
      case 'pdf-reply-voice-rec': {
        const isReply = action === 'pdf-reply-voice-rec';
        if (pdfHostRecording) {
          send('omnicomment.hostVoiceRecord', { action: 'stop', target: 'pdf', webviewId, uri: documentUri });
          return;
        }
        if (pdfMediaRec && pdfMediaRec.state !== 'inactive') {
          pdfMediaRec.stop();
          return;
        }
        const startHostRec = () => {
          send('omnicomment.hostVoiceRecord', { action: 'start', target: 'pdf', webviewId, uri: documentUri });
        };
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
          startHostRec();
          return;
        }
        navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
          pdfRecStream = stream;
          const mimeType = MediaRecorder.isTypeSupported?.('audio/webm') ? 'audio/webm' : 'audio/ogg';
          pdfRecChunks = [];
          pdfRecStart = Date.now();
          let transcript = '';
          let speechRec = null;
          const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
          if (SpeechRec) {
            try {
              speechRec = new SpeechRec();
              speechRec.lang = navigator.language || 'en-US';
              speechRec.continuous = true;
              speechRec.interimResults = false;
              speechRec.onresult = ev => {
                for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
                  if (ev.results[i].isFinal && ev.results[i][0]) {
                    transcript += (transcript ? ' ' : '') + ev.results[i][0].transcript.trim();
                  }
                }
              };
              speechRec.start();
            } catch { speechRec = null; }
          }
          pdfMediaRec = new MediaRecorder(stream, { mimeType });
          pdfMediaRec.ondataavailable = ev => { if (ev.data && ev.data.size > 0) pdfRecChunks.push(ev.data); };
          pdfMediaRec.onstop = () => {
            if (speechRec) { try { speechRec.stop(); } catch {} }
            if (pdfRecStream) pdfRecStream.getTracks().forEach(t => t.stop());
            const durationSec = Math.max(0.1, Number(((Date.now() - pdfRecStart) / 1000).toFixed(1)));
            const blob = new Blob(pdfRecChunks, { type: mimeType });
            pdfMediaRec = null;
            const fr = new FileReader();
            fr.onloadend = () => {
              const clip = {
                audioUrl: String(fr.result || ''),
                mimeType,
                durationSec,
                ...(transcript ? { transcript } : {})
              };
              if (!isReply && draft) {
                draft.voice = clip;
                render();
              } else if (isReply && replyState) {
                replyState.voice = clip;
                render();
              }
            };
            fr.readAsDataURL(blob);
          };
          pdfMediaRec.start();
          render();
        }).catch(startHostRec);
        return;
      }
      case 'toggle-pen':
        penMode = !penMode;
        btn.classList.toggle('is-active', penMode);
        document.body.classList.toggle('omni-pen-mode', penMode);
        document.querySelectorAll('.omni-pdf-overlay').forEach(o => o.classList.toggle('is-pen-mode', penMode));
        return;
      case 'set-hl-color': {
        const cid = btn.getAttribute('data-comment-id');
        const c = comments.find(x => x.id === cid);
        const col = btn.getAttribute('data-color');
        if (c && col) {
          c.highlightColor = col;
          render();
          save();
        }
        return;
      }
      case 'toggle-resolved':
        showResolved = !showResolved;
        try {
          localStorage.setItem('omnicomment.pdf.showResolved', showResolved ? '1' : '0');
        } catch {}
        render();
        return;
      case 'cycle-style': {
        const nextIdx = (PDF_UI_STYLES.indexOf(uiStyle) + 1) % PDF_UI_STYLES.length;
        uiStyle = PDF_UI_STYLES[nextIdx];
        try {
          localStorage.setItem('omnicomment.pdf.uiStyle', uiStyle);
        } catch {}
        render();
        return;
      }
      case 'cycle-placement': {
        const nextIdx = (PDF_PLACEMENTS.indexOf(placement) + 1) % PDF_PLACEMENTS.length;
        placement = PDF_PLACEMENTS[nextIdx];
        try {
          localStorage.setItem('omnicomment.pdf.placement', placement);
        } catch {}
        render();
        return;
      }
      case 'toggle-collapse-all': {
        const allCollapsed = comments.length > 0 && comments.every(item => collapsed.has(item.id));
        if (allCollapsed) {
          collapsed.clear();
        } else {
          comments.forEach(item => collapsed.add(item.id));
        }
        render();
        return;
      }
      case 'toggle-region':
        regionMode = !regionMode;
        render();
        return;
      case 'toggle-panel': {
        const isHidden = panel.classList.toggle('is-hidden');
        try {
          localStorage.setItem('omnicomment.pdf.panelHidden', isHidden ? '1' : '0');
        } catch {}
        btn.textContent = isHidden ? '⇤' : '⇥';
        btn.title = isHidden ? 'Show comments' : 'Hide comments';
        layoutViewer();
        window.PDFViewerApplication?.eventBus?.dispatch('resize', { source: window });
        return;
      }
      case 'focus':
        if (e.target.closest('.omni-pdf-actions')) return;
        focusedId = id;
        collapsed.delete(id);
        scrollToComment(id);
        render();
        ensureCardVisibleInPanel(id);
        return;
      case 'collapse':
        collapsed.has(id) ? collapsed.delete(id) : collapsed.add(id);
        render();
        return;
      case 'reply': {
        collapsed.delete(id);
        const savedReply = draftReplies.get(id);
        replyState = {
          commentId: id,
          targetId: btn.getAttribute('data-reply-to') || savedReply?.targetId || null,
          draftText: savedReply?.text || ''
        };
        focusedId = id;
        render();
        ensureCardVisibleInPanel(id);
        setTimeout(() => panel.querySelector('#omni-pdf-reply-input')?.focus(), 20);
        return;
      }
      case 'clear-target':
        if (replyState) replyState.targetId = null;
        render();
        return;
      case 'cancel-reply':
        if (replyState && replyState.commentId) {
          draftReplies.delete(replyState.commentId);
        }
        replyState = null;
        render();
        return;
      case 'submit-reply':
        submitReply(id);
        return;
      case 'edit':
        startEdit(id, btn.getAttribute('data-reply-id'));
        return;
      case 'cancel-edit':
        cancelEdit();
        return;
      case 'save-edit':
        saveEdit();
        return;
      case 'resolve':
        if (!c) return;
        c.resolved = !c.resolved;
        render();
        save();
        return;
      case 'delete':
        cardLastY.delete(id);
        cardHeights.delete(id);
        comments = comments.filter(x => x.id !== id);
        if (focusedId === id) focusedId = null;
        render();
        save();
        return;
      case 'delete-reply': {
        if (!c) return;
        const rid = btn.getAttribute('data-reply-id');
        c.replies = (c.replies || []).filter(r => r.id !== rid);
        render();
        save();
        return;
      }
      case 'cancel-draft':
        draft = null;
        focusedId = null;
        render();
        return;
      case 'submit-draft':
        submitDraft();
        return;
    }
  });

  panel.addEventListener('change', e => {
    const t = e.target;
    if (!t || t.getAttribute('data-action') !== 'cfg-toggle') return;
    const key = t.getAttribute('data-cfg-key');
    if (key === 'showAvatars') {
      showAvatars = Boolean(t.checked);
      saveConfigPartial({ showAvatars });
      render();
    } else if (key === 'showResolved') {
      showResolved = Boolean(t.checked);
      saveConfigPartial({ showResolved });
      render();
    }
  });

  // Invariant: Pressing Esc on a PDF draft dismisses it if empty, or hides the draft card while keeping typed text if non-empty.
  // Why: Prevents losing unposted draft text when the user presses Esc to hide the PDF comment composer.
  // Example: User types "verify figure 2" in #omni-pdf-draft-input and presses Esc -> draft.hidden = true, draft.draftText = "verify figure 2".
  function handleEscapeOnPdfDraft(inputEl) {
    if (!draft) return;
    const rawText = inputEl ? inputEl.value : (draft.draftText || '');
    if (rawText.trim().length > 0) {
      draft.draftText = rawText;
      draft.hidden = true;
      focusedId = null;
    } else {
      draft = null;
      focusedId = null;
    }
    render();
  }

  // Invariant: Pressing Esc inside a PDF reply composer collapses the thread card and preserves any unposted reply text.
  // Why: Existing PDF comment threads already have text, and any typed reply draft is preserved when the card is expanded again.
  // Example: User types "fixed" in #omni-pdf-reply-input and presses Esc -> draftReplies keeps "fixed", collapsed adds commentId.
  function handleEscapeOnPdfReply(inputEl) {
    const cid = replyState && replyState.commentId;
    const rawText = inputEl ? inputEl.value : (replyState?.draftText || '');
    if (cid && rawText.trim().length > 0) {
      replyState.draftText = rawText;
      draftReplies.set(cid, { text: rawText, targetId: replyState.targetId });
    } else {
      if (cid) {
        draftReplies.delete(cid);
      }
      replyState = null;
    }
    if (cid) {
      collapsed.add(cid);
    }
    render();
  }

  panel.addEventListener('keydown', e => {
    const isDraft = e.target.id === 'omni-pdf-draft-input';
    const isReply = e.target.id === 'omni-pdf-reply-input';
    const isEdit = e.target.id === 'omni-pdf-edit-input';
    if (!isDraft && !isReply && !isEdit) return;
    e.stopPropagation(); // keep pdf.js shortcuts (n/p/arrows) out of the textarea
    if (isEdit) {
      handleEditKeydown(e);
      return;
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (isDraft) submitDraft();
      else submitReply(replyState && replyState.commentId);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (isDraft) handleEscapeOnPdfDraft(e.target);
      else handleEscapeOnPdfReply(e.target);
    }
  });

  // Invariant: Ctrl/Cmd+Enter saves and Esc cancels the inline PDF edit box.
  // Why: Mirrors the draft/reply composers so keyboard users can finish an edit without the mouse.
  // Example: typing in #omni-pdf-edit-input then Ctrl+Enter => saveEdit().
  function handleEditKeydown(e) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      saveEdit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelEdit();
    }
  }

  function submitFocusedPdfInputIfReady() {
    const active = document.activeElement;
    if (!active) return false;
    if (active.id === 'omni-pdf-edit-input') {
      saveEdit();
      return true;
    }
    if (active.id === 'omni-pdf-draft-input' && String(active.value || '').trim()) {
      submitDraft();
      return true;
    }
    if (active.id === 'omni-pdf-reply-input' && String(active.value || '').trim()) {
      submitReply(replyState && replyState.commentId);
      return true;
    }
    return false;
  }

  function triggerPdfCommentFromSelectionOrRegion() {
    // Invariant: Pressing Ctrl+Enter while typing in a PDF draft/reply box submits the comment even when routed via VS Code keybindings.
    // Why: VS Code's workbench ctrl+enter keybinding for activeCustomEditorId == pdf.view/pdf.preview dispatches triggerAddComment.
    // Example: Type in #omni-pdf-draft-input -> press Ctrl+Enter -> submitFocusedPdfInputIfReady() calls submitDraft().
    if (submitFocusedPdfInputIfReady()) {
      return;
    }
    const anchor = regionMode ? null : selectionToAnchor();
    chip.hidden = true;
    if (anchor) {
      startDraft(anchor);
    } else if (draft && draft.hidden) {
      draft.hidden = false;
      focusedId = '__draft';
      render();
      setTimeout(() => panel.querySelector('#omni-pdf-draft-input')?.focus(), 20);
    } else {
      regionMode = !regionMode;
      render();
    }
  }

  function isPdfPanelInputEvent(e) {
    return Boolean(e.target && e.target.closest && e.target.closest('#omni-pdf-panel input, #omni-pdf-panel textarea'));
  }

  function isPdfAddCommentShortcut(e) {
    const isMod = e.ctrlKey || e.metaKey;
    if (!isMod || e.altKey) return false;
    const isCtrlEnter = e.key === 'Enter' && !e.shiftKey;
    const isCtrlShiftM = e.shiftKey && e.code === 'KeyM';
    return isCtrlEnter || isCtrlShiftM;
  }

  // Invariant: Pressing Ctrl+Enter or Ctrl+Shift+M on a PDF page starts a text-selection comment or toggles region mode; Esc dismisses or hides.
  // Why: Gives PDF viewers the same keyboard comment workflow as TextEditors and WYSIWYG Markdown without hijacking panel textareas.
  // Example: Select text on page 1 -> press Ctrl+Enter -> startDraft(anchor) opens and focuses #omni-pdf-draft-input.
  document.addEventListener('keydown', e => {
    if (isPdfPanelInputEvent(e)) {
      return;
    }
    if (isPdfAddCommentShortcut(e)) {
      e.preventDefault();
      e.stopPropagation();
      triggerPdfCommentFromSelectionOrRegion();
      return;
    }
    if (e.key === 'Escape') {
      if (regionMode) {
        e.preventDefault();
        regionMode = false;
        render();
      } else if (draft && !draft.hidden) {
        e.preventDefault();
        handleEscapeOnPdfDraft(panel.querySelector('#omni-pdf-draft-input'));
      } else if (focusedId && !collapsed.has(focusedId)) {
        e.preventDefault();
        collapsed.add(focusedId);
        render();
      } else if (comments.some(c => !collapsed.has(c.id))) {
        e.preventDefault();
        comments.forEach(c => collapsed.add(c.id));
        render();
      }
    }
  });

  function scrollToComment(id) {
    const c = comments.find(x => x.id === id);
    const app = window.PDFViewerApplication;
    if (!c || !c.anchor?.pdf || !app || !app.pdfViewer) return;
    const page = pageEl(c.anchor.pdf.page);
    const vc = viewerContainer();
    if (page && vc) {
      const y = page.offsetTop + (c.anchor.pdf.rects?.[0]?.y || 0) * page.offsetHeight - 80;
      vc.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    } else {
      app.page = c.anchor.pdf.page;
    }
  }

  // ---------- host messages ----------
  function renderConfigPopover() {
    const pop = panel.querySelector('#omni-pdf-config-popover');
    if (!pop) return;
    pop.hidden = !configOpen;
    const cfgBtn = panel.querySelector('[data-action="toggle-config"]');
    if (cfgBtn) cfgBtn.classList.toggle('is-active', configOpen);
    if (!configOpen) return;
    const styleOpts = [
      ['default', 'Default'], ['google-docs', 'Docs'], ['notion', 'Notion'],
      ['github', 'GitHub'], ['sticky-note', 'Sticky'], ['glass', 'Glass'],
      ['minimal', 'Minimal'], ['bordered', 'Bordered'], ['high-contrast', 'Contrast']
    ];
    const placeOpts = [
      ['margin-right', 'Right'], ['margin-left', 'Left'], ['floating', 'Float'], ['sidebar', 'Sidebar']
    ];
    pop.innerHTML =
      '<div class="omni-pdf-cfg-sec"><div class="omni-pdf-cfg-lbl">Placement</div><div class="omni-pdf-cfg-seg">' +
      placeOpts.map(([v, l]) => '<button type="button" class="omni-pdf-cfg-btn' + (placement === v ? ' is-active' : '') + '" data-action="cfg-set" data-cfg-key="placement" data-cfg-val="' + v + '">' + l + '</button>').join('') +
      '</div></div>' +
      '<div class="omni-pdf-cfg-sec"><div class="omni-pdf-cfg-lbl">UI Style</div><div class="omni-pdf-cfg-seg">' +
      styleOpts.map(([v, l]) => '<button type="button" class="omni-pdf-cfg-btn' + (uiStyle === v ? ' is-active' : '') + '" data-action="cfg-set" data-cfg-key="uiStyle" data-cfg-val="' + v + '">' + l + '</button>').join('') +
      '</div></div>' +
      '<div class="omni-pdf-cfg-sec"><div class="omni-pdf-cfg-lbl">Panel Width</div><div class="omni-pdf-cfg-seg">' +
      [['compact', 'Compact'], ['standard', 'Standard'], ['wide', 'Wide']].map(([v, l]) => '<button type="button" class="omni-pdf-cfg-btn' + (widthMode === v ? ' is-active' : '') + '" data-action="cfg-set" data-cfg-key="widthMode" data-cfg-val="' + v + '">' + l + '</button>').join('') +
      '</div></div>' +
      '<div class="omni-pdf-cfg-sec"><div class="omni-pdf-cfg-lbl">Font Size</div><div class="omni-pdf-cfg-seg">' +
      [11, 12, 14].map(sz => '<button type="button" class="omni-pdf-cfg-btn' + (fontSize === sz ? ' is-active' : '') + '" data-action="cfg-set" data-cfg-key="fontSize" data-cfg-val="' + sz + '">' + sz + 'px</button>').join('') +
      '</div></div>' +
      '<div class="omni-pdf-cfg-sec omni-pdf-cfg-row">' +
      '<label><input type="checkbox" data-action="cfg-toggle" data-cfg-key="showAvatars"' + (showAvatars ? ' checked' : '') + ' /> Avatars</label>' +
      '<label><input type="checkbox" data-action="cfg-toggle" data-cfg-key="showResolved"' + (showResolved ? ' checked' : '') + ' /> Resolved</label>' +
      '<label><input type="checkbox" data-action="cfg-toggle" data-cfg-key="voiceEnabled"' + (voiceEnabled ? ' checked' : '') + ' /> Voice</label>' +
      '</div>' +
      '<div class="omni-pdf-cfg-footer">' +
      '<button type="button" class="omni-pdf-btn is-primary" data-action="open-ui-customizer">🎨 Customize UI...</button>' +
      '<button type="button" class="omni-pdf-btn" data-action="toggle-config">Done</button>' +
      '</div>';
  }

  function applyCommentBoxConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    if (PDF_UI_STYLES.includes(cfg.uiStyle)) uiStyle = cfg.uiStyle;
    if (PDF_PLACEMENTS.includes(cfg.placement)) placement = cfg.placement;
    if (['compact', 'standard', 'wide'].includes(cfg.widthMode)) widthMode = cfg.widthMode;
    if (typeof cfg.fontSize === 'number' && cfg.fontSize >= 10 && cfg.fontSize <= 18) fontSize = cfg.fontSize;
    if (typeof cfg.showAvatars === 'boolean') showAvatars = cfg.showAvatars;
    if (typeof cfg.showResolved === 'boolean') showResolved = cfg.showResolved;
    if (typeof cfg.voiceEnabled === 'boolean') voiceEnabled = cfg.voiceEnabled;
    if (cfg.customStyle && typeof cfg.customStyle === 'object') customStyle = cfg.customStyle;
  }

  function saveConfigPartial(partial) {
    if (partial.uiStyle !== undefined) { try { localStorage.setItem('omnicomment.pdf.uiStyle', partial.uiStyle); } catch {} }
    if (partial.placement !== undefined) { try { localStorage.setItem('omnicomment.pdf.placement', partial.placement); } catch {} }
    if (partial.widthMode !== undefined) { try { localStorage.setItem('omnicomment.pdf.widthMode', partial.widthMode); } catch {} }
    if (partial.fontSize !== undefined) { try { localStorage.setItem('omnicomment.pdf.fontSize', String(partial.fontSize)); } catch {} }
    if (partial.showAvatars !== undefined) { try { localStorage.setItem('omnicomment.pdf.showAvatars', partial.showAvatars ? '1' : '0'); } catch {} }
    if (partial.showResolved !== undefined) { try { localStorage.setItem('omnicomment.pdf.showResolved', partial.showResolved ? '1' : '0'); } catch {} }
    if (partial.voiceEnabled !== undefined) { try { localStorage.setItem('omnicomment.pdf.voiceEnabled', partial.voiceEnabled ? '1' : '0'); } catch {} }
    send('omnicomment.saveCommentBoxConfig', partial);
  }

  function onSetComments(payload) {
    if (!payload) return;
    const mine = payload.webviewId
      ? payload.webviewId === webviewId
      : !documentUri || payload.uri === documentUri;
    if (!mine) return;
    if (payload.hostVoiceEvent) {
      const ev = payload.hostVoiceEvent;
      if (ev.status === 'recording') {
        pdfHostRecording = true;
        render();
      } else {
        pdfHostRecording = false;
        if (ev.status === 'stopped' && ev.clip) {
          if (draft) draft.voice = ev.clip;
          else if (replyState) replyState.voice = ev.clip;
        }
        render();
      }
      return;
    }
    hostConnected = true;
    clearInterval(helloTimer);
    panel.classList.remove('is-disconnected');
    if (payload.uri) documentUri = payload.uri;
    if (payload.author) author = payload.author;
    if (payload.commentBoxConfig) {
      applyCommentBoxConfig(payload.commentBoxConfig);
    }
    comments = Array.isArray(payload.comments) ? payload.comments.filter(c => c.anchor && c.anchor.pdf) : [];
    render();
  }
  function onFocusComment(payload) {
    if (!payload || payload.uri !== documentUri) return;
    focusedId = payload.commentId;
    collapsed.delete(payload.commentId);
    scrollToComment(payload.commentId);
    render();
    ensureCardVisibleInPanel(payload.commentId);
  }
  function onTriggerAddComment(payload) {
    if (payload && payload.uri && documentUri && payload.uri !== documentUri) return;
    triggerPdfCommentFromSelectionOrRegion();
  }

  // Invariant: Retries pdfHello until OmniComment answers; shows a warning after 12 fast attempts while continuing background retries.
  // Why: Cold VS Code startups with many extensions can delay extension host activation beyond 3s; continuous retry auto-recovers.
  // Example: pdf.view or officeViewer opens -> pdfHello every 400ms -> omniSetComments arrives -> connected and warning cleared.
  let helloTimer = null;
  function connectToHost(uri) {
    if (uri) documentUri = uri;
    let attempts = 0;
    let inSlowPoll = false;
    clearInterval(helloTimer);
    const tryHello = () => {
      if (hostConnected) {
        clearInterval(helloTimer);
        helloTimer = null;
        return;
      }
      attempts++;
      send('omnicomment.pdfHello', { webviewId, uri: documentUri });
      if (attempts >= 12 && !inSlowPoll) {
        inSlowPoll = true;
        clearInterval(helloTimer);
        if (!hostConnected) {
          panel.classList.add('is-disconnected');
          render();
          helloTimer = setInterval(tryHello, 1500);
        }
      }
    };
    tryHello();
    if (!hostConnected) {
      helloTimer = setInterval(tryHello, 400);
    }
  }

  // vscodeEvent.on() keeps one handler per event and vscode-office's viewer owns 'open', so read it passively.
  window.addEventListener(
    'message',
    event => {
      const data = event && event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'open' && data.content && typeof data.content.documentCacheId === 'string') {
        const id = data.content.documentCacheId;
        connectToHost(id.slice(id.indexOf(':') + 1));
      } else if (!window.vscodeEvent) {
        if (data.type === 'omniSetComments') {
          event.stopImmediatePropagation();
          onSetComments(data.content || data);
        } else if (data.type === 'omniFocusComment') {
          event.stopImmediatePropagation();
          onFocusComment(data.content || data);
        } else if (data.type === 'omniTriggerAddComment') {
          event.stopImmediatePropagation();
          onTriggerAddComment(data.content || data);
        } else if (data.type === 'omniUpdateCommentBoxConfig') {
          event.stopImmediatePropagation();
          applyCommentBoxConfig(data.content || data);
          render();
        }
      }
    },
    true
  );
  if (window.vscodeEvent) {
    window.vscodeEvent.on('omniSetComments', onSetComments);
    window.vscodeEvent.on('omniFocusComment', onFocusComment);
    window.vscodeEvent.on('omniTriggerAddComment', onTriggerAddComment);
    window.vscodeEvent.on('omniUpdateCommentBoxConfig', cfg => {
      applyCommentBoxConfig(cfg);
      render();
    });
  }
  // mathematic.vscode-pdf embeds its configuration on <meta id="pdf-view-config" data-config="...">,
  // and tomoki1207.pdf ("Pdf Preview") embeds its configuration on <meta id="pdf-preview-config" data-config="...">.
  const pdfViewConfigEl =
    document.getElementById('pdf-view-config') || document.getElementById('pdf-preview-config');
  if (pdfViewConfigEl && pdfViewConfigEl.dataset && pdfViewConfigEl.dataset.config) {
    try {
      const cfg = JSON.parse(pdfViewConfigEl.dataset.config);
      connectToHost(cfg.documentUri || cfg.path || '');
    } catch {
      connectToHost('');
    }
  } else {
    connectToHost('');
  }

  // ---------- keep in sync with pdf.js rendering ----------
  function hookPdfJs() {
    const app = window.PDFViewerApplication;
    if (!app || !app.eventBus) {
      setTimeout(hookPdfJs, 200);
      return;
    }
    ['pagerendered', 'textlayerrendered', 'scalechanging', 'rotationchanging', 'pagesloaded'].forEach(evt =>
      app.eventBus.on(evt, () => requestAnimationFrame(render))
    );
    app.eventBus.on('updateviewarea', () => requestAnimationFrame(syncPanelScrollToViewer));
  }
  hookPdfJs();
  window.addEventListener('resize', () => requestAnimationFrame(render));
  cardsEl.addEventListener('scroll', () => requestAnimationFrame(renderConnectors));
  document.addEventListener(
    'scroll',
    e => {
      if (e.target && e.target.id === 'viewerContainer') requestAnimationFrame(syncPanelScrollToViewer);
    },
    true
  );

  // Test/debug hook (used by OmniComment's automated UI checks).
  window.__omniPdfState = () => ({
    documentUri,
    webviewId,
    commentCount: comments.length,
    highlightCount: document.querySelectorAll('.omni-pdf-hl:not(.is-draft)').length,
    cardCount: cardsEl.querySelectorAll('.omni-pdf-card:not(.is-draft)').length,
    connectorCount: connectorsSvg.querySelectorAll('.omni-pdf-connector-line').length,
    hasDraft: Boolean(draft && !draft.hidden),
    hasHiddenDraft: Boolean(draft && draft.hidden),
    draftText: draft?.draftText || '',
    hostConnected,
    regionMode,
    showResolved,
    uiStyle,
    placement,
    widthMode,
    fontSize,
    showAvatars,
    configOpen,
    chipVisible: !chip.hidden,
    comments: comments.map(c => ({ id: c.id, text: c.anchor?.text, kind: c.anchor?.pdf?.kind, page: c.anchor?.pdf?.page, replies: (c.replies || []).length, resolved: !!c.resolved, collapsed: collapsed.has(c.id) }))
  });
  }
})();
