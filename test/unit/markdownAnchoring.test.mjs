// Unit tests: Markdown webview anchoring (media/markdown-editor/omniAnnotations.js).
// Regressions covered: numbered-list second comment with partial link selection (v0.3.19),
// repeated-token disambiguation, partial bold/table selections, list prefixes followed by **bold**.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadMarkdownWebviewHelpers } from './helpers.mjs';

const h = loadMarkdownWebviewHelpers();

const NUMBERED_LIST = [
  '# Title',
  '',
  '1. **Creates a new dynamic-slice in VMEM** (`dynamic-slice.252`).',
  '2. **Leaves the consumer in HBM** (`copy.253`).',
  "3. **And copies it VMEM → HBM after it**, because the SparseCore `%transpose` **cannot read VMEM**. MSA's constraints reject alternate memory (VMEM) on a non-main thread: [lambda_collection.cc:833-847](file:///x/lambda_collection.cc#L833-L847) (`Fn`)."
].join('\n');

test('stripMarkdownSyntax strips numbered-list markers even before **bold** or `code`', () => {
  assert.equal(h.stripMarkdownSyntax('1. **Creates** it'), 'Creates it');
  assert.equal(h.stripMarkdownSyntax('12. `code` first'), 'code first');
  assert.equal(h.stripMarkdownSyntax('- [x] done item'), 'done item');
  assert.equal(h.stripMarkdownSyntax('## Heading **bold**'), 'Heading bold');
  assert.equal(h.stripMarkdownSyntax('> quoted _text_'), 'quoted text');
});

test('stripMarkdownSyntax removes complete and partial link syntax', () => {
  assert.equal(h.stripMarkdownSyntax('see [file.cc:1](file:///a/file.cc#L1) now'), 'see file.cc:1 now');
  assert.equal(h.stripMarkdownSyntax('thread: [file.cc:833-847'), 'thread: file.cc:833-847');
  assert.equal(h.stripMarkdownSyntax('![alt text](img.png)'), 'alt text');
  assert.equal(h.stripMarkdownSyntax('a\u200Bb\u00A0c'), 'ab c');
});

test('hasUnmatchedLinkBrackets / hasBalancedInlineDelimiters reject broken raw slices', () => {
  assert.equal(h.hasUnmatchedLinkBrackets('x: [file.cc', 'x: file.cc'), true);
  assert.equal(h.hasUnmatchedLinkBrackets('arr[0]', 'arr[0]'), false);
  assert.equal(h.hasBalancedInlineDelimiters('tie-breakers**.', 'tie-breakers.'), false);
  assert.equal(h.hasBalancedInlineDelimiters('`HloBuffer`', 'HloBuffer'), true);
  assert.equal(h.hasBalancedInlineDelimiters('a | b', 'a b'), false);
  assert.equal(h.hasBalancedInlineDelimiters('x: [file.cc:1', 'x: file.cc:1'), false);
  assert.equal(h.hasBalancedInlineDelimiters('', 'x'), false);
});

test('findNthIndexOf picks the requested occurrence and clamps out-of-range indices', () => {
  assert.equal(h.findNthIndexOf('a VMEM b VMEM c VMEM', 'VMEM', 0), 2);
  assert.equal(h.findNthIndexOf('a VMEM b VMEM c VMEM', 'VMEM', 2), 16);
  assert.equal(h.findNthIndexOf('a VMEM b VMEM c VMEM', 'VMEM', 9), 16);
  assert.equal(h.findNthIndexOf('abc', 'zz', 0), -1);
  assert.equal(h.findNthIndexOf('', 'a', 0), -1);
});

test('first and second comments on the same numbered-list item both anchor to that item', () => {
  const first = h.findAnchorInMarkdown(NUMBERED_LIST, 'cannot read VMEM');
  assert.equal(first.startLine, 4);
  const selection = "MSA's constraints reject alternate memory (VMEM) on a non-main thread: lambda_collection.cc:833-847";
  const second = h.findAnchorInMarkdown(NUMBERED_LIST, selection);
  assert.equal(second.startLine, 4);
  assert.ok(!second.text.includes('['), 'anchor text must not keep an unclosed "[": ' + second.text);
  assert.equal(h.stripMarkdownSyntax(second.text), selection);
});

test('normalized match keeps balanced raw markdown for a bold span selection', () => {
  const a = h.findAnchorInMarkdown(NUMBERED_LIST, 'Leaves the consumer in HBM');
  assert.equal(a.startLine, 3);
  assert.equal(h.stripMarkdownSyntax(a.text), 'Leaves the consumer in HBM');
  assert.ok(h.hasBalancedInlineDelimiters(a.text, 'Leaves the consumer in HBM'));
});

test('occurrenceIndex disambiguates a repeated token to the selected list item', () => {
  const md = 'VMEM is fast.\n\n1. Copy to VMEM first.\n2. Then read VMEM again.';
  assert.equal(h.findAnchorInMarkdown(md, 'VMEM', 0).startLine, 0);
  assert.equal(h.findAnchorInMarkdown(md, 'VMEM', 1).startLine, 2);
  assert.equal(h.findAnchorInMarkdown(md, 'VMEM', 2).startLine, 3);
});

test('partial bold selection inside a table cell does not capture stray ** or |', () => {
  const md = '| A | B |\n| :--- | :--- |\n| `HloBuffer` | IDs are **only tie-breakers**. |';
  const a = h.findAnchorInMarkdown(md, 'tie-breakers.');
  assert.equal(a.startLine, 2);
  assert.equal(a.text, 'tie-breakers.');
});

test('anchoring ignores text that only appears inside the comment storage block', () => {
  const block = h.serializeCommentsBlock([{ id: 'c1', anchor: { text: 'secret phrase', startLine: 0 }, content: 'secret phrase here' }]);
  const md = 'Visible line\n\n' + block + '\n';
  const a = h.findAnchorInMarkdown(md, 'secret phrase');
  assert.equal(a.startLine, 0, 'must fall back to first line, not match inside the hidden block');
});

test('unknown anchor text falls back to the first non-empty line', () => {
  const a = h.findAnchorInMarkdown('\n\n  Hello world\nmore', 'does not exist');
  assert.equal(a.startLine, 2);
  assert.equal(a.text, 'does not exist');
});

test('buildNormalizedMarkdownMap maps each normalized char back to its source offset', () => {
  const src = '1. **Bold** and [link](u)';
  const m = h.buildNormalizedMarkdownMap(src);
  assert.equal(m.value, 'Bold and link');
  assert.equal(m.offsets.length, m.value.length);
  for (let i = 0; i < m.value.length; i++) {
    if (m.value[i] !== ' ') assert.equal(src[m.offsets[i]], m.value[i]);
  }
});

test('offsetToLineChar converts and clamps offsets', () => {
  assert.deepEqual(h.offsetToLineChar('ab\ncd', 4), { line: 1, character: 1 });
  assert.deepEqual(h.offsetToLineChar('ab\ncd', 99), { line: 1, character: 2 });
  assert.deepEqual(h.offsetToLineChar('ab', -5), { line: 0, character: 0 });
});
