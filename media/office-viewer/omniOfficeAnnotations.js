(function () {
  'use strict';

  function getOfficeRoute() {
    if (window.__OMNI_OFFICE_FORCE__) return 'word';
    const meta = document.getElementById('office-configs');
    if (!meta) return '';
    try {
      const parsed = JSON.parse(meta.getAttribute('data-config') || '{}');
      return parsed.route === 'word' || parsed.route === 'excel' || parsed.route === 'ppt' ? parsed.route : '';
    } catch {
      return '';
    }
  }

  function boot() {
    const officeKind = getOfficeRoute();
    if (!officeKind || document.getElementById('omni-office-panel')) return;

    const webviewId = 'omni-office-' + Math.random().toString(36).slice(2, 10);
    let documentUri = '';
    let author = 'Reviewer';
    let comments = [];
    let focusedId = null;
    let draft = null;
    let replyState = null; // { commentId, targetId, voice? }
    let editState = null; // { commentId, replyId }
    let showResolved = true;
    let voiceEnabled = true;
    let penMode = false;
    let configOpen = false;
    let widthMode = 'standard';
    let fontSize = 12;
    let hostConnected = false;
    let pendingSelection = null;
    let officeMediaRec = null;
    let officeRecStream = null;
    let officeRecChunks = [];
    let officeRecStart = 0;
    let officeHostRecording = false;
    let officeRecTarget = 'draft';
    let activeInk = null;

    function getApi() {
      if (window.__omniVscodeApi) return window.__omniVscodeApi;
      if (typeof window.acquireVsCodeApi === 'function') {
        try {
          window.__omniVscodeApi = window.acquireVsCodeApi();
          return window.__omniVscodeApi;
        } catch {}
      }
      return null;
    }

    function send(cmd, payload) {
      const api = getApi();
      if (api) api.postMessage({ type: 'omniCommand', content: [cmd, payload] });
    }

    function esc(s) {
      return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function renderMathAndText(raw) {
      const src = String(raw || '');
      const parts = src.split(/(\$\$[^$]+\$\$|\$[^$\n]+\$)/g);
      return parts
        .map(part => {
          if (part.startsWith('$$') && part.endsWith('$$') && part.length > 4) {
            return '<div class="omni-math-block">' + esc(part.slice(2, -2).trim()) + '</div>';
          }
          if (part.startsWith('$') && part.endsWith('$') && part.length > 2) {
            return '<span class="omni-math-inline">' + esc(part.slice(1, -1).trim()) + '</span>';
          }
          return esc(part).replace(/\n/g, '<br>');
        })
        .join('');
    }

    function renderVoiceHtml(voice) {
      if (!voiceEnabled || !voice || !voice.audioUrl) return '';
      const dur = Math.max(0, Math.round(Number(voice.durationSec) || 0));
      const tr = voice.transcript ? '<div style="font-size:11px;opacity:.8;margin-top:2px">' + esc(voice.transcript) + '</div>' : '';
      return '<div><audio controls preload="metadata" class="omni-office-voice-player" src="' + esc(voice.audioUrl) + '"></audio>' +
        '<span style="font-size:10px;opacity:.7">🎙 ' + dur + 's</span>' + tr + '</div>';
    }

    function renderInkPreviewHtml(strokes) {
      if (!Array.isArray(strokes) || !strokes.length) return '';
      const paths = strokes
        .map(s => {
          const pts = Array.isArray(s.points) ? s.points : [];
          if (!pts.length) return '';
          const d = pts.map((pt, i) => (i === 0 ? 'M ' : 'L ') + (pt.x * 1000).toFixed(1) + ' ' + (pt.y * 1000).toFixed(1)).join(' ');
          return '<path class="omni-office-ink-path" fill="none" stroke="' + esc(s.color || '#ef4444') + '" stroke-width="18" stroke-linecap="round" d="' + d + '" />';
        })
        .join('');
      return '<svg class="omni-office-ink-preview" viewBox="0 0 1000 1000" preserveAspectRatio="none">' + paths + '</svg>';
    }

    function applyConfig(cfg) {
      if (!cfg || typeof cfg !== 'object') return;
      if (typeof cfg.voiceEnabled === 'boolean') voiceEnabled = cfg.voiceEnabled;
      if (typeof cfg.showResolved === 'boolean') showResolved = cfg.showResolved;
      if (cfg.widthMode === 'compact' || cfg.widthMode === 'standard' || cfg.widthMode === 'wide') {
        widthMode = cfg.widthMode;
      }
      if (typeof cfg.fontSize === 'number' && cfg.fontSize >= 10 && cfg.fontSize <= 18) {
        fontSize = cfg.fontSize;
      }
      const px = widthMode === 'compact' ? '260px' : widthMode === 'wide' ? '380px' : '300px';
      document.documentElement.style.setProperty('--omni-office-panel-width', px);
      document.documentElement.style.setProperty('--omni-office-font-size', fontSize + 'px');
    }

    document.body.classList.add('omni-office-active');

    const inkLayer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    inkLayer.id = 'omni-office-ink-layer';
    inkLayer.setAttribute('viewBox', '0 0 1000 1000');
    inkLayer.setAttribute('preserveAspectRatio', 'none');
    document.body.appendChild(inkLayer);

    const chipBar = document.createElement('div');
    chipBar.className = 'omni-office-chipbar';
    chipBar.hidden = true;
    chipBar.innerHTML = '<button type="button" class="omni-office-btn is-primary" data-action="chip-comment">💬 Comment</button>';
    document.body.appendChild(chipBar);

    const hintEl = document.createElement('div');
    hintEl.id = 'omni-icon-hint';
    document.body.appendChild(hintEl);

    const panel = document.createElement('div');
    panel.id = 'omni-office-panel';
    panel.innerHTML =
      '<div class="omni-office-panel__header">' +
      '<span class="omni-office-panel__title">💬 Comments <span class="omni-office-count"></span></span>' +
      '<button type="button" class="omni-office-btn" data-action="add-comment" title="Add comment">+</button>' +
      '<button type="button" class="omni-office-btn" data-action="toggle-pen" title="Draw with stylus / pen">✒ Pen</button>' +
      '<button type="button" class="omni-office-btn" data-action="toggle-resolved" title="Show/hide resolved">✓</button>' +
      '<button type="button" class="omni-office-btn" data-action="toggle-config" title="Comment settings">⚙</button>' +
      '<button type="button" class="omni-office-btn" data-action="toggle-panel" title="Hide comments">⇥</button>' +
      '</div><div id="omni-office-config-popover" class="omni-office-cfg-pop" hidden></div>' +
      '<div class="omni-office-panel__cards"></div>';
    document.body.appendChild(panel);
    const cardsEl = panel.querySelector('.omni-office-panel__cards');
    const cfgPop = panel.querySelector('#omni-office-config-popover');

    panel.addEventListener('mouseover', e => {
      const b = e.target?.closest?.('[title]');
      if (!b || !b.getAttribute('title')) return;
      hintEl.textContent = b.getAttribute('title');
      const r = b.getBoundingClientRect();
      hintEl.style.left = Math.max(8, Math.round(r.left)) + 'px';
      hintEl.style.top = Math.max(8, Math.round(r.bottom + 4)) + 'px';
      hintEl.classList.add('is-visible');
    });
    panel.addEventListener('mouseout', e => {
      if (e.target?.closest?.('[title]')) hintEl.classList.remove('is-visible');
    });

    document.addEventListener('mouseup', e => {
      if (penMode || e.target?.closest?.('#omni-office-panel') || e.target?.closest?.('.omni-office-chipbar')) return;
      const sel = window.getSelection?.();
      const text = sel ? sel.toString().trim() : '';
      if (!text) { chipBar.hidden = true; return; }
      const r = sel.getRangeAt(0).getBoundingClientRect();
      pendingSelection = text;
      chipBar.style.left = Math.max(8, Math.round(r.left)) + 'px';
      chipBar.style.top = Math.max(8, Math.round(r.top - 34)) + 'px';
      chipBar.hidden = false;
    });

    document.addEventListener('pointerdown', e => {
      if (e.target?.closest?.('#omni-office-panel') || e.target?.closest?.('.omni-office-chipbar')) return;
      if (e.pointerType !== 'pen' && !penMode) return;
      const vw = Math.max(100, window.innerWidth - (panel.classList.contains('is-hidden') ? 34 : parseInt(getComputedStyle(panel).width, 10) || 300));
      const vh = Math.max(100, window.innerHeight);
      const pt = { x: Math.max(0, Math.min(1, e.clientX / vw)), y: Math.max(0, Math.min(1, e.clientY / vh)) };
      activeInk = { points: [pt], vw, vh };
    });

    document.addEventListener('pointermove', e => {
      if (!activeInk) return;
      activeInk.points.push({
        x: Math.max(0, Math.min(1, e.clientX / activeInk.vw)),
        y: Math.max(0, Math.min(1, e.clientY / activeInk.vh))
      });
    });

    document.addEventListener('pointerup', () => {
      if (!activeInk) return;
      const pts = activeInk.points;
      activeInk = null;
      if (pts.length < 2) return;
      const c = {
        id: 'off_' + Date.now().toString(36),
        kind: 'ink',
        anchor: {
          text: '[Ink annotation on ' + officeKind + ']',
          startLine: 0, startChar: 0, endLine: 0, endChar: 0,
          office: { kind: officeKind },
          strokes: [{ color: '#ef4444', width: 2.5, tool: 'pen', points: pts }]
        },
        content: '',
        author,
        createdAt: new Date().toISOString()
      };
      comments.push(c);
      focusedId = c.id;
      save();
      render();
    });

    function save() {
      send('omnicomment.officeSaveComments', { uri: documentUri, comments });
    }

    function renderInkOverlay(visible) {
      const paths = [];
      for (const c of visible) {
        if (!Array.isArray(c.anchor?.strokes)) continue;
        for (const s of c.anchor.strokes) {
          const pts = Array.isArray(s.points) ? s.points : [];
          if (!pts.length) continue;
          const d = pts.map((pt, i) => (i === 0 ? 'M ' : 'L ') + (pt.x * 1000).toFixed(1) + ' ' + (pt.y * 1000).toFixed(1)).join(' ');
          paths.push('<path class="omni-office-ink-path" fill="none" stroke="' + esc(s.color || '#ef4444') + '" stroke-width="4" stroke-linecap="round" d="' + d + '" />');
        }
      }
      inkLayer.innerHTML = paths.join('');
    }

    function renderConfigPopover() {
      cfgPop.hidden = !configOpen;
      if (!configOpen) return;
      cfgPop.innerHTML =
        '<div class="omni-office-cfg-row"><span>Width:</span>' +
        ['compact', 'standard', 'wide'].map(w => '<button type="button" class="omni-office-btn' + (widthMode === w ? ' is-primary' : '') + '" data-action="cfg-width" data-val="' + w + '">' + w + '</button>').join('') +
        '</div><div class="omni-office-cfg-row">' +
        '<label><input type="checkbox" data-action="cfg-voice"' + (voiceEnabled ? ' checked' : '') + ' /> Voice</label>' +
        '<button type="button" class="omni-office-btn" data-action="open-ui-customizer">🎨 Customize UI…</button>' +
        '</div>';
    }

    function startVoiceRecording(target) {
      officeRecTarget = target;
      if (officeHostRecording) {
        send('omnicomment.hostVoiceRecord', { action: 'stop', target: 'office', webviewId, uri: documentUri });
        return;
      }
      if (officeMediaRec && officeMediaRec.state !== 'inactive') {
        officeMediaRec.stop();
        return;
      }
      const fallbackHost = () => send('omnicomment.hostVoiceRecord', { action: 'start', target: 'office', webviewId, uri: documentUri });
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        fallbackHost();
        return;
      }
      navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
        officeRecStream = stream;
        const mimeType = MediaRecorder.isTypeSupported?.('audio/webm') ? 'audio/webm' : 'audio/ogg';
        officeRecChunks = [];
        officeRecStart = Date.now();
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
        officeMediaRec = new MediaRecorder(stream, { mimeType });
        officeMediaRec.ondataavailable = ev => { if (ev.data && ev.data.size > 0) officeRecChunks.push(ev.data); };
        officeMediaRec.onstop = () => {
          if (speechRec) { try { speechRec.stop(); } catch {} }
          if (officeRecStream) officeRecStream.getTracks().forEach(t => t.stop());
          const durationSec = Math.max(0.1, Number(((Date.now() - officeRecStart) / 1000).toFixed(1)));
          const blob = new Blob(officeRecChunks, { type: mimeType });
          officeMediaRec = null;
          const fr = new FileReader();
          fr.onloadend = () => {
            const clip = { audioUrl: String(fr.result || ''), mimeType, durationSec, ...(transcript ? { transcript } : {}) };
            if (target === 'draft' && draft) draft.voice = clip;
            else if (target === 'reply' && replyState) replyState.voice = clip;
            render();
          };
          fr.readAsDataURL(blob);
        };
        officeMediaRec.start();
        render();
      }).catch(fallbackHost);
    }

    function render() {
      const visible = comments.filter(c => showResolved || !c.resolved);
      renderInkOverlay(visible);
      renderConfigPopover();
      const countEl = panel.querySelector('.omni-office-count');
      if (countEl) countEl.textContent = visible.length ? '(' + visible.length + ')' : '';
      const penBtn = panel.querySelector('[data-action="toggle-pen"]');
      if (penBtn) penBtn.classList.toggle('is-active', penMode);
      document.body.classList.toggle('omni-office-pen-mode', penMode);

      let html = '';
      if (draft) {
        html +=
          '<div class="omni-office-card is-focused">' +
          '<div class="omni-office-quote">“' + esc(draft.text.slice(0, 90)) + '”</div>' +
          '<textarea id="omni-office-draft-input" rows="3" placeholder="Add a comment…"></textarea>' +
          (draft.voice ? renderVoiceHtml(draft.voice) : '') +
          '<div style="display:flex;gap:6px;justify-content:flex-end;margin-top:6px">' +
          (voiceEnabled ? '<button type="button" class="omni-office-btn" data-action="office-voice-rec" title="Record voice">' + (officeMediaRec || officeHostRecording ? '⏹' : '🎙') + '</button>' : '') +
          '<button type="button" class="omni-office-btn" data-action="cancel-draft">Cancel</button>' +
          '<button type="button" class="omni-office-btn is-primary" data-action="submit-draft">Comment</button></div></div>';
      }
      if (!visible.length && !draft) {
        html += '<div style="opacity:.7;padding:12px;text-align:center;">Select text, click +, or use ✒ Pen.</div>';
      }
      for (const c of visible) {
        const upUsers = Array.isArray(c.reactions?.['👍']) ? c.reactions['👍'] : [];
        const upActive = upUsers.includes(author);
        const editingRoot = editState && editState.commentId === c.id && !editState.replyId;
        const replyingHere = replyState && replyState.commentId === c.id;
        const repliesHtml = (c.replies || []).length
          ? '<div class="omni-office-replies">' +
            c.replies.map(r => {
              const editingReply = editState && editState.commentId === c.id && editState.replyId === r.id;
              return '<div class="omni-office-reply"><div style="display:flex;justify-content:space-between"><strong>' + esc(r.author) + '</strong>' +
                '<span><button type="button" class="omni-office-btn" data-action="edit" data-id="' + esc(c.id) + '" data-reply-id="' + esc(r.id) + '" title="Edit reply">✎</button></span></div>' +
                (editingReply
                  ? '<textarea id="omni-office-edit-input" rows="2">' + esc(r.content) + '</textarea><div style="display:flex;gap:4px;justify-content:flex-end;margin-top:4px"><button type="button" class="omni-office-btn" data-action="cancel-edit">Cancel</button><button type="button" class="omni-office-btn is-primary" data-action="save-edit">Save</button></div>'
                  : '<div>' + renderMathAndText(r.content) + '</div>' + renderVoiceHtml(r.voice)) +
                '</div>';
            }).join('') +
            '</div>'
          : '';
        html +=
          '<div class="omni-office-card' + (c.id === focusedId ? ' is-focused' : '') + (c.resolved ? ' is-resolved' : '') + '">' +
          '<div style="display:flex;justify-content:space-between;margin-bottom:4px"><strong>' + esc(c.author) + '</strong>' +
          '<span>' +
          '<button type="button" class="omni-office-btn' + (upActive ? ' is-active' : '') + '" data-action="thumbs-up" data-id="' + esc(c.id) + '" title="Thumbs up">👍' + (upUsers.length ? ' ' + upUsers.length : '') + '</button> ' +
          '<button type="button" class="omni-office-btn" data-action="edit" data-id="' + esc(c.id) + '" title="Edit comment">✎</button> ' +
          '<button type="button" class="omni-office-btn" data-action="resolve" data-id="' + esc(c.id) + '" title="' + (c.resolved ? 'Reopen' : 'Resolve') + '">' + (c.resolved ? '↺' : '✓') + '</button> ' +
          '<button type="button" class="omni-office-btn" data-action="delete" data-id="' + esc(c.id) + '" title="Delete">🗑</button></span></div>' +
          (c.anchor?.text ? '<div class="omni-office-quote">“' + esc(c.anchor.text.slice(0, 90)) + '”</div>' : '') +
          renderInkPreviewHtml(c.anchor?.strokes) +
          (editingRoot
            ? '<textarea id="omni-office-edit-input" rows="2">' + esc(c.content) + '</textarea><div style="display:flex;gap:4px;justify-content:flex-end;margin-top:4px"><button type="button" class="omni-office-btn" data-action="cancel-edit">Cancel</button><button type="button" class="omni-office-btn is-primary" data-action="save-edit">Save</button></div>'
            : '<div>' + renderMathAndText(c.content) + '</div>' + renderVoiceHtml(c.voice)) +
          repliesHtml +
          (replyingHere
            ? '<textarea id="omni-office-reply-input" rows="2" placeholder="Reply…"></textarea>' +
              (replyState.voice ? renderVoiceHtml(replyState.voice) : '') +
              '<div style="display:flex;gap:6px;justify-content:flex-end;margin-top:4px">' +
              (voiceEnabled ? '<button type="button" class="omni-office-btn" data-action="office-reply-voice-rec" title="Record voice reply">' + (officeMediaRec || officeHostRecording ? '⏹' : '🎙') + '</button>' : '') +
              '<button type="button" class="omni-office-btn" data-action="cancel-reply">Cancel</button>' +
              '<button type="button" class="omni-office-btn is-primary" data-action="submit-reply" data-id="' + esc(c.id) + '">Reply</button></div>'
            : '<div style="margin-top:4px"><button type="button" class="omni-office-btn" data-action="reply" data-id="' + esc(c.id) + '" title="Reply">↩ Reply</button></div>') +
          '</div>';
      }
      cardsEl.innerHTML = html;
    }

    chipBar.addEventListener('click', e => {
      if (e.target?.closest?.('[data-action="chip-comment"]') && pendingSelection) {
        draft = { text: pendingSelection };
        pendingSelection = null;
        chipBar.hidden = true;
        render();
        cardsEl.querySelector('#omni-office-draft-input')?.focus();
      }
    });

    panel.addEventListener('change', e => {
      if (e.target?.getAttribute?.('data-action') === 'cfg-voice') {
        voiceEnabled = Boolean(e.target.checked);
        render();
      }
    });

    panel.addEventListener('click', e => {
      const btn = e.target?.closest?.('[data-action]');
      if (!btn) return;
      const act = btn.getAttribute('data-action');
      const id = btn.getAttribute('data-id');
      if (act === 'toggle-panel') {
        const hidden = panel.classList.toggle('is-hidden');
        document.body.classList.toggle('omni-office-panel-hidden', hidden);
        btn.textContent = hidden ? '⇤' : '⇥';
      } else if (act === 'toggle-pen') {
        penMode = !penMode;
        render();
      } else if (act === 'toggle-config') {
        configOpen = !configOpen;
        render();
      } else if (act === 'cfg-width') {
        applyConfig({ widthMode: btn.getAttribute('data-val') });
        render();
      } else if (act === 'open-ui-customizer') {
        send('omnicomment.openUiCustomizer', {});
      } else if (act === 'toggle-resolved') {
        showResolved = !showResolved;
        render();
      } else if (act === 'add-comment') {
        draft = { text: pendingSelection || 'Document annotation' };
        pendingSelection = null;
        chipBar.hidden = true;
        render();
        cardsEl.querySelector('#omni-office-draft-input')?.focus();
      } else if (act === 'office-voice-rec') {
        startVoiceRecording('draft');
      } else if (act === 'office-reply-voice-rec') {
        startVoiceRecording('reply');
      } else if (act === 'cancel-draft') {
        draft = null;
        render();
      } else if (act === 'submit-draft') {
        const val = (cardsEl.querySelector('#omni-office-draft-input')?.value || '').trim();
        if ((!val && !draft?.voice) || !draft) return;
        const c = {
          id: 'off_' + Date.now().toString(36),
          kind: 'comment',
          anchor: { text: draft.text, startLine: 0, startChar: 0, endLine: 0, endChar: draft.text.length, office: { kind: officeKind } },
          content: val || '(voice comment)',
          ...(draft.voice ? { voice: draft.voice } : {}),
          author,
          createdAt: new Date().toISOString()
        };
        comments.push(c);
        focusedId = c.id;
        draft = null;
        save();
        render();
      } else if (act === 'reply') {
        replyState = { commentId: id, targetId: null };
        render();
        cardsEl.querySelector('#omni-office-reply-input')?.focus();
      } else if (act === 'cancel-reply') {
        replyState = null;
        render();
      } else if (act === 'submit-reply') {
        const c = comments.find(x => x.id === id);
        const val = (cardsEl.querySelector('#omni-office-reply-input')?.value || '').trim();
        const voice = replyState?.voice;
        if (!c || (!val && !voice)) return;
        (c.replies = c.replies || []).push({
          id: 'offr_' + Date.now().toString(36),
          content: val || '(voice reply)',
          ...(voice ? { voice } : {}),
          author,
          createdAt: new Date().toISOString()
        });
        replyState = null;
        save();
        render();
      } else if (act === 'edit') {
        editState = { commentId: id, replyId: btn.getAttribute('data-reply-id') || null };
        render();
      } else if (act === 'cancel-edit') {
        editState = null;
        render();
      } else if (act === 'save-edit') {
        if (!editState) return;
        const val = (cardsEl.querySelector('#omni-office-edit-input')?.value || '').trim();
        const c = comments.find(x => x.id === editState.commentId);
        if (c && val) {
          if (editState.replyId) {
            const r = (c.replies || []).find(x => x.id === editState.replyId);
            if (r) r.content = val;
          } else {
            c.content = val;
          }
          save();
        }
        editState = null;
        render();
      } else if (act === 'thumbs-up') {
        const c = comments.find(x => x.id === id);
        if (!c) return;
        c.reactions = c.reactions || {};
        const arr = Array.isArray(c.reactions['👍']) ? [...c.reactions['👍']] : [];
        const idx = arr.indexOf(author);
        if (idx >= 0) arr.splice(idx, 1); else arr.push(author);
        if (arr.length) c.reactions['👍'] = arr; else delete c.reactions['👍'];
        save();
        render();
      } else if (act === 'resolve') {
        const item = comments.find(x => x.id === id);
        if (item) { item.resolved = !item.resolved; save(); render(); }
      } else if (act === 'delete') {
        comments = comments.filter(x => x.id !== id);
        save();
        render();
      }
    });

    window.addEventListener('message', event => {
      const msg = event.data;
      if (!msg || !msg.type) return;
      if (msg.type === 'omniUpdateCommentBoxConfig' && msg.content) {
        applyConfig(msg.content);
        render();
        return;
      }
      if (msg.type !== 'omniSetComments' || !msg.content) return;
      const p = msg.content;
      if (p.hostVoiceEvent) {
        const ev = p.hostVoiceEvent;
        officeHostRecording = ev.status === 'recording';
        if (ev.status === 'stopped' && ev.clip) {
          if (officeRecTarget === 'reply' && replyState) replyState.voice = ev.clip;
          else if (draft) draft.voice = ev.clip;
        }
        render();
        return;
      }
      hostConnected = true;
      if (p.uri) documentUri = p.uri;
      if (p.author) author = p.author;
      if (p.commentBoxConfig) applyConfig(p.commentBoxConfig);
      if (Array.isArray(p.comments)) comments = p.comments;
      render();
    });

    let helloTries = 0;
    const helloTimer = setInterval(() => {
      helloTries += 1;
      if (hostConnected || helloTries > 20) { clearInterval(helloTimer); return; }
      send('omnicomment.officeHello', { webviewId, officeKind });
    }, 500);
    send('omnicomment.officeHello', { webviewId, officeKind });
    render();

    window.__omniOfficeAnnotations = {
      getState: () => ({
        commentCount: comments.length,
        focusedId,
        penMode,
        configOpen,
        panelHidden: panel.classList.contains('is-hidden')
      })
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
