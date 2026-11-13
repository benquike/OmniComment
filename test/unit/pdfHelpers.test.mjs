// Unit tests: pure helpers of the PDF overlay (media/pdf-viewer/omniPdfAnnotations.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractFunctions } from './helpers.mjs';

const PDF = 'media/pdf-viewer/omniPdfAnnotations.js';
const { escapeHtml, renderText, snippet } = extractFunctions(PDF, ['escapeHtml', 'renderText', 'snippet']);
const { buildElbowPath } = extractFunctions(PDF, ['buildElbowPath']);
const { mergeRects } = extractFunctions(PDF, ['mergeRects']);
const { findThreadItem } = extractFunctions(PDF, ['findThreadItem']);

test('escapeHtml/renderText: no raw HTML, keeps code/bold/italic and line breaks', () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  const html = renderText('<b>x</b> **bold** *it* `c`\nnext');
  assert.ok(!html.includes('<b>'));
  assert.ok(html.includes('<strong>bold</strong>') && html.includes('<em>it</em>') && html.includes('<code>c</code>'));
  assert.ok(html.includes('<br>next'));
  assert.equal(escapeHtml(null), '');
});

test('snippet flattens whitespace and caps length', () => {
  assert.equal(snippet('a\n b', 10), 'a b');
  assert.equal(snippet('x'.repeat(100)).length, 60);
  assert.equal(snippet('x'.repeat(100), 10), 'x'.repeat(9) + '…');
});

test('buildElbowPath: straight line when the card is level with the text', () => {
  assert.equal(buildElbowPath({ x: 600, y: 300, pageRight: 760 }, 920, 301), 'M 600 300 H 920');
});

test('buildElbowPath: orthogonal elbow at the page margin, downward and upward', () => {
  const down = buildElbowPath({ x: 600, y: 300, pageRight: 760 }, 920, 340);
  assert.equal(down, 'M 600 300 H 766 Q 772 300 772 306 V 334 Q 772 340 778 340 H 920');
  const up = buildElbowPath({ x: 600, y: 300, pageRight: 760 }, 920, 250);
  assert.ok(up.includes('V 256'), up);
  assert.ok(!/ C /.test(down + up), 'must not be a Bezier curve');
});

test('buildElbowPath: elbow stays between text end and card even with a narrow gap', () => {
  const d = buildElbowPath({ x: 900, y: 100, pageRight: 950 }, 920, 200);
  const elbowX = Number(d.match(/V [\d.]+/) ? d.split(' Q ')[1].split(' ')[0] : NaN);
  assert.ok(elbowX >= 906 && elbowX <= 914, 'elbow x out of range: ' + d);
  assert.ok(!d.includes('NaN'), d);
});

test('mergeRects merges rects on the same line and keeps separate lines apart', () => {
  const merged = mergeRects([
    { x: 0.1, y: 0.2, w: 0.1, h: 0.02 },
    { x: 0.205, y: 0.201, w: 0.1, h: 0.02 },
    { x: 0.1, y: 0.3, w: 0.2, h: 0.02 }
  ]);
  assert.equal(merged.length, 2);
  assert.ok(Math.abs(merged[0].w - 0.205) < 1e-9, JSON.stringify(merged[0]));
  assert.equal(merged[1].y, 0.3);
});

test('mergeRects keeps far-apart rects on one line separate and does not mutate input', () => {
  const input = [{ x: 0.1, y: 0.2, w: 0.05, h: 0.02 }, { x: 0.6, y: 0.2, w: 0.05, h: 0.02 }];
  const copy = JSON.parse(JSON.stringify(input));
  assert.equal(mergeRects(input).length, 2);
  assert.deepEqual(input, copy);
});

test('findThreadItem resolves root and replies', () => {
  const c = { id: 'c', author: 'a', content: 'root', replies: [{ id: 'r', author: 'b', content: 'x' }] };
  assert.equal(findThreadItem(c, 'c').author, 'a');
  assert.equal(findThreadItem(c, 'r').author, 'b');
  assert.equal(findThreadItem(c, 'q'), null);
});
