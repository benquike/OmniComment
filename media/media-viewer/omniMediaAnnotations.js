(function () {
  'use strict';

  function formatTs(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return m + ':' + (rem < 10 ? '0' : '') + rem;
  }

  function esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function boot() {
    const player = document.getElementById('omni-media-player');
    const panel = document.getElementById('omni-media-panel');
    if (!player || !panel) return;

    const webviewId = 'omni-media-' + Math.random().toString(36).slice(2, 10);
    let documentUri = window.__OMNI_MEDIA_URI__ || '';
    let author = 'Reviewer';
    let comments = [];
    let draft = null; // { timestampSec }
    let replyToId = null;
    let showResolved = true;

    function getApi() {
      if (window.__omniVscodeApi) return window.__omniVscodeApi;
      if (typeof window.acquireVsCodeApi === 'function') {
        try { window.__omniVscodeApi = window.acquireVsCodeApi(); return window.__omniVscodeApi; } catch {}
      }
      return null;
    }

    function send(cmd, payload) {
      const api = getApi();
      if (api) api.postMessage({ type: 'omniCommand', content: [cmd, payload] });
    }

    function save() {
      send('omnicomment.mediaSaveComments', { uri: documentUri, comments });
    }

    const cardsEl = panel.querySelector('.omni-media-cards');
    const countEl = panel.querySelector('.omni-media-count');
    const curTimeBtn = document.getElementById('omni-media-add-at-ts');

    function updateTimeLabel() {
      if (curTimeBtn) curTimeBtn.textContent = '💬 Comment at ' + formatTs(player.currentTime);
    }
    player.addEventListener('timeupdate', updateTimeLabel);
    updateTimeLabel();

    function render() {
      const visible = comments
        .filter(c => showResolved || !c.resolved)
        .slice()
        .sort((a, b) => (a.anchor?.media?.timestampSec ?? 0) - (b.anchor?.media?.timestampSec ?? 0));
      if (countEl) countEl.textContent = visible.length ? '(' + visible.length + ')' : '';
      let html = '';
      if (draft) {
        html +=
          '<div class="omni-media-card">' +
          '<span class="omni-media-ts">@ ' + formatTs(draft.timestampSec) + '</span>' +
          '<textarea id="omni-media-draft-input" rows="3" placeholder="Add timestamped comment…"></textarea>' +
          '<div style="display:flex;gap:6px;justify-content:flex-end;margin-top:6px">' +
          '<button type="button" class="omni-media-btn" data-action="cancel-draft">Cancel</button>' +
          '<button type="button" class="omni-media-btn is-primary" data-action="submit-draft">Comment</button></div></div>';
      }
      if (!visible.length && !draft) {
        html += '<div style="opacity:.7;padding:12px;text-align:center;">Play or scrub to a timestamp and click "💬 Comment at …".</div>';
      }
      for (const c of visible) {
        const ts = c.anchor?.media?.timestampSec ?? 0;
        const upUsers = Array.isArray(c.reactions?.['👍']) ? c.reactions['👍'] : [];
        const repliesHtml = (c.replies || []).length
          ? '<div class="omni-media-replies">' +
            c.replies.map(r => '<div class="omni-media-reply"><strong>' + esc(r.author) + ':</strong> ' + esc(r.content) + '</div>').join('') +
            '</div>'
          : '';
        html +=
          '<div class="omni-media-card' + (c.resolved ? ' is-resolved' : '') + '">' +
          '<div style="display:flex;justify-content:space-between;align-items:center">' +
          '<button type="button" class="omni-media-btn omni-media-ts" data-action="seek" data-ts="' + ts + '">⏱ ' + formatTs(ts) + '</button>' +
          '<span>' +
          '<button type="button" class="omni-media-btn" data-action="thumbs-up" data-id="' + esc(c.id) + '">👍' + (upUsers.length ? ' ' + upUsers.length : '') + '</button> ' +
          '<button type="button" class="omni-media-btn" data-action="resolve" data-id="' + esc(c.id) + '">' + (c.resolved ? '↺' : '✓') + '</button> ' +
          '<button type="button" class="omni-media-btn" data-action="delete" data-id="' + esc(c.id) + '">🗑</button></span></div>' +
          '<div><strong>' + esc(c.author) + ':</strong> ' + esc(c.content).replace(/\n/g, '<br>') + '</div>' +
          repliesHtml +
          (replyToId === c.id
            ? '<textarea id="omni-media-reply-input" rows="2" placeholder="Reply…"></textarea>' +
              '<div style="display:flex;gap:6px;justify-content:flex-end;margin-top:4px">' +
              '<button type="button" class="omni-media-btn" data-action="cancel-reply">Cancel</button>' +
              '<button type="button" class="omni-media-btn is-primary" data-action="submit-reply" data-id="' + esc(c.id) + '">Reply</button></div>'
            : '<div style="margin-top:4px"><button type="button" class="omni-media-btn" data-action="reply" data-id="' + esc(c.id) + '">↩ Reply</button></div>') +
          '</div>';
      }
      cardsEl.innerHTML = html;
    }

    if (curTimeBtn) {
      curTimeBtn.addEventListener('click', () => {
        draft = { timestampSec: Number(player.currentTime || 0) };
        render();
        cardsEl.querySelector('#omni-media-draft-input')?.focus();
      });
    }

    panel.addEventListener('click', e => {
      const btn = e.target?.closest?.('[data-action]');
      if (!btn) return;
      const act = btn.getAttribute('data-action');
      const id = btn.getAttribute('data-id');
      if (act === 'toggle-panel') {
        const hidden = panel.classList.toggle('is-hidden');
        btn.textContent = hidden ? '⇤' : '⇥';
      } else if (act === 'toggle-resolved') {
        showResolved = !showResolved;
        render();
      } else if (act === 'seek') {
        player.currentTime = Number(btn.getAttribute('data-ts') || 0);
      } else if (act === 'cancel-draft') {
        draft = null;
        render();
      } else if (act === 'submit-draft') {
        const val = (cardsEl.querySelector('#omni-media-draft-input')?.value || '').trim();
        if (!val || !draft) return;
        comments.push({
          id: 'med_' + Date.now().toString(36),
          kind: 'comment',
          anchor: {
            text: '[@ ' + formatTs(draft.timestampSec) + ']',
            startLine: 0, startChar: 0, endLine: 0, endChar: 0,
            media: { timestampSec: draft.timestampSec }
          },
          content: val,
          author,
          createdAt: new Date().toISOString()
        });
        draft = null;
        save();
        render();
      } else if (act === 'reply') {
        replyToId = id;
        render();
        cardsEl.querySelector('#omni-media-reply-input')?.focus();
      } else if (act === 'cancel-reply') {
        replyToId = null;
        render();
      } else if (act === 'submit-reply') {
        const c = comments.find(x => x.id === id);
        const val = (cardsEl.querySelector('#omni-media-reply-input')?.value || '').trim();
        if (!c || !val) return;
        (c.replies = c.replies || []).push({
          id: 'medr_' + Date.now().toString(36),
          content: val,
          author,
          createdAt: new Date().toISOString()
        });
        replyToId = null;
        save();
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
        const c = comments.find(x => x.id === id);
        if (c) { c.resolved = !c.resolved; save(); render(); }
      } else if (act === 'delete') {
        comments = comments.filter(x => x.id !== id);
        save();
        render();
      }
    });

    window.addEventListener('message', event => {
      const msg = event.data;
      if (msg && msg.type === 'omniSetComments' && msg.content) {
        if (msg.content.uri) documentUri = msg.content.uri;
        if (msg.content.author) author = msg.content.author;
        if (Array.isArray(msg.content.comments)) comments = msg.content.comments;
        render();
      }
    });

    send('omnicomment.mediaHello', { webviewId, uri: documentUri });
    render();
    window.__omniMediaAnnotations = {
      getState: () => ({ commentCount: comments.length, currentTime: player.currentTime, draft })
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
