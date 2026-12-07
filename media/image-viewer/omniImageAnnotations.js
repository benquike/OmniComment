(function () {
  'use strict';

  function isImageRoute() {
    if (window.__OMNI_IMAGE_FORCE__) return true;
    const meta = document.getElementById('office-configs');
    if (!meta) return false;
    try {
      const parsed = JSON.parse(meta.getAttribute('data-config') || '{}');
      return parsed.route === 'image' || parsed.route === 'svg';
    } catch {
      return false;
    }
  }

  function boot() {
    if (!isImageRoute() || document.getElementById('omni-image-panel')) {
      return;
    }

    const webviewId = 'omni-image-' + Math.random().toString(36).slice(2, 10);
    let documentUri = '';
    let author = 'Reviewer';
    let comments = [];
    let focusedId = null;
    let draft = null; // { rect: { x, y, w, h }, kind }
    let replyState = null; // { commentId, targetId }
    let editState = null;
    let markMode = false;
    let markShape = 'rect'; // 'rect' | 'circle' | 'arrow'
    let penMode = false;
    let eraserMode = false;
    let configOpen = false;
    let showResolved = true;
    let uiStyle = 'default';
    let widthMode = 'standard';
    let fontSize = 12;
    let voiceEnabled = true;
    let hostConnected = false;
    let hostVoiceRecording = false;
    let mediaRec = null;
    let recStream = null;
    let recChunks = [];
    let recStart = 0;
    const collapsed = new Set();

    const STYLES = [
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

    function getVsCodeApi() {
      if (window.__omniVscodeApi) return window.__omniVscodeApi;
      if (typeof window.acquireVsCodeApi === 'function') {
        try {
          window.__omniVscodeApi = window.acquireVsCodeApi();
          return window.__omniVscodeApi;
        } catch {}
      }
      return null;
    }

    function send(command, payload) {
      const api = getVsCodeApi();
      if (api) {
        api.postMessage({ type: 'omniCommand', content: [command, payload] });
      }
    }

    function escapeHtml(s) {
      return String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function renderBodyWithMath(text) {
      const blocks = [];
      let raw = String(text || '');
      raw = raw.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex) => {
        const idx = blocks.length;
        blocks.push('<span class="omni-math-block">' + escapeHtml(tex.trim()) + '</span>');
        return '@@IMG_MATH_' + idx + '@@';
      });
      raw = raw.replace(/\$([^$\n]+?)\$/g, (_m, tex) => {
        const idx = blocks.length;
        blocks.push('<span class="omni-math-inline">' + escapeHtml(tex.trim()) + '</span>');
        return '@@IMG_MATH_' + idx + '@@';
      });
      let html = escapeHtml(raw).replace(/\n/g, '<br>');
      html = html.replace(/@@IMG_MATH_(\d+)@@/g, (_m, i) => blocks[Number(i)] || '');
      return html;
    }

    function generateId() {
      return 'img_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    }

    function formatRegionLabel(rect) {
      if (!rect) return 'Image region';
      const x = Math.round(rect.x * 100);
      const y = Math.round(rect.y * 100);
      const w = Math.round(rect.w * 100);
      const h = Math.round(rect.h * 100);
      return `Region (${x}%, ${y}% · ${w}%×${h}%)`;
    }

    function renderVoiceHtml(voice) {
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
        '<div class="omni-image-voice-card">' +
        '<span>🎙 ' + dur + '</span>' +
        '<audio controls preload="metadata" class="omni-image-voice-player" src="' + escapeHtml(url) + '"></audio>' +
        '</div>'
      );
    }

    document.body.classList.add('omni-image-active');

    const overlay = document.createElement('div');
    overlay.id = 'omni-image-overlay';
    document.body.appendChild(overlay);

    const panel = document.createElement('div');
    panel.id = 'omni-image-panel';
    panel.className = 'is-disconnected';
    try {
      if (localStorage.getItem('omnicomment.image.panelHidden') === '1') {
        panel.classList.add('is-hidden');
        document.body.classList.add('omni-image-panel-hidden');
      }
    } catch {}
    panel.innerHTML =
      '<div class="omni-image-panel__header">' +
      '<span class="omni-image-panel__title">💬 Comments <span class="omni-image-count"></span></span>' +
      '<button type="button" class="omni-image-btn" data-action="toggle-mark" data-shape="rect" title="Mark a rectangle region (or Alt+drag)">▭</button>' +
      '<button type="button" class="omni-image-btn" data-action="toggle-mark" data-shape="circle" title="Mark a circle/oval region">⭕</button>' +
      '<button type="button" class="omni-image-btn" data-action="toggle-mark" data-shape="arrow" title="Draw an arrow callout">↗</button>' +
      '<button type="button" class="omni-image-btn" data-action="toggle-pen" title="Draw with stylus / pen on image">✒ Pen</button>' +
      '<button type="button" class="omni-image-btn" data-action="toggle-eraser" title="Erase ink annotations on image">🩹</button>' +
      '<button type="button" class="omni-image-btn" data-action="toggle-resolved" title="Show or hide resolved comments">✓</button>' +
      '<button type="button" class="omni-image-btn" data-action="cycle-style" title="Cycle UI style preset">◐</button>' +
      '<button type="button" class="omni-image-btn" data-action="toggle-config" title="Configure comment box UI">⚙</button>' +
      '<button type="button" class="omni-image-btn" data-action="toggle-collapse-all" title="Collapse or expand all comments">▾ All</button>' +
      '<button type="button" class="omni-image-btn" data-action="toggle-panel" title="Hide comments">⇥</button>' +
      '</div>' +
      '<div id="omni-image-config-popover" class="omni-image-config-popover" hidden></div>' +
      '<div class="omni-image-warning">⚠ Connecting to OmniComment...</div>' +
      '<div class="omni-image-panel__cards"></div>';
    document.body.appendChild(panel);
    const cardsEl = panel.querySelector('.omni-image-panel__cards');

    function findPrimaryImageElement() {
      const root = document.getElementById('root') || document.body;
      const imgs = Array.from(root.querySelectorAll('img, svg'));
      let best = null;
      let bestArea = 0;
      for (const el of imgs) {
        if (el.closest('#omni-image-panel') || el.closest('#omni-image-overlay')) continue;
        const r = el.getBoundingClientRect();
        const area = r.width * r.height;
        if (r.width >= 32 && r.height >= 32 && area > bestArea) {
          best = el;
          bestArea = area;
        }
      }
      return best;
    }

    function syncOverlayBounds() {
      const target = findPrimaryImageElement();
      if (!target) {
        overlay.style.display = 'none';
        return null;
      }
      const r = target.getBoundingClientRect();
      overlay.style.display = 'block';
      overlay.style.left = Math.round(r.left) + 'px';
      overlay.style.top = Math.round(r.top) + 'px';
      overlay.style.width = Math.round(r.width) + 'px';
      overlay.style.height = Math.round(r.height) + 'px';
      overlay.classList.toggle('is-mark-mode', markMode);
      overlay.classList.toggle('is-pen-mode', penMode);
      return r;
    }

    function renderRegions() {
      const bounds = syncOverlayBounds();
      overlay.innerHTML = '';
      if (!bounds) return;
      const visible = comments.filter(c => showResolved || !c.resolved);
      visible.forEach((c, idx) => {
        const strokes = c.anchor?.strokes;
        if (Array.isArray(strokes) && strokes.length) {
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('class', 'omni-image-ink-svg');
          svg.setAttribute('viewBox', '0 0 1000 1000');
          svg.setAttribute('preserveAspectRatio', 'none');
          for (const s of strokes) {
            const pts = s.points || [];
            if (!pts.length) continue;
            const d = pts.map((p, i) => (i === 0 ? 'M ' : 'L ') + (p.x * 1000).toFixed(1) + ' ' + (p.y * 1000).toFixed(1)).join(' ');
            const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            p.setAttribute('class', 'omni-image-ink-path');
            p.setAttribute('stroke', s.color || '#ef4444');
            p.setAttribute('stroke-width', String((s.width || 2.5) * 1.5));
            p.setAttribute('d', d);
            svg.appendChild(p);
          }
          overlay.appendChild(svg);
        }
        const rect = c.anchor?.image?.rect;
        if (!rect) return;
        const shape = c.anchor?.image?.shape || 'rect';
        if (shape === 'arrow' && c.anchor?.image?.arrow) {
          const ar = c.anchor.image.arrow;
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('class', 'omni-image-arrow-svg');
          svg.setAttribute('viewBox', '0 0 1000 1000');
          svg.setAttribute('preserveAspectRatio', 'none');
          const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
          const marker = document.createElementNS('http://www.w3.org/2000/svg', 'marker');
          const mid = 'omni-ah-' + c.id.replace(/[^a-zA-Z0-9_-]/g, '');
          marker.setAttribute('id', mid);
          marker.setAttribute('markerWidth', '10');
          marker.setAttribute('markerHeight', '10');
          marker.setAttribute('refX', '7');
          marker.setAttribute('refY', '3.5');
          marker.setAttribute('orient', 'auto');
          const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
          poly.setAttribute('points', '0 0, 8 3.5, 0 7');
          poly.setAttribute('fill', '#3b82f6');
          marker.appendChild(poly);
          defs.appendChild(marker);
          svg.appendChild(defs);
          const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
          line.setAttribute('x1', (ar.x1 * 1000).toFixed(1));
          line.setAttribute('y1', (ar.y1 * 1000).toFixed(1));
          line.setAttribute('x2', (ar.x2 * 1000).toFixed(1));
          line.setAttribute('y2', (ar.y2 * 1000).toFixed(1));
          line.setAttribute('stroke', '#3b82f6');
          line.setAttribute('stroke-width', '5');
          line.setAttribute('marker-end', 'url(#' + mid + ')');
          svg.appendChild(line);
          overlay.appendChild(svg);
        }
        const box = document.createElement('div');
        box.className = 'omni-image-region' + (shape === 'circle' ? ' is-circle' : '') + (c.id === focusedId ? ' is-focused' : '');
        box.setAttribute('data-comment-id', c.id);
        box.setAttribute('data-shape', shape);
        box.setAttribute('data-hl-color', c.highlightColor || 'yellow');
        box.style.left = (rect.x * 100).toFixed(2) + '%';
        box.style.top = (rect.y * 100).toFixed(2) + '%';
        box.style.width = (rect.w * 100).toFixed(2) + '%';
        box.style.height = (rect.h * 100).toFixed(2) + '%';
        const pin = document.createElement('span');
        pin.className = 'omni-image-region__pin';
        pin.textContent = String(idx + 1);
        box.appendChild(pin);
        box.addEventListener('click', ev => {
          ev.stopPropagation();
          focusedId = c.id;
          collapsed.delete(c.id);
          panel.classList.remove('is-hidden');
          document.body.classList.remove('omni-image-panel-hidden');
          render();
        });
        overlay.appendChild(box);
      });
    }

    // Drag-to-mark a region OR draw stylus ink on the image
    let dragState = null;
    let inkState = null;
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

    function beginInk(e, bounds) {
      const x = Math.max(0, Math.min(1, (e.clientX - bounds.left) / bounds.width));
      const y = Math.max(0, Math.min(1, (e.clientY - bounds.top) / bounds.height));
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'omni-image-ink-svg');
      svg.setAttribute('viewBox', '0 0 1000 1000');
      svg.setAttribute('preserveAspectRatio', 'none');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', 'omni-image-ink-path');
      path.setAttribute('stroke', '#ef4444');
      path.setAttribute('stroke-width', '3.5');
      path.setAttribute('d', 'M ' + (x * 1000).toFixed(1) + ' ' + (y * 1000).toFixed(1));
      svg.appendChild(path);
      overlay.appendChild(svg);
      inkState = { bounds, svg, path, points: [{ x, y }], pointerId: e.pointerId };
      try { overlay.setPointerCapture(e.pointerId); } catch {}
    }

    function beginDrag(clientX, clientY) {
      const bounds = syncOverlayBounds();
      if (!bounds || bounds.width < 10 || bounds.height < 10) return false;
      const x = Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width));
      const y = Math.max(0, Math.min(1, (clientY - bounds.top) / bounds.height));
      const dragBox = document.createElement('div');
      dragBox.className = 'omni-image-drag-box';
      overlay.appendChild(dragBox);
      dragState = { startX: x, startY: y, curX: x, curY: y, bounds, dragBox };
      return true;
    }

    function updateDrag(clientX, clientY) {
      if (!dragState) return;
      const { startX, startY, bounds, dragBox } = dragState;
      const x = Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width));
      const y = Math.max(0, Math.min(1, (clientY - bounds.top) / bounds.height));
      dragState.curX = x;
      dragState.curY = y;
      const left = Math.min(startX, x);
      const top = Math.min(startY, y);
      const width = Math.abs(x - startX);
      const height = Math.abs(y - startY);
      dragBox.style.left = (left * 100).toFixed(2) + '%';
      dragBox.style.top = (top * 100).toFixed(2) + '%';
      dragBox.style.width = (width * 100).toFixed(2) + '%';
      dragBox.style.height = (height * 100).toFixed(2) + '%';
    }

    function endDrag() {
      if (!dragState) return;
      const { startX, startY, curX, curY, dragBox } = dragState;
      dragBox.remove();
      dragState = null;
      const rect = {
        x: Number(Math.min(startX, curX).toFixed(4)),
        y: Number(Math.min(startY, curY).toFixed(4)),
        w: Number(Math.abs(curX - startX).toFixed(4)),
        h: Number(Math.abs(curY - startY).toFixed(4))
      };
      if (rect.w < 0.01 && rect.h < 0.01) return;
      const shape = markMode ? markShape : 'rect';
      const arrow = shape === 'arrow' ? { x1: startX, y1: startY, x2: curX, y2: curY } : undefined;
      markMode = false;
      draft = { rect, shape, arrow, kind: 'comment' };
      panel.classList.remove('is-hidden');
      document.body.classList.remove('omni-image-panel-hidden');
      render();
      cardsEl.querySelector('#omni-image-draft-input')?.focus();
    }

    function eraseInkNear(nx, ny) {
      const before = comments.length;
      comments = comments.filter(c => {
        if (c.kind !== 'ink' || !Array.isArray(c.anchor?.strokes)) return true;
        return !c.anchor.strokes.some(s =>
          (s.points || []).some(pt => Math.hypot(pt.x - nx, pt.y - ny) < 0.05)
        );
      });
      if (comments.length !== before) {
        save();
        render();
      }
    }

    document.addEventListener('pointerdown', e => {
      if (e.target?.closest?.('#omni-image-panel') || e.target?.closest?.('.omni-image-region')) return;
      const isStylus = isStylusPointer(e);
      if (!isStylus && !penMode && !markMode && !eraserMode && !e.altKey && !e.shiftKey) return;
      const bounds = syncOverlayBounds();
      if (!bounds) return;
      if (
        e.clientX < bounds.left ||
        e.clientX > bounds.right ||
        e.clientY < bounds.top ||
        e.clientY > bounds.bottom
      ) {
        return;
      }
      e.preventDefault();
      if (eraserMode) {
        const nx = (e.clientX - bounds.left) / bounds.width;
        const ny = (e.clientY - bounds.top) / bounds.height;
        eraseInkNear(nx, ny);
      } else if (isStylus || penMode) {
        beginInk(e, bounds);
      } else {
        beginDrag(e.clientX, e.clientY);
      }
    });

    document.addEventListener('pointermove', e => {
      if (inkState) {
        if (e.cancelable) e.preventDefault();
        const { bounds, path, points } = inkState;
        const x = Math.max(0, Math.min(1, (e.clientX - bounds.left) / bounds.width));
        const y = Math.max(0, Math.min(1, (e.clientY - bounds.top) / bounds.height));
        points.push({ x, y });
        path.setAttribute('d', points.map((p, i) => (i === 0 ? 'M ' : 'L ') + (p.x * 1000).toFixed(1) + ' ' + (p.y * 1000).toFixed(1)).join(' '));
        return;
      }
      if (dragState) updateDrag(e.clientX, e.clientY);
    }, { capture: true, passive: false });

    const finishPointer = () => {
      if (inkState) {
        const { svg, points, pointerId } = inkState;
        inkState = null;
        try { overlay.releasePointerCapture(pointerId); } catch {}
        svg.remove();
        if (points.length) {
          const xs = points.map(p => p.x), ys = points.map(p => p.y);
          const minX = Math.min(...xs), minY = Math.min(...ys);
          const rect = { x: minX, y: minY, w: Math.max(0.02, Math.max(...xs) - minX), h: Math.max(0.02, Math.max(...ys) - minY) };
          const c = {
            id: generateId(),
            kind: 'ink',
            highlightColor: 'pink',
            anchor: {
              text: '[Ink annotation on image]',
              startLine: 0, startChar: 0, endLine: 0, endChar: 0,
              image: { rect },
              strokes: [{ color: '#ef4444', width: 2.5, tool: 'pen', points }]
            },
            content: '',
            author,
            createdAt: new Date().toISOString()
          };
          comments.push(c);
          focusedId = c.id;
          save();
          render();
        }
        return;
      }
      if (dragState) endDrag();
    };
    document.addEventListener('pointerup', finishPointer);
    document.addEventListener('pointercancel', finishPointer);

    window.addEventListener('resize', () => renderRegions());
    const mo = new MutationObserver(muts => {
      const relevant = muts.some(
        m => !m.target?.closest?.('#omni-image-overlay, #omni-image-panel, #omni-icon-hint')
      );
      if (relevant) renderRegions();
    });
    mo.observe(document.body, { childList: true, subtree: true });

    function save() {
      send('omnicomment.imageSaveComments', { uri: documentUri, comments });
    }

    function renderConfigPopover() {
      const pop = document.getElementById('omni-image-config-popover');
      if (!pop) return;
      pop.hidden = !configOpen;
      if (!configOpen) return;
      pop.innerHTML =
        '<div><div class="omni-image-cfg-lbl">UI Style</div><div class="omni-image-cfg-seg">' +
        [['default', 'Default'], ['google-docs', 'Docs'], ['notion', 'Notion'], ['github', 'GitHub'], ['sticky-note', 'Sticky'], ['glass', 'Glass']].map(
          ([v, l]) => '<button type="button" class="omni-image-btn' + (uiStyle === v ? ' is-active' : '') + '" data-action="cfg-set" data-cfg-key="uiStyle" data-cfg-val="' + v + '">' + l + '</button>'
        ).join('') +
        '</div></div>' +
        '<div><div class="omni-image-cfg-lbl">Width</div><div class="omni-image-cfg-seg">' +
        [['compact', 'Compact'], ['standard', 'Standard'], ['wide', 'Wide']].map(
          ([v, l]) => '<button type="button" class="omni-image-btn' + (widthMode === v ? ' is-active' : '') + '" data-action="cfg-set" data-cfg-key="widthMode" data-cfg-val="' + v + '">' + l + '</button>'
        ).join('') +
        '</div></div>' +
        '<div class="omni-image-cfg-row">' +
        '<label><input type="checkbox" data-action="cfg-toggle" data-cfg-key="showResolved"' + (showResolved ? ' checked' : '') + ' /> Resolved</label>' +
        '<label><input type="checkbox" data-action="cfg-toggle" data-cfg-key="voiceEnabled"' + (voiceEnabled ? ' checked' : '') + ' /> Voice</label>' +
        '</div>';
    }

    function render() {
      const visible = comments.filter(c => showResolved || !c.resolved);
      const countEl = panel.querySelector('.omni-image-count');
      if (countEl) countEl.textContent = visible.length ? '(' + visible.length + ')' : '';
      panel.setAttribute('data-omni-style', uiStyle);
      document.documentElement.style.setProperty('--omni-image-panel-width', (widthMode === 'compact' ? 260 : widthMode === 'wide' ? 380 : 300) + 'px');
      panel.style.fontSize = fontSize + 'px';
      panel.querySelectorAll('[data-action="toggle-mark"]').forEach(b => {
        b.classList.toggle('is-active', markMode && b.getAttribute('data-shape') === markShape);
      });
      const penBtn = panel.querySelector('[data-action="toggle-pen"]');
      if (penBtn) penBtn.classList.toggle('is-active', penMode);
      const eraserBtn = panel.querySelector('[data-action="toggle-eraser"]');
      if (eraserBtn) eraserBtn.classList.toggle('is-active', eraserMode);
      if (penBtn) penBtn.classList.toggle('is-active', penMode);
      renderConfigPopover();
      const toggleBtn = panel.querySelector('[data-action="toggle-panel"]');
      if (toggleBtn) {
        const isHidden = panel.classList.contains('is-hidden');
        toggleBtn.textContent = isHidden ? '⇤' : '⇥';
        toggleBtn.title = isHidden ? 'Show comments' : 'Hide comments';
      }
      const collapseAllBtn = panel.querySelector('[data-action="toggle-collapse-all"]');
      if (collapseAllBtn) {
        const allCol = comments.length > 0 && comments.every(c => collapsed.has(c.id));
        collapseAllBtn.textContent = allCol ? '▸ All' : '▾ All';
      }

      let html = '';
      if (draft) {
        html +=
          '<div class="omni-image-card is-focused" data-comment-id="__draft">' +
          '<div class="omni-image-quote">▭ ' + escapeHtml(formatRegionLabel(draft.rect)) + '</div>' +
          '<textarea id="omni-image-draft-input" rows="3" placeholder="Comment on this image region… (Ctrl+Enter to save)"></textarea>' +
          (draft.voice ? renderVoiceHtml(draft.voice) : '') +
          '<div class="omni-image-composer__actions">' +
          (voiceEnabled ? '<button type="button" class="omni-image-btn" data-action="image-voice-rec" title="Record voice for this comment">' + (mediaRec || hostVoiceRecording ? '⏹ Stop' : '🎙 Record') + '</button>' : '') +
          '<button type="button" class="omni-image-btn" data-action="cancel-draft">Cancel</button>' +
          '<button type="button" class="omni-image-btn is-primary" data-action="submit-draft">Comment</button>' +
          '</div></div>';
      }

      if (!visible.length && !draft) {
        html += '<div class="omni-image-empty">Click <strong>▭ Mark</strong> (or <strong>Alt+drag</strong> on the image) to mark a region and add a comment.</div>';
      }

      visible.forEach((c, idx) => {
        const isCol = collapsed.has(c.id);
        const hlColor = c.highlightColor || 'yellow';
        const replies = c.replies || [];
        html +=
          '<div class="omni-image-card' + (c.id === focusedId ? ' is-focused' : '') + (c.resolved ? ' is-resolved' : '') + '" data-comment-id="' + escapeHtml(c.id) + '">' +
          '<div class="omni-image-card__head" data-action="focus" data-comment-id="' + escapeHtml(c.id) + '">' +
          '<span class="omni-image-avatar">' + (idx + 1) + '</span>' +
          '<span class="omni-image-author">' + escapeHtml(c.author) + '</span>' +
          (c.resolved ? '<span class="omni-image-badge">Resolved</span>' : '') +
          '<span class="omni-image-actions">' +
          '<button class="omni-image-icon" data-action="reply" data-comment-id="' + escapeHtml(c.id) + '" title="Reply">↩</button>' +
          '<button class="omni-image-icon' + (Array.isArray(c.thumbsUp) && c.thumbsUp.includes(author) ? ' is-active' : '') + '" data-action="thumbs-up" data-comment-id="' + escapeHtml(c.id) + '" title="Thumbs up">👍' + (c.thumbsUp && c.thumbsUp.length ? ' ' + c.thumbsUp.length : '') + '</button>' +
          '<button class="omni-image-icon" data-action="edit" data-comment-id="' + escapeHtml(c.id) + '" title="Edit">✎</button>' +
          '<button class="omni-image-icon" data-action="resolve" data-comment-id="' + escapeHtml(c.id) + '" title="' + (c.resolved ? 'Reopen' : 'Resolve') + '">' + (c.resolved ? '↺' : '✓') + '</button>' +
          '<button class="omni-image-icon" data-action="delete" data-comment-id="' + escapeHtml(c.id) + '" title="Delete">🗑</button>' +
          '<button class="omni-image-icon" data-action="collapse" data-comment-id="' + escapeHtml(c.id) + '" title="Collapse">' + (isCol ? '▸' : '▾') + '</button>' +
          '</span></div>';
        if (!isCol) {
          html += '<div class="omni-image-quote">▭ ' + escapeHtml(formatRegionLabel(c.anchor?.image?.rect)) + '</div>';
          if (editState && editState.commentId === c.id) {
            html +=
              '<textarea id="omni-image-edit-input" rows="2">' + escapeHtml(editState.draftText) + '</textarea>' +
              '<div class="omni-image-composer__actions">' +
              '<button type="button" class="omni-image-btn" data-action="cancel-edit">Cancel</button>' +
              '<button type="button" class="omni-image-btn is-primary" data-action="save-edit" data-comment-id="' + escapeHtml(c.id) + '">Save</button></div>';
          } else if (c.content) {
            html += '<div class="omni-image-body">' + renderBodyWithMath(c.content) + '</div>';
          }
          html += renderVoiceHtml(c.voice);
          html +=
            '<div class="omni-image-color-row">' +
            ['yellow', 'green', 'blue', 'pink', 'purple']
              .map(col => '<button type="button" class="omni-image-color-dot is-' + col + (hlColor === col ? ' is-active' : '') + '" data-action="set-hl-color" data-comment-id="' + escapeHtml(c.id) + '" data-color="' + col + '" title="Highlight color: ' + col + '"></button>')
              .join('') +
            '</div>';
          if (replies.length) {
            html += '<div class="omni-image-replies">';
            for (const r of replies) {
              const quoteTarget = r.inReplyTo ? (r.inReplyTo === c.id ? c : replies.find(x => x.id === r.inReplyTo)) : null;
              html +=
                '<div><div style="display:flex;align-items:center;gap:6px;"><strong>' + escapeHtml(r.author) + '</strong>' +
                '<button class="omni-image-icon" data-action="reply" data-comment-id="' + escapeHtml(c.id) + '" data-reply-to="' + escapeHtml(r.id) + '" title="Reply to this message">↩</button></div>' +
                (quoteTarget ? '<div class="omni-image-reply-quote">Replying to @' + escapeHtml(quoteTarget.author) + '</div>' : '') +
                '<div class="omni-image-body">' + renderBodyWithMath(r.content) + '</div>' +
                renderVoiceHtml(r.voice) + '</div>';
            }
            html += '</div>';
          }
          if (replyState && replyState.commentId === c.id) {
            html +=
              '<div style="margin-top:6px"><textarea id="omni-image-reply-input" rows="2" placeholder="Reply…"></textarea>' +
              (replyState.voice ? renderVoiceHtml(replyState.voice) : '') +
              '<div class="omni-image-composer__actions">' +
              (voiceEnabled ? '<button type="button" class="omni-image-btn" data-action="image-reply-voice-rec" data-comment-id="' + escapeHtml(c.id) + '" title="Record voice for this reply">' + (mediaRec || hostVoiceRecording ? '⏹ Stop' : '🎙') + '</button>' : '') +
              '<button type="button" class="omni-image-btn" data-action="cancel-reply">Cancel</button>' +
              '<button type="button" class="omni-image-btn is-primary" data-action="submit-reply" data-comment-id="' + escapeHtml(c.id) + '">Reply</button></div></div>';
          }
        }
        html += '</div>';
      });

      cardsEl.innerHTML = html;
      renderRegions();
    }

    panel.addEventListener('click', e => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const act = btn.getAttribute('data-action');
      const id = btn.getAttribute('data-comment-id');
      switch (act) {
        case 'toggle-mark': {
          const shape = btn.getAttribute('data-shape') || 'rect';
          if (markMode && markShape === shape) {
            markMode = false;
          } else {
            markShape = shape;
            markMode = true;
            penMode = false;
            eraserMode = false;
          }
          render();
          return;
        }
        case 'toggle-pen':
          penMode = !penMode;
          if (penMode) { markMode = false; eraserMode = false; }
          render();
          return;
        case 'toggle-eraser':
          eraserMode = !eraserMode;
          if (eraserMode) { markMode = false; penMode = false; }
          render();
          return;
        case 'toggle-config':
          configOpen = !configOpen;
          render();
          return;
        case 'cfg-set': {
          const key = btn.getAttribute('data-cfg-key');
          const val = btn.getAttribute('data-cfg-val');
          if (key === 'uiStyle' && val) uiStyle = val;
          if (key === 'widthMode' && val) widthMode = val;
          send('omnicomment.saveCommentBoxConfig', { [key]: val });
          render();
          return;
        }
        case 'cfg-toggle': {
          const key = btn.getAttribute('data-cfg-key');
          const checked = Boolean(btn.checked);
          if (key === 'showResolved') showResolved = checked;
          if (key === 'voiceEnabled') voiceEnabled = checked;
          send('omnicomment.saveCommentBoxConfig', { [key]: checked });
          render();
          return;
        }
        case 'thumbs-up': {
          const item = comments.find(c => c.id === id);
          if (item) {
            item.thumbsUp = Array.isArray(item.thumbsUp) ? item.thumbsUp : [];
            const i = item.thumbsUp.indexOf(author);
            if (i >= 0) item.thumbsUp.splice(i, 1);
            else item.thumbsUp.push(author);
            save();
            render();
          }
          return;
        }
        case 'toggle-panel': {
          const isHidden = panel.classList.toggle('is-hidden');
          document.body.classList.toggle('omni-image-panel-hidden', isHidden);
          try { localStorage.setItem('omnicomment.image.panelHidden', isHidden ? '1' : '0'); } catch {}
          render();
          return;
        }
        case 'toggle-resolved':
          showResolved = !showResolved;
          render();
          return;
        case 'cycle-style':
          uiStyle = STYLES[(STYLES.indexOf(uiStyle) + 1) % STYLES.length];
          render();
          return;
        case 'toggle-collapse-all': {
          const allCol = comments.length > 0 && comments.every(c => collapsed.has(c.id));
          if (allCol) collapsed.clear();
          else comments.forEach(c => collapsed.add(c.id));
          render();
          return;
        }
        case 'collapse':
          collapsed.has(id) ? collapsed.delete(id) : collapsed.add(id);
          render();
          return;
        case 'focus':
          if (e.target.closest('.omni-image-actions')) return;
          focusedId = id;
          collapsed.delete(id);
          render();
          return;
        case 'cancel-draft':
          draft = null;
          render();
          return;
        case 'submit-draft': {
          const val = (cardsEl.querySelector('#omni-image-draft-input')?.value || '').trim();
          if ((!val && !draft?.voice) || !draft) return;
          const c = {
            id: generateId(),
            kind: 'comment',
            highlightColor: 'yellow',
            anchor: {
              text: '[' + formatRegionLabel(draft.rect) + ']',
              startLine: 0,
              startChar: 0,
              endLine: 0,
              endChar: 0,
              image: {
                rect: draft.rect,
                ...(draft.shape && draft.shape !== 'rect' ? { shape: draft.shape } : {}),
                ...(draft.arrow ? { arrow: draft.arrow } : {})
              }
            },
            content: val,
            ...(draft.voice ? { voice: draft.voice } : {}),
            author,
            createdAt: new Date().toISOString()
          };
          comments.push(c);
          focusedId = c.id;
          draft = null;
          save();
          render();
          return;
        }
        case 'image-voice-rec': {
          if (hostVoiceRecording) {
            send('omnicomment.hostVoiceRecord', { action: 'stop', target: 'image', webviewId, uri: documentUri });
            return;
          }
          if (mediaRec && mediaRec.state !== 'inactive') {
            mediaRec.stop();
            return;
          }
          const startHost = () => send('omnicomment.hostVoiceRecord', { action: 'start', target: 'image', webviewId, uri: documentUri });
          if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
            startHost();
            return;
          }
          navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
            recStream = stream;
            const mimeType = MediaRecorder.isTypeSupported?.('audio/webm') ? 'audio/webm' : 'audio/ogg';
            recChunks = [];
            recStart = Date.now();
            let transcript = '';
            let speechRec = null;
            const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
            if (SpeechRec) {
              try {
                speechRec = new SpeechRec();
                speechRec.lang = navigator.language || 'en-US';
                speechRec.continuous = true;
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
            mediaRec = new MediaRecorder(stream, { mimeType });
            mediaRec.ondataavailable = ev => { if (ev.data && ev.data.size > 0) recChunks.push(ev.data); };
            mediaRec.onstop = () => {
              if (speechRec) { try { speechRec.stop(); } catch {} }
              if (recStream) recStream.getTracks().forEach(t => t.stop());
              const durationSec = Math.max(0.1, Number(((Date.now() - recStart) / 1000).toFixed(1)));
              const blob = new Blob(recChunks, { type: mimeType });
              mediaRec = null;
              const fr = new FileReader();
              fr.onloadend = () => {
                if (draft) {
                  draft.voice = { audioUrl: String(fr.result || ''), mimeType, durationSec, ...(transcript ? { transcript } : {}) };
                  render();
                }
              };
              fr.readAsDataURL(blob);
            };
            mediaRec.start();
            render();
          }).catch(startHost);
          return;
        }
        case 'resolve': {
          const item = comments.find(c => c.id === id);
          if (item) {
            item.resolved = !item.resolved;
            save();
            render();
          }
          return;
        }
        case 'delete':
          comments = comments.filter(c => c.id !== id);
          save();
          render();
          return;
        case 'reply':
          collapsed.delete(id);
          replyState = { commentId: id, targetId: btn.getAttribute('data-reply-to') || null };
          render();
          cardsEl.querySelector('#omni-image-reply-input')?.focus();
          return;
        case 'cancel-reply':
          replyState = null;
          render();
          return;
        case 'image-reply-voice-rec': {
          if (hostVoiceRecording) {
            send('omnicomment.hostVoiceRecord', { action: 'stop', target: 'image', webviewId, uri: documentUri });
            return;
          }
          const startHost = () => send('omnicomment.hostVoiceRecord', { action: 'start', target: 'image', webviewId, uri: documentUri });
          if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
            startHost();
            return;
          }
          navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
            recStream = stream;
            const mimeType = MediaRecorder.isTypeSupported?.('audio/webm') ? 'audio/webm' : 'audio/ogg';
            recChunks = []; recStart = Date.now();
            let transcript = '';
            let speechRec = null;
            const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
            if (SpeechRec) {
              try {
                speechRec = new SpeechRec();
                speechRec.lang = navigator.language || 'en-US';
                speechRec.continuous = true;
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
            mediaRec = new MediaRecorder(stream, { mimeType });
            mediaRec.ondataavailable = ev => { if (ev.data && ev.data.size > 0) recChunks.push(ev.data); };
            mediaRec.onstop = () => {
              if (speechRec) { try { speechRec.stop(); } catch {} }
              if (recStream) recStream.getTracks().forEach(t => t.stop());
              const durationSec = Math.max(0.1, Number(((Date.now() - recStart) / 1000).toFixed(1)));
              const blob = new Blob(recChunks, { type: mimeType });
              mediaRec = null;
              const fr = new FileReader();
              fr.onloadend = () => {
                if (replyState) {
                  replyState.voice = { audioUrl: String(fr.result || ''), mimeType, durationSec, ...(transcript ? { transcript } : {}) };
                  render();
                }
              };
              fr.readAsDataURL(blob);
            };
            mediaRec.start();
            render();
          }).catch(startHost);
          return;
        }
        case 'submit-reply': {
          const val = (cardsEl.querySelector('#omni-image-reply-input')?.value || '').trim();
          const item = comments.find(c => c.id === id);
          if ((!val && !replyState?.voice) || !item) return;
          item.replies = item.replies || [];
          item.replies.push({
            id: generateId(),
            content: val,
            ...(replyState?.voice ? { voice: replyState.voice } : {}),
            ...(replyState?.targetId ? { inReplyTo: replyState.targetId } : {}),
            author,
            createdAt: new Date().toISOString()
          });
          replyState = null;
          save();
          render();
          return;
        }
        case 'edit': {
          const item = comments.find(c => c.id === id);
          if (!item) return;
          editState = { commentId: id, draftText: item.content || '' };
          render();
          cardsEl.querySelector('#omni-image-edit-input')?.focus();
          return;
        }
        case 'cancel-edit':
          editState = null;
          render();
          return;
        case 'save-edit': {
          const item = comments.find(c => c.id === id);
          const val = (cardsEl.querySelector('#omni-image-edit-input')?.value || '').trim();
          if (!item || !val) return;
          item.content = val;
          editState = null;
          save();
          render();
          return;
        }
        case 'set-hl-color': {
          const item = comments.find(c => c.id === id);
          const color = btn.getAttribute('data-color');
          if (item && color) {
            item.highlightColor = color;
            save();
            render();
          }
          return;
        }
      }
    });

    panel.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && e.target.id === 'omni-image-draft-input') {
        e.preventDefault();
        cardsEl.querySelector('[data-action="submit-draft"]')?.click();
      }
    });

    function onSetComments(payload) {
      if (!payload) return;
      const mine = payload.webviewId ? payload.webviewId === webviewId : !documentUri || payload.uri === documentUri;
      if (!mine) return;
      if (payload.hostVoiceEvent) {
        const ev = payload.hostVoiceEvent;
        if (ev.status === 'recording') hostVoiceRecording = true;
        else {
          hostVoiceRecording = false;
          if (ev.status === 'stopped' && ev.clip) {
            if (draft) draft.voice = ev.clip;
            else if (replyState) replyState.voice = ev.clip;
          }
        }
        render();
        return;
      }
      hostConnected = true;
      clearInterval(helloTimer);
      panel.classList.remove('is-disconnected');
      if (payload.uri) documentUri = payload.uri;
      if (payload.author) author = payload.author;
      if (payload.commentBoxConfig) {
        if (typeof payload.commentBoxConfig.voiceEnabled === 'boolean') voiceEnabled = payload.commentBoxConfig.voiceEnabled;
        if (typeof payload.commentBoxConfig.showResolved === 'boolean') showResolved = payload.commentBoxConfig.showResolved;
        if (STYLES.includes(payload.commentBoxConfig.uiStyle)) uiStyle = payload.commentBoxConfig.uiStyle;
      }
      comments = Array.isArray(payload.comments) ? payload.comments.filter(c => c.anchor && c.anchor.image) : [];
      render();
    }

    window.addEventListener('message', event => {
      const data = event?.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'omniSetComments') onSetComments(data.content || data);
      else if (data.type === 'omniFocusComment') {
        const p = data.content || data;
        if (p && p.uri === documentUri) {
          focusedId = p.commentId;
          collapsed.delete(p.commentId);
          render();
        }
      } else if (data.type === 'omniUpdateCommentBoxConfig') {
        const cfg = data.content || data;
        if (cfg && typeof cfg === 'object') {
          if (typeof cfg.voiceEnabled === 'boolean') voiceEnabled = cfg.voiceEnabled;
          if (typeof cfg.showResolved === 'boolean') showResolved = cfg.showResolved;
          if (STYLES.includes(cfg.uiStyle)) uiStyle = cfg.uiStyle;
          render();
        }
      } else if (data.type === 'omniTriggerAddComment') {
        markMode = true;
        render();
      }
    });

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
        const btn = e.target?.closest?.('#omni-image-panel button[title], #omni-image-panel button[data-omni-hint]');
        if (btn) showHint(btn);
        else hideHint();
      });
      document.addEventListener('mouseout', e => {
        if (activeTarget && (!e.relatedTarget || !activeTarget.contains(e.relatedTarget))) hideHint();
      });
      document.addEventListener('mousedown', hideHint, true);
      window.addEventListener('scroll', hideHint, true);
    }

    const sayHello = () => send('omnicomment.imageHello', { webviewId, uri: documentUri || undefined });
    sayHello();
    const helloTimer = setInterval(() => {
      if (hostConnected) clearInterval(helloTimer);
      else sayHello();
    }, 500);

    render();

    window.__omniImageAnnotations = {
      getState: () => ({
        webviewId,
        documentUri,
        hostConnected,
        commentCount: comments.length,
        focusedId,
        markMode,
        penMode,
        configOpen,
        panelHidden: panel.classList.contains('is-hidden'),
        regionCount: overlay.querySelectorAll('.omni-image-region').length
      }),
      onSetComments,
      renderRegions
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
