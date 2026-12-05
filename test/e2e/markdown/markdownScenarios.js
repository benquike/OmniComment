/* eslint-disable no-undef */
// In-page E2E scenarios for media/markdown-editor/omniAnnotations.js running inside real Vditor.
// Exercises comment dialog UI behavior across editor modes (IR, WYSIWYG, SV) and Markdown UI
// components (headings, paragraphs, tables, numbered/bullet/task lists, diagrams/code, blockquotes).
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
    await sleep(60);
  }

  function report() {
    const pre = document.createElement('pre');
    pre.id = 'omni-e2e-result';
    pre.textContent = JSON.stringify({ results, errors: window.__omniE2EErrors || [] });
    document.body.appendChild(pre);
  }

  const state = () => window.__omniGetInlineState();
  const posts = () => window.__omniE2EPosts || [];
  const savePosts = () =>
    posts().filter(p => p && p.type === 'command' && Array.isArray(p.content) && p.content[0] === 'omnicomment.webviewSaveComments');
  const lastSavedComments = () => {
    const s = savePosts();
    return s.length ? s[s.length - 1].content[1].comments : null;
  };
  const configPosts = () =>
    posts().filter(p => p && p.type === 'command' && Array.isArray(p.content) && p.content[0] === 'omnicomment.saveCommentBoxConfig');

  function visibleEditorRoot() {
    for (const sel of ['.vditor-ir', '.vditor-wysiwyg', '.vditor-sv']) {
      const panel = $(sel);
      if (!panel) continue;
      const hidden = panel.classList.contains('vditor-panel--none') || panel.style.display === 'none' || panel.offsetHeight === 0;
      if (!hidden) return panel.querySelector('.vditor-reset') || panel;
    }
    return $('#vditor .vditor-reset');
  }

  function selectTextInDom(needle, occurrence = 0) {
    const root = visibleEditorRoot();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p || p.closest('.vditor-ir__marker, .vditor-wysiwyg__marker, .omni-storage-block')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let seen = 0;
    let node;
    while ((node = walker.nextNode())) {
      const idx = (node.nodeValue || '').indexOf(needle);
      if (idx !== -1) {
        if (seen === occurrence) {
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + needle.length);
          const sel = getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          return node;
        }
        seen++;
      }
    }
    throw new Error('Could not find text "' + needle + '" (occurrence ' + occurrence + ') in visible editor');
  }

  async function addCommentViaComposer(anchorOrSelection, bodyText, useSelection = true) {
    if (useSelection) {
      selectTextInDom(anchorOrSelection);
      await sleep(80);
      window.__omniOpenAddComment();
    } else {
      window.__omniOpenAddComment(anchorOrSelection);
    }
    await sleep(120);
    const input = $('#omni-inline-new-comment-input');
    check(input, 'new comment textarea (#omni-inline-new-comment-input) did not open');
    check($('.vditor-sponsor-popup'), 'Vditor focus guard missing while composer is open');
    input.value = bodyText;
    $('[data-action="submit-new-comment"]').click();
    await sleep(150);
  }

  async function hostLoad(comments, config) {
    window.postMessage(
      {
        type: 'setOmniComments',
        content: {
          uri: DOC_URI,
          storageMode: 'database',
          author: 'tester',
          comments,
          ...(config ? { commentBoxConfig: config } : {})
        }
      },
      '*'
    );
    await sleep(180);
  }

  async function switchEditorMode(mode) {
    window.postMessage({ type: 'markdownConfig', content: { editMode: mode } }, '*');
    await sleep(300);
  }

  async function run() {
    for (let i = 0; i < 80; i++) {
      if (typeof window.__omniGetInlineState === 'function' && visibleEditorRoot()?.querySelector('h1')) break;
      await sleep(150);
    }

    await scenario('boot (IR mode): Vditor renders headings, table, lists, diagram, code, blockquote', async () => {
      const root = visibleEditorRoot();
      check(root, 'visible editor root missing');
      check(root.querySelector('h1'), 'heading missing');
      check(root.querySelector('table'), 'table missing');
      check(root.querySelector('ol li'), 'numbered list missing');
      check(root.querySelector('ul li'), 'bullet/task list missing');
      check(root.querySelector('blockquote'), 'blockquote missing');
      check(root.querySelector('pre, [data-type="code-block"]'), 'code/diagram block missing');
    });

    await scenario('IR mode: comment dialog on heading (H1) and paragraph (P) anchors to each block', async () => {
      await hostLoad([]);
      await addCommentViaComposer('Architecture Overview', 'heading note');
      await addCommentViaComposer('greedy heap simulator', 'paragraph note');
      const st = state();
      check(st.threadCount === 2 && st.visibleThreadCount === 2, 'expected 2 visible threads, got ' + JSON.stringify(st));
      check(st.commentRangesBlocks.includes('H1') && st.commentRangesBlocks.includes('P'), 'expected H1 and P blocks: ' + JSON.stringify(st.commentRangesBlocks));
      check(st.gutterChipCount >= 2, 'expected gutter chips for H1 and P');
    });

    await scenario('IR mode: table cell inline code and partial bold keep balanced anchors & TR gutter target', async () => {
      await hostLoad([]);
      await addCommentViaComposer('HloBuffer', 'code cell note');
      await addCommentViaComposer('tie-breakers', 'bold cell note');
      const st = state();
      const saved = lastSavedComments();
      check(saved.length === 2, 'expected 2 saved table comments');
      check(saved[0].anchor.text === 'HloBuffer', 'code cell anchor corrupted: ' + saved[0].anchor.text);
      check(saved[1].anchor.text === 'tie-breakers', 'partial bold anchor has stray markers: ' + saved[1].anchor.text);
      check(st.commentRangesDetails.every(d => d.blockTag === 'TABLE' && d.gutterTargetTag === 'TR'), 'table comments must anchor to TABLE/TR: ' + JSON.stringify(st.commentRangesDetails));
      check(document.querySelectorAll('table .vditor-ir__node--expand').length === 0, 'table IR syntax markers stayed expanded');
    });

    await scenario('IR mode: numbered list stacks two comments on same <li> without unclosed "["', async () => {
      await hostLoad([]);
      await addCommentViaComposer('cannot read VMEM', 'first list note');
      await addCommentViaComposer('lambda_collection.cc:833-847', 'second list note');
      const st = state();
      const saved = lastSavedComments();
      check(saved.length === 2, 'expected 2 saved list comments');
      check(!saved[1].anchor.text.includes('['), 'second list comment kept unclosed "[": ' + saved[1].anchor.text);
      check(st.visibleThreadCount === 2, 'both list comments must be visible: ' + st.visibleThreadCount);
      check(st.zoneCount === 1, 'two comments on same <li> must stack in 1 zone, got ' + st.zoneCount);
      check(st.commentRangesDetails.every(d => d.blockTag === 'LI'), 'list comments must resolve to LI: ' + JSON.stringify(st.commentRangesDetails));
    });

    await scenario('IR mode: diagram (mermaid) and code block comments anchor cleanly', async () => {
      await hostLoad([]);
      await addCommentViaComposer('TensorNode', 'diagram note', false);
      await addCommentViaComposer('assign_vmem_buffer', 'code block note', false);
      const st = state();
      check(st.visibleThreadCount === 2, 'diagram and code comments must both be visible');
      check(st.commentRangesDetails.every(d => Boolean(d.blockTag)), 'both diagram and code comments must attach to valid blocks');
    });

    await scenario('IR mode: blockquote comment attaches to BLOCKQUOTE or its inner P', async () => {
      await hostLoad([]);
      await addCommentViaComposer('existing_out pinned in HBM', 'quote note');
      const st = state();
      check(st.visibleThreadCount === 1 && (st.commentRangesBlocks[0] === 'BLOCKQUOTE' || st.commentRangesBlocks[0] === 'P'), 'expected BLOCKQUOTE/P, got ' + JSON.stringify(st.commentRangesBlocks));
    });

    await scenario('comment dialog actions: edit (Ctrl+Enter & Esc cancel), reply, reply-to-reply', async () => {
      await hostLoad([]);
      await addCommentViaComposer('Architecture Overview', 'initial comment');
      const cid = lastSavedComments()[0].id;
      $('[data-action="start-edit"][data-comment-id="' + cid + '"]').click();
      await sleep(100);
      const editInput = $('#omni-edit-input-' + CSS.escape(cid));
      check(editInput && editInput.value === 'initial comment', 'edit input not prefilled');
      editInput.value = 'discarded';
      editInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await sleep(100);
      check(state().threads[0].content === 'initial comment', 'Esc altered comment');

      $('[data-action="start-edit"][data-comment-id="' + cid + '"]').click();
      await sleep(100);
      const editInput2 = $('#omni-edit-input-' + CSS.escape(cid));
      editInput2.value = 'edited comment';
      editInput2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
      await sleep(140);
      check(lastSavedComments()[0].content === 'edited comment', 'edited comment not saved');

      $('[data-action="open-reply"][data-comment-id="' + cid + '"]').click();
      await sleep(100);
      const replyInput = $('#omni-reply-input-' + CSS.escape(cid));
      replyInput.value = 'first reply';
      replyInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
      await sleep(140);
      const rid = lastSavedComments()[0].replies[0].id;

      $('[data-action="open-reply"][data-reply-to="' + rid + '"]').click();
      await sleep(100);
      check($('.omni-inline-reply-target')?.textContent.includes('first reply'), 'reply-to-reply target chip missing');
      const replyInput2 = $('#omni-reply-input-' + CSS.escape(cid));
      replyInput2.value = 'nested reply';
      $('[data-action="submit-reply"]').click();
      await sleep(140);
      check(lastSavedComments()[0].replies[1].inReplyTo === rid, 'inReplyTo not saved');
    });

    await scenario('hide/reopen: chevron ^, gutter chip, toggleCollapseAll, and resolved comments', async () => {
      await hostLoad([]);
      await addCommentViaComposer('Architecture Overview', 'will resolve');
      await addCommentViaComposer('greedy heap simulator', 'stays open');
      const cResolved = lastSavedComments()[0].id;
      $('[data-action="toggle-resolve"][data-comment-id="' + cResolved + '"]').click();
      await sleep(150);
      check(lastSavedComments()[0].resolved === true, 'comment not marked resolved');
      check(state().gutterChipCount >= 2, 'resolved comment must still have a gutter chip so it can be hidden');

      $('[data-action="toggle-collapse-comment"][data-comment-id="' + cResolved + '"]').click();
      await sleep(100);
      check(state().visibleThreadCount === 1, 'chevron ^ did not hide resolved comment');

      window.postMessage({ type: 'toggleCollapseAllOmniComments' }, '*');
      await sleep(120);
      check(state().visibleThreadCount === 0, 'toggleCollapseAllOmniComments did not hide all comment boxes');
      window.postMessage({ type: 'toggleCollapseAllOmniComments' }, '*');
      await sleep(120);
      check(state().visibleThreadCount === 2, 'second toggleCollapseAllOmniComments did not expand all boxes');

      const firstChip = $('.omni-gutter-chip');
      firstChip.click();
      await sleep(100);
      check(state().visibleThreadCount === 1, 'gutter chip click did not hide block comment');
      $('.omni-gutter-chip.is-collapsed').click();
      await sleep(100);
      check(state().visibleThreadCount === 2, 'collapsed gutter chip click did not reopen block comment');
    });

    await scenario('config popover: show/hide resolved comments, width preset, and UI style presets', async () => {
      const unresolvedCid = lastSavedComments()[1].id;
      $('[data-action="configure-comment-box"][data-comment-id="' + unresolvedCid + '"]').click();
      await sleep(120);
      const popover = $('.omni-config-popover');
      check(popover, 'config popover did not open');

      $('[data-config-set="widthMode"][data-config-val="compact"]').click();
      await sleep(100);
      check(state().commentBoxConfig.widthMode === 'compact', 'widthMode did not switch to compact');

      for (const preset of [
        'google-docs',
        'notion',
        'github',
        'sticky-note',
        'glass',
        'minimal',
        'bordered',
        'high-contrast',
        'default'
      ]) {
        $('[data-config-set="uiStyle"][data-config-val="' + preset + '"]').click();
        await sleep(80);
        check(state().commentBoxConfig.uiStyle === preset, 'uiStyle did not update to ' + preset);
        check($('.omni-inline-zone[data-omni-style="' + preset + '"]'), 'zone missing data-omni-style=' + preset);
        if (preset === 'google-docs') {
          const threadEl = $('.omni-inline-zone[data-omni-style="google-docs"] .omni-inline-thread');
          const headerEl = threadEl?.querySelector('.omni-inline-thread__header');
          const avatarEl = threadEl?.querySelector('.omni-inline-avatar');
          check(getComputedStyle(threadEl).borderRadius === '12px', 'google-docs card borderRadius not 12px');
          check(getComputedStyle(headerEl).borderBottomStyle === 'none', 'google-docs header should be seamless (no border-bottom)');
          check(getComputedStyle(avatarEl).width === '26px', 'google-docs avatar width not 26px');
        }
      }

      for (const pl of ['margin-right', 'margin-left', 'sidebar', 'floating', 'inline']) {
        $('[data-config-set="placement"][data-config-val="' + pl + '"]').click();
        await sleep(60);
        check(state().commentBoxConfig.placement === pl, 'placement did not update to ' + pl);
        check($('.omni-inline-zone[data-omni-placement="' + pl + '"]'), 'zone missing data-omni-placement=' + pl);
      }

      const showResolvedToggle = $('[data-config-toggle="showResolved"]');
      check(showResolvedToggle && showResolvedToggle.checked === true, 'showResolved checkbox missing or not checked by default');
      showResolvedToggle.click();
      await sleep(150);
      check(state().commentBoxConfig.showResolved === false, 'showResolved did not update to false');
      check(state().visibleThreadCount === 1, 'resolved comment box must be hidden when showResolved=false, got ' + state().visibleThreadCount);
      check(configPosts().some(p => p.content[1]?.showResolved === false), 'saveCommentBoxConfig did not emit showResolved=false');

      $('[data-config-toggle="showResolved"]').click();
      await sleep(150);
      check(state().commentBoxConfig.showResolved === true && state().visibleThreadCount === 2, 're-checking showResolved did not restore resolved comment');
      $('[data-action="close-config-popover"]')?.click();
      await sleep(80);
    });

    await scenario('WYSIWYG mode: comment boxes render and new comment dialog works', async () => {
      await switchEditorMode('wysiwyg');
      const st1 = state();
      check(st1.visibleThreadCount === 2 && st1.zoneCount >= 2, 'comments did not render after switching to wysiwyg: ' + JSON.stringify(st1));
      await addCommentViaComposer('Bullet item alpha', 'wysiwyg list note');
      check(state().visibleThreadCount === 3, 'new comment in wysiwyg mode not visible');
      await switchEditorMode('ir');
      check(state().visibleThreadCount === 3, 'comments lost after switching back from wysiwyg to ir');
    });

    await scenario('1-click highlight and bookmark in Markdown selection bar', async () => {
      const selOk = selectTextInDom('Bullet item alpha');
      check(selOk, 'failed to select text for quick highlight');
      document.dispatchEvent(new Event('mouseup'));
      await sleep(80);
      const sw = $('[data-omni-quick-hl="green"]');
      check(sw && !$('.omni-selection-chip-bar').hidden, 'Markdown selection chip bar not visible');
      sw.click();
      await sleep(120);
      const hlItem = lastSavedComments().find(c => c.kind === 'highlight' && c.highlightColor === 'green');
      check(hlItem, '1-click green highlight not saved in Markdown');
      check($('.omni-inline-status-badge.is-highlight'), 'highlight badge not rendered');
    });

    await scenario('LaTeX math equations & stylus handwriting math pad work in Markdown', async () => {
      const selOk = selectTextInDom('greedy heap simulator');
      check(selOk, 'failed to select text for math comment');
      $('.omni-selection-chip').click();
      await sleep(100);
      const input = $('#omni-inline-new-comment-input');
      check(input, 'new comment input not open');
      input.value = 'Loss $L = \\frac{1}{n} \\sum_{i=1}^n x_i^2$ and $$\\alpha + \\beta = \\gamma$$';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(60);
      const preview = $('#omni-new-math-preview');
      check(preview && !preview.hidden && preview.querySelector('.omni-math-frac') && preview.querySelector('.omni-math-block'), 'live math preview did not render');

      // Test stylus handwriting math pad
      $('[data-action="toggle-handwrite-math"]').click();
      await sleep(60);
      const pad = $('#omni-hw-pad');
      check(pad && !$('#omni-new-handwrite-panel').hidden, 'handwriting math pad did not open');
      const r = pad.getBoundingClientRect();
      const drawStroke = (x1, y1, x2, y2, id) => {
        pad.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'pen', pointerId: id, clientX: r.left + r.width * x1, clientY: r.top + r.height * y1 }));
        pad.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'pen', pointerId: id, clientX: r.left + r.width * x2, clientY: r.top + r.height * y2 }));
        pad.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'pen', pointerId: id }));
      };
      drawStroke(0.5, 0.1, 0.5, 0.35, 1);
      drawStroke(0.2, 0.5, 0.8, 0.5, 2);
      drawStroke(0.5, 0.65, 0.5, 0.9, 3);
      await sleep(60);
      check($('#omni-hw-latex').value === '\\frac{1}{1}', 'handwritten fraction not recognized, got ' + $('#omni-hw-latex').value);
      $('[data-action="hw-insert"]').click();
      await sleep(60);
      check(input.value.includes('$\\frac{1}{1}$'), 'recognized LaTeX not inserted into comment input');

      $('[data-action="submit-new-comment"]').click();
      await sleep(120);
      check($('.omni-inline-item__text .omni-math-inline .omni-math-frac') && $('.omni-inline-item__text .omni-math-block'), 'posted LaTeX math did not render in comment card');
    });

    await scenario('handwriting math undo/clear/edit, code-span immunity, and quick bookmark in Markdown', async () => {
      const selOk = selectTextInDom('Architecture Overview');
      check(selOk, 'failed to select text for hw/code test');
      $('.omni-selection-chip').click();
      await sleep(100);
      const input = $('#omni-inline-new-comment-input');
      $('[data-action="toggle-handwrite-math"]').click();
      await sleep(60);
      const pad = $('#omni-hw-pad');
      const r = pad.getBoundingClientRect();
      pad.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'pen', pointerId: 1, clientX: r.left + r.width * 0.2, clientY: r.top + r.height * 0.5 }));
      pad.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'pen', pointerId: 1, clientX: r.left + r.width * 0.7, clientY: r.top + r.height * 0.5 }));
      pad.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'pen', pointerId: 1 }));
      await sleep(50);
      check($('#omni-hw-latex').value === '-', 'expected - from horizontal stroke');
      $('[data-action="hw-undo"]').click();
      await sleep(40);
      check($('#omni-hw-latex').value === '', 'hw-undo did not clear single stroke');

      $('#omni-hw-latex').value = '\\sqrt{a^2 + b^2}';
      $('#omni-hw-latex').dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(40);
      check($('#omni-hw-preview') && !$('#omni-hw-preview').hidden && $('#omni-hw-preview .omni-math-sqrt'), 'edited hw LaTeX preview did not render sqrt');
      $('[data-action="hw-clear"]').click();
      await sleep(40);
      check($('#omni-hw-latex').value === '' && $('#omni-hw-preview').hidden, 'hw-clear did not reset pad');

      input.value = 'Code `$notMath$` and $15 vs $a^2 + b^2 = c^2$';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      $('[data-action="submit-new-comment"]').click();
      await sleep(120);
      const matchingBody = Array.from(document.querySelectorAll('.omni-inline-item__text')).find(
        el => el.innerHTML.includes('<code class="omni-comment-inline-code">$notMath$</code>')
      );
      check(matchingBody, 'inline code $notMath$ was mangled');
      check(matchingBody.innerHTML.includes('$15') && matchingBody.innerHTML.includes('omni-math-inline'), 'currency $15 or inline math missing');

      const selOk2 = selectTextInDom('HloBuffer');
      check(selOk2, 'failed to select text for quick bookmark');
      document.dispatchEvent(new Event('mouseup'));
      await sleep(80);
      $('[data-omni-quick-mark="1"]').click();
      await sleep(120);
      check(lastSavedComments().some(c => c.kind === 'bookmark'), 'quick bookmark did not save in Markdown');
      check($('.omni-inline-status-badge.is-bookmark'), 'bookmark badge not rendered');
    });

    await scenario('LaTeX math renders inside Markdown replies and quick note works', async () => {
      const firstCid = lastSavedComments()[0].id;
      const replyTrigger = $('[data-action="open-reply"][data-comment-id="' + firstCid + '"]');
      check(replyTrigger, 'reply trigger missing');
      replyTrigger.click();
      await sleep(80);
      const replyInput = $('#omni-reply-input-' + CSS.escape(firstCid));
      replyInput.value = 'Reply math $\\alpha \\neq \\beta$';
      replyInput.dispatchEvent(new Event('input', { bubbles: true }));
      $('[data-action="submit-reply"]').click();
      await sleep(120);
      check($('.omni-inline-item--reply .omni-math-inline'), 'LaTeX math did not render in Markdown reply');

      const selOk = selectTextInDom('Architecture Overview');
      check(selOk, 'failed to select text for quick note');
      document.dispatchEvent(new Event('mouseup'));
      await sleep(80);
      $('[data-omni-quick-note="1"]').click();
      await sleep(80);
      check($('#omni-inline-new-comment-input'), 'quick note did not open composer');
      $('[data-action="cancel-new-comment"]').click();
    });

    await scenario('comment and note support inline voice recording & playback', async () => {
      const selOk = selectTextInDom('Architecture Overview');
      check(selOk, 'failed to select text for voice');
      document.dispatchEvent(new Event('mouseup'));
      await sleep(80);
      $('.omni-selection-chip').click();
      await sleep(80);
      check($('[data-action="voice-toggle-rec"]'), 'inline mic button missing in comment composer');
      $('[data-action="cancel-new-comment"]').click();

      const cur = lastSavedComments().slice();
      cur.push({
        id: 'voice-md-1',
        kind: 'note',
        anchor: cur[0].anchor,
        content: '',
        voice: { audioUrl: 'data:audio/webm;base64,AAAA', mimeType: 'audio/webm', durationSec: 5, transcript: 'Spoken note' },
        author: 'alice',
        createdAt: new Date().toISOString()
      });
      await hostLoad(cur);
      await sleep(100);
      check($('.omni-inline-status-badge.is-note'), 'note badge missing for voice note');
      check($('.omni-voice-player') && $('.omni-voice-transcript')?.textContent.includes('Spoken note'), 'voice player or transcript missing in Markdown');
    });

    await scenario('Markdown hover hints (#omni-icon-hint) and voiceEnabled=false toggle work', async () => {
      const btn = $('.omni-inline-header-btn[data-action="open-reply"]');
      check(Boolean(btn), 'reply icon button missing');
      btn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await sleep(40);
      const tip = document.getElementById('omni-icon-hint');
      check(tip && tip.classList.contains('is-visible') && tip.textContent.length > 0, 'Markdown icon hover hint did not appear');
      btn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));

      window.postMessage({ type: 'updateOmniCommentConfig', content: { voiceEnabled: false } }, '*');
      await sleep(80);
      check(!$('.omni-voice-player'), 'voice player should hide when voiceEnabled=false');
      window.postMessage({ type: 'updateOmniCommentConfig', content: { voiceEnabled: true } }, '*');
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
