// Unit tests: extension-side core modules (compiled to out/ by `npm run compile`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { REPO, loadMarkdownWebviewHelpers } from './helpers.mjs';

const require = createRequire(import.meta.url);
const out = p => require(path.join(REPO, 'out', 'core', p));
const { AnchorEngine } = out('AnchorEngine.js');
const { findReplyTarget, formatReplySnippet } = out('replyThreading.js');
const {
  resolveCommentBoxDimensions,
  DEFAULT_COMMENT_BOX_CONFIG,
  normalizeCustomStyle,
  resolveCustomStyleCssVars
} = out('commentBoxConfig.js');
const { buildCustomizerHtml } = out('customizerHtml.js');
const { getPresetConfig, getAllPresets, OMNI_COMMENT_PRESETS } = out('Presets.js');

const LIST = [
  '1. **First item** text.',
  "2. **Second** with link: MSA's constraints reject VMEM here: [file.cc:833-847](file:///x/file.cc#L833) (`Fn`)."
].join('\n');

test('AnchorEngine: exact, normalized and missing matches', () => {
  const exact = AnchorEngine.locateAnchor('alpha beta gamma', 'beta');
  assert.deepEqual([exact.startOffset, exact.endOffset, exact.matchedText], [6, 10, 'beta']);
  const norm = AnchorEngine.locateAnchor('A **bold** word', 'bold word');
  // Partial bold span: raw slice "bold** word" is unbalanced, so the clean query text is kept.
  assert.equal(norm.matchedText, 'bold word');
  assert.equal(norm.startOffset, 4);
  assert.equal(AnchorEngine.locateAnchor('abc', 'zzz'), null);
  assert.equal(AnchorEngine.locateAnchor('abc', '   '), null);
});

test('AnchorEngine: selection ending at a link label inside a numbered list stays clean', () => {
  const sel = "MSA's constraints reject VMEM here: file.cc:833-847";
  const a = AnchorEngine.locateAnchor(LIST, sel);
  assert.equal(a.startLine, 1);
  assert.equal(a.matchedText, sel);
});

test('AnchorEngine: legacy anchor with an unclosed "[" still resolves', () => {
  const a = AnchorEngine.locateAnchor(LIST, "MSA's constraints reject VMEM here: [file.cc:833-847");
  assert.ok(a, 'legacy anchor must resolve');
  assert.equal(a.startLine, 1);
});

test('AnchorEngine: ignores text after the comment block start', () => {
  const md = 'body text\n<!-- omnicomment\n{"x":"needle"}\n-->';
  assert.equal(AnchorEngine.locateAnchor(md, 'needle', md.indexOf('<!--')), null);
});

test('AnchorEngine and the Markdown webview agree on anchor lines', () => {
  const web = loadMarkdownWebviewHelpers();
  for (const q of ['First item text.', "MSA's constraints reject VMEM here: file.cc:833-847", 'Second']) {
    assert.equal(AnchorEngine.locateAnchor(LIST, q).startLine, web.findAnchorInMarkdown(LIST, q).startLine, q);
  }
});

test('AnchorEngine: offset <-> position conversions are inverse', () => {
  const text = 'ab\ncde\n\nf';
  for (let off = 0; off <= text.length; off++) {
    const p = AnchorEngine.offsetToPosition(text, off);
    assert.equal(AnchorEngine.positionToOffset(text, p.line, p.character), off);
  }
});

test('replyThreading: findReplyTarget resolves root, reply, or nothing', () => {
  const c = { id: 'c', author: 'a', content: 'root', replies: [{ id: 'r', author: 'b', content: 'rep' }] };
  assert.deepEqual(findReplyTarget(c, 'c'), { id: 'c', author: 'a', content: 'root', isRoot: true });
  assert.equal(findReplyTarget(c, 'r').isRoot, false);
  assert.equal(findReplyTarget(c, 'zz'), undefined);
  assert.equal(findReplyTarget(c, undefined), undefined);
  assert.equal(formatReplySnippet('a\n\nb'), 'a b');
  assert.equal(formatReplySnippet('x'.repeat(100)).endsWith('…'), true);
});

test('commentBoxConfig: width presets and custom clamping', () => {
  assert.deepEqual(resolveCommentBoxDimensions(), { minWidth: 320, maxWidth: 460, fontSize: 12 });
  assert.deepEqual(resolveCommentBoxDimensions({ widthMode: 'compact' }), { minWidth: 280, maxWidth: 360, fontSize: 11 });
  assert.deepEqual(resolveCommentBoxDimensions({ widthMode: 'wide' }), { minWidth: 420, maxWidth: 640, fontSize: 13 });
  const custom = resolveCommentBoxDimensions({ widthMode: 'custom', minWidth: 100, maxWidth: 50 });
  assert.equal(custom.minWidth, 160, 'custom min width clamps to 160');
  assert.ok(custom.maxWidth >= 100, 'custom max width never below min');
  assert.equal(DEFAULT_COMMENT_BOX_CONFIG.widthMode, 'standard');
  assert.equal(DEFAULT_COMMENT_BOX_CONFIG.uiStyle, 'default');
  assert.equal(DEFAULT_COMMENT_BOX_CONFIG.showResolved, true);

  const clean = normalizeCustomStyle({
    backgroundColor: '#123abc',
    borderColor: 'not-a-color',
    borderRadius: 99,
    borderWidth: -2,
    shadow: 'elevated',
    padding: 'spacious'
  });
  assert.deepEqual(clean, {
    backgroundColor: '#123abc',
    borderRadius: 24,
    borderWidth: 0,
    shadow: 'elevated',
    padding: 'spacious'
  });
  const vars = resolveCustomStyleCssVars(clean);
  assert.equal(vars['--omni-custom-bg'], '#123abc');
  assert.equal(vars['--omni-custom-radius'], '24px');
  assert.equal(vars['--omni-custom-border-width'], '0px');
  assert.equal(vars['--omni-custom-padding'], '12px 16px');
  assert.ok(vars['--omni-custom-shadow']);
});

test('customizerHtml: renders WYSIWYG preview with all 9 presets and controls', () => {
  const html = buildCustomizerHtml(
    { ...DEFAULT_COMMENT_BOX_CONFIG, uiStyle: 'google-docs', customStyle: { borderRadius: 14 } },
    'index.css'
  );
  assert.ok(html.includes('OmniComment WYSIWYG UI Customizer'));
  assert.ok(html.includes('data-omni-style="google-docs"'));
  assert.ok(html.includes('--omni-custom-radius:14px'));
  for (const preset of ['default', 'google-docs', 'notion', 'github', 'sticky-note', 'glass', 'minimal', 'bordered', 'high-contrast']) {
    assert.ok(html.includes(`data-preset="${preset}"`), `missing preset ${preset}`);
  }
});

test('SDK: out/sdk/index.js loads cleanly without vscode dependency', () => {
  const sdk = require(path.join(REPO, 'out', 'sdk', 'index.js'));
  assert.equal(typeof sdk.AnchorEngine?.locateAnchor, 'function');
  assert.equal(typeof sdk.openCommentStore, 'function');
  assert.equal(typeof sdk.buildCustomizerHtml, 'function');
  assert.equal(typeof sdk.resolveCustomStyleCssVars, 'function');
  assert.ok(sdk.OMNI_COMMENT_PRESETS);
});

test('Presets: lookup falls back to default and every preset is listed', () => {
  assert.equal(getPresetConfig('nope'), OMNI_COMMENT_PRESETS.default);
  assert.equal(getPresetConfig(undefined), OMNI_COMMENT_PRESETS.default);
  assert.equal(getAllPresets().length, Object.keys(OMNI_COMMENT_PRESETS).length);
  for (const id of ['documentation-site', 'git-file-review', 'browser-annotator', 'team-collaboration', 'ai-agent-reviewer']) {
    assert.ok(OMNI_COMMENT_PRESETS[id], 'missing preset ' + id);
  }
});
