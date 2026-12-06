(function () {
  'use strict';

  function isOfficeRoute() {
    if (window.__OMNI_OFFICE_FORCE__) return true;
    const meta = document.getElementById('office-configs');
    if (!meta) return false;
    try {
      const parsed = JSON.parse(meta.getAttribute('data-config') || '{}');
      return parsed.route === 'word' || parsed.route === 'excel' || parsed.route === 'ppt';
    } catch {
      return false;
    }
  }

  function boot() {
    if (!isOfficeRoute() || document.getElementById('omni-office-panel')) return;

    const webviewId = 'omni-office-' + Math.random().toString(36).slice(2, 10);
    let documentUri = '';
    let author = 'Reviewer';
    let comments = [];
    let focusedId = null;
    let draft = null;
    let showResolved = true;
    let hostConnected = false;
    let pendingSelection = null;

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

    document.body.classList.add('omni-office-active');

    const chipBar = document.createElement('div');
    chipBar.className = 'omni-office-chipbar';
    chipBar.hidden = true;
    chipBar.innerHTML = '<button type="button" class="omni-office-btn is-primary" data-action="chip-comment">💬 Comment</button>';
    document.body.appendChild(chipBar);

    const panel = document.createElement('div');
    panel.id = 'omni-office-panel';
    panel.innerHTML =
      '<div class="omni-office-panel__header">' +
      '<span class="omni-office-panel__title">💬 Comments <span class="omni-office-count"></span></span>' +
      '<button type="button" class="omni-office-btn" data-action="add-comment" title="Add comment">+</button>' +
      '<button type="button" class="omni-office-btn" data-action="toggle-resolved" title="Show/hide resolved">✓</button>' +
      '<button type="button" class="omni-office-btn" data-action="toggle-panel" title="Hide comments">⇥</button>' +
      '</div><div class="omni-office-panel__cards"></div>';
    document.body.appendChild(panel);
    const cardsEl = panel.querySelector('.omni-office-panel__cards');

    document.addEventListener('mouseup', e => {
      if (e.target?.closest?.('#omni-office-panel') || e.target?.closest?.('.omni-office-chipbar')) return;
      const sel = window.getSelection?.();
      const text = sel ? sel.toString().trim() : '';
      if (!text) {
        chipBar.hidden = true;
        return;
      }
      const r = sel.getRangeAt(0).getBoundingClientRect();
      pendingSelection = text;
      chipBar.style.left = Math.max(8, Math.round(r.left)) + 'px';
      chipBar.style.top = Math.max(8, Math.round(r.top - 34)) + 'px';
      chipBar.hidden = false;
    });

    function save() {
      send('omnicomment.officeSaveComments', { uri: documentUri, comments });
    }

    function render() {
      const visible = comments.filter(c => showResolved || !c.resolved);
      const countEl = panel.querySelector('.omni-office-count');
      if (countEl) countEl.textContent = visible.length ? '(' + visible.length + ')' : '';
      let html = '';
      if (draft) {
        html +=
          '<div class="omni-office-card is-focused">' +
          '<div class="omni-office-quote">“' + esc(draft.text.slice(0, 90)) + '”</div>' +
          '<textarea id="omni-office-draft-input" rows="3" placeholder="Add a comment…"></textarea>' +
          '<div style="display:flex;gap:6px;justify-content:flex-end;margin-top:6px">' +
          '<button type="button" class="omni-office-btn" data-action="cancel-draft">Cancel</button>' +
          '<button type="button" class="omni-office-btn is-primary" data-action="submit-draft">Comment</button></div></div>';
      }
      if (!visible.length && !draft) {
        html += '<div style="opacity:.7;padding:12px;text-align:center;">Select text or click + to add a comment.</div>';
      }
      for (const c of visible) {
        html +=
          '<div class="omni-office-card' + (c.id === focusedId ? ' is-focused' : '') + (c.resolved ? ' is-resolved' : '') + '">' +
          '<div style="display:flex;justify-content:space-between;margin-bottom:4px"><strong>' + esc(c.author) + '</strong>' +
          '<span><button type="button" class="omni-office-btn" data-action="resolve" data-id="' + esc(c.id) + '" title="' + (c.resolved ? 'Reopen' : 'Resolve') + '">' + (c.resolved ? '↺' : '✓') + '</button> ' +
          '<button type="button" class="omni-office-btn" data-action="delete" data-id="' + esc(c.id) + '" title="Delete">🗑</button></span></div>' +
          (c.anchor?.text ? '<div class="omni-office-quote">“' + esc(c.anchor.text.slice(0, 90)) + '”</div>' : '') +
          '<div>' + esc(c.content).replace(/\n/g, '<br>') + '</div></div>';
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

    panel.addEventListener('click', e => {
      const btn = e.target?.closest?.('[data-action]');
      if (!btn) return;
      const act = btn.getAttribute('data-action');
      const id = btn.getAttribute('data-id');
      if (act === 'toggle-panel') {
        const hidden = panel.classList.toggle('is-hidden');
        document.body.classList.toggle('omni-office-panel-hidden', hidden);
        btn.textContent = hidden ? '⇤' : '⇥';
      } else if (act === 'toggle-resolved') {
        showResolved = !showResolved;
        render();
      } else if (act === 'add-comment') {
        draft = { text: pendingSelection || 'Document annotation' };
        pendingSelection = null;
        chipBar.hidden = true;
        render();
        cardsEl.querySelector('#omni-office-draft-input')?.focus();
      } else if (act === 'cancel-draft') {
        draft = null;
        render();
      } else if (act === 'submit-draft') {
        const val = (cardsEl.querySelector('#omni-office-draft-input')?.value || '').trim();
        if (!val || !draft) return;
        const c = {
          id: 'off_' + Date.now().toString(36),
          kind: 'comment',
          anchor: { text: draft.text, startLine: 0, startChar: 0, endLine: 0, endChar: draft.text.length },
          content: val,
          author,
          createdAt: new Date().toISOString()
        };
        comments.push(c);
        focusedId = c.id;
        draft = null;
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
      const data = event?.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'omniSetComments') {
        const p = data.content || data;
        if (p.webviewId && p.webviewId !== webviewId) return;
        if (!p.webviewId && documentUri && p.uri !== documentUri) return;
        hostConnected = true;
        clearInterval(helloTimer);
        if (p.uri) documentUri = p.uri;
        if (p.author) author = p.author;
        comments = Array.isArray(p.comments) ? p.comments : [];
        render();
      } else if (data.type === 'omniTriggerAddComment') {
        draft = { text: pendingSelection || 'Document annotation' };
        render();
      }
    });

    const sayHello = () => send('omnicomment.officeHello', { webviewId, uri: documentUri || undefined });
    sayHello();
    const helloTimer = setInterval(() => {
      if (hostConnected) clearInterval(helloTimer);
      else sayHello();
    }, 500);

    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
