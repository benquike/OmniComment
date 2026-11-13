// Unit tests: Markdown in-file comment storage block and comment rendering helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadMarkdownWebviewHelpers } from './helpers.mjs';

const h = loadMarkdownWebviewHelpers();

const sample = [
  {
    id: 'c1',
    anchor: { text: 'arrow --> inside', startLine: 2 },
    content: 'content with --> marker',
    author: 'alice',
    replies: [{ id: 'r1', content: 'reply --> too', author: 'bob' }]
  },
  { id: 'c2', anchor: { text: 'plain', startLine: 4 }, content: 'no replies', author: 'bob', replies: [] }
];

test('serialize -> parse round-trips comments, including "-->" sequences', () => {
  const block = h.serializeCommentsBlock(sample);
  assert.ok(block.startsWith('<!-- omnicomment\n') && block.endsWith('\n-->'));
  assert.equal(block.split('-->').length - 1, 1, 'only the closing --> may appear raw in the block');
  const parsed = h.parseOmniComments('# Doc\n\n' + block + '\n');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].anchor.text, 'arrow --> inside');
  assert.equal(parsed[0].content, 'content with --> marker');
  assert.equal(parsed[0].replies[0].content, 'reply --> too');
  assert.deepEqual(parsed[1].replies, []);
});

test('empty replies arrays are dropped from storage', () => {
  const json = JSON.parse(h.findCommentBlockSpan(h.serializeCommentsBlock(sample)).jsonStr);
  assert.equal('replies' in json.comments[1], false);
  assert.equal(json.version, 2);
});

test('replaceOrAppendCommentsBlock appends once, then replaces in place', () => {
  const md = '# Doc\n\nBody text\n\n\n';
  const b1 = h.serializeCommentsBlock([sample[1]]);
  const once = h.replaceOrAppendCommentsBlock(md, b1);
  assert.equal(once, '# Doc\n\nBody text\n\n' + b1 + '\n');
  const b2 = h.serializeCommentsBlock(sample);
  const twice = h.replaceOrAppendCommentsBlock(once, b2);
  assert.equal(twice.match(/<!-- omnicomment/g).length, 1, 'must not duplicate the storage block');
  assert.equal(h.parseOmniComments(twice).length, 2);
  assert.equal(h.replaceOrAppendCommentsBlock(md, ''), md, 'empty block leaves markdown untouched');
});

test('storage markers inside fenced code blocks are ignored', () => {
  const md = '```\n<!-- omnicomment\n{"comments":[{"id":"fake"}]}\n-->\n```\nText';
  assert.equal(h.findCommentBlockSpan(md), null);
  assert.deepEqual(h.parseOmniComments(md), []);
});

test('legacy markco markers are still parsed', () => {
  const md = 'Doc\n\n<!-- markco-comments\n{"version":2,"comments":[{"id":"old","anchor":{"text":"Doc"},"content":"legacy"}]}\n-->';
  const parsed = h.parseOmniComments(md);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].content, 'legacy');
});

test('malformed storage JSON yields no comments instead of throwing', () => {
  assert.deepEqual(h.parseOmniComments('<!-- omnicomment\n{not json\n-->'), []);
  assert.deepEqual(h.parseOmniComments(null), []);
});

test('renderCommentMarkdown escapes HTML and renders formatting', () => {
  const html = h.renderCommentMarkdown('<img src=x onerror=alert(1)> **bold** *em* `code` ~~del~~');
  assert.ok(!html.includes('<img'), 'raw HTML must be escaped: ' + html);
  assert.ok(html.includes('&lt;img'));
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<em>em</em>'));
  assert.ok(html.includes('<code class="omni-comment-inline-code">code</code>'));
  assert.ok(html.includes('<del>del</del>'));
});

test('renderCommentMarkdown only links safe URL schemes', () => {
  assert.ok(h.renderCommentMarkdown('[ok](https://example.com)').includes('href="https://example.com"'));
  assert.ok(!h.renderCommentMarkdown('[bad](javascript:alert(1))').includes('href='), 'javascript: links must not render');
});

test('renderCommentMarkdown renders lists, quotes and fenced code', () => {
  assert.ok(h.renderCommentMarkdown('- a\n- b').includes('<ul class="omni-comment-list"><li class="omni-comment-list-item">a</li>'));
  assert.ok(h.renderCommentMarkdown('1. x\n2. y').includes('<ol class="omni-comment-list">'));
  assert.ok(h.renderCommentMarkdown('> quote').includes('<blockquote class="omni-comment-quote">quote</blockquote>'));
  const code = h.renderCommentMarkdown('```js\nconst a = **1**;\n```');
  assert.ok(code.includes('<pre class="omni-comment-code-block"><code>const a = **1**;</code></pre>'), code);
  assert.equal(h.renderCommentMarkdown(''), '');
});

test('thread helpers: findThreadItem, replySnippet, formatLineLabel, getAuthorInitial', () => {
  const c = sample[0];
  assert.equal(h.findThreadItem(c, 'c1').author, 'alice');
  assert.equal(h.findThreadItem(c, 'r1').author, 'bob');
  assert.equal(h.findThreadItem(c, 'missing'), null);
  assert.equal(h.replySnippet('a\n  b'), 'a b');
  assert.equal(h.replySnippet('x'.repeat(80)).length, 60);
  assert.equal(h.formatLineLabel({ startLine: 4, endLine: 4 }), 'Line 5');
  assert.equal(h.formatLineLabel({ startLine: 4, endLine: 6 }), 'Lines 5–7');
  assert.equal(h.formatLineLabel(null), 'Comment');
  assert.equal(h.getAuthorInitial(' zoe'), 'Z');
  assert.equal(h.getAuthorInitial(''), 'U');
});

test('formatCompactTime returns short relative labels', () => {
  const ago = ms => new Date(Date.now() - ms).toISOString();
  assert.equal(h.formatCompactTime(ago(5_000)), 'just now');
  assert.equal(h.formatCompactTime(ago(3 * 60_000)), '3m');
  assert.equal(h.formatCompactTime(ago(2 * 3_600_000)), '2h');
  assert.equal(h.formatCompactTime(ago(3 * 86_400_000)), '3d');
  assert.equal(h.formatCompactTime(''), '');
  assert.equal(h.formatCompactTime('not a date'), '');
});
