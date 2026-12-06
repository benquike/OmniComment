(function () {
  'use strict';

  function isEpubRoute() {
    if (window.__OMNI_EPUB_FORCE__) return true;
    const meta = document.getElementById('office-configs');
    if (!meta) return false;
    try {
      const parsed = JSON.parse(meta.getAttribute('data-config') || '{}');
      return parsed.route === 'epub';
    } catch {
      return false;
    }
  }

  function boot() {
    if (!isEpubRoute() || document.getElementById('omni-epub-panel')) {
      return;
    }

    const webviewId = 'omni-epub-' + Math.random().toString(36).slice(2, 10);
    let documentUri = '';
    let author = 'Reader';
    let comments = [];
    let focusedId = null;
    let draft = null; // { text, href, occurrenceIndex, kind }
    let replyState = null; // { commentId, targetId, draftText }
    let editState = null; // { commentId, replyId, draftText }
    let showResolved = true;
    let kindFilter = 'all';
    let uiStyle = 'default';
    let widthMode = 'standard';
    let configOpen = false;
    let penMode = false;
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

    function snippet(s, max) {
      const flat = String(s || '').replace(/\s+/g, ' ').trim();
      return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
    }

    function renderBodyWithMath(text) {
      const blocks = [];
      let raw = String(text || '');
      raw = raw.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex) => {
        const idx = blocks.length;
        blocks.push('<span class="omni-math-block">' + escapeHtml(tex.trim()) + '</span>');
        return '@@EPUB_MATH_' + idx + '@@';
      });
      raw = raw.replace(/\$([^$\n]+?)\$/g, (_m, tex) => {
        const idx = blocks.length;
        blocks.push('<span class="omni-math-inline">' + escapeHtml(tex.trim()) + '</span>');
        return '@@EPUB_MATH_' + idx + '@@';
      });
      let html = escapeHtml(raw).replace(/\n/g, '<br>');
      html = html.replace(/@@EPUB_MATH_(\d+)@@/g, (_m, i) => blocks[Number(i)] || '');
      return html;
    }

    function generateId() {
      return 'epub_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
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
        '<div class="omni-epub-voice-card">' +
        '<span>🎙 ' + dur + '</span>' +
        '<audio controls preload="metadata" class="omni-epub-voice-player" src="' + escapeHtml(url) + '"></audio>' +
        '</div>'
      );
    }

    document.body.classList.add('omni-epub-active');

    const chipBar = document.createElement('div');
    chipBar.className = 'omni-epub-chipbar';
    chipBar.hidden = true;
    chipBar.innerHTML =
      '<button type="button" class="omni-epub-btn is-primary" data-action="chip-comment">💬 Comment</button>' +
      '<button type="button" class="omni-epub-btn" data-action="chip-highlight" title="Quick Highlight">🖍</button>' +
      '<button type="button" class="omni-epub-btn" data-action="chip-note" title="Add Note">📝 Note</button>' +
      '<button type="button" class="omni-epub-btn" data-action="chip-bookmark" title="Bookmark">🔖</button>';
    document.body.appendChild(chipBar);

    const panel = document.createElement('div');
    panel.id = 'omni-epub-panel';
    panel.className = 'is-disconnected';
    try {
      if (localStorage.getItem('omnicomment.epub.panelHidden') === '1') {
        panel.classList.add('is-hidden');
        document.body.classList.add('omni-epub-panel-hidden');
      }
    } catch {}
    panel.innerHTML =
      '<div class="omni-epub-panel__header">' +
      '<span class="omni-epub-panel__title">💬 Comments <span class="omni-epub-count"></span></span>' +
      '<button type="button" class="omni-epub-btn" data-action="cycle-kind" title="Filter by kind">All</button>' +
      '<button type="button" class="omni-epub-btn" data-action="toggle-resolved" title="Show/hide resolved">✓</button>' +
      '<button type="button" class="omni-epub-btn" data-action="cycle-style" title="Cycle UI style">◐</button>' +
      '<button type="button" class="omni-epub-btn" data-action="toggle-pen" title="Draw with stylus / pen on chapter">✒ Pen</button>' +
      '<button type="button" class="omni-epub-btn" data-action="toggle-config" title="Configure comment box UI">⚙</button>' +
      '<button type="button" class="omni-epub-btn" data-action="toggle-collapse-all" title="Collapse/expand all">▾ All</button>' +
      '<button type="button" class="omni-epub-btn" data-action="toggle-panel" title="Hide comments">⇥</button>' +
      '</div>' +
      '<div id="omni-epub-config-popover" class="omni-epub-config-popover" hidden></div>' +
      '<div class="omni-epub-warning">⚠ Connecting to OmniComment...</div>' +
      '<div class="omni-epub-panel__cards"></div>';
    document.body.appendChild(panel);
    const cardsEl = panel.querySelector('.omni-epub-panel__cards');

    let pendingSelection = null;

    function countOccurrence(haystack, needle, offset) {
      if (!needle) return 0;
      let idx = 0;
      let count = 0;
      while ((idx = haystack.indexOf(needle, idx)) !== -1 && idx < offset) {
        count++;
        idx += needle.length;
      }
      return count;
    }

    function getChapterHref(doc) {
      try {
        return doc.location?.pathname || doc.baseURI || '';
      } catch {
        return '';
      }
    }

    function handleIframeSelection(iframe, doc) {
      const sel = doc.getSelection?.();
      if (!sel || sel.isCollapsed) {
        chipBar.hidden = true;
        return;
      }
      const text = sel.toString().trim();
      if (!text) {
        chipBar.hidden = true;
        return;
      }
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      const frameRect = iframe.getBoundingClientRect();
      const fullText = doc.body?.innerText || doc.body?.textContent || '';
      const preRange = doc.createRange();
      preRange.selectNodeContents(doc.body);
      preRange.setEnd(range.startContainer, range.startOffset);
      const offset = preRange.toString().length;
      pendingSelection = {
        text,
        href: getChapterHref(doc),
        occurrenceIndex: countOccurrence(fullText, text, offset)
      };
      chipBar.style.left = Math.max(8, Math.round(frameRect.left + rect.left)) + 'px';
      chipBar.style.top = Math.max(8, Math.round(frameRect.top + rect.top - 36)) + 'px';
      chipBar.hidden = false;
    }

    function injectIframeStyles(doc) {
      if (!doc.head || doc.getElementById('omni-epub-iframe-style')) return;
      const st = doc.createElement('style');
      st.id = 'omni-epub-iframe-style';
      st.textContent =
        'mark.omni-epub-hl{background:rgba(255,212,0,.38);border-bottom:2px solid rgba(255,196,0,.9);border-radius:2px;cursor:pointer;padding:0 1px;}' +
        'mark.omni-epub-hl[data-hl-color="green"]{background:rgba(74,222,128,.34);border-bottom-color:#22c55e;}' +
        'mark.omni-epub-hl[data-hl-color="blue"]{background:rgba(96,165,250,.34);border-bottom-color:#3b82f6;}' +
        'mark.omni-epub-hl[data-hl-color="pink"]{background:rgba(244,114,182,.34);border-bottom-color:#ec4899;}' +
        'mark.omni-epub-hl[data-hl-color="purple"]{background:rgba(192,132,252,.34);border-bottom-color:#a855f7;}' +
        'mark.omni-epub-hl.is-focused{outline:2px solid #1a73e8;}' +
        'body.omni-epub-pen-mode{touch-action:none!important;user-select:none!important;cursor:crosshair!important;}' +
        'svg.omni-epub-ch-ink{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:9999;}';
      doc.head.appendChild(st);
    }

    function clearIframeHighlights(doc) {
      const marks = doc.querySelectorAll('mark.omni-epub-hl');
      for (const m of marks) {
        const parent = m.parentNode;
        if (!parent) continue;
        while (m.firstChild) parent.insertBefore(m.firstChild, m);
        parent.removeChild(m);
        parent.normalize();
      }
    }

    function highlightCommentsInDoc(doc) {
      if (!doc.body) return;
      doc.body.classList.toggle('omni-epub-pen-mode', penMode);
      doc.querySelectorAll('svg.omni-epub-ch-ink').forEach(s => s.remove());
      clearIframeHighlights(doc);
      const visible = comments.filter(c => showResolved || !c.resolved);
      const inkItems = visible.filter(c => Array.isArray(c.anchor?.strokes) && c.anchor.strokes.length);
      if (inkItems.length) {
        const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'omni-epub-ch-ink');
        svg.setAttribute('viewBox', '0 0 1000 1000');
        svg.setAttribute('preserveAspectRatio', 'none');
        for (const ic of inkItems) {
          for (const s of ic.anchor.strokes) {
            const pts = s.points || [];
            if (!pts.length) continue;
            const d = pts.map((p, i) => (i === 0 ? 'M ' : 'L ') + (p.x * 1000).toFixed(1) + ' ' + (p.y * 1000).toFixed(1)).join(' ');
            const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', d);
            path.setAttribute('fill', 'none');
            path.setAttribute('stroke', s.color || '#ef4444');
            path.setAttribute('stroke-width', String((s.width || 2.5) * 1.5));
            path.setAttribute('stroke-linecap', 'round');
            svg.appendChild(path);
          }
        }
        doc.body.appendChild(svg);
      }
      for (const c of visible) {
        const needle = c.anchor?.text?.trim();
        if (!needle) continue;
        const targetOcc = c.anchor?.epub?.occurrenceIndex ?? 0;
        let seen = 0;
        const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const val = node.nodeValue || '';
          let from = 0;
          let idx;
          let matched = false;
          while ((idx = val.indexOf(needle, from)) !== -1) {
            if (seen === targetOcc) {
              const r = doc.createRange();
              r.setStart(node, idx);
              r.setEnd(node, idx + needle.length);
              const mark = doc.createElement('mark');
              mark.className = 'omni-epub-hl' + (c.id === focusedId ? ' is-focused' : '');
              mark.setAttribute('data-comment-id', c.id);
              mark.setAttribute('data-hl-color', c.highlightColor || 'yellow');
              r.surroundContents(mark);
              matched = true;
              break;
            }
            seen++;
            from = idx + needle.length;
          }
          if (matched) break;
        }
      }
    }

    const hookedDocs = new WeakSet();
    function hookIframe(iframe) {
      const attach = () => {
        try {
          const doc = iframe.contentDocument;
          if (!doc || !doc.body) return;
          injectIframeStyles(doc);
          if (!hookedDocs.has(doc)) {
            hookedDocs.add(doc);
            doc.addEventListener('mouseup', () => setTimeout(() => handleIframeSelection(iframe, doc), 15));
            doc.addEventListener('keyup', () => handleIframeSelection(iframe, doc));
            doc.addEventListener('click', e => {
              const mark = e.target?.closest?.('mark.omni-epub-hl');
              if (mark) {
                focusedId = mark.getAttribute('data-comment-id');
                collapsed.delete(focusedId);
                render();
              }
            });
            let epubInk = null;
            doc.addEventListener('pointerdown', e => {
              const isStylus = e.pointerType === 'pen';
              if (!isStylus && !penMode) return;
              e.preventDefault();
              const vw = doc.documentElement.clientWidth || iframe.clientWidth || 800;
              const vh = doc.documentElement.clientHeight || iframe.clientHeight || 600;
              const x = Math.max(0, Math.min(1, e.clientX / vw));
              const y = Math.max(0, Math.min(1, e.clientY / vh));
              const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
              svg.setAttribute('class', 'omni-epub-ch-ink');
              svg.setAttribute('viewBox', '0 0 1000 1000');
              svg.setAttribute('preserveAspectRatio', 'none');
              const p = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
              p.setAttribute('fill', 'none');
              p.setAttribute('stroke', '#ef4444');
              p.setAttribute('stroke-width', '3.5');
              p.setAttribute('stroke-linecap', 'round');
              p.setAttribute('d', 'M ' + (x * 1000).toFixed(1) + ' ' + (y * 1000).toFixed(1));
              svg.appendChild(p);
              doc.body.appendChild(svg);
              epubInk = { svg, path: p, points: [{ x, y }], vw, vh };
            }, true);
            doc.addEventListener('pointermove', e => {
              if (!epubInk) return;
              if (e.cancelable) e.preventDefault();
              const x = Math.max(0, Math.min(1, e.clientX / epubInk.vw));
              const y = Math.max(0, Math.min(1, e.clientY / epubInk.vh));
              epubInk.points.push({ x, y });
              epubInk.path.setAttribute('d', epubInk.points.map((pt, i) => (i === 0 ? 'M ' : 'L ') + (pt.x * 1000).toFixed(1) + ' ' + (pt.y * 1000).toFixed(1)).join(' '));
            }, { capture: true, passive: false });
            const endEpubInk = () => {
              if (!epubInk) return;
              const { svg, points } = epubInk;
              epubInk = null;
              svg.remove();
              if (!points.length) return;
              const c = {
                id: generateId(),
                kind: 'ink',
                highlightColor: 'pink',
                anchor: {
                  text: '[Ink annotation in EPUB]',
                  startLine: 0, startChar: 0, endLine: 0, endChar: 0,
                  epub: { href: getChapterHref(doc), occurrenceIndex: 0 },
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
            };
            doc.addEventListener('pointerup', endEpubInk);
            doc.addEventListener('pointercancel', endEpubInk);
          }
          highlightCommentsInDoc(doc);
        } catch {}
      };
      iframe.addEventListener('load', attach);
      attach();
    }

    function syncAllIframes() {
      document.querySelectorAll('iframe').forEach(hookIframe);
    }

    const observer = new MutationObserver(() => syncAllIframes());
    observer.observe(document.body, { childList: true, subtree: true });
    syncAllIframes();

    function save() {
      send('omnicomment.epubSaveComments', { uri: documentUri, comments });
    }

    function renderConfigPopover() {
      const pop = document.getElementById('omni-epub-config-popover');
      if (!pop) return;
      pop.hidden = !configOpen;
      if (!configOpen) return;
      pop.innerHTML =
        '<div><div class="omni-epub-cfg-lbl">UI Style</div><div class="omni-epub-cfg-seg">' +
        [['default', 'Default'], ['google-docs', 'Docs'], ['notion', 'Notion'], ['github', 'GitHub'], ['sticky-note', 'Sticky'], ['glass', 'Glass']].map(
          ([v, l]) => '<button type="button" class="omni-epub-btn' + (uiStyle === v ? ' is-primary' : '') + '" data-action="cfg-set" data-cfg-key="uiStyle" data-cfg-val="' + v + '">' + l + '</button>'
        ).join('') +
        '</div></div>' +
        '<div><div class="omni-epub-cfg-lbl">Width</div><div class="omni-epub-cfg-seg">' +
        [['compact', 'Compact'], ['standard', 'Standard'], ['wide', 'Wide']].map(
          ([v, l]) => '<button type="button" class="omni-epub-btn' + (widthMode === v ? ' is-primary' : '') + '" data-action="cfg-set" data-cfg-key="widthMode" data-cfg-val="' + v + '">' + l + '</button>'
        ).join('') +
        '</div></div>' +
        '<div class="omni-epub-cfg-row">' +
        '<label><input type="checkbox" data-action="cfg-toggle" data-cfg-key="showResolved"' + (showResolved ? ' checked' : '') + ' /> Resolved</label>' +
        '<label><input type="checkbox" data-action="cfg-toggle" data-cfg-key="voiceEnabled"' + (voiceEnabled ? ' checked' : '') + ' /> Voice</label>' +
        '</div>';
    }

    function render() {
      const visible = comments.filter(c => {
        if (!showResolved && c.resolved) return false;
        if (kindFilter !== 'all' && (c.kind || 'comment') !== kindFilter) return false;
        return true;
      });
      const countEl = panel.querySelector('.omni-epub-count');
      if (countEl) countEl.textContent = visible.length ? '(' + visible.length + ')' : '';
      panel.setAttribute('data-omni-style', uiStyle);
      const penBtn = panel.querySelector('[data-action="toggle-pen"]');
      if (penBtn) penBtn.classList.toggle('is-primary', penMode);
      document.documentElement.style.setProperty('--omni-epub-panel-width', (widthMode === 'compact' ? 260 : widthMode === 'wide' ? 380 : 300) + 'px');
      renderConfigPopover();
      const toggleBtn = panel.querySelector('[data-action="toggle-panel"]');
      if (toggleBtn) {
        const isHidden = panel.classList.contains('is-hidden');
        toggleBtn.textContent = isHidden ? '⇤' : '⇥';
        toggleBtn.title = isHidden ? 'Show comments' : 'Hide comments';
      }
      const collapseAllBtn = panel.querySelector('[data-action="toggle-collapse-all"]');
      if (collapseAllBtn) {
        const allCollapsed = comments.length > 0 && comments.every(c => collapsed.has(c.id));
        collapseAllBtn.textContent = allCollapsed ? '▸ All' : '▾ All';
      }

      let html = '';
      if (draft) {
        html +=
          '<div class="omni-epub-card is-focused" data-comment-id="__draft">' +
          '<div class="omni-epub-quote">“' + escapeHtml(snippet(draft.text, 90)) + '”</div>' +
          '<textarea id="omni-epub-draft-input" rows="3" placeholder="Add a ' + (draft.kind === 'note' ? 'note' : 'comment') + '… (Ctrl+Enter to save)"></textarea>' +
          (draft.voice ? renderVoiceHtml(draft.voice) : '') +
          '<div class="omni-epub-composer__actions">' +
          (voiceEnabled ? '<button type="button" class="omni-epub-btn" data-action="epub-voice-rec" title="Record voice for this comment/note">' + (mediaRec || hostVoiceRecording ? '⏹ Stop' : '🎙 Record') + '</button>' : '') +
          '<button type="button" class="omni-epub-btn" data-action="cancel-draft">Cancel</button>' +
          '<button type="button" class="omni-epub-btn is-primary" data-action="submit-draft">Save</button>' +
          '</div></div>';
      }

      if (!visible.length && !draft) {
        html += '<div class="omni-epub-empty">Select text in the EPUB to highlight, note, bookmark, or add a comment.</div>';
      }

      for (const c of visible) {
        const isCol = collapsed.has(c.id);
        const kind = c.kind || 'comment';
        const hlColor = c.highlightColor || 'yellow';
        const replies = c.replies || [];
        html +=
          '<div class="omni-epub-card' + (c.id === focusedId ? ' is-focused' : '') + (c.resolved ? ' is-resolved' : '') + '" data-comment-id="' + escapeHtml(c.id) + '">' +
          '<div class="omni-epub-card__head" data-action="focus" data-comment-id="' + escapeHtml(c.id) + '">' +
          '<span class="omni-epub-avatar">' + escapeHtml((c.author || '?').slice(0, 1).toUpperCase()) + '</span>' +
          '<span class="omni-epub-author">' + escapeHtml(c.author) + '</span>' +
          '<span class="omni-epub-time"></span>' +
          (c.resolved ? '<span class="omni-epub-badge">Resolved</span>' : '') +
          '<span class="omni-epub-actions">' +
          '<button class="omni-epub-icon" data-action="reply" data-comment-id="' + escapeHtml(c.id) + '" title="Reply">↩</button>' +
          '<button class="omni-epub-icon' + (Array.isArray(c.thumbsUp) && c.thumbsUp.includes(author) ? ' is-active' : '') + '" data-action="thumbs-up" data-comment-id="' + escapeHtml(c.id) + '" title="Thumbs up">👍' + (c.thumbsUp && c.thumbsUp.length ? ' ' + c.thumbsUp.length : '') + '</button>' +
          '<button class="omni-epub-icon" data-action="edit" data-comment-id="' + escapeHtml(c.id) + '" title="Edit">✎</button>' +
          '<button class="omni-epub-icon" data-action="resolve" data-comment-id="' + escapeHtml(c.id) + '" title="' + (c.resolved ? 'Reopen' : 'Resolve') + '">' + (c.resolved ? '↺' : '✓') + '</button>' +
          '<button class="omni-epub-icon" data-action="delete" data-comment-id="' + escapeHtml(c.id) + '" title="Delete">🗑</button>' +
          '<button class="omni-epub-icon" data-action="collapse" data-comment-id="' + escapeHtml(c.id) + '" title="Collapse">' + (isCol ? '▸' : '▾') + '</button>' +
          '</span></div>';
        if (!isCol) {
          html += '<div class="omni-epub-quote">“' + escapeHtml(snippet(c.anchor?.text, 90)) + '”</div>';
          if (editState && editState.commentId === c.id && !editState.replyId) {
            html +=
              '<textarea id="omni-epub-edit-input" rows="2">' + escapeHtml(editState.draftText) + '</textarea>' +
              '<div class="omni-epub-composer__actions">' +
              '<button type="button" class="omni-epub-btn" data-action="cancel-edit">Cancel</button>' +
              '<button type="button" class="omni-epub-btn is-primary" data-action="save-edit" data-comment-id="' + escapeHtml(c.id) + '">Save</button></div>';
          } else if (c.content) {
            html += '<div class="omni-epub-body">' + renderBodyWithMath(c.content) + '</div>';
          }
          html += renderVoiceHtml(c.voice);
          if (kind === 'highlight' || kind === 'note') {
            html +=
              '<div class="omni-epub-color-row">' +
              ['yellow', 'green', 'blue', 'pink', 'purple']
                .map(col => '<button type="button" class="omni-epub-color-dot is-' + col + (hlColor === col ? ' is-active' : '') + '" data-action="set-hl-color" data-comment-id="' + escapeHtml(c.id) + '" data-color="' + col + '" title="Highlight color: ' + col + '"></button>')
                .join('') +
              '</div>';
          }
          if (replies.length) {
            html += '<div class="omni-epub-replies">';
            for (const r of replies) {
              const quoteTarget = r.inReplyTo ? (r.inReplyTo === c.id ? c : replies.find(x => x.id === r.inReplyTo)) : null;
              html +=
                '<div><div class="omni-epub-reply__head"><strong>' + escapeHtml(r.author) + '</strong>' +
                '<button class="omni-epub-icon" data-action="reply" data-comment-id="' + escapeHtml(c.id) + '" data-reply-to="' + escapeHtml(r.id) + '" title="Reply to this message">↩</button></div>' +
                (quoteTarget ? '<div class="omni-epub-reply-quote">Replying to @' + escapeHtml(quoteTarget.author) + '</div>' : '') +
                '<div class="omni-epub-body">' + renderBodyWithMath(r.content) + '</div>' +
                renderVoiceHtml(r.voice) + '</div>';
            }
            html += '</div>';
          }
          if (replyState && replyState.commentId === c.id) {
            html +=
              '<div style="margin-top:6px"><textarea id="omni-epub-reply-input" rows="2" placeholder="Reply…"></textarea>' +
              (replyState.voice ? renderVoiceHtml(replyState.voice) : '') +
              '<div class="omni-epub-composer__actions">' +
              (voiceEnabled ? '<button type="button" class="omni-epub-btn" data-action="epub-reply-voice-rec" data-comment-id="' + escapeHtml(c.id) + '" title="Record voice for this reply">' + (mediaRec || hostVoiceRecording ? '⏹ Stop' : '🎙') + '</button>' : '') +
              '<button type="button" class="omni-epub-btn" data-action="cancel-reply">Cancel</button>' +
              '<button type="button" class="omni-epub-btn is-primary" data-action="submit-reply" data-comment-id="' + escapeHtml(c.id) + '">Reply</button></div></div>';
          }
        }
        html += '</div>';
      }

      cardsEl.innerHTML = html;
      syncAllIframes();
    }

    function openDraft(kind) {
      if (!pendingSelection) return;
      if (kind === 'highlight' || kind === 'bookmark') {
        const c = {
          id: generateId(),
          kind,
          highlightColor: 'yellow',
          anchor: {
            text: pendingSelection.text,
            startLine: 0,
            startChar: 0,
            endLine: 0,
            endChar: pendingSelection.text.length,
            epub: { href: pendingSelection.href, occurrenceIndex: pendingSelection.occurrenceIndex }
          },
          content: kind === 'bookmark' ? 'Bookmarked: ' + snippet(pendingSelection.text, 60) : '',
          author,
          createdAt: new Date().toISOString()
        };
        comments.push(c);
        focusedId = c.id;
        pendingSelection = null;
        chipBar.hidden = true;
        save();
        render();
        return;
      }
      draft = { ...pendingSelection, kind: kind || 'comment' };
      pendingSelection = null;
      chipBar.hidden = true;
      panel.classList.remove('is-hidden');
      document.body.classList.remove('omni-epub-panel-hidden');
      render();
      cardsEl.querySelector('#omni-epub-draft-input')?.focus();
    }

    chipBar.addEventListener('click', e => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const act = btn.getAttribute('data-action');
      if (act === 'chip-comment') openDraft('comment');
      if (act === 'chip-highlight') openDraft('highlight');
      if (act === 'chip-note') openDraft('note');
      if (act === 'chip-bookmark') openDraft('bookmark');
    });

    panel.addEventListener('click', e => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const act = btn.getAttribute('data-action');
      const id = btn.getAttribute('data-comment-id');
      switch (act) {
        case 'toggle-panel': {
          const isHidden = panel.classList.toggle('is-hidden');
          document.body.classList.toggle('omni-epub-panel-hidden', isHidden);
          try { localStorage.setItem('omnicomment.epub.panelHidden', isHidden ? '1' : '0'); } catch {}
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
        case 'toggle-pen':
          penMode = !penMode;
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
        case 'cycle-kind': {
          const order = ['all', 'comment', 'highlight', 'note', 'bookmark'];
          kindFilter = order[(order.indexOf(kindFilter) + 1) % order.length];
          btn.textContent = { all: 'All', comment: '💬', highlight: '🖍', note: '📝', bookmark: '🔖' }[kindFilter] || 'All';
          render();
          return;
        }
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
          if (e.target.closest('.omni-epub-actions')) return;
          focusedId = id;
          collapsed.delete(id);
          render();
          return;
        case 'cancel-draft':
          draft = null;
          render();
          return;
        case 'submit-draft': {
          const val = (cardsEl.querySelector('#omni-epub-draft-input')?.value || '').trim();
          if ((!val && !draft?.voice) || !draft) return;
          const c = {
            id: generateId(),
            kind: draft.kind || 'comment',
            anchor: {
              text: draft.text,
              startLine: 0,
              startChar: 0,
              endLine: 0,
              endChar: draft.text.length,
              epub: { href: draft.href, occurrenceIndex: draft.occurrenceIndex }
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
        case 'epub-voice-rec': {
          if (hostVoiceRecording) {
            send('omnicomment.hostVoiceRecord', { action: 'stop', target: 'epub', webviewId, uri: documentUri });
            return;
          }
          if (mediaRec && mediaRec.state !== 'inactive') {
            mediaRec.stop();
            return;
          }
          const startHost = () => send('omnicomment.hostVoiceRecord', { action: 'start', target: 'epub', webviewId, uri: documentUri });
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
          replyState = { commentId: id, targetId: btn.getAttribute('data-reply-to') || null, draftText: '' };
          render();
          cardsEl.querySelector('#omni-epub-reply-input')?.focus();
          return;
        case 'cancel-reply':
          replyState = null;
          render();
          return;
        case 'epub-reply-voice-rec': {
          if (hostVoiceRecording) {
            send('omnicomment.hostVoiceRecord', { action: 'stop', target: 'epub', webviewId, uri: documentUri });
            return;
          }
          const startHost = () => send('omnicomment.hostVoiceRecord', { action: 'start', target: 'epub', webviewId, uri: documentUri });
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
          const val = (cardsEl.querySelector('#omni-epub-reply-input')?.value || '').trim();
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
          editState = { commentId: id, replyId: null, draftText: item.content || '' };
          render();
          cardsEl.querySelector('#omni-epub-edit-input')?.focus();
          return;
        }
        case 'cancel-edit':
          editState = null;
          render();
          return;
        case 'save-edit': {
          const item = comments.find(c => c.id === id);
          const val = (cardsEl.querySelector('#omni-epub-edit-input')?.value || '').trim();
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
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && e.target.id === 'omni-epub-draft-input') {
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
      comments = Array.isArray(payload.comments) ? payload.comments.filter(c => c.anchor && c.anchor.epub) : [];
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
        if (pendingSelection) openDraft('comment');
      }
    });

    const sayHello = () => send('omnicomment.epubHello', { webviewId, uri: documentUri || undefined });
    sayHello();
    const helloTimer = setInterval(() => {
      if (hostConnected) clearInterval(helloTimer);
      else sayHello();
    }, 500);

    render();

    window.__omniEpubAnnotations = {
      getState: () => ({
        webviewId,
        documentUri,
        hostConnected,
        commentCount: comments.length,
        focusedId,
        panelHidden: panel.classList.contains('is-hidden'),
        configOpen,
        penMode,
        uiStyle
      }),
      onSetComments,
      openDraftWithText: (text, kind) => {
        pendingSelection = { text, href: 'chapter1.xhtml', occurrenceIndex: 0 };
        openDraft(kind || 'comment');
      },
      syncAllIframes
    };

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
        const btn = e.target?.closest?.('#omni-epub-panel button[title], #omni-epub-panel button[data-omni-hint], .omni-epub-chipbar button[title], .omni-epub-chipbar button[data-omni-hint]');
        if (btn) showHint(btn);
        else hideHint();
      });
      document.addEventListener('mouseout', e => {
        if (activeTarget && (!e.relatedTarget || !activeTarget.contains(e.relatedTarget))) hideHint();
      });
      document.addEventListener('mousedown', hideHint, true);
      window.addEventListener('scroll', hideHint, true);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
