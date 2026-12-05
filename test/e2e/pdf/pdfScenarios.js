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

    await runRegressionScenarios(spans);
  }

  // ---------- regression scenarios (each starts from a fresh host payload) ----------
  function makeComment(id, spanIdx, content, extra) {
    const span = textSpans()[spanIdx];
    return {
      id,
      anchor: { text: span.textContent, startLine: 0, startChar: 0, endLine: 0, endChar: 0, pdf: { page: 1, kind: 'text', rects: [relRect(span)] } },
      content,
      author: 'alice',
      createdAt: new Date().toISOString(),
      ...(extra || {})
    };
  }

  async function hostLoad(comments, uri) {
    window.postMessage({ type: 'omniSetComments', content: { uri: uri || DOC_URI, author: 'tester', comments } }, '*');
    await sleep(200);
  }

  function pressOnPage(key, opts) {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...(opts || {}) }));
  }

  function unresolvedCountLabel() {
    return ($('.omni-pdf-count')?.textContent || '').trim();
  }

  async function runRegressionScenarios(spans) {
    await scenario('comment content is HTML-escaped but keeps **bold** and `code` formatting', async () => {
      window.__omniXss = 0;
      await hostLoad([makeComment('x1', 0, '<img src=x onerror="window.__omniXss=1"> **bold** and `code`')]);
      const text = card('x1').querySelector('.omni-pdf-text');
      check(!text.querySelector('img'), 'raw <img> from comment content was injected into the DOM');
      check(text.textContent.includes('<img src=x'), 'escaped markup text not shown');
      check(text.querySelector('strong')?.textContent === 'bold', '**bold** not rendered');
      check(text.querySelector('code')?.textContent === 'code', '`code` not rendered');
      await sleep(100);
      check(window.__omniXss === 0, 'onerror handler from comment content executed');
    });

    await scenario('omniSetComments for a different document URI is ignored', async () => {
      await hostLoad([makeComment('keep', 0, 'mine')]);
      await hostLoad([makeComment('other', 1, 'not mine')], 'file:///some/other.pdf');
      check(card('keep') && !card('other'), 'comments from another document replaced this document\'s comments');
    });

    await scenario('host omniFocusComment focuses and expands a collapsed card', async () => {
      await hostLoad([makeComment('f1', 0, 'first'), makeComment('f2', 2, 'second')]);
      card('f2').querySelector('[data-action="collapse"]').click();
      await sleep(80);
      window.postMessage({ type: 'omniFocusComment', content: { uri: DOC_URI, commentId: 'f2' } }, '*');
      await sleep(200);
      check(card('f2').classList.contains('is-focused'), 'card not focused by omniFocusComment');
      check(!card('f2').classList.contains('is-collapsed'), 'card not expanded by omniFocusComment');
      check(connectorIds().join() === 'f2', 'focused card not linked');
    });

    await scenario('resolve hides the highlight and updates the count; reopen restores it', async () => {
      await hostLoad([makeComment('r1', 0, 'to resolve'), makeComment('r2', 2, 'stays open')]);
      check(unresolvedCountLabel() === '(2)', 'initial count wrong: ' + unresolvedCountLabel());
      card('r1').querySelector('[data-action="resolve"]').click();
      await sleep(120);
      check(card('r1').classList.contains('is-resolved'), 'card not marked resolved');
      check(!highlightOf('r1'), 'resolved comment still highlighted');
      check(unresolvedCountLabel() === '(1)', 'count not updated after resolve: ' + unresolvedCountLabel());
      check(lastSavedComments().find(c => c.id === 'r1').resolved === true, 'resolve not saved');
      card('r1').querySelector('[data-action="resolve"]').click();
      await sleep(120);
      check(highlightOf('r1') && !card('r1').classList.contains('is-resolved'), 'reopen did not restore highlight');
      check(lastSavedComments().find(c => c.id === 'r1').resolved === false, 'reopen not saved');
    });

    await scenario('replying to a specific reply records inReplyTo and shows the quote', async () => {
      await hostLoad([
        makeComment('t1', 0, 'root', { replies: [{ id: 'tr1', content: 'use a mutex', author: 'bob', createdAt: new Date().toISOString() }] })
      ]);
      card('t1').querySelector('[data-action="reply"][data-reply-to="tr1"]').click();
      await sleep(120);
      check(card('t1').querySelector('.omni-pdf-composer .omni-pdf-reply-quote')?.textContent.includes('@bob'), 'composer does not show the reply target');
      const input = $('#omni-pdf-reply-input');
      input.value = 'agreed';
      pressInPanel(input, 'Enter', { ctrlKey: true });
      await sleep(150);
      const saved = lastSavedComments().find(c => c.id === 't1');
      check(saved.replies[1].inReplyTo === 'tr1', 'inReplyTo not saved: ' + JSON.stringify(saved.replies[1]));
      check(card('t1').querySelectorAll('.omni-pdf-reply .omni-pdf-reply-quote').length === 1, 'answered reply does not show quote');
    });

    await scenario('clearing the reply target sends a whole-thread reply', async () => {
      card('t1').querySelector('[data-action="reply"][data-reply-to="tr1"]').click();
      await sleep(100);
      card('t1').querySelector('[data-action="clear-target"]').click();
      await sleep(100);
      const input = $('#omni-pdf-reply-input');
      input.value = 'whole thread';
      pressInPanel(input, 'Enter', { ctrlKey: true });
      await sleep(150);
      const r = lastSavedComments().find(c => c.id === 't1').replies.pop();
      check(r.content === 'whole thread' && !r.inReplyTo, 'reply still targeted after clearing: ' + JSON.stringify(r));
    });

    await scenario('Esc in the reply box collapses the card but keeps the typed reply', async () => {
      card('t1').querySelector('.omni-pdf-reply-trigger').click();
      await sleep(100);
      const input = $('#omni-pdf-reply-input');
      input.value = 'half-written';
      pressInPanel(input, 'Escape');
      await sleep(100);
      check(card('t1').classList.contains('is-collapsed'), 'card not collapsed on Esc');
      card('t1').querySelector('.omni-pdf-card__head').click();
      await sleep(120);
      check($('#omni-pdf-reply-input')?.value === 'half-written', 'typed reply lost after Esc');
      $('[data-action="cancel-reply"]').click();
      await sleep(80);
    });

    await scenario('Esc on a non-empty draft hides it; Ctrl+Enter brings it back with text', async () => {
      await hostLoad([]);
      selectSpanText(spans[4], 12);
      await sleep(150);
      pressOnPage('Enter', { ctrlKey: true });
      await sleep(200);
      const input = $('#omni-pdf-draft-input');
      check(input, 'Ctrl+Enter with a selection did not open a draft');
      input.value = 'keep me';
      pressInPanel(input, 'Escape');
      await sleep(120);
      check(state().hasHiddenDraft && state().draftText === 'keep me', 'draft not hidden with text preserved');
      check(!$('#omni-pdf-draft-input'), 'draft card still shown after Esc');
      pressOnPage('Enter', { ctrlKey: true });
      await sleep(200);
      check($('#omni-pdf-draft-input')?.value === 'keep me', 'Ctrl+Enter did not restore hidden draft text');
      $('[data-action="cancel-draft"]').click();
      await sleep(100);
      check(!state().hasDraft && !state().hasHiddenDraft, 'cancel did not discard the draft');
    });

    await scenario('Esc on an empty draft discards it', async () => {
      selectSpanText(spans[4], 12);
      await sleep(150);
      pressOnPage('m', { ctrlKey: true, shiftKey: true, code: 'KeyM' });
      await sleep(200);
      const input = $('#omni-pdf-draft-input');
      check(input, 'Ctrl+Shift+M with a selection did not open a draft');
      pressInPanel(input, 'Escape');
      await sleep(120);
      check(!state().hasDraft && !state().hasHiddenDraft, 'empty draft not discarded');
    });

    await scenario('host omniTriggerAddComment opens a draft for the current selection', async () => {
      selectSpanText(spans[5], 10);
      await sleep(150);
      window.postMessage({ type: 'omniTriggerAddComment', content: { uri: DOC_URI } }, '*');
      await sleep(200);
      check($('#omni-pdf-draft-input'), 'omniTriggerAddComment did not open a draft');
      $('[data-action="cancel-draft"]').click();
      await sleep(80);
    });

    await scenario('Alt+drag creates a region comment that saves as kind=region', async () => {
      const pr = page1().getBoundingClientRect();
      const x0 = pr.left + pr.width * 0.15, y0 = pr.top + pr.height * 0.55;
      const x1 = pr.left + pr.width * 0.45, y1 = pr.top + pr.height * 0.65;
      page1().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, altKey: true, clientX: x0, clientY: y0 }));
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x1, clientY: y1 }));
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x1, clientY: y1 }));
      await sleep(200);
      const input = $('#omni-pdf-draft-input');
      check(input, 'region draft not opened');
      check(input.closest('.omni-pdf-card').querySelector('.omni-pdf-quote').textContent.includes('Region on page 1'), 'draft quote is not a region');
      input.value = 'region note';
      $('[data-action="submit-draft"]').click();
      await sleep(150);
      const saved = lastSavedComments().find(c => c.content === 'region note');
      check(saved && saved.anchor.pdf.kind === 'region', 'region comment not saved as kind=region');
      const r = saved.anchor.pdf.rects[0];
      check(Math.abs(r.x - 0.15) < 0.02 && Math.abs(r.w - 0.3) < 0.02, 'region rect wrong: ' + JSON.stringify(r));
      check(highlightOf(saved.id)?.classList.contains('is-region'), 'region highlight not drawn');
    });

    await scenario('▭ Region toggle enables region mode and Esc leaves it', async () => {
      $('[data-action="toggle-region"]').click();
      await sleep(100);
      check(state().regionMode && $('.omni-pdf-overlay.is-region-mode'), 'region mode not enabled');
      pressOnPage('Escape');
      await sleep(100);
      check(!state().regionMode && !$('.omni-pdf-overlay.is-region-mode'), 'Esc did not exit region mode');
    });

    await scenario('▾ All collapses every card, then expands them again', async () => {
      await hostLoad([makeComment('a1', 0, 'one'), makeComment('a2', 2, 'two'), makeComment('a3', 4, 'three')]);
      $('[data-action="toggle-collapse-all"]').click();
      await sleep(100);
      check($$('.omni-pdf-card:not(.is-collapsed)').length === 0, 'some cards not collapsed');
      check($('[data-action="toggle-collapse-all"]').textContent.includes('▸'), 'button label not updated');
      $('[data-action="toggle-collapse-all"]').click();
      await sleep(100);
      check($$('.omni-pdf-card.is-collapsed').length === 0, 'some cards still collapsed');
    });

    await scenario('cards for nearby comments stack without overlapping', async () => {
      // Use the layout target (translateY + height), not getBoundingClientRect: cards animate `transform`,
      // and mid-transition rects reflect the animation, not the final stacking.
      const boxes = ['a1', 'a2', 'a3']
        .map(id => {
          const el = card(id);
          const y = parseFloat((el.style.transform.match(/translateY\(([-\d.]+)px\)/) || [])[1]);
          return { top: y, bottom: y + el.offsetHeight };
        })
        .sort((a, b) => a.top - b.top);
      for (let i = 1; i < boxes.length; i++) {
        check(boxes[i].top >= boxes[i - 1].bottom, 'cards overlap: ' + JSON.stringify(boxes));
      }
    });

    await scenario('deleting a reply and a thread updates UI and saves', async () => {
      await hostLoad([
        makeComment('d1', 0, 'thread', { replies: [{ id: 'dr1', content: 'gone soon', author: 'bob', createdAt: new Date().toISOString() }] }),
        makeComment('d2', 2, 'other thread')
      ]);
      card('d1').querySelector('[data-action="delete-reply"][data-reply-id="dr1"]').click();
      await sleep(120);
      check(!card('d1').querySelector('[data-reply-id="dr1"]'), 'reply still shown');
      check((lastSavedComments().find(c => c.id === 'd1').replies || []).length === 0, 'reply delete not saved');
      card('d1').querySelector('[data-action="delete"]').click();
      await sleep(120);
      check(!card('d1') && !highlightOf('d1'), 'deleted thread still rendered');
      check(lastSavedComments().map(c => c.id).join() === 'd2', 'thread delete not saved correctly');
    });

    await scenario('an open edit survives a host refresh without losing typed text', async () => {
      card('d2').querySelector('[data-action="edit"]').click();
      await sleep(120);
      $('#omni-pdf-edit-input').value = 'typing in progress';
      await hostLoad([makeComment('d2', 2, 'other thread')]);
      check($('#omni-pdf-edit-input')?.value === 'typing in progress', 'host refresh discarded the open edit');
      $('[data-action="cancel-edit"]').click();
      await sleep(80);
    });

    await scenario('opening edit closes an open reply composer (one composer per card)', async () => {
      card('d2').querySelector('.omni-pdf-reply-trigger').click();
      await sleep(100);
      card('d2').querySelector('[data-action="edit"]').click();
      await sleep(120);
      check($('#omni-pdf-edit-input') && !$('#omni-pdf-reply-input'), 'edit and reply composers open together');
      $('[data-action="cancel-edit"]').click();
      await sleep(80);
    });

    await scenario('highlights stay aligned with the text after zooming', async () => {
      const app = window.PDFViewerApplication;
      check(app && app.pdfViewer, 'PDFViewerApplication not available');
      await hostLoad([makeComment('z1', 1, 'zoom me')]);
      app.pdfViewer.currentScale = app.pdfViewer.currentScale * 1.5;
      for (let i = 0; i < 20; i++) {
        await sleep(150);
        if (textSpans().length >= 4 && highlightOf('z1')) break;
      }
      const hl = highlightOf('z1');
      check(hl, 'highlight missing after zoom');
      const h = hl.getBoundingClientRect();
      const s = textSpans()[1].getBoundingClientRect();
      const cx = h.left + h.width / 2, cy = h.top + h.height / 2;
      check(cx >= s.left - 2 && cx <= s.right + 2 && cy >= s.top - 2 && cy <= s.bottom + 2, 'highlight drifted off its text after zoom');
    });

    await scenario('⇥ hides the comment panel and its connectors; toggling restores them', async () => {
      clickHighlight('z1');
      await sleep(120);
      check(connectorIds().length === 1, 'precondition: focused comment should be linked');
      $('[data-action="toggle-panel"]').click();
      await sleep(250);
      check($('#omni-pdf-panel').classList.contains('is-hidden'), 'panel not hidden');
      check($('[data-action="toggle-panel"]').textContent === '⇤', 'toggle-panel icon should flip to ⇤');
      check(getComputedStyle($('[data-action="toggle-config"]')).display === 'none', 'header buttons must hide when panel is hidden');
      check(getComputedStyle($('[data-action="cycle-kind-filter"]')).display === 'none', 'kind filter must hide when panel is hidden');
      check(connectorIds().length === 0, 'connectors still drawn with hidden panel');
      $('[data-action="toggle-panel"]').click();
      await sleep(250);
      check(!$('#omni-pdf-panel').classList.contains('is-hidden'), 'panel not shown again');
      check($('[data-action="toggle-panel"]').textContent === '⇥', 'toggle-panel icon should flip back to ⇥');
    });

    await scenario('✓ button in PDF header toggles showing and hiding resolved comments', async () => {
      await hostLoad([
        makeComment('sr1', 0, 'resolved one', { resolved: true }),
        makeComment('sr2', 2, 'open one', { resolved: false })
      ]);
      check(state().showResolved === true && state().cardCount === 2, 'expected both cards visible initially');
      $('[data-action="toggle-resolved"]').click();
      await sleep(120);
      check(state().showResolved === false && state().cardCount === 1, 'resolved card not hidden: ' + JSON.stringify(state()));
      check(card('sr2') && !card('sr1'), 'wrong card hidden');
      $('[data-action="toggle-resolved"]').click();
      await sleep(120);
      check(state().showResolved === true && state().cardCount === 2, 'resolved card not restored');
    });

    await scenario('◐ button in PDF header cycles UI style presets', async () => {
      const seen = new Set();
      for (let i = 0; i < 9; i++) {
        $('[data-action="cycle-style"]').click();
        await sleep(60);
        const cur = state().uiStyle;
        check($('#omni-pdf-panel').getAttribute('data-omni-style') === cur, 'data-omni-style mismatch for ' + cur);
        seen.add(cur);
        if (cur === 'google-docs') {
          const cardEl = $('.omni-pdf-card');
          check(getComputedStyle(cardEl).borderRadius === '12px', 'google-docs PDF card borderRadius not 12px');
        }
      }
      check(seen.size === 9, 'expected 9 unique PDF UI style presets, got ' + seen.size);
    });

    await scenario('1-click highlight swatch, bookmark, and kind filter work in PDF', async () => {
      await hostLoad([]);
      selectSpanText(textSpans()[0], 10);
      await sleep(120);
      const greenSwatch = $('[data-action="quick-highlight"][data-color="green"]');
      check(greenSwatch && !$('.omni-pdf-chip-bar').hidden, 'quick-highlight swatch not visible');
      greenSwatch.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      await sleep(120);
      check(lastSavedComments().length === 1 && lastSavedComments()[0].kind === 'highlight' && lastSavedComments()[0].highlightColor === 'green', '1-click highlight did not save with kind=highlight & color=green');
      check($('.omni-pdf-hl[data-hl-color="green"]'), 'green highlight rect not rendered');

      selectSpanText(textSpans()[1], 10);
      await sleep(120);
      const markBtn = Array.from(document.querySelectorAll('.omni-pdf-chip-action')).find(b => b.textContent.includes('Mark'));
      check(markBtn, 'Mark button missing');
      markBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      await sleep(120);
      check(lastSavedComments().length === 2 && lastSavedComments()[1].kind === 'bookmark', '1-click bookmark did not save');

      const filterBtn = $('[data-action="cycle-kind-filter"]');
      filterBtn.click(); // -> comment (0)
      await sleep(80);
      check(state().cardCount === 0, 'comment filter should show 0 cards');
      filterBtn.click(); // -> highlight (1)
      await sleep(80);
      check(state().cardCount === 1, 'highlight filter should show 1 card');
      filterBtn.click(); // -> note (0)
      filterBtn.click(); // -> bookmark (1)
      await sleep(80);
      check(state().cardCount === 1, 'bookmark filter should show 1 card');
      filterBtn.click(); // -> ink (0)
      await sleep(80);
      check(state().cardCount === 0, 'ink filter should show 0 cards');
      filterBtn.click(); // -> all (2)
      await sleep(80);
      check(state().cardCount === 2, 'all filter should show 2 cards');
    });

    await scenario('stylus pen PointerEvent draws and saves an ink annotation on PDF page', async () => {
      await hostLoad([]);
      const page = document.querySelector('#viewer .page[data-page-number="1"]');
      const pr = page.getBoundingClientRect();
      page.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 7,
        clientX: pr.left + pr.width * 0.2, clientY: pr.top + pr.height * 0.2, pressure: 0.7
      }));
      document.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 7,
        clientX: pr.left + pr.width * 0.4, clientY: pr.top + pr.height * 0.3, pressure: 0.85
      }));
      document.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 7
      }));
      await sleep(120);
      const saved = lastSavedComments();
      check(saved.length === 1 && saved[0].kind === 'ink', 'stylus stroke did not save as kind=ink');
      check(saved[0].anchor?.pdf?.strokes?.length === 1 && saved[0].anchor.pdf.strokes[0].points.length >= 2, 'ink strokes missing points');
      check($('.omni-pdf-ink-path'), 'ink SVG path not rendered on PDF page');
      check($('.omni-pdf-kind-badge.is-ink'), 'ink badge not rendered in card');
    });

    await scenario('LaTeX math equations render inside PDF comments', async () => {
      await hostLoad([makeComment('m1', 0, 'Energy $E = mc^2$ and $\\frac{\\alpha}{\\beta}$')]);
      const cardEl = card('m1');
      check(cardEl && cardEl.querySelector('.omni-math-inline') && cardEl.querySelector('.omni-math-frac'), 'LaTeX math did not render in PDF comment');
    });

    await scenario('margin note with LaTeX, color-dot switching, and Pen toggle work in PDF', async () => {
      await hostLoad([]);
      selectSpanText(textSpans()[0], 10);
      await sleep(120);
      const noteBtn = Array.from(document.querySelectorAll('.omni-pdf-chip-action')).find(b => b.textContent.includes('Note'));
      check(noteBtn, 'Note button missing in PDF chip bar');
      noteBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      await sleep(100);
      $('#omni-pdf-draft-input').value = 'Check $\\sqrt{x}$';
      $('[data-action="submit-draft"]').click();
      await sleep(120);
      const noteSaved = lastSavedComments()[0];
      check(noteSaved && noteSaved.kind === 'note', 'margin note did not save as kind=note');
      const noteCard = card(noteSaved.id);
      check(noteCard && noteCard.querySelector('.omni-pdf-kind-badge.is-note') && noteCard.querySelector('.omni-math-sqrt'), 'note badge or sqrt math missing');
      check(!noteCard.querySelector('.omni-pdf-reply-trigger'), 'margin note should not show reply trigger');

      noteCard.querySelector('.omni-pdf-color-dot.is-blue').click();
      await sleep(100);
      check(lastSavedComments()[0].highlightColor === 'blue' && $('.omni-pdf-hl[data-hl-color="blue"]'), 'color-dot switch to blue did not persist');

      const penBtn = $('[data-action="toggle-pen"]');
      penBtn.click();
      await sleep(80);
      check(penBtn.classList.contains('is-active') && $('.omni-pdf-overlay.is-pen-mode'), 'Pen mode did not activate');
      const page = document.querySelector('#viewer .page[data-page-number="1"]');
      const pr = page.getBoundingClientRect();
      page.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', button: 0, pointerId: 9, clientX: pr.left + 20, clientY: pr.top + 20 }));
      document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', pointerId: 9, clientX: pr.left + 60, clientY: pr.top + 40 }));
      document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse', pointerId: 9 }));
      await sleep(100);
      check(lastSavedComments().length === 2 && lastSavedComments()[1].kind === 'ink', 'Pen mode mouse fallback did not save ink stroke');
      penBtn.click();
    });

    await scenario('customStyle overrides and LaTeX math in replies render in PDF', async () => {
      window.postMessage({
        type: 'omniSetComments',
        uri: DOC_URI,
        comments: [
          makeComment('cs1', 0, 'Styled card', {
            replies: [{ id: 'csr1', content: 'Reply $\\alpha \\neq \\beta$', author: 'bob', createdAt: new Date().toISOString() }]
          })
        ],
        commentBoxConfig: {
          uiStyle: 'default',
          customStyle: { borderRadius: 18, backgroundColor: '#112233' }
        }
      }, '*');
      await sleep(140);
      const panel = $('#omni-pdf-panel');
      check(panel.getAttribute('data-custom-radius') === '1' && panel.getAttribute('data-custom-bg') === '1', 'customStyle attrs missing on PDF panel');
      check(getComputedStyle(card('cs1')).borderRadius === '18px', 'custom borderRadius 18px not applied to PDF card');
      check(card('cs1').querySelector('.omni-pdf-reply .omni-math-inline'), 'LaTeX math did not render in PDF reply');

      const placeBtn = $('[data-action="cycle-placement"]');
      check(placeBtn, 'cycle-placement button missing');
      const seenPlacements = new Set();
      for (let i = 0; i < 4; i++) {
        placeBtn.click();
        await sleep(50);
        seenPlacements.add($('#omni-pdf-panel').getAttribute('data-omni-placement'));
      }
      check(seenPlacements.size === 4, 'expected 4 PDF placement modes, got ' + seenPlacements.size);
    });

    await scenario('⚙ PDF config popover & live omniUpdateCommentBoxConfig work', async () => {
      $('[data-action="toggle-config"]').click();
      await sleep(80);
      const pop = $('#omni-pdf-config-popover');
      check(pop && !pop.hidden && state().configOpen === true, 'PDF config popover did not open');

      $('[data-action="cfg-set"][data-cfg-key="widthMode"][data-cfg-val="wide"]').click();
      await sleep(60);
      check(state().widthMode === 'wide' && document.documentElement.style.getPropertyValue('--omni-pdf-panel-width') === '380px', 'PDF wide widthMode not applied');

      $('[data-action="cfg-set"][data-cfg-key="fontSize"][data-cfg-val="14"]').click();
      await sleep(60);
      check(state().fontSize === 14 && $('#omni-pdf-panel').style.fontSize === '14px', 'PDF fontSize 14px not applied');

      $('[data-action="cfg-toggle"][data-cfg-key="showAvatars"]').click();
      await sleep(60);
      check(state().showAvatars === false && $('#omni-pdf-panel').classList.contains('no-avatars'), 'PDF showAvatars toggle did not hide avatars');

      window.postMessage({
        type: 'omniUpdateCommentBoxConfig',
        content: { uiStyle: 'notion', placement: 'margin-right', widthMode: 'standard', fontSize: 12, showAvatars: true }
      }, '*');
      await sleep(80);
      check(state().uiStyle === 'notion' && state().widthMode === 'standard' && state().showAvatars === true, 'omniUpdateCommentBoxConfig did not update PDF state');
      $('[data-action="toggle-config"]').click();
    });

    await scenario('PDF comments and notes support voice attachment & inline mic button', async () => {
      await hostLoad([
        makeComment('v1', 0, '', {
          kind: 'note',
          voice: { audioUrl: 'data:audio/webm;base64,AAAA', mimeType: 'audio/webm', durationSec: 4, transcript: 'Check figure 1' }
        })
      ]);
      const vc = card('v1');
      check(vc && vc.querySelector('.omni-pdf-kind-badge.is-note'), 'PDF note badge missing');
      check(vc.querySelector('.omni-pdf-voice-player') && vc.querySelector('.omni-pdf-voice-dur')?.textContent.includes('0:04'), 'PDF voice player or duration missing');
      check(vc.querySelector('.omni-pdf-voice-tr')?.textContent.includes('Check figure 1'), 'PDF voice transcript missing');

      selectSpanText(textSpans()[0], 8);
      await sleep(100);
      $('.omni-pdf-chip').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      await sleep(100);
      check($('[data-action="pdf-voice-rec"]'), 'PDF inline voice record button missing in draft');
      $('[data-action="cancel-draft"]').click();
    });

    await scenario('PDF icon hover hints (#omni-icon-hint) and voiceEnabled=false toggle work', async () => {
      const btn = $('#omni-pdf-panel [data-action="toggle-resolved"]');
      btn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await sleep(40);
      const tip = document.getElementById('omni-icon-hint');
      check(tip && tip.classList.contains('is-visible') && tip.textContent.length > 0, 'PDF icon hover hint did not appear');
      btn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));

      window.postMessage({ type: 'omniUpdateCommentBoxConfig', content: { voiceEnabled: false } }, '*');
      await sleep(80);
      check(!$('.omni-pdf-voice-player'), 'PDF voice player should hide when voiceEnabled=false');
      window.postMessage({ type: 'omniUpdateCommentBoxConfig', content: { voiceEnabled: true } }, '*');
      await sleep(60);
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
