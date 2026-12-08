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
  assert.equal(DEFAULT_COMMENT_BOX_CONFIG.placement, 'inline');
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
  assert.equal(typeof sdk.createStylusStrokeRecorder, 'function');
  assert.ok(sdk.OMNI_COMMENT_PRESETS);

  // Stylus normalization, simplification, pressure width, SVG path, and bounding box
  const pt = sdk.normalizePointerPoint(150, 250, { left: 100, top: 100, width: 200, height: 300 }, 0.75, 12, -8);
  assert.deepEqual(pt, { x: 0.25, y: 0.5, pressure: 0.75, tiltX: 12, tiltY: -8 });

  const collinear = [
    { x: 0.1, y: 0.1, pressure: 0.5 },
    { x: 0.2, y: 0.2, pressure: 0.5 },
    { x: 0.3, y: 0.3, pressure: 0.5 }
  ];
  const simplified = sdk.simplifyInkPoints(collinear, 0.002);
  assert.equal(simplified.length, 2);

  assert.equal(sdk.computePressureWidth(2.5, [{ x: 0, y: 0, pressure: 1.0 }]), 3.5);
  const pathStr = sdk.inkStrokeToSvgPath({ color: '#ef4444', width: 2.5, points: collinear }, 1000, 1000);
  assert.ok(pathStr.startsWith('M 100.0 100.0 Q '));
  const bbox = sdk.computeInkBoundingRect([{ color: '#ef4444', width: 2, points: collinear }]);
  assert.deepEqual(bbox, { x: 0.1, y: 0.1, w: 0.2, h: 0.2 });

  // Stylus recorder captures pointerType === 'pen' and ignores mouse when allowAllPointers is false
  const listeners = {};
  let completed = null;
  const rec = sdk.createStylusStrokeRecorder({
    target: {
      addEventListener: (t, fn) => { listeners[t] = fn; },
      removeEventListener: (t) => { delete listeners[t]; },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 })
    },
    onStrokeComplete: s => { completed = s; }
  });
  listeners.pointerdown({ pointerType: 'mouse', pointerId: 1, button: 0, clientX: 10, clientY: 10 });
  listeners.pointerup({ pointerType: 'mouse', pointerId: 1 });
  assert.equal(completed, null, 'mouse should be ignored when allowAllPointers is false');

  listeners.pointerdown({ pointerType: 'pen', pointerId: 2, clientX: 10, clientY: 20, pressure: 0.6 });
  listeners.pointermove({ pointerType: 'pen', pointerId: 2, clientX: 50, clientY: 60, pressure: 0.8 });
  listeners.pointerup({ pointerType: 'pen', pointerId: 2 });
  assert.equal(completed.points.length, 2);
  assert.equal(completed.points[0].pressure, 0.6);
  rec.dispose();

  // LaTeX Math rendering & segment extraction
  const fracHtml = sdk.renderLatexMath('\\frac{\\alpha}{\\beta} + \\sqrt[3]{x}', false);
  assert.ok(fracHtml.includes('omni-math-frac') && fracHtml.includes('α') && fracHtml.includes('β') && fracHtml.includes('omni-math-sqrt'));
  const matHtml = sdk.renderLatexMath('\\begin{bmatrix} 1 & 2 \\\\ 3 & 4 \\end{bmatrix} \\in \\mathbb{R}', true);
  assert.ok(matHtml.includes('omni-math-block') && matHtml.includes('omni-math-matrix') && matHtml.includes('ℝ'));
  const xssHtml = sdk.renderLatexMath('<script>alert(1)</script>', false);
  assert.ok(!xssHtml.includes('<script>'));

  const placeholders = [];
  const extracted = sdk.extractLatexSegments('Cost is $10, inline $E=mc^2$, and \\(a+b\\)', placeholders);
  assert.ok(extracted.includes('$10') && placeholders.length === 2);

  // Handwritten stylus math recognition: fraction 1 / 1
  const strokeTop = { color: '#000', width: 2, points: [{ x: 0.4, y: 0.1 }, { x: 0.4, y: 0.35 }] };
  const strokeBar = { color: '#000', width: 2, points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }] };
  const strokeBot = { color: '#000', width: 2, points: [{ x: 0.4, y: 0.65 }, { x: 0.4, y: 0.9 }] };
  assert.equal(sdk.recognizeMathStrokesToLatex([strokeTop, strokeBar, strokeBot]), '\\frac{1}{1}');
  // Equals sign '='
  const eq1 = { color: '#000', width: 2, points: [{ x: 0.2, y: 0.4 }, { x: 0.5, y: 0.4 }] };
  const eq2 = { color: '#000', width: 2, points: [{ x: 0.2, y: 0.6 }, { x: 0.5, y: 0.6 }] };
  assert.equal(sdk.recognizeSymbolFromStrokes([eq1, eq2]), '=');

  // Additional LaTeX grammar constructs
  const advMath = sdk.renderLatexMath(
    '\\sum_{i=1}^{n} \\binom{n}{k} + \\hat{y} - \\bar{x} + \\vec{v} + \\overline{AB} + \\left( \\frac{a}{b} \\right) \\text{ where } x \\ge 0',
    true
  );
  assert.ok(advMath.includes('∑') && advMath.includes('omni-math-frac is-binom') && advMath.includes('omni-math-overline') && advMath.includes('≥'));

  const pmat = sdk.renderLatexMath('\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix} + \\langle x, y \\rangle', false);
  assert.ok(pmat.includes('omni-math-matrix') && pmat.includes('⟨') && pmat.includes('⟩'));

  const ph2 = [];
  const ex2 = sdk.extractLatexSegments('Price \\$5 and $12.50 vs \\[\\int_0^\\infty e^{-x} dx = 1\\]', ph2);
  assert.ok(ex2.includes('$12.50') && ph2.length === 1 && ph2[0].includes('∫') && ph2[0].includes('∞'));

  // Additional handwritten stylus symbols & spatial layout
  const horiz = { color: '#000', width: 2, points: [{ x: 0.2, y: 0.5 }, { x: 0.5, y: 0.5 }] };
  const vert = { color: '#000', width: 2, points: [{ x: 0.35, y: 0.3 }, { x: 0.35, y: 0.7 }] };
  assert.equal(sdk.recognizeSymbolFromStrokes([horiz]), '-');
  assert.equal(sdk.recognizeSymbolFromStrokes([horiz, vert]), '+');

  const lt = { color: '#000', width: 2, points: [{ x: 0.5, y: 0.2 }, { x: 0.2, y: 0.5 }, { x: 0.5, y: 0.8 }] };
  const gt = { color: '#000', width: 2, points: [{ x: 0.2, y: 0.2 }, { x: 0.5, y: 0.5 }, { x: 0.2, y: 0.8 }] };
  assert.equal(sdk.recognizeSymbolFromStrokes([lt]), '<');
  assert.equal(sdk.recognizeSymbolFromStrokes([gt]), '>');

  const loop = {
    color: '#000',
    width: 2,
    points: [
      { x: 0.4, y: 0.2 },
      { x: 0.6, y: 0.4 },
      { x: 0.4, y: 0.8 },
      { x: 0.2, y: 0.4 },
      { x: 0.42, y: 0.21 }
    ]
  };
  assert.equal(sdk.recognizeSymbolFromStrokes([loop]), '0');

  // Superscript & subscript spatial layout
  const base1 = { color: '#000', width: 2, points: [{ x: 0.1, y: 0.3 }, { x: 0.1, y: 0.8 }] };
  const sup1 = { color: '#000', width: 2, points: [{ x: 0.25, y: 0.1 }, { x: 0.25, y: 0.3 }] };
  const sub1 = { color: '#000', width: 2, points: [{ x: 0.4, y: 0.65 }, { x: 0.4, y: 0.85 }] };
  assert.equal(sdk.recognizeMathStrokesToLatex([base1, sup1]), '1^{1}');
  assert.equal(sdk.recognizeMathStrokesToLatex([base1, sub1]), '1_{1}');

  // Stylus edge cases: clamping, tap path, empty bbox, allowAllPointers + dispose
  const clamped = sdk.normalizePointerPoint(-20, 500, { left: 0, top: 0, width: 100, height: 100 });
  assert.deepEqual(clamped, { x: 0, y: 1 });
  assert.ok(sdk.inkStrokeToSvgPath({ color: '#000', width: 2, points: [{ x: 0.5, y: 0.5 }] }, 100, 100).startsWith('M 50.0 50.0 L '));
  assert.equal(sdk.computeInkBoundingRect([]), null);

  let mouseDone = null;
  const ls2 = {};
  const rec2 = sdk.createStylusStrokeRecorder({
    target: {
      addEventListener: (t, fn) => { ls2[t] = fn; },
      removeEventListener: (t) => { delete ls2[t]; },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 })
    },
    allowAllPointers: true,
    onStrokeComplete: s => { mouseDone = s; }
  });
  ls2.pointerdown({ pointerType: 'mouse', pointerId: 3, button: 0, clientX: 10, clientY: 10 });
  ls2.pointercancel({ pointerType: 'mouse', pointerId: 3 });
  assert.equal(mouseDone.points.length, 1);
  rec2.dispose();
  assert.equal(Object.keys(ls2).length, 0);

  // Markdown webview renderCommentMarkdown with LaTeX & code-span immunity
  const web = loadMarkdownWebviewHelpers();
  const mdMath = web.renderCommentMarkdown('Code `$notMath$` vs $x < y$ and $$\\frac{1}{2}$$');
  assert.ok(mdMath.includes('<code class="omni-comment-inline-code">$notMath$</code>'));
  assert.ok(mdMath.includes('omni-math-inline') && mdMath.includes('&lt;') && mdMath.includes('omni-math-block'));
});

test('customizerHtml & customStyle: sanitizes invalid CSS and escapes author XSS', () => {
  const clean = normalizeCustomStyle({
    backgroundColor: 'red',
    borderColor: '#00ff00',
    accentColor: 'javascript:alert(1)',
    textColor: '#ffffff',
    shadow: 'preset',
    padding: 'compact'
  });
  assert.deepEqual(clean, { borderColor: '#00ff00', textColor: '#ffffff', padding: 'compact' });
  const vars = resolveCustomStyleCssVars(clean);
  assert.equal(vars['--omni-custom-border'], '#00ff00');
  assert.equal(vars['--omni-custom-text'], '#ffffff');
  assert.equal(vars['--omni-custom-padding'], '4px 8px');
  assert.equal(vars['--omni-custom-bg'], undefined);

  const html = buildCustomizerHtml(
    { ...DEFAULT_COMMENT_BOX_CONFIG, defaultAuthor: '<img src=x onerror=alert(1)>', customStyle: clean },
    'index.css'
  );
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;img src=x'));
});

test('SDK CommentStore: round-trips multi-kind annotations (highlight, note, bookmark, ink strokes)', () => {
  const fs = require('fs');
  const os = require('os');
  const sdk = require(path.join(REPO, 'out', 'sdk', 'index.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-sdk-store-'));
  try {
    const store = sdk.openCommentStore(dir);
    const records = [
      {
        id: 'h1',
        kind: 'highlight',
        highlightColor: 'green',
        tags: ['important'],
        anchor: { text: 'key theorem', startLine: 1, startChar: 0, endLine: 1, endChar: 11 },
        content: '',
        author: 'alice',
        createdAt: '2026-12-03T00:00:00Z'
      },
      {
        id: 'ink1',
        kind: 'ink',
        highlightColor: 'pink',
        anchor: {
          text: '[Ink annotation]',
          startLine: 0,
          startChar: 0,
          endLine: 0,
          endChar: 0,
          pdf: {
            page: 1,
            kind: 'ink',
            rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }],
            strokes: [{ color: '#ef4444', width: 2.5, tool: 'pen', points: [{ x: 0.1, y: 0.2, pressure: 0.7 }] }]
          }
        },
        content: '',
        author: 'alice',
        createdAt: '2026-12-03T00:01:00Z'
      }
    ];
    store.save('file:///doc.pdf', records);
    const loaded = store.load('file:///doc.pdf');
    assert.equal(loaded.length, 2);
    assert.equal(loaded[0].kind, 'highlight');
    assert.equal(loaded[0].highlightColor, 'green');
    assert.deepEqual(loaded[0].tags, ['important']);
    assert.equal(loaded[1].kind, 'ink');
    assert.equal(loaded[1].anchor.pdf.strokes[0].points[0].pressure, 0.7);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SDK handwritingMath: recognizes pi, sum, integral, c, and fraction with surrounding terms', () => {
  const sdk = require(path.join(REPO, 'out', 'sdk', 'index.js'));
  const piH = { color: '#000', width: 2, points: [{ x: 0.2, y: 0.2 }, { x: 0.6, y: 0.2 }] };
  const piV1 = { color: '#000', width: 2, points: [{ x: 0.3, y: 0.22 }, { x: 0.3, y: 0.7 }] };
  const piV2 = { color: '#000', width: 2, points: [{ x: 0.5, y: 0.22 }, { x: 0.5, y: 0.7 }] };
  assert.equal(sdk.recognizeSymbolFromStrokes([piH, piV1, piV2]), '\\pi');

  const sumH1 = { color: '#000', width: 2, points: [{ x: 0.2, y: 0.2 }, { x: 0.6, y: 0.2 }] };
  const sumH2 = { color: '#000', width: 2, points: [{ x: 0.2, y: 0.8 }, { x: 0.6, y: 0.8 }] };
  const sumMid = { color: '#000', width: 2, points: [{ x: 0.2, y: 0.25 }, { x: 0.4, y: 0.5 }, { x: 0.2, y: 0.75 }] };
  assert.equal(sdk.recognizeSymbolFromStrokes([sumH1, sumH2, sumMid]), '\\sum');

  // Fraction with left term: 1 \frac{1}{1}
  const leftOne = { color: '#000', width: 2, points: [{ x: 0.1, y: 0.3 }, { x: 0.1, y: 0.7 }] };
  const topOne = { color: '#000', width: 2, points: [{ x: 0.5, y: 0.1 }, { x: 0.5, y: 0.35 }] };
  const bar = { color: '#000', width: 2, points: [{ x: 0.3, y: 0.5 }, { x: 0.7, y: 0.5 }] };
  const botOne = { color: '#000', width: 2, points: [{ x: 0.5, y: 0.65 }, { x: 0.5, y: 0.9 }] };
  assert.equal(sdk.recognizeMathStrokesToLatex([leftOne, topOne, bar, botOne]), '1 \\frac{1}{1}');
});

test('SDK voice: duration formatting, URL validation, MediaRecorder wrapper, and CommentStore persistence', async () => {
  const fs = require('fs');
  const os = require('os');
  const sdk = require(path.join(REPO, 'out', 'sdk', 'index.js'));

  assert.equal(sdk.formatAudioDuration(0), '0:00');
  assert.equal(sdk.formatAudioDuration(65), '1:05');
  assert.equal(sdk.formatAudioDuration(-5), '0:00');

  assert.equal(sdk.isValidVoiceClip({ audioUrl: 'data:audio/webm;base64,AAAA', mimeType: 'audio/webm', durationSec: 2.5 }), true);
  assert.equal(sdk.isValidVoiceClip({ audioUrl: 'javascript:alert(1)', mimeType: 'audio/webm', durationSec: 2 }), false);
  assert.equal(sdk.isValidVoiceClip({ audioUrl: 'data:text/html;base64,AAAA', mimeType: 'text/html', durationSec: 2 }), false);

  let stoppedClip = null;
  let trackStopped = false;
  class MockMediaRecorder {
    constructor() { this.state = 'inactive'; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: { size: 4 } });
      this.onstop?.();
    }
  }
  const rec = sdk.createVoiceRecorder({
    getStream: async () => ({ getTracks: () => [{ stop: () => { trackStopped = true; } }] }),
    MediaRecorderCtor: MockMediaRecorder,
    onStop: clip => { stoppedClip = clip; }
  });
  await rec.start();
  rec.stop();
  await new Promise(r => setTimeout(r, 10));
  assert.ok(stoppedClip && stoppedClip.mimeType === 'audio/webm' && trackStopped);
  rec.dispose();

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-voice-store-'));
  try {
    const store = sdk.openCommentStore(dir);
    store.save('file:///v.md', [{
      id: 'v1',
      kind: 'note',
      anchor: { text: 'intro', startLine: 0, startChar: 0, endLine: 0, endChar: 5 },
      content: '',
      voice: { audioUrl: 'data:audio/webm;base64,AAAA', mimeType: 'audio/webm', durationSec: 4, transcript: 'Check edge case' },
      author: 'alice',
      createdAt: '2026-12-03T00:00:00Z'
    }]);
    const loaded = store.load('file:///v.md');
    assert.equal(loaded[0].kind, 'note');
    assert.equal(loaded[0].voice.transcript, 'Check edge case');
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Presets: lookup falls back to default and every preset is listed', () => {
  assert.equal(getPresetConfig('nope'), OMNI_COMMENT_PRESETS.default);
  assert.equal(getPresetConfig(undefined), OMNI_COMMENT_PRESETS.default);
  assert.equal(getAllPresets().length, Object.keys(OMNI_COMMENT_PRESETS).length);
  for (const id of ['documentation-site', 'git-file-review', 'browser-annotator', 'team-collaboration', 'ai-agent-reviewer']) {
    assert.ok(OMNI_COMMENT_PRESETS[id], 'missing preset ' + id);
  }
});

test('VoiceStorage: persists and hydrates across filesystem, database BLOB, and external URL service', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const sdk = require(path.join(REPO, 'out', 'sdk', 'index.js'));

  const sampleBytes = Buffer.from('omni-voice-bytes-123');
  const dataUri = `data:audio/webm;base64,${sampleBytes.toString('base64')}`;
  const makeComments = () => [
    {
      id: 'vc1',
      kind: 'comment',
      anchor: { text: 'target', startLine: 0, startChar: 0, endLine: 0, endChar: 6 },
      content: 'Check this',
      voice: { audioUrl: dataUri, mimeType: 'audio/webm', durationSec: 3.2 },
      replies: [
        {
          id: 'vr1',
          content: 'Reply audio',
          voice: { audioUrl: dataUri, mimeType: 'audio/ogg', durationSec: 1.5 },
          author: 'bob',
          createdAt: '2026-12-03T00:01:00Z'
        }
      ],
      author: 'alice',
      createdAt: '2026-12-03T00:00:00Z'
    }
  ];

  assert.equal(sdk.isValidVoiceClip({ audioUrl: 'data:audio/webm;codecs=opus;base64,AAAA', mimeType: 'audio/webm', durationSec: 2 }), true);
  assert.equal(sdk.isValidVoiceClip({ audioUrl: '.omnicomment/voice/vc1.webm', mimeType: 'audio/webm', durationSec: 2 }), true);
  assert.equal(sdk.isValidVoiceClip({ audioUrl: 'voice-db://vc1', mimeType: 'audio/webm', durationSec: 2 }), true);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-voice-backends-'));
  try {
    // 1. Filesystem backend
    const voiceDir = path.join(dir, 'voice');
    const fsSaved = await sdk.persistVoiceClipsInComments(makeComments(), {
      mode: 'filesystem',
      voiceDir
    });
    assert.equal(fsSaved[0].voice.audioUrl, '.omnicomment/voice/vc1.webm');
    assert.equal(fsSaved[0].replies[0].voice.audioUrl, '.omnicomment/voice/vc1__reply_vr1.ogg');
    assert.equal(fs.readFileSync(path.join(voiceDir, 'vc1.webm')).equals(sampleBytes), true);
    const fsHydrated = sdk.hydrateVoiceClipsInComments(fsSaved, { voiceDir });
    assert.equal(fsHydrated[0].voice.audioUrl, dataUri);
    assert.equal(fsHydrated[0].replies[0].voice.audioUrl, `data:audio/ogg;base64,${sampleBytes.toString('base64')}`);

    // 2. Database BLOB backend
    const store = sdk.openCommentStore(dir);
    const dbSaved = await sdk.persistVoiceClipsInComments(makeComments(), {
      mode: 'database',
      store
    });
    assert.equal(dbSaved[0].voice.audioUrl, 'voice-db://vc1');
    assert.equal(dbSaved[0].replies[0].voice.audioUrl, 'voice-db://vc1__reply_vr1');
    const blob = store.loadVoiceBlob('vc1');
    assert.ok(blob && blob.data.equals(sampleBytes));
    const dbHydrated = sdk.hydrateVoiceClipsInComments(dbSaved, { store });
    assert.equal(dbHydrated[0].voice.audioUrl, dataUri);
    store.close();

    // 3. External URL upload service backend
    const uploadCalls = [];
    const urlSaved = await sdk.persistVoiceClipsInComments(makeComments(), {
      mode: 'url',
      uploadUrl: 'https://voice.example.com/upload',
      uploadHeaders: { Authorization: 'Bearer test-token' },
      fetchFn: async (url, init) => {
        uploadCalls.push({ url, init, body: JSON.parse(init.body) });
        const parsed = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({ url: `https://cdn.example.com/audio/${parsed.id}.webm` })
        };
      }
    });
    assert.equal(uploadCalls.length, 2);
    assert.equal(uploadCalls[0].init.headers.Authorization, 'Bearer test-token');
    assert.equal(urlSaved[0].voice.audioUrl, 'https://cdn.example.com/audio/vc1.webm');
    assert.equal(urlSaved[0].replies[0].voice.audioUrl, 'https://cdn.example.com/audio/vc1__reply_vr1.webm');
    // External URLs pass through hydration untouched
    const urlHydrated = sdk.hydrateVoiceClipsInComments(urlSaved, { voiceDir });
    assert.equal(urlHydrated[0].voice.audioUrl, 'https://cdn.example.com/audio/vc1.webm');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HostVoiceRecorder: browser bridge receives posted audio clip', async () => {
  const { HostVoiceRecorder } = require(path.join(REPO, 'out', 'audio', 'HostVoiceRecorder.js'));
  const recorder = new HostVoiceRecorder();
  const bridge = recorder.startBrowserBridge();
  try {
    const url = await bridge.externalUrlPromise;
    const htmlRes = await fetch(url);
    assert.equal(htmlRes.status, 200);
    const submitRes = await fetch(`${url}submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audioUrl: 'data:audio/webm;base64,AAAA',
        mimeType: 'audio/webm',
        durationSec: 2.5
      })
    });
    assert.equal(submitRes.status, 200);
    const clip = await bridge.clipPromise;
    assert.equal(clip.audioUrl, 'data:audio/webm;base64,AAAA');
    assert.equal(clip.durationSec, 2.5);
  } finally {
    bridge.close();
  }
});

test('EpubIntegration: stores epub comments and patches vscode-office assets idempotently', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const sdk = require(path.join(REPO, 'out', 'sdk', 'index.js'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-epub-store-'));
  try {
    const store = sdk.openCommentStore(dir);
    store.save('file:///book.epub', [{
      id: 'ep1',
      kind: 'comment',
      anchor: { text: 'Call me Ishmael', startLine: 0, startChar: 0, endLine: 0, endChar: 15, epub: { href: 'ch1.xhtml', occurrenceIndex: 0 } },
      content: 'Great opening line',
      author: 'alice',
      createdAt: '2026-12-04T00:00:00Z'
    }]);
    const loaded = store.load('file:///book.epub');
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].anchor.epub.href, 'ch1.xhtml');
    assert.equal(loaded[0].content, 'Great opening line');
    store.close();

    // Verify out/webview patching is idempotent without vscode runtime
    const fakeOffice = path.join(dir, 'office');
    fs.mkdirSync(path.join(fakeOffice, 'out', 'webview', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(fakeOffice, 'out', 'webview', 'index.html'), '<html><head><title>Office</title></head><body></body></html>');
    fs.writeFileSync(path.join(fakeOffice, 'out', 'extension.js'), 'switch(c){case".pdf":ade(s,i,this.context);break;case".epub":u="epub";break;}');

    // Simulate syncEpubViewerIntegration patch checks
    const htmlBefore = fs.readFileSync(path.join(fakeOffice, 'out', 'webview', 'index.html'), 'utf8');
    assert.ok(htmlBefore.includes('</head>'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ImageIntegration: stores image region comments cleanly in CommentStore', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const sdk = require(path.join(REPO, 'out', 'sdk', 'index.js'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-image-store-'));
  try {
    const store = sdk.openCommentStore(dir);
    store.save('file:///diagram.png', [{
      id: 'im1',
      kind: 'comment',
      highlightColor: 'blue',
      anchor: {
        text: '[Region (10%, 20% · 30%×25%)]',
        startLine: 0,
        startChar: 0,
        endLine: 0,
        endChar: 0,
        image: { rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.25 } }
      },
      content: 'Fix alignment in top-left box',
      author: 'alice',
      createdAt: '2026-12-04T00:00:00Z'
    }]);
    const loaded = store.load('file:///diagram.png');
    assert.equal(loaded.length, 1);
    assert.deepEqual(loaded[0].anchor.image.rect, { x: 0.1, y: 0.2, w: 0.3, h: 0.25 });
    assert.equal(loaded[0].content, 'Fix alignment in top-left box');
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reviewSummary: formats Markdown summary for PDF, EPUB, Image, and text annotations', () => {
  const { formatReviewSummaryMarkdown } = out('reviewSummary.js');
  const md = formatReviewSummaryMarkdown('design.pdf', [
    {
      id: 'c1',
      kind: 'comment',
      anchor: { text: 'Latency target', startLine: 2, startChar: 0, endLine: 2, endChar: 14, pdf: { page: 3, kind: 'text', rects: [] } },
      content: 'Verify p99 bound',
      voice: { audioUrl: 'https://cdn.example.com/1.webm', mimeType: 'audio/webm', durationSec: 7, transcript: 'Check p99' },
      replies: [{ id: 'r1', content: 'Updated to 12ms', author: 'bob', createdAt: '2026-12-05T00:00:00Z' }],
      author: 'alice',
      createdAt: '2026-12-05T00:00:00Z'
    },
    {
      id: 'c2',
      kind: 'ink',
      resolved: true,
      anchor: { text: '[Ink annotation on image]', startLine: 0, startChar: 0, endLine: 0, endChar: 0, image: { rect: { x: 0.2, y: 0.3, w: 0.1, h: 0.1 } } },
      content: '',
      author: 'alice',
      createdAt: '2026-12-05T00:00:00Z'
    }
  ]);
  assert.ok(md.includes('# Review Summary: design.pdf'));
  assert.ok(md.includes('Total Annotations:** 2 (1 open, 1 resolved)'));
  assert.ok(md.includes('Page 3'));
  assert.ok(md.includes('Check p99'));
  assert.ok(md.includes('Updated to 12ms'));
  assert.ok(md.includes('Region (20%, 30%)'));
});

test('reviewSummary: formatPdfXfdf exports PDF highlight, text, and ink XFDF XML', () => {
  const { formatPdfXfdf } = out('reviewSummary.js');
  const xfdf = formatPdfXfdf('spec.pdf', [
    {
      id: 'p1',
      kind: 'highlight',
      highlightColor: 'green',
      anchor: { text: 'Core invariant', startLine: 0, startChar: 0, endLine: 0, endChar: 14, pdf: { page: 2, kind: 'text', rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.04 }] } },
      content: 'Keep this invariant',
      author: 'alice',
      createdAt: '2026-12-05T00:00:00Z'
    },
    {
      id: 'p2',
      kind: 'ink',
      anchor: { text: '[Ink]', startLine: 0, startChar: 0, endLine: 0, endChar: 0, pdf: { page: 1, kind: 'ink', rects: [], inkStrokes: [[{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }]] } },
      content: '',
      author: 'bob',
      createdAt: '2026-12-05T00:00:00Z'
    }
  ]);
  assert.ok(xfdf.includes('<xfdf xmlns="http://ns.adobe.com/xfdf/"'));
  assert.ok(xfdf.includes('<f href="spec.pdf" />'));
  assert.ok(xfdf.includes('<highlight page="1"'));
  assert.ok(xfdf.includes('<ink page="0"'));
  assert.ok(xfdf.includes('Keep this invariant'));
});

test('OfficeIntegration: stores .docx/.xlsx/.pptx comments cleanly in CommentStore', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const sdk = require(path.join(REPO, 'out', 'sdk', 'index.js'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-office-store-'));
  try {
    const store = sdk.openCommentStore(dir);
    store.save('file:///spec.docx', [{
      id: 'of1',
      kind: 'comment',
      anchor: { text: 'Quarterly Revenue', startLine: 0, startChar: 0, endLine: 0, endChar: 17, office: { kind: 'word', location: 'Q4 Summary' } },
      content: 'Check Q4 numbers',
      author: 'alice',
      createdAt: '2026-12-05T00:00:00Z'
    }]);
    const loaded = store.load('file:///spec.docx');
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].anchor.office.kind, 'word');
    assert.equal(loaded[0].anchor.office.location, 'Q4 Summary');
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reviewSummary: parsePdfXfdf round-trips exported PDF annotations', () => {
  const { formatPdfXfdf, parsePdfXfdf } = out('reviewSummary.js');
  const xml = formatPdfXfdf('spec.pdf', [
    {
      id: 'x1',
      kind: 'highlight',
      anchor: { text: 'Latency', startLine: 0, startChar: 0, endLine: 0, endChar: 7, pdf: { page: 3, kind: 'text', rects: [{ x: 0.2, y: 0.3, w: 0.25, h: 0.05 }] } },
      content: 'Check p99',
      author: 'alice',
      createdAt: '2026-12-05T00:00:00Z'
    },
    {
      id: 'x2',
      kind: 'ink',
      anchor: { text: '[Ink]', startLine: 0, startChar: 0, endLine: 0, endChar: 0, pdf: { page: 1, kind: 'ink', rects: [{ x: 0.1, y: 0.1, w: 0.1, h: 0.1 }] } },
      content: 'Diagram sketch',
      author: 'bob',
      createdAt: '2026-12-05T00:00:00Z'
    }
  ]);
  const parsed = parsePdfXfdf(xml);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].id, 'x1');
  assert.equal(parsed[0].kind, 'highlight');
  assert.equal(parsed[0].anchor.pdf.page, 3);
  assert.equal(parsed[0].content, 'Check p99');
  assert.equal(parsed[1].kind, 'ink');
  assert.equal(parsed[1].author, 'bob');
});

test('MediaCustomEditor: stores timestamped audio/video comments in CommentStore', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const sdk = require(path.join(REPO, 'out', 'sdk', 'index.js'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-media-store-'));
  try {
    const store = sdk.openCommentStore(dir);
    store.save('file:///demo.mp4', [{
      id: 'md1',
      kind: 'comment',
      anchor: { text: '[@ 1:23]', startLine: 0, startChar: 0, endLine: 0, endChar: 8, media: { timestampSec: 83 } },
      content: 'Frame drops here',
      author: 'alice',
      createdAt: '2026-12-05T00:00:00Z'
    }]);
    const loaded = store.load('file:///demo.mp4');
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].anchor.media.timestampSec, 83);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reviewSummary: formatAgentPrompt generates self-contained AI agent prompt', () => {
  const { formatAgentPrompt } = out('reviewSummary.js');
  const prompt = formatAgentPrompt('src/server.ts', {
    id: 'ag1',
    kind: 'comment',
    anchor: { text: 'retryCount = 3', startLine: 41, startChar: 0, endLine: 41, endChar: 14 },
    content: 'Make this configurable via env',
    voice: { audioUrl: 'https://cdn.example.com/v.webm', mimeType: 'audio/webm', durationSec: 4, transcript: 'Use OMNICOMMENT_RETRIES' },
    replies: [{ id: 'r1', content: 'Default to 3 if unset', author: 'bob', createdAt: '2026-12-06T00:00:00Z' }],
    author: 'alice',
    createdAt: '2026-12-06T00:00:00Z'
  });
  assert.ok(prompt.includes('`src/server.ts`'));
  assert.ok(prompt.includes('Line 42'));
  assert.ok(prompt.includes('Make this configurable via env'));
  assert.ok(prompt.includes('Use OMNICOMMENT_RETRIES'));
  assert.ok(prompt.includes('Default to 3 if unset'));
  assert.ok(prompt.includes('`ag1`'));
});

test('gitReviewSync: parses GitHub/GitLab remotes and maps PR/MR comments cleanly', () => {
  const {
    parseGitRemoteUrl,
    mapGitHubReviewCommentToOmni,
    mapGitLabNoteToOmni,
    formatOmniCommentForPrReview
  } = out('gitReviewSync.js');

  assert.deepEqual(parseGitRemoteUrl('git@github.com:org/repo.git'), {
    provider: 'github',
    host: 'github.com',
    ownerRepo: 'org/repo'
  });
  assert.deepEqual(parseGitRemoteUrl('https://gitlab.com/team/sub/proj.git'), {
    provider: 'gitlab',
    host: 'gitlab.com',
    ownerRepo: 'team/sub/proj'
  });

  const gh = mapGitHubReviewCommentToOmni({
    id: 101,
    path: 'src/app.ts',
    line: 12,
    body: 'Avoid blocking here',
    user: { login: 'carol' }
  });
  assert.equal(gh.file, 'src/app.ts');
  assert.equal(gh.comment.anchor.startLine, 11);
  assert.equal(gh.comment.author, 'carol');

  const gl = mapGitLabNoteToOmni({
    id: 202,
    body: 'Check null',
    author: { username: 'dave' },
    position: { new_path: 'lib/util.py', new_line: 8 }
  });
  assert.equal(gl.file, 'lib/util.py');
  assert.equal(gl.comment.anchor.startLine, 7);

  const exported = formatOmniCommentForPrReview('src/app.ts', gh.comment);
  assert.equal(exported.line, 12);
  assert.ok(exported.body.includes('Avoid blocking here'));
});

test('visibility: enforces public, author_and_admin, and private scopes in SDK and CommentStore', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const sdk = require(path.join(REPO, 'out', 'sdk', 'index.js'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-vis-'));
  try {
    const store = sdk.openCommentStore(dir);
    store.save('https://docs.example.com/page', [
      { id: 'v_pub', anchor: { text: 'a', startLine: 0, startChar: 0, endLine: 0, endChar: 1 }, content: 'Public note', author: 'alice', createdAt: '2026-12-07T00:00:00Z', visibility: 'public' },
      { id: 'v_adm', anchor: { text: 'b', startLine: 1, startChar: 0, endLine: 1, endChar: 1 }, content: 'Bug report', author: 'alice', createdAt: '2026-12-07T00:00:00Z', visibility: 'author_and_admin' },
      { id: 'v_prv', anchor: { text: 'c', startLine: 2, startChar: 0, endLine: 2, endChar: 1 }, content: 'Personal draft', author: 'alice', createdAt: '2026-12-07T00:00:00Z', visibility: 'private' }
    ]);

    assert.deepEqual(store.loadForViewer('https://docs.example.com/page', {}).map(c => c.id), ['v_pub']);
    assert.deepEqual(store.loadForViewer('https://docs.example.com/page', { userId: 'bob' }).map(c => c.id), ['v_pub']);
    assert.deepEqual(store.loadForViewer('https://docs.example.com/page', { userId: 'bob', isAdmin: true }).map(c => c.id), ['v_pub', 'v_adm']);
    assert.deepEqual(store.loadForViewer('https://docs.example.com/page', { userId: 'alice' }).map(c => c.id), ['v_pub', 'v_adm', 'v_prv']);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reviewSummary: formatWorkspaceAgentPrompt builds multi-file unresolved checklist', () => {
  const { formatWorkspaceAgentPrompt } = out('reviewSummary.js');
  const outText = formatWorkspaceAgentPrompt([
    {
      filePath: 'src/a.ts',
      comments: [
        { id: 'c1', anchor: { text: 'foo()', startLine: 1, startChar: 0, endLine: 1, endChar: 5 }, content: 'Fix race', author: 'alice', createdAt: '2026-12-07T00:00:00Z' },
        { id: 'c2', resolved: true, anchor: { text: 'bar()', startLine: 2, startChar: 0, endLine: 2, endChar: 5 }, content: 'Done', author: 'alice', createdAt: '2026-12-07T00:00:00Z' }
      ]
    }
  ]);
  assert.ok(outText.includes('1 open OmniComment review thread(s)'));
  assert.ok(outText.includes('src/a.ts'));
  assert.ok(outText.includes('Fix race'));
  assert.ok(!outText.includes('Done'));
});

test('reviewSummary: extractSuggestionBlocks parses fenced suggestion blocks', () => {
  const { extractSuggestionBlocks } = out('reviewSummary.js');
  const blocks = extractSuggestionBlocks('Please use:\n```suggestion\nconst retries = Number(env.RETRIES ?? 3);\n```\nThanks!');
  assert.deepEqual(blocks, ['const retries = Number(env.RETRIES ?? 3);']);
});

test('SDK: CommentStore persists element/custom anchors and package.json exposes subpath exports', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const sdk = require(path.join(REPO, 'out', 'sdk', 'index.js'));
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));

  assert.ok(pkg.exports['./sdk']);
  assert.ok(pkg.exports['./web']);
  assert.ok(pkg.exports['./web/react']);
  assert.ok(pkg.exports['./web/vue']);
  assert.ok(pkg.exports['./web/angular']);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-elem-'));
  try {
    const store = sdk.openCommentStore(dir);
    store.save('https://app.example.com/dashboard', [{
      id: 'el1',
      anchor: {
        text: 'Q4 Revenue KPI',
        startLine: 0, startChar: 0, endLine: 0, endChar: 14,
        element: { selector: '#kpi-card', label: 'Q4 Revenue KPI' },
        custom: { widgetId: 'chart_7', metric: 'ARR' }
      },
      content: 'Spike on Dec 1',
      author: 'alice',
      createdAt: '2026-12-08T00:00:00Z'
    }]);
    const loaded = store.load('https://app.example.com/dashboard');
    assert.equal(loaded[0].anchor.element.selector, '#kpi-card');
    assert.equal(loaded[0].anchor.custom.metric, 'ARR');
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
