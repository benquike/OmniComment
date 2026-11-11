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
  let hostConnected = false;
  const collapsed = new Set();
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
  function renderText(s) {
    let html = escapeHtml(s);
    html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
    return html.replace(/\n/g, '<br>');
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
        overlay.querySelectorAll('.omni-pdf-hl').forEach(n => n.remove());
        const pageNumber = Number(page.getAttribute('data-page-number'));
        const items = comments.filter(c => !c.resolved && c.anchor && c.anchor.pdf && c.anchor.pdf.page === pageNumber);
        if (draft && draft.page === pageNumber) items.push({ id: '__draft', anchor: { pdf: draft } });
        for (const c of items) {
          for (const r of c.anchor.pdf.rects || []) {
            const hl = document.createElement('div');
            hl.className =
              'omni-pdf-hl' +
              (c.anchor.pdf.kind === 'region' ? ' is-region' : '') +
              (c.id === focusedId ? ' is-focused' : '') +
              (c.id === '__draft' ? ' is-draft' : '');
            hl.dataset.commentId = c.id;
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

  // ---------- selection chip ----------
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'omni-pdf-chip';
  chip.textContent = '💬 Comment';
  chip.hidden = true;
  chip.addEventListener('mousedown', e => {
    e.preventDefault();
    e.stopPropagation();
    const anchor = selectionToAnchor();
    chip.hidden = true;
    if (anchor) startDraft(anchor);
  });
  document.body.appendChild(chip);

  function updateChip() {
    const anchor = regionMode ? null : selectionToAnchor();
    if (!anchor) {
      chip.hidden = true;
      return;
    }
    const sel = document.getSelection();
    const rects = Array.from(sel.getRangeAt(0).getClientRects()).filter(r => r.width > 1);
    const last = rects[rects.length - 1];
    if (!last) {
      chip.hidden = true;
      return;
    }
    chip.hidden = false;
    chip.style.top = Math.max(4, last.top - 34) + 'px';
    chip.style.left = Math.min(window.innerWidth - PANEL_WIDTH - 120, Math.max(4, last.right - 40)) + 'px';
  }
  let chipTimer = null;
  document.addEventListener('selectionchange', () => {
    clearTimeout(chipTimer);
    chipTimer = setTimeout(updateChip, 60);
  });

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
      if (focusedId === hit.id && !collapsed.has(hit.id)) {
        collapsed.add(hit.id);
      } else {
        focusedId = hit.id;
        collapsed.delete(hit.id);
      }
      render();
    }
  });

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
    '<button type="button" class="omni-pdf-btn" data-action="toggle-collapse-all" title="Collapse or expand all comment cards">▾ All</button>' +
    '<button type="button" class="omni-pdf-btn" data-action="toggle-region" title="Comment on a rectangular region (or Alt+drag on a page)">▭ Region</button>' +
    '<button type="button" class="omni-pdf-btn" data-action="toggle-panel" title="Hide/show the comment margin">⇥</button>' +
    '</div><div class="omni-pdf-warning">⚠ OmniComment is not connected yet. Restart VS Code once (fully quit and reopen) so comments on this PDF can be saved.</div>' +
    '<div class="omni-pdf-panel__cards"></div>';
  document.body.appendChild(panel);
  const cardsEl = panel.querySelector('.omni-pdf-panel__cards');

  function layoutViewer() {
    const vc = viewerContainer();
    if (!vc) return;
    const hidden = panel.classList.contains('is-hidden');
    document.body.classList.toggle('omni-pdf-panel-hidden', hidden);
    const offset = hidden ? '34px' : PANEL_WIDTH + 'px';
    vc.style.right = offset;
    vc.style.insetInlineEnd = offset;
    const top = vc.getBoundingClientRect().top;
    panel.style.top = Math.max(0, top) + 'px';
  }

  function startDraft(anchor) {
    const existingText = draft && draft.draftText ? draft.draftText : '';
    draft = { ...anchor, draftText: existingText, hidden: false };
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

  function threadHtml(c, initialY) {
    const isCollapsed = collapsed.has(c.id);
    const replies = c.replies || [];
    const quote = c.anchor?.pdf?.kind === 'region'
      ? '▭ Region on page ' + c.anchor.pdf.page
      : '“' + escapeHtml(snippet(c.anchor?.text, 80)) + '” · p.' + (c.anchor?.pdf?.page ?? '?');
    const replyingHere = replyState && replyState.commentId === c.id;
    const target = replyingHere ? findThreadItem(c, replyState.targetId) : null;
    const styleAttr = typeof initialY === 'number'
      ? ' style="transform: translateY(' + Math.round(initialY) + 'px);"'
      : '';
    return (
      '<div class="omni-pdf-card' + (c.id === focusedId ? ' is-focused' : '') + (c.resolved ? ' is-resolved' : '') +
      (isCollapsed ? ' is-collapsed' : '') + '" data-comment-id="' + escapeHtml(c.id) + '"' + styleAttr + '>' +
      '<div class="omni-pdf-card__head" data-action="focus" data-comment-id="' + escapeHtml(c.id) + '">' +
      '<span class="omni-pdf-avatar">' + escapeHtml(initial(c.author)) + '</span>' +
      '<span class="omni-pdf-author">' + escapeHtml(c.author) + '</span>' +
      '<span class="omni-pdf-time">' + escapeHtml(formatTime(c.createdAt)) + '</span>' +
      (c.resolved ? '<span class="omni-pdf-badge">Resolved</span>' : '') +
      '<span class="omni-pdf-actions">' +
      '<button class="omni-pdf-icon" data-action="reply" data-comment-id="' + escapeHtml(c.id) + '" title="Reply">↩</button>' +
      '<button class="omni-pdf-icon" data-action="resolve" data-comment-id="' + escapeHtml(c.id) + '" title="' + (c.resolved ? 'Reopen' : 'Resolve') + '">' + (c.resolved ? '↺' : '✓') + '</button>' +
      '<button class="omni-pdf-icon is-danger" data-action="delete" data-comment-id="' + escapeHtml(c.id) + '" title="Delete thread">🗑</button>' +
      '<button class="omni-pdf-icon" data-action="collapse" data-comment-id="' + escapeHtml(c.id) + '" title="Collapse">' + (isCollapsed ? '▸' : '▾') + '</button>' +
      '</span></div>' +
      (isCollapsed
        ? ''
        : '<div class="omni-pdf-quote">' + quote + '</div>' +
          '<div class="omni-pdf-text">' + renderText(c.content) + '</div>' +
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
                    '<button class="omni-pdf-icon is-danger" data-action="delete-reply" data-comment-id="' + escapeHtml(c.id) + '" data-reply-id="' + escapeHtml(r.id) + '" title="Delete reply">🗑</button>' +
                    '</span></div>' +
                    (t ? '<div class="omni-pdf-reply-quote">↪ <b>@' + escapeHtml(t.author) + '</b>: “' + escapeHtml(snippet(t.content)) + '”</div>' : '') +
                    '<div class="omni-pdf-text">' + renderText(r.content) + '</div></div>'
                  );
                })
                .join('') +
              '</div>'
            : '') +
          (replyingHere
            ? '<div class="omni-pdf-composer">' +
              (target
                ? '<div class="omni-pdf-reply-quote">Replying to <b>@' + escapeHtml(target.author) + '</b>: “' + escapeHtml(snippet(target.content, 50)) + '” <button class="omni-pdf-icon" data-action="clear-target" data-comment-id="' + escapeHtml(c.id) + '" title="Reply to the whole thread">✕</button></div>'
                : '') +
              '<textarea id="omni-pdf-reply-input" rows="2" placeholder="Reply… (Ctrl+Enter to send, Esc to cancel)"></textarea>' +
              '<div class="omni-pdf-composer__actions"><button class="omni-pdf-btn" data-action="cancel-reply">Cancel</button>' +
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
      '<div class="omni-pdf-composer__actions"><button class="omni-pdf-btn" data-action="cancel-draft">Cancel</button>' +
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

  // Invariant: Resolves the right-edge anchor point of a comment's highlight on the PDF page in viewport coordinates.
  // Why: Anchors the start of the SVG Bezier link to the exact highlighted text or region on the page.
  // Example: resolveHighlightAnchorPoint('c-1', vcRect) => { x: 642, y: 318 }.
  function resolveHighlightAnchorPoint(commentId, vcRect) {
    if (!commentId) return null;
    const hls = Array.from(
      document.querySelectorAll('.omni-pdf-hl[data-comment-id="' + CSS.escape(commentId) + '"]')
    );
    if (hls.length === 0) return null;
    let chosenRect = null;
    for (const hl of hls) {
      const r = hl.getBoundingClientRect();
      if (!isRectVerticallyVisible(r, vcRect, 0)) continue;
      if (!chosenRect || r.right > chosenRect.right) {
        chosenRect = r;
      }
    }
    if (!chosenRect) return null;
    return {
      x: Math.round(chosenRect.right),
      y: Math.round(chosenRect.top + chosenRect.height / 2)
    };
  }

  // Invariant: Draws cubic Bezier SVG connector lines linking each visible PDF highlight to its comment card in the side pane.
  // Why: Gives users a clear visual link between selected text/regions on the PDF page and stacked cards in #omni-pdf-panel.
  // Example: Highlight at (640, 310) connects to card header at (928, 340) via <path class="omni-pdf-connector-line">.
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
    const backgroundNodes = [];
    const focusedNodes = [];

    for (const cardEl of cards) {
      if (cardEl.style.display === 'none') continue;
      const id = cardEl.getAttribute('data-comment-id');
      const cardRect = cardEl.getBoundingClientRect();
      if (!isRectVerticallyVisible(cardRect, cardsRect, 4)) continue;
      const startPt = resolveHighlightAnchorPoint(id, vcRect);
      if (!startPt) continue;

      const endX = Math.round(cardRect.left);
      const rawEndY = cardRect.top + Math.min(18, cardRect.height / 2);
      const endY = Math.round(Math.min(cardsRect.bottom - 6, Math.max(cardsRect.top + 6, rawEndY)));
      const spanX = Math.max(24, (endX - startPt.x) * 0.45);
      const c1x = Math.round(startPt.x + spanX);
      const c2x = Math.round(endX - spanX);
      const pathData =
        'M ' + startPt.x + ' ' + startPt.y +
        ' C ' + c1x + ' ' + startPt.y + ', ' + c2x + ' ' + endY + ', ' + endX + ' ' + endY;

      const isFocused = id === focusedId || id === '__draft';
      const clsSuffix = isFocused ? ' is-focused' : '';
      const dotRadius = isFocused ? '3.5' : '2.5';

      const pathEl = document.createElementNS(svgNS, 'path');
      pathEl.setAttribute('class', 'omni-pdf-connector-line' + clsSuffix);
      pathEl.setAttribute('d', pathData);
      pathEl.setAttribute('data-comment-id', id);

      const startDot = document.createElementNS(svgNS, 'circle');
      startDot.setAttribute('class', 'omni-pdf-connector-dot' + clsSuffix);
      startDot.setAttribute('cx', String(startPt.x));
      startDot.setAttribute('cy', String(startPt.y));
      startDot.setAttribute('r', dotRadius);

      const endDot = document.createElementNS(svgNS, 'circle');
      endDot.setAttribute('class', 'omni-pdf-connector-dot' + clsSuffix);
      endDot.setAttribute('cx', String(endX));
      endDot.setAttribute('cy', String(endY));
      endDot.setAttribute('r', dotRadius);

      const targetBucket = isFocused ? focusedNodes : backgroundNodes;
      targetBucket.push(pathEl, startDot, endDot);
    }

    connectorsSvg.replaceChildren(...backgroundNodes, ...focusedNodes);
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
    const visible = comments.slice().sort((a, b) => {
      const pa = a.anchor?.pdf, pb = b.anchor?.pdf;
      return (pa?.page || 0) - (pb?.page || 0) || (pa?.rects?.[0]?.y || 0) - (pb?.rects?.[0]?.y || 0);
    });
    const draftInput = panel.querySelector('#omni-pdf-draft-input');
    const replyInput = panel.querySelector('#omni-pdf-reply-input');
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
    const unresolvedCount = comments.filter(c => !c.resolved).length;
    panel.querySelector('.omni-pdf-count').textContent = '(' + unresolvedCount + ')';
    panel.querySelector('[data-action="toggle-region"]').classList.toggle('is-active', regionMode);
    const collapseAllBtn = panel.querySelector('[data-action="toggle-collapse-all"]');
    if (collapseAllBtn) {
      const allCollapsed = comments.length > 0 && comments.every(c => collapsed.has(c.id));
      collapseAllBtn.textContent = allCollapsed ? '▸ All' : '▾ All';
    }
    positionCards();
  }

  function save() {
    send('omnicomment.pdfSaveComments', { uri: documentUri, comments });
  }

  function submitDraft() {
    const input = panel.querySelector('#omni-pdf-draft-input');
    const content = input ? input.value.trim() : '';
    if (!content || !draft) return;
    const pageIndex = draft.page - 1;
    const c = {
      id: generateId(),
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
    const c = comments.find(x => x.id === commentId);
    if (!content || !c) return;
    const reply = { id: generateId(), content, author, createdAt: new Date().toISOString() };
    if (replyState && findThreadItem(c, replyState.targetId)) reply.inReplyTo = replyState.targetId;
    (c.replies = c.replies || []).push(reply);
    draftReplies.delete(commentId);
    replyState = null;
    render();
    save();
  }

  panel.addEventListener('click', e => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');
    const id = btn.getAttribute('data-comment-id');
    const c = comments.find(x => x.id === id);
    switch (action) {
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
      case 'toggle-panel':
        panel.classList.toggle('is-hidden');
        layoutViewer();
        window.PDFViewerApplication?.eventBus?.dispatch('resize', { source: window });
        return;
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
    if (!isDraft && !isReply) return;
    e.stopPropagation(); // keep pdf.js shortcuts (n/p/arrows) out of the textarea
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

  function submitFocusedPdfInputIfReady() {
    const active = document.activeElement;
    if (!active) return false;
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
  function onSetComments(payload) {
    if (!payload) return;
    const mine = payload.webviewId
      ? payload.webviewId === webviewId
      : !documentUri || payload.uri === documentUri;
    if (!mine) return;
    hostConnected = true;
    clearInterval(helloTimer);
    panel.classList.remove('is-disconnected');
    if (payload.uri) documentUri = payload.uri;
    if (payload.author) author = payload.author;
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
        }
      }
    },
    true
  );
  if (window.vscodeEvent) {
    window.vscodeEvent.on('omniSetComments', onSetComments);
    window.vscodeEvent.on('omniFocusComment', onFocusComment);
    window.vscodeEvent.on('omniTriggerAddComment', onTriggerAddComment);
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
    chipVisible: !chip.hidden,
    comments: comments.map(c => ({ id: c.id, text: c.anchor?.text, kind: c.anchor?.pdf?.kind, page: c.anchor?.pdf?.page, replies: (c.replies || []).length, resolved: !!c.resolved, collapsed: collapsed.has(c.id) }))
  });
  }
})();
