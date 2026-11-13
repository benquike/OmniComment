/* eslint-disable no-undef */
// In-page E2E scenarios for media/pdf-viewer/omniPdfAnnotations.js running inside a real pdf.js viewer.
// Loaded by runPdfE2E.js after the viewer and OmniComment scripts; writes a JSON report into
// <pre id="omni-e2e-result"> which the runner reads back from Chrome's --dump-dom output.
(function () {
  'use strict';
  const DOC_URI = window.__omniE2EDocUri;
  const results = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));

  function check(cond, msg) {
    if (!cond) throw new Error(msg);
  }

  async function scenario(name, fn) {
    try {
      await fn();
      results.push({ name, ok: true });
    } catch (err) {
      results.push({ name, ok: false, error: String((err && err.message) || err) });
    }
    getSelection().removeAllRanges();
    await sleep(80);
  }

  function report() {
    const pre = document.createElement('pre');
    pre.id = 'omni-e2e-result';
    pre.textContent = JSON.stringify({ results, errors: window.__omniE2EErrors || [] });
    document.body.appendChild(pre);
  }

  // ---------- helpers ----------
  const state = () => window.__omniPdfState();
  const posts = () => window.__omniE2EPosts || [];
  const savePosts = () =>
    posts().filter(p => p && p.type === 'omniCommand' && p.content && p.content[0] === 'omnicomment.pdfSaveComments');
  const lastSavedComments = () => {
    const s = savePosts();
    return s.length ? s[s.length - 1].content[1].comments : null;
  };
  const card = id => $('.omni-pdf-card[data-comment-id="' + CSS.escape(id) + '"]');
  const cardText = id => (card(id)?.querySelector(':scope > .omni-pdf-text')?.textContent || '').trim();
  const connectorIds = () => $$('#omni-pdf-connectors .omni-pdf-connector-line').map(p => p.getAttribute('data-comment-id'));
  const page1 = () => $('#viewer .page[data-page-number="1"]');

  function textSpans() {
    return $$('#viewer .page[data-page-number="1"] .textLayer span').filter(
      s => s.firstChild && s.firstChild.nodeType === 3 && s.textContent.trim().length >= 8
    );
  }

  // Page-relative rect (0..1) of a span, used to anchor host-provided comments onto real text.
  function relRect(el) {
    const pr = page1().getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return { x: (r.left - pr.left) / pr.width, y: (r.top - pr.top) / pr.height, w: r.width / pr.width, h: r.height / pr.height };
  }

  function centerOf(el) {
    const r = el.getBoundingClientRect();
    return { x: r.left + Math.min(6, r.width / 2), y: r.top + r.height / 2 };
  }

  function pageClick(x, y) {
    page1().dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
  }
  function pageHover(x, y) {
    page1().dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
  }
  function highlightOf(id) {
    return $('.omni-pdf-hl[data-comment-id="' + CSS.escape(id) + '"]');
  }
  function clickHighlight(id) {
    const p = centerOf(highlightOf(id));
    pageClick(p.x, p.y);
  }
  function clickBlankPageArea() {
    const pr = page1().getBoundingClientRect();
    pageClick(pr.left + pr.width * 0.97, pr.top + pr.height * 0.97);
  }
  function selectSpanText(span, len) {
    const t = span.firstChild;
    const range = document.createRange();
    range.setStart(t, 0);
    range.setEnd(t, Math.min(len, t.length));
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
  function pressInPanel(target, key, opts) {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...(opts || {}) }));
  }
  function isVisibleInPanel(el) {
    if (!el || el.style.display === 'none') return false;
    const cards = $('.omni-pdf-panel__cards').getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return r.height > 0 && r.bottom > cards.top && r.top < cards.bottom;
  }

  // ---------- scenarios ----------
  async function run() {
    for (let i = 0; i < 120 && textSpans().length < 4; i++) await sleep(250);
    const spans = textSpans();
    const HOST_ID = 'host-c1';
    const HOST_REPLY_ID = 'host-r1';
    let newId = null;

    await scenario('boot: panel mounts and pdf.js text layer renders', async () => {
      check($('#omni-pdf-panel'), 'comment panel (#omni-pdf-panel) not mounted');
      check(spans.length >= 4, 'pdf.js text layer did not render (spans=' + spans.length + ')');
      check(typeof window.__omniPdfState === 'function', '__omniPdfState debug hook missing');
    });
    if (spans.length < 4) return;

    await scenario('host omniSetComments renders existing comment, highlight and reply', async () => {
      window.postMessage(
        {
          type: 'omniSetComments',
          content: {
            uri: DOC_URI,
            author: 'tester',
            comments: [
              {
                id: HOST_ID,
                anchor: { text: spans[0].textContent, startLine: 0, startChar: 0, endLine: 0, endChar: 0, pdf: { page: 1, kind: 'text', rects: [relRect(spans[0])] } },
                content: 'existing host comment',
                author: 'alice',
                createdAt: new Date().toISOString(),
                replies: [{ id: HOST_REPLY_ID, content: 'existing reply', author: 'bob', createdAt: new Date().toISOString() }]
              }
            ]
          }
        },
        '*'
      );
      await sleep(250);
      const s = state();
      check(s.hostConnected, 'host connection not recognized after omniSetComments');
      check(s.cardCount === 1, 'expected 1 card, got ' + s.cardCount);
      check(s.highlightCount >= 1, 'expected highlight for host comment');
      check(cardText(HOST_ID) === 'existing host comment', 'card text mismatch: ' + cardText(HOST_ID));
      check(card(HOST_ID).querySelector('[data-reply-id="' + HOST_REPLY_ID + '"]'), 'reply not rendered');
    });

    await scenario('selecting text shows the 💬 Comment chip', async () => {
      selectSpanText(spans[3], 10);
      await sleep(200);
      check(state().chipVisible, 'selection chip not visible after selecting text');
    });

    await scenario('chip opens a visible draft comment box', async () => {
      selectSpanText(spans[3], 10);
      await sleep(200);
      const chip = $('.omni-pdf-chip');
      check(!chip.hidden, 'chip hidden before click');
      chip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await sleep(250);
      const input = $('#omni-pdf-draft-input');
      check(input, 'draft textarea (#omni-pdf-draft-input) not rendered');
      check(isVisibleInPanel(input.closest('.omni-pdf-card')), 'draft card is not visible in the comment panel');
      check(connectorIds().includes('__draft'), 'draft card is not linked to its selection');
    });

    await scenario('submitting the draft creates a focused card and saves to host', async () => {
      const before = savePosts().length;
      $('#omni-pdf-draft-input').value = 'brand new comment';
      $('[data-action="submit-draft"]').click();
      await sleep(250);
      const s = state();
      check(s.cardCount === 2, 'expected 2 cards after submit, got ' + s.cardCount);
      check(savePosts().length === before + 1, 'pdfSaveComments not posted on submit');
      const saved = lastSavedComments();
      const created = saved.find(c => c.content === 'brand new comment');
      check(created, 'saved payload missing the new comment');
      newId = created.id;
      check(card(newId).classList.contains('is-focused'), 'new card is not focused');
    });

    await scenario('only the active comment is linked, with a Docs-style elbow line', async () => {
      const ids = connectorIds();
      check(ids.length === 1 && ids[0] === newId, 'expected exactly one connector for the focused comment, got ' + JSON.stringify(ids));
      const d = $('#omni-pdf-connectors .omni-pdf-connector-line').getAttribute('d');
      check(!/ C /.test(d), 'connector should be an orthogonal elbow, not a Bezier curve: ' + d);
      check($$('#omni-pdf-connectors circle').length === 0, 'connector should not draw endpoint dots');
    });

    await scenario('clicking a highlight always opens its comment (repeated clicks never hide it)', async () => {
      for (let i = 0; i < 3; i++) {
        clickHighlight(HOST_ID);
        await sleep(150);
        const c = card(HOST_ID);
        check(c.classList.contains('is-focused'), 'click #' + (i + 1) + ': host card not focused');
        check(!c.classList.contains('is-collapsed'), 'click #' + (i + 1) + ': host card collapsed');
        check(isVisibleInPanel(c), 'click #' + (i + 1) + ': host card not visible in panel');
        check(connectorIds().join() === HOST_ID, 'click #' + (i + 1) + ': connector not on host comment');
      }
    });

    await scenario('clicking a highlight re-opens a card collapsed via ▾', async () => {
      card(HOST_ID).querySelector('[data-action="collapse"]').click();
      await sleep(100);
      check(card(HOST_ID).classList.contains('is-collapsed'), 'collapse button did not collapse the card');
      clickHighlight(HOST_ID);
      await sleep(150);
      check(!card(HOST_ID).classList.contains('is-collapsed'), 'highlight click did not re-open collapsed card');
    });

    await scenario('clicking blank page area clears the active link', async () => {
      clickBlankPageArea();
      await sleep(150);
      check(connectorIds().length === 0, 'connectors remain after clicking away: ' + JSON.stringify(connectorIds()));
      check(!$('.omni-pdf-card.is-focused'), 'a card is still focused after clicking away');
    });

    await scenario('hovering a highlight previews its link; leaving removes it', async () => {
      const p = centerOf(highlightOf(HOST_ID));
      pageHover(p.x, p.y);
      await sleep(80);
      check(connectorIds().join() === HOST_ID, 'hover did not draw link for host comment');
      check(highlightOf(HOST_ID).classList.contains('is-hovered'), 'hovered highlight not emphasized');
      clickBlankPageArea();
      const pr = page1().getBoundingClientRect();
      pageHover(pr.left + pr.width * 0.97, pr.top + pr.height * 0.97);
      await sleep(80);
      check(connectorIds().length === 0, 'link still drawn after hover left');
    });

    await scenario('✎ edits a root comment; Ctrl+Enter saves and persists', async () => {
      const before = savePosts().length;
      card(newId).querySelector('[data-action="edit"]:not([data-reply-id])').click();
      await sleep(120);
      const input = $('#omni-pdf-edit-input');
      check(input, 'edit textarea not shown after clicking ✎');
      check(input.value === 'brand new comment', 'edit box not prefilled: ' + input.value);
      input.value = 'edited comment';
      pressInPanel(input, 'Enter', { ctrlKey: true });
      await sleep(150);
      check(!$('#omni-pdf-edit-input'), 'edit box still open after save');
      check(cardText(newId) === 'edited comment', 'card text not updated: ' + cardText(newId));
      check(savePosts().length === before + 1, 'pdfSaveComments not posted after edit');
      const saved = lastSavedComments().find(c => c.id === newId);
      check(saved.content === 'edited comment' && saved.updatedAt, 'saved edit missing content/updatedAt');
    });

    await scenario('Esc cancels an edit without changing the comment', async () => {
      const before = savePosts().length;
      card(newId).querySelector('[data-action="edit"]:not([data-reply-id])').click();
      await sleep(120);
      const input = $('#omni-pdf-edit-input');
      input.value = 'should be discarded';
      pressInPanel(input, 'Escape');
      await sleep(120);
      check(!$('#omni-pdf-edit-input'), 'edit box still open after Esc');
      check(cardText(newId) === 'edited comment', 'Esc changed the comment: ' + cardText(newId));
      check(savePosts().length === before, 'Esc should not save');
    });

    await scenario('empty edit is rejected and keeps the edit box open', async () => {
      card(newId).querySelector('[data-action="edit"]:not([data-reply-id])').click();
      await sleep(120);
      $('#omni-pdf-edit-input').value = '   ';
      $('[data-action="save-edit"]').click();
      await sleep(120);
      check($('#omni-pdf-edit-input'), 'edit box closed on empty save');
      $('[data-action="cancel-edit"]').click();
      await sleep(100);
      check(cardText(newId) === 'edited comment', 'empty save altered comment');
    });

    await scenario('✎ edits a reply and persists it', async () => {
      card(HOST_ID).querySelector('[data-action="edit"][data-reply-id="' + HOST_REPLY_ID + '"]').click();
      await sleep(120);
      const input = $('#omni-pdf-edit-input');
      check(input && input.value === 'existing reply', 'reply edit box not prefilled');
      input.value = 'edited reply';
      $('[data-action="save-edit"]').click();
      await sleep(150);
      const replyText = card(HOST_ID).querySelector('[data-reply-id="' + HOST_REPLY_ID + '"] .omni-pdf-text').textContent.trim();
      check(replyText === 'edited reply', 'reply text not updated: ' + replyText);
      const saved = lastSavedComments().find(c => c.id === HOST_ID);
      check(saved.replies[0].content === 'edited reply', 'saved reply not updated');
      check(saved.content === 'existing host comment', 'editing a reply changed the root comment');
    });

    await scenario('reply composer still works next to edit', async () => {
      card(HOST_ID).querySelector('.omni-pdf-reply-trigger').click();
      await sleep(120);
      const input = $('#omni-pdf-reply-input');
      check(input, 'reply composer not opened');
      input.value = 'second reply';
      pressInPanel(input, 'Enter', { ctrlKey: true });
      await sleep(150);
      const saved = lastSavedComments().find(c => c.id === HOST_ID);
      check(saved.replies.length === 2 && saved.replies[1].content === 'second reply', 'reply not saved');
    });
  }

  window.addEventListener('load', () =>
    setTimeout(() => {
      run()
        .catch(err => results.push({ name: 'runner', ok: false, error: String(err) }))
        .finally(report);
    }, 300)
  );
})();
