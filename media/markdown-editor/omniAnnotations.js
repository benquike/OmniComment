const OMNI_COMMENT_BLOCK_START = '<!-- omnicomment';
const COMMENT_BLOCK_START = OMNI_COMMENT_BLOCK_START;
const COMMENT_BLOCK_END = '-->';
const ALL_COMMENT_MARKERS = [
  OMNI_COMMENT_BLOCK_START,
  '<!-- markco-comments',
  '<!-- markco',
  '<!-- commark-comments'
];

function sanitizeForStorage(text) {
  return typeof text === 'string' ? text.replace(/-->/g, '--\u200B>') : '';
}

function restoreFromStorage(text) {
  return typeof text === 'string' ? text.replace(/--\u200B>/g, '-->') : '';
}

function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = (Math.random() * 16) | 0;
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// Invariant: Strips Markdown block prefixes, inline formatting, and complete or partial link syntax into normalized DOM text.
// Why: Numbered list items starting with bold/code (e.g. "1. **Creates**") or partial link selections (e.g. "[file.cc:833") must match DOM text.
// Example: stripMarkdownSyntax("3. **Copies** ...: [file.cc:833") => "Copies ...: file.cc:833".
function stripMarkdownSyntax(text) {
  return (text || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/^[ \t]*[-*+][ \t]+(\[[ xX]\][ \t]+)?/gm, '')
    .replace(/^[ \t]*\d+\.[ \t]+/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\][\n]+)\]\([^)\n]*$/g, '$1')
    .replace(/!?\[([^\][\n]+)$/g, '$1')
    .replace(/^([^\][\n]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/^[ \t]*\d+\.[ \t]+/gm, '')
    .replace(/(?<=^|[\s(])[*_](?=\S)|(?<=\S)[*_](?=[\s).,!?:;]|$)/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isInsideCodeContext(text, position) {
  const beforeText = text.substring(0, position);
  const fenceMatches = beforeText.match(/```/g);
  return fenceMatches !== null && fenceMatches.length % 2 === 1;
}

function findCommentBlockSpan(markdown) {
  if (!markdown || typeof markdown !== 'string') {
    return null;
  }
  // Invariant: Recognize <!-- omnicomment delimiters (and legacy markco/commark markers) outside code blocks.
  // Why: Prevents false matches from code blocks or diagrams while supporting legacy comment blocks.
  // Example: <!-- omnicomment\n{...}\n--> or <!-- markco-comments\n{...}\n-->
  let bestSpan = null;
  for (const marker of ALL_COMMENT_MARKERS) {
    let searchStart = markdown.length;
    while (searchStart > 0) {
      const startIdx = markdown.lastIndexOf(marker, searchStart - 1);
      if (startIdx === -1) {
        break;
      }
      if (!isInsideCodeContext(markdown, startIdx)) {
        const endIdx = markdown.indexOf(
          COMMENT_BLOCK_END,
          startIdx + marker.length
        );
        if (endIdx !== -1) {
          const jsonStr = markdown.substring(startIdx + marker.length, endIdx).trim();
          if (jsonStr.startsWith('{')) {
            const fullEnd = endIdx + COMMENT_BLOCK_END.length;
            const span = {
              startIdx,
              endIdx: fullEnd,
              marker,
              blockText: markdown.substring(startIdx, fullEnd),
              jsonStr
            };
            if (!bestSpan || span.startIdx > bestSpan.startIdx) {
              bestSpan = span;
            }
            break;
          }
        }
      }
      searchStart = startIdx;
    }
  }
  return bestSpan;
}

export function parseOmniComments(markdown) {
  const span = findCommentBlockSpan(markdown);
  if (!span || !span.jsonStr.startsWith('{')) {
    return [];
  }
  try {
    const data = JSON.parse(span.jsonStr);
    return (data.comments || []).map(c => ({
      ...c,
      anchor: {
        ...c.anchor,
        text: restoreFromStorage(c.anchor?.text || '')
      },
      content: restoreFromStorage(c.content || ''),
      replies: (c.replies || []).map(r => ({
        ...r,
        content: restoreFromStorage(r.content || '')
      }))
    }));
  } catch {
    return [];
  }
}

// Invariant: Resolves an inReplyTo id to the root comment or a reply of the same thread.
// Why: Mirrors src/core/replyThreading.ts so the webview and the extension agree on targets.
// Example: findThreadItem(comment, 'r2') => { id: 'r2', author: 'bob', content: '...' }.
function findThreadItem(comment, itemId) {
  if (!comment || !itemId) return null;
  if (itemId === comment.id) {
    return { id: comment.id, author: comment.author, content: comment.content || '' };
  }
  const reply = (comment.replies || []).find(r => r.id === itemId);
  return reply ? { id: reply.id, author: reply.author, content: reply.content || '' } : null;
}

// Invariant: One-line, length-capped preview of a message for quotes and chips.
// Example: replySnippet('a\nb') => 'a b'.
function replySnippet(content, maxLength = 60) {
  const flat = String(content || '').replace(/\s+/g, ' ').trim();
  return flat.length > maxLength ? flat.slice(0, maxLength - 1) + '…' : flat;
}

function serializeCommentsBlock(comments, marker = OMNI_COMMENT_BLOCK_START) {
  const sanitizedComments = comments.map(c => {
    const item = {
      ...c,
      anchor: {
        ...c.anchor,
        text: sanitizeForStorage(c.anchor?.text || '')
      },
      content: sanitizeForStorage(c.content || '')
    };
    if (Array.isArray(c.replies) && c.replies.length > 0) {
      item.replies = c.replies.map(r => ({
        ...r,
        content: sanitizeForStorage(r.content || '')
      }));
    } else {
      delete item.replies;
    }
    return item;
  });
  const data = {
    version: 2,
    comments: sanitizedComments
  };
  return `${marker}\n${JSON.stringify(data, null, 2)}\n${COMMENT_BLOCK_END}`;
}

function replaceOrAppendCommentsBlock(markdown, blockStr) {
  const base = typeof markdown === 'string' ? markdown : '';
  const span = findCommentBlockSpan(base);
  if (!blockStr) {
    return base;
  }
  if (span) {
    return base.substring(0, span.startIdx) + blockStr + base.substring(span.endIdx);
  }
  const trimmedEnd = base.replace(/\s+$/, '');
  return trimmedEnd ? `${trimmedEnd}\n\n${blockStr}\n` : `${blockStr}\n`;
}

function offsetToLineChar(text, offset) {
  const clamped = Math.max(0, Math.min(text.length, offset));
  let line = 0;
  let lineStart = 0;
  for (let i = 0; i < clamped; i++) {
    if (text[i] === '\n') {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, character: clamped - lineStart };
}

function buildNormalizedMarkdownMap(text) {
  const skip = new Uint8Array(text.length);
  const markSkipRegex = regex => {
    let m;
    while ((m = regex.exec(text)) !== null) {
      for (let i = m.index; i < m.index + m[0].length; i++) {
        skip[i] = 1;
      }
    }
  };

  markSkipRegex(/[\u200B-\u200D\uFEFF]/g);
  markSkipRegex(/^[ \t]*#{1,6}[ \t]+/gm);
  markSkipRegex(/^[ \t]*>[ \t]?/gm);
  markSkipRegex(/^[ \t]*[-*+][ \t]+(\[[ xX]\][ \t]+)?/gm);
  markSkipRegex(/^[ \t]*\d+\.[ \t]+/gm);

  const linkRegex = /!?\[([^\]]*)\]\(([^)]*)\)/g;
  let linkMatch;
  while ((linkMatch = linkRegex.exec(text)) !== null) {
    const fullStart = linkMatch.index;
    const isImage = text[fullStart] === '!';
    const labelStart = fullStart + (isImage ? 2 : 1);
    const labelEnd = labelStart + linkMatch[1].length;
    const fullEnd = fullStart + linkMatch[0].length;
    for (let i = fullStart; i < labelStart; i++) skip[i] = 1;
    for (let i = labelEnd; i < fullEnd; i++) skip[i] = 1;
  }

  markSkipRegex(/!?\[(?=[^\][\n]+$)/g);
  markSkipRegex(/(\*\*|__|~~|`)/g);
  markSkipRegex(/(?<=^|[\s(])[*_](?=\S)|(?<=\S)[*_](?=[\s).,!?:;]|$)/gm);

  const chars = [];
  const offsets = [];
  let lastWasSpace = true;

  for (let i = 0; i < text.length; i++) {
    if (skip[i]) continue;
    const ch = text[i];
    if (/\s|\u00A0/.test(ch)) {
      if (!lastWasSpace) {
        chars.push(' ');
        offsets.push(i);
        lastWasSpace = true;
      }
    } else {
      chars.push(ch);
      offsets.push(i);
      lastWasSpace = false;
    }
  }

  if (chars.length > 0 && chars[chars.length - 1] === ' ') {
    chars.pop();
    offsets.pop();
  }

  return {
    value: chars.join(''),
    offsets
  };
}

// Invariant: Returns true when rawSlice contains Markdown link brackets that were absent from queryText.
// Why: Partial selections ending inside [label](url) slice "[label" without "](url)", which fails DOM text matching.
// Example: hasUnmatchedLinkBrackets("...: [file.cc:833", "...: file.cc:833") => true.
function hasUnmatchedLinkBrackets(rawSlice, queryText) {
  if (rawSlice.includes('[') && !queryText.includes('[')) return true;
  if (rawSlice.includes(']') && !queryText.includes(']')) return true;
  return false;
}

// Invariant: Verifies that a raw markdown substring has balanced inline formatting markers and no stray table pipes or link brackets.
// Why: Partial selections crossing one side of a bold/code/link span (e.g. "tie-breakers**." or "[file.cc:833") produce broken raw anchor text.
// Example: hasBalancedInlineDelimiters("tie-breakers**.", "tie-breakers.") => false; ("`HloBuffer`", "HloBuffer") => true.
function hasBalancedInlineDelimiters(rawSlice, queryText) {
  if (!rawSlice) return false;
  if (rawSlice.includes('|') && !queryText.includes('|')) return false;
  if (hasUnmatchedLinkBrackets(rawSlice, queryText)) return false;
  for (const ch of ['*', '_', '~', '`']) {
    let count = 0;
    for (let i = 0; i < rawSlice.length; i++) {
      if (rawSlice[i] === ch) count++;
    }
    if (count % 2 === 1) return false;
  }
  for (const marker of ['**', '__', '~~']) {
    const occurrences = rawSlice.split(marker).length - 1;
    if (occurrences % 2 === 1) return false;
  }
  return true;
}

// Invariant: Returns the start index of the Nth (0-based) occurrence of needle in haystack, or -1 if absent.
// Why: Disambiguates repeated tokens across numbered list items or earlier paragraphs when creating a comment anchor.
// Example: findNthIndexOf("a VMEM b VMEM", "VMEM", 1) => 9.
function findNthIndexOf(haystack, needle, occurrenceIndex = 0) {
  if (!haystack || !needle) return -1;
  const matches = [];
  let fromIdx = 0;
  while (fromIdx <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, fromIdx);
    if (idx === -1) break;
    matches.push(idx);
    fromIdx = idx + Math.max(1, needle.length);
  }
  if (matches.length === 0) return -1;
  const clamped = Math.max(0, Math.min(occurrenceIndex || 0, matches.length - 1));
  return matches[clamped];
}

function findAnchorInMarkdown(fullMarkdown, searchText, occurrenceIndex = 0) {
  const span = findCommentBlockSpan(fullMarkdown);
  const searchableText = span
    ? fullMarkdown.substring(0, span.startIdx) + fullMarkdown.substring(span.endIdx)
    : fullMarkdown;

  const toOriginalOffset = off => {
    if (span && off >= span.startIdx) {
      return off + (span.endIdx - span.startIdx);
    }
    return off;
  };

  const cleanedSearch = (searchText || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n/g, '\n')
    .trim();

  if (cleanedSearch) {
    // 1. Exact match (disambiguated by occurrenceIndex when repeated in document)
    const exactIdx = findNthIndexOf(searchableText, cleanedSearch, occurrenceIndex);
    if (exactIdx !== -1) {
      const origStart = toOriginalOffset(exactIdx);
      const origEnd = origStart + cleanedSearch.length;
      const startPos = offsetToLineChar(fullMarkdown, origStart);
      const endPos = offsetToLineChar(fullMarkdown, origEnd);
      return {
        text: cleanedSearch,
        startLine: startPos.line,
        startChar: startPos.character,
        endLine: endPos.line,
        endChar: endPos.character
      };
    }

    // 2. Normalized Markdown match (disambiguated by occurrenceIndex when repeated in document)
    const normDoc = buildNormalizedMarkdownMap(searchableText);
    const normQuery = buildNormalizedMarkdownMap(cleanedSearch).value;
    if (normQuery) {
      let normIdx = findNthIndexOf(normDoc.value, normQuery, occurrenceIndex);
      if (normIdx === -1) {
        normIdx = findNthIndexOf(
          normDoc.value.toLowerCase(),
          normQuery.toLowerCase(),
          occurrenceIndex
        );
      }
      if (normIdx !== -1) {
        const sStart = normDoc.offsets[normIdx];
        const sEnd = normDoc.offsets[normIdx + normQuery.length - 1] + 1;
        const origStart = toOriginalOffset(sStart);
        let origEnd = toOriginalOffset(sEnd);

        const hasUnbalanced = (slice, ch) => {
          let count = 0;
          for (let i = 0; i < slice.length; i++) {
            if (slice[i] === ch) count++;
          }
          return count % 2 === 1;
        };

        while (
          origEnd < fullMarkdown.length &&
          /[*_~`]/.test(fullMarkdown[origEnd]) &&
          hasUnbalanced(
            fullMarkdown.substring(origStart, origEnd),
            fullMarkdown[origEnd]
          )
        ) {
          origEnd++;
        }

        const matchedRaw = fullMarkdown.substring(origStart, origEnd);
        const anchorText = hasBalancedInlineDelimiters(matchedRaw, cleanedSearch)
          ? matchedRaw
          : cleanedSearch;
        const startPos = offsetToLineChar(fullMarkdown, origStart);
        const endPos = offsetToLineChar(fullMarkdown, origEnd);
        return {
          text: anchorText,
          startLine: startPos.line,
          startChar: startPos.character,
          endLine: endPos.line,
          endChar: endPos.character
        };
      }
    }
  }

  // Fallback to first non-empty line in searchableText
  const lines = searchableText.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed) {
      const startChar = lines[i].indexOf(trimmed);
      return {
        text: cleanedSearch || trimmed,
        startLine: i,
        startChar: Math.max(0, startChar),
        endLine: i,
        endChar: Math.max(0, startChar) + trimmed.length
      };
    }
  }

  return {
    text: cleanedSearch || 'Document',
    startLine: 0,
    startChar: 0,
    endLine: 0,
    endChar: 0
  };
}

function hideStorageBlocks(root) {
  if (!root) return;
  const blocks = root.querySelectorAll('[data-type="html-block"]');
  for (const block of blocks) {
    const text = block.textContent || '';
    if (ALL_COMMENT_MARKERS.some(marker => text.includes(marker))) {
      block.classList.add('omni-storage-block');
      block.classList.add('markco-storage-block');
    } else {
      block.classList.remove('omni-storage-block');
      block.classList.remove('markco-storage-block');
    }
  }
}

// Invariant: Block elements must be attached visible Markdown containers, never boundaries.
// Why: Vditor injects zero-height .vditor-editor-boundary spans that clobber document titles.
// Example: <span class="vditor-editor-boundary" data-block="0"> (rejected) vs <h1 data-block="0"> (accepted).
function isEligibleBlock(el, contentRoot) {
  if (!el || !contentRoot || !contentRoot.contains(el) || el === contentRoot) {
    return false;
  }
  if (
    el.classList.contains('vditor-editor-boundary') ||
    el.closest('.vditor-editor-boundary')
  ) {
    return false;
  }
  if (
    el.classList.contains('omni-storage-block') ||
    el.classList.contains('markco-storage-block')
  ) {
    return false;
  }
  return true;
}

// Invariant: Returns true when a list item contains multiple paragraphs or nested compound block elements.
// Why: Simple tight/loose list items (<li data-marker="1."><p>...</p></li>) should anchor all comments to the <li> so they stack in one zone.
// Example: isCompoundListItem(<li><p>a</p><ul>...</ul></li>) => true; isCompoundListItem(<li><p>a</p></li>) => false.
function isCompoundListItem(liEl) {
  if (!liEl) return false;
  if (liEl.querySelector('ul, ol, pre, blockquote, table, [data-type="callout"]')) {
    return true;
  }
  return liEl.querySelectorAll('p').length > 1;
}

// Invariant: Normalizes list and list-item block targets so all comments on a simple list item share the same <li> element.
// Why: Prevents <li data-marker="3."> and its sole child <p data-block="0"> from creating two overlapping inline comment zones at identical coordinates.
// Example: normalizeListBlockElement(<p data-block="0">, root) inside simple <li data-marker="3."> => <li data-marker="3.">.
function normalizeListBlockElement(blockEl, contentRoot) {
  if (!blockEl) return null;
  let target = blockEl;
  if (target.tagName === 'OL' || target.tagName === 'UL') {
    const firstLi = target.querySelector('li');
    if (firstLi && isEligibleBlock(firstLi, contentRoot)) {
      target = firstLi;
    }
  }
  const liEl = target.closest('li');
  if (!liEl || !isEligibleBlock(liEl, contentRoot)) {
    return target;
  }
  if (!isCompoundListItem(liEl)) {
    return liEl;
  }
  if (target === liEl) {
    const firstPara = liEl.querySelector(':scope > p');
    if (firstPara && isEligibleBlock(firstPara, contentRoot)) {
      return firstPara;
    }
  }
  return target;
}

// Invariant: Resolves enclosing block element from any DOM node within contentRoot.
// Why: Comments and gutter chips anchor to block headers/paragraphs/list items/tables/code fences.
// Example: text node inside <code> inside <pre> resolves to <pre>; text node inside simple <li><p> resolves to <li>.
function resolveBlockElement(node, contentRoot) {
  const el = node instanceof Element ? node : node?.parentElement;
  if (!el || !contentRoot || !contentRoot.contains(el)) {
    return null;
  }
  const tableEl = el.closest('table');
  if (tableEl && isEligibleBlock(tableEl, contentRoot)) {
    return tableEl;
  }
  const preEl = el.closest('pre, .vditor-wysiwyg__pre');
  if (preEl && isEligibleBlock(preEl, contentRoot)) {
    return preEl;
  }
  const cmLine = el.closest('.cm-line');
  if (cmLine && isEligibleBlock(cmLine, contentRoot)) {
    return cmLine;
  }
  const blockEl = el.closest(
    'h1, h2, h3, h4, h5, h6, p, li, blockquote, [data-block="0"]'
  );
  if (blockEl && isEligibleBlock(blockEl, contentRoot)) {
    return normalizeListBlockElement(blockEl, contentRoot);
  }
  return null;
}

// Invariant: Resolves the closest semantic text boundary (including table cells and code lines) for DOM text walker tokenization.
// Why: Prevents adjacent table cell text and CodeMirror code lines from concatenating without word boundaries during anchor search.
// Example: text node in <td>Col 1</td> resolves to <td>; text node in <div class="cm-line"> resolves to .cm-line.
function resolveTextBoundaryElement(node, contentRoot) {
  const el = node instanceof Element ? node : node?.parentElement;
  if (!el || !contentRoot || !contentRoot.contains(el)) return null;
  const cellEl = el.closest('td, th');
  if (cellEl && isEligibleBlock(cellEl.closest('table'), contentRoot)) {
    return cellEl;
  }
  const cmLine = el.closest('.cm-line');
  if (cmLine && contentRoot.contains(cmLine)) {
    return cmLine;
  }
  return resolveBlockElement(node, contentRoot);
}

// Invariant: Resolves the precise row, code line, or block element for gutter bubble icon positioning.
// Why: Comments in table cells align with their <tr> row, and comments in code blocks align with their .cm-line.
// Example: comment on code line 2 targets that line's .cm-line element for its gutter chip.
function resolveGutterTargetElement(range, blockEl) {
  if (range && range.startContainer) {
    const parent = range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
    const trEl = parent?.closest('tr');
    if (trEl && blockEl && blockEl.contains(trEl)) {
      return trEl;
    }
    const cmLine = parent?.closest('.cm-line');
    if (cmLine && blockEl && blockEl.contains(cmLine)) {
      return cmLine;
    }
  }
  return blockEl;
}

// Invariant: Fallback block must be a real visible content block with positive height.
// Why: Missing anchor matches must attach to first real block, never zero-height boundary spans.
// Example: Returns <h1>Fixed Offset...</h1> instead of <span class="vditor-editor-boundary">.
function getFallbackBlock(contentRoot) {
  if (!contentRoot) return null;
  const candidates = contentRoot.querySelectorAll(
    'h1, h2, h3, h4, h5, h6, p, blockquote, pre, table'
  );
  for (const candidate of candidates) {
    if (isEligibleBlock(candidate, contentRoot) && candidate.offsetHeight > 0) {
      return candidate;
    }
  }
  return contentRoot;
}

// Invariant: Verifies whether an element or any of its ancestors should be excluded from DOM text indexing.
// Why: Skips UI overlays, hidden code blocks (e.g. hidden raw <code> beneath CodeMirror), markers, and toolbars.
// Example: isTreeWalkerExcludedNode(<code style="display: none">) => true
function isTreeWalkerExcludedNode(parent) {
  if (!parent) return true;
  const isExcludedAncestor = Boolean(
    parent.closest(
      '.vditor-editor-boundary, .vditor-wysiwyg__marker, .vditor-ir__marker, .vditor-ir__preview, .vditor-toolbar, .vditor-outline, .vditor-hint, .omni-inline-zones-layer, .omni-selection-chip, .vditor-cm-chrome, .cm-gutters, .cm-announced, [hidden], [aria-hidden="true"], script, style'
    )
  );
  if (isExcludedAncestor) return true;
  return Boolean(
    parent.closest('code[style*="display: none"], code[style*="display:none"]')
  );
}

function buildDomTextMap(container) {
  const chars = [];
  const positions = [];
  let lastWasSpace = true;

  const walker = document.createTreeWalker(
    container,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        const parent = node.parentElement;
        if (isTreeWalkerExcludedNode(parent)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    }
  );

  let currentNode = walker.nextNode();
  while (currentNode) {
    const val = currentNode.nodeValue || '';
    for (let i = 0; i < val.length; i++) {
      const ch = val[i];
      if (/[\u200B-\u200D\uFEFF]/.test(ch)) {
        continue;
      }
      if (/\s|\u00A0/.test(ch)) {
        if (!lastWasSpace) {
          chars.push(' ');
          positions.push({ node: currentNode, offset: i });
          lastWasSpace = true;
        }
      } else {
        chars.push(ch);
        positions.push({ node: currentNode, offset: i });
        lastWasSpace = false;
      }
    }
    const parentBlock = resolveTextBoundaryElement(currentNode, container);
    const nextNode = walker.nextNode();
    if (nextNode) {
      const nextBlock = resolveTextBoundaryElement(nextNode, container);
      if (parentBlock !== nextBlock && !lastWasSpace && positions.length > 0) {
        chars.push(' ');
        positions.push(positions[positions.length - 1]);
        lastWasSpace = true;
      }
    }
    currentNode = nextNode;
  }

  return {
    text: chars.join(''),
    positions
  };
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text || '';
  return div.innerHTML;
}

function getAuthorInitial(author) {
  if (!author || typeof author !== 'string') return 'U';
  const trimmed = author.trim();
  return trimmed ? trimmed[0].toUpperCase() : 'U';
}

const OMNI_LATEX_SYMBOLS = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
  tau: 'τ', upsilon: 'υ', phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  sum: '∑', prod: '∏', int: '∫', iint: '∬', oint: '∮',
  partial: '∂', nabla: '∇', infty: '∞',
  pm: '±', mp: '∓', times: '×', div: '÷', cdot: '·',
  leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈',
  equiv: '≡', sim: '∼', propto: '∝',
  to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔',
  Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', mapsto: '↦',
  forall: '∀', exists: '∃', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆',
  cup: '∪', cap: '∩', emptyset: '∅', cdots: '⋯', ldots: '…', dots: '…',
  langle: '⟨', rangle: '⟩', quad: '&ensp;', qquad: '&emsp;'
};
const OMNI_BB_BOLD = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', P: 'ℙ', E: '𝔼' };

function readLatexGroup(src, pos, openChar = '{', closeChar = '}') {
  if (src[pos] !== openChar) return null;
  let depth = 0;
  for (let i = pos; i < src.length; i++) {
    if (src[i] === '\\') { i++; continue; }
    if (src[i] === openChar) depth++;
    else if (src[i] === closeChar) {
      depth--;
      if (depth === 0) return { content: src.slice(pos + 1, i), nextPos: i + 1 };
    }
  }
  return null;
}

function readLatexArg(src, pos) {
  let p = pos;
  while (p < src.length && /\s/.test(src[p])) p++;
  if (p >= src.length) return { content: '', nextPos: p };
  if (src[p] === '{') {
    const g = readLatexGroup(src, p, '{', '}');
    if (g) return g;
  }
  if (src[p] === '\\') {
    const m = src.slice(p).match(/^\\[a-zA-Z]+/);
    if (m) return { content: m[0], nextPos: p + m[0].length };
    return { content: src.slice(p, p + 2), nextPos: p + 2 };
  }
  return { content: src[p], nextPos: p + 1 };
}

function renderLatexTokens(tex) {
  let out = '';
  let i = 0;
  while (i < tex.length) {
    const ch = tex[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '^' || ch === '_') {
      const tag = ch === '^' ? 'sup' : 'sub';
      const arg = readLatexArg(tex, i + 1);
      out += `<${tag} class="omni-math-${tag}">${renderLatexTokens(arg.content)}</${tag}>`;
      i = arg.nextPos;
      continue;
    }
    if (ch === '{') {
      const g = readLatexGroup(tex, i, '{', '}');
      if (g) { out += renderLatexTokens(g.content); i = g.nextPos; continue; }
    }
    if (ch === '\\') {
      if (tex.startsWith('\\begin{', i)) {
        const em = tex.slice(i).match(/^\\begin\{([a-zA-Z]+)\}/);
        if (em) {
          const env = em[1];
          const endTag = `\\end{${env}}`;
          const endIdx = tex.indexOf(endTag, i + em[0].length);
          if (endIdx !== -1) {
            const inner = tex.slice(i + em[0].length, endIdx).trim();
            const rows = inner.split(/\\\\/).map(r => '<tr>' + r.split('&').map(c => `<td class="omni-math-matrix__cell">${renderLatexTokens(c.trim())}</td>`).join('') + '</tr>').join('');
            const dMap = { pmatrix: ['(', ')'], bmatrix: ['[', ']'], Bmatrix: ['{', '}'], vmatrix: ['|', '|'] };
            const [ld, rd] = dMap[env] || ['', ''];
            out += `<span class="omni-math-matrix-wrap">${ld ? `<span class="omni-math-delim">${ld}</span>` : ''}<table class="omni-math-matrix"><tbody>${rows}</tbody></table>${rd ? `<span class="omni-math-delim">${rd}</span>` : ''}</span>`;
            i = endIdx + endTag.length;
            continue;
          }
        }
      }
      const cm = tex.slice(i).match(/^\\([a-zA-Z]+)/);
      if (cm) {
        const cmd = cm[1];
        let next = i + cm[0].length;
        if (cmd === 'left' || cmd === 'right') {
          const d = readLatexArg(tex, next);
          const sym = d.content.startsWith('\\') ? (OMNI_LATEX_SYMBOLS[d.content.slice(1)] || escapeHtml(d.content.slice(1))) : (d.content === '.' ? '' : escapeHtml(d.content));
          if (sym) out += `<span class="omni-math-delim">${sym}</span>`;
          i = d.nextPos;
          continue;
        }
        if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
          const num = readLatexArg(tex, next);
          const den = readLatexArg(tex, num.nextPos);
          out += `<span class="omni-math-frac"><span class="omni-math-frac__num">${renderLatexTokens(num.content)}</span><span class="omni-math-frac__den">${renderLatexTokens(den.content)}</span></span>`;
          i = den.nextPos;
          continue;
        }
        if (cmd === 'sqrt') {
          while (next < tex.length && /\s/.test(tex[next])) next++;
          let idxHtml = '';
          if (tex[next] === '[') {
            const opt = readLatexGroup(tex, next, '[', ']');
            if (opt) { idxHtml = `<sup class="omni-math-sqrt__idx">${renderLatexTokens(opt.content)}</sup>`; next = opt.nextPos; }
          }
          const body = readLatexArg(tex, next);
          out += `<span class="omni-math-sqrt">${idxHtml}<span class="omni-math-sqrt__rad">√</span><span class="omni-math-sqrt__body">${renderLatexTokens(body.content)}</span></span>`;
          i = body.nextPos;
          continue;
        }
        if (cmd === 'text' || cmd === 'mathrm' || cmd === 'operatorname') {
          const arg = readLatexArg(tex, next);
          out += `<span class="omni-math-rm">${escapeHtml(arg.content)}</span>`;
          i = arg.nextPos;
          continue;
        }
        if (cmd === 'mathbf' || cmd === 'boldsymbol' || cmd === 'bm') {
          const arg = readLatexArg(tex, next);
          out += `<strong class="omni-math-bf">${renderLatexTokens(arg.content)}</strong>`;
          i = arg.nextPos;
          continue;
        }
        if (cmd === 'mathbb') {
          const arg = readLatexArg(tex, next);
          out += `<span class="omni-math-bb">${arg.content.split('').map(c => OMNI_BB_BOLD[c] || escapeHtml(c)).join('')}</span>`;
          i = arg.nextPos;
          continue;
        }
        if (cmd === 'hat' || cmd === 'bar' || cmd === 'vec' || cmd === 'tilde' || cmd === 'dot') {
          const arg = readLatexArg(tex, next);
          const cMap = { hat: '\u0302', bar: '\u0304', vec: '\u20D7', tilde: '\u0303', dot: '\u0307' };
          out += `<span class="omni-math-accent">${renderLatexTokens(arg.content)}${cMap[cmd] || ''}</span>`;
          i = arg.nextPos;
          continue;
        }
        if (OMNI_LATEX_SYMBOLS[cmd]) {
          const isBig = ['sum', 'prod', 'int', 'iint', 'oint'].includes(cmd);
          out += isBig ? `<span class="omni-math-op">${OMNI_LATEX_SYMBOLS[cmd]}</span>` : OMNI_LATEX_SYMBOLS[cmd];
          i = next;
          continue;
        }
        out += `<span class="omni-math-fn">${escapeHtml(cmd)}</span>`;
        i = next;
        continue;
      }
      const esc = tex[i + 1] || '';
      out += (esc === ',' || esc === ';' || esc === ':') ? '&thinsp;' : (esc === '\\' ? '<br>' : escapeHtml(esc));
      i += 2;
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) out += `<var class="omni-math-var">${ch}</var>`;
    else if (/[+\-=<>*/]/.test(ch)) out += `<span class="omni-math-bin">${escapeHtml(ch === '-' ? '−' : ch)}</span>`;
    else out += escapeHtml(ch);
    i++;
  }
  return out;
}

function renderVoicePlayerHtml(voice, voiceEnabled = true) {
  if (voiceEnabled === false) return '';
  if (!voice || typeof voice !== 'object' || typeof voice.audioUrl !== 'string') return '';
  const url = voice.audioUrl.trim();
  const safe =
    /^data:audio\/[a-zA-Z0-9.+-]+(?:;[a-zA-Z0-9=._+-]+)*;base64,/i.test(url) ||
    /^https:\/\//i.test(url) ||
    /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\//i.test(url) ||
    /^(?:\.?\/|assets\/)/.test(url);
  if (!safe) return '';
  const sec = Math.max(0, Math.round(Number(voice.durationSec) || 0));
  const dur = `${Math.floor(sec / 60)}:${sec % 60 < 10 ? '0' : ''}${sec % 60}`;
  const tr = voice.transcript ? `<div class="omni-voice-transcript">${escapeHtml(voice.transcript)}</div>` : '';
  return `<div class="omni-voice-card"><span class="omni-voice-dur">🎙 ${dur}</span><audio controls preload="metadata" class="omni-voice-player" src="${escapeHtml(url)}"></audio>${tr}</div>`;
}

function renderLatexMath(tex, displayMode) {
  const clean = String(tex || '').trim();
  if (!clean) return '';
  const body = renderLatexTokens(clean);
  return displayMode
    ? `<div class="omni-math-block" data-latex="${escapeHtml(clean)}">${body}</div>`
    : `<span class="omni-math-inline" data-latex="${escapeHtml(clean)}">${body}</span>`;
}

// Invariant: Converts comment raw text containing Markdown and LaTeX math syntax into sanitized, structured HTML elements.
// Why: Enables rich technical formatting and equations ($...$, $$...$$) in inline comments without XSS vulnerability.
// Example: "**bold** $x^2$" -> "<strong>bold</strong> <span class='omni-math-inline'>...</span>"
function renderCommentMarkdown(text) {
  if (!text || typeof text !== 'string') return '';
  const codeBlocks = [];
  const inlineCodes = [];
  const mathBlocks = [];
  let raw = text;
  raw = raw.replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (match, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre class="omni-comment-code-block"><code>${escapeHtml(code.trim())}</code></pre>`);
    return `@@CODEBLOCK${idx}@@`;
  });
  raw = raw.replace(/`([^`\n]+)`/g, (match, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code class="omni-comment-inline-code">${escapeHtml(code)}</code>`);
    return `@@INLINECODE${idx}@@`;
  });
  raw = raw.replace(/\$\$([\s\S]+?)\$\$/g, (m, tex) => {
    const idx = mathBlocks.length;
    mathBlocks.push(renderLatexMath(tex, true));
    return `@@MATHBLOCK${idx}@@`;
  });
  raw = raw.replace(/\\\[([\s\S]+?)\\\]/g, (m, tex) => {
    const idx = mathBlocks.length;
    mathBlocks.push(renderLatexMath(tex, true));
    return `@@MATHBLOCK${idx}@@`;
  });
  raw = raw.replace(/\\\((.+?)\\\)/g, (m, tex) => {
    const idx = mathBlocks.length;
    mathBlocks.push(renderLatexMath(tex, false));
    return `@@MATHBLOCK${idx}@@`;
  });
  raw = raw.replace(/(^|[^\\$])\$(?!\s)([^\n$]*?\S)\$(?!\d)/g, (m, prefix, tex) => {
    if (/^\d+(?:[.,]\d+)?$/.test(tex.trim())) return m;
    const idx = mathBlocks.length;
    mathBlocks.push(renderLatexMath(tex, false));
    return `${prefix}@@MATHBLOCK${idx}@@`;
  });

  let escaped = escapeHtml(raw);
  escaped = escaped.replace(/^(?:&gt;|>)[ \t]?(.*)$/gm, '<blockquote class="omni-comment-quote">$1</blockquote>');
  escaped = escaped.replace(/(\*{3}|_{3})(?=\S)([\s\S]*?\S)\1/g, '<strong><em>$2</em></strong>');
  escaped = escaped.replace(/(\*{2}|_{2})(?=\S)([\s\S]*?\S)\1/g, '<strong>$2</strong>');
  escaped = escaped.replace(/(^|[^\*])\*([^\*\s][^\*]*?[^\*\s]|\S)\*([^\*]|$)/g, '$1<em>$2</em>$3');
  escaped = escaped.replace(/(^|[^_])_([^_ \t\n][^_]*?[^_ \t\n]|\S)_([^_]|$)/g, '$1<em>$2</em>$3');
  escaped = escaped.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
  escaped = escaped.replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/|mailto:)[^\s\)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer" class="omni-comment-link">$1</a>');
  escaped = escaped.replace(/^[ \t]*[\-\*][ \t]+(.+)$/gm, '<li class="omni-comment-list-item">$1</li>');
  escaped = escaped.replace(/((?:<li class="omni-comment-list-item">.*<\/li>\s*)+)/g, '<ul class="omni-comment-list">$1</ul>');
  escaped = escaped.replace(/^[ \t]*\d+\.[ \t]+(.+)$/gm, '<li class="omni-comment-num-item">$1</li>');
  escaped = escaped.replace(/((?:<li class="omni-comment-num-item">.*<\/li>\s*)+)/g, '<ol class="omni-comment-list">$1</ol>');
  escaped = escaped.replace(/\n/g, '<br>');
  escaped = escaped.replace(/(?:<br>\s*)+<(ul|ol|blockquote)/g, '<$1');
  escaped = escaped.replace(/<\/(ul|ol|blockquote)>(?:\s*<br>)+/g, '</$1>');
  escaped = escaped.replace(/<\/li>(?:\s*<br>\s*)+<li/g, '</li><li');
  escaped = escaped.replace(/@@INLINECODE(\d+)@@/g, (match, idx) => inlineCodes[Number(idx)] || '');
  escaped = escaped.replace(/@@MATHBLOCK(\d+)@@/g, (match, idx) => mathBlocks[Number(idx)] || '');
  escaped = escaped.replace(/@@CODEBLOCK(\d+)@@/g, (match, idx) => codeBlocks[Number(idx)] || '');
  return escaped;
}

function formatLineLabel(anchor) {
  if (!anchor || typeof anchor.startLine !== 'number') return 'Comment';
  const start = anchor.startLine + 1;
  const end = typeof anchor.endLine === 'number' ? anchor.endLine + 1 : start;
  return start === end ? `Line ${start}` : `Lines ${start}–${end}`;
}

// Invariant: Outputs minimal-width human-readable relative time strings (e.g. "2m", "1h", "yesterday").
// Why: Prevents comment card header width bloat on short single-word comments.
// Example: formatCompactTime("2026-10-29T12:50:00Z") => "2m"
function formatCompactTime(iso) {
  if (!iso) return '';
  try {
    const date = new Date(iso);
    const diffMs = Date.now() - date.getTime();
    if (isNaN(diffMs)) return '';
    const diffSec = Math.floor(diffMs / 1000);
    if (diffSec < 60) return 'just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h`;
    const diffDays = Math.floor(diffHr / 24);
    if (diffDays < 7) return `${diffDays}d`;
    return date.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric'
    });
  } catch {
    return '';
  }
}

function formatRelativeTime(iso) {
  if (!iso) return '';
  try {
    const date = new Date(iso);
    const diffMs = Date.now() - date.getTime();
    if (isNaN(diffMs)) return '';
    const diffSec = Math.floor(diffMs / 1000);
    if (diffSec < 60) return 'just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} ${diffMin === 1 ? 'minute' : 'minutes'} ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} ${diffHr === 1 ? 'hour' : 'hours'} ago`;
    const diffDays = Math.floor(diffHr / 24);
    if (diffDays < 30) return `${diffDays} ${diffDays === 1 ? 'day' : 'days'} ago`;
    return date.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
  } catch {
    return '';
  }
}

export function initOmniAnnotations(getMarkdownValue, options = {}) {
  let activeComments = [];
  let commentRanges = []; // Array of { comment, range, blockEl }
  let focusedCommentId = null;
  let latestSerializedBlock = '';
  let cachedAuthor = 'Developer';
  // Database storage mode: comments come from / go to the extension, never the markdown text.
  // null = legacy in-file mode (comments parsed from the <!-- omnicomment --> block).
  let externalStore = null; // { uri: string, comments: Comment[] }
  let hostConnected = false;
  let helloTimer = null;
  const webviewId = generateId();
  // URI of the document shown in this webview (from vscode-office's documentCacheId); '' if unknown.
  const documentUri = typeof options.documentUri === 'string' ? options.documentUri : '';

  // Invariant: Ensures Vditor's active mode range is always initialized before focusing comment inputs.
  // Why: Vditor's internal X(e) calls element.focus() if range is undefined when selection leaves Vditor.
  // Example: Opening a draft before clicking the document initializes vditor.wysiwyg.range to offset 0.
  function ensureVditorRange() {
    const vditor = typeof options.getVditor === 'function' ? options.getVditor() : null;
    const modeObj = vditor && vditor[vditor.currentMode];
    const el = modeObj && modeObj.element;
    if (!modeObj || !el || modeObj.range) return;
    try {
      const r = document.createRange();
      r.setStart(el, 0);
      r.collapse(true);
      modeObj.range = r;
    } catch {
      // Ignore if Vditor element is not yet attached
    }
  }

  // Invariant: Comments for the current view come from the extension store when present.
  // Why: In database mode the markdown has no (authoritative) comment block.
  // Example: externalStore set -> deep copy of its comments; otherwise parse the markdown.
  function loadCommentsFor(markdown) {
    if (externalStore) {
      return JSON.parse(JSON.stringify(externalStore.comments || []));
    }
    return parseOmniComments(markdown);
  }

  // Invariant: Applies a storage payload from the extension addressed to this webview.
  // Why: vscode-office broadcasts to every Markdown webview; each keeps only its own document.
  // Example: { webviewId: <mine>, uri: 'file:///a.md', storageMode: 'database', comments: [...] }.
  function setExternalComments(payload) {
    if (!payload || typeof payload !== 'object') return;
    const myUri = externalStore?.uri || documentUri;
    const isDirectMatch = Boolean(payload.webviewId && payload.webviewId === webviewId);
    const isUriMatch = Boolean(!payload.webviewId && myUri && payload.uri === myUri);
    if (!isDirectMatch && !isUriMatch) return;
    if (payload.hostVoiceEvent) {
      handleHostVoiceEvent(payload.hostVoiceEvent);
      return;
    }
    hostConnected = true;
    if (helloTimer) {
      clearInterval(helloTimer);
      helloTimer = null;
    }
    if (payload.storageMode !== 'database') {
      externalStore = null;
    } else {
      externalStore = { uri: payload.uri, comments: Array.isArray(payload.comments) ? payload.comments : [] };
      latestSerializedBlock = '';
    }
    if (payload.author) {
      cachedAuthor = payload.author;
    }
    if (payload.commentBoxConfig && typeof payload.commentBoxConfig === 'object') {
      commentBoxConfig = { ...commentBoxConfig, ...payload.commentBoxConfig };
      try {
        localStorage.setItem('omnicomment.commentBoxConfig', JSON.stringify(commentBoxConfig));
      } catch {}
    }
    refreshHighlights();
  }

  let hostVoiceRecording = false;
  let hostVoiceTimer = null;
  let hostVoiceStart = 0;

  function handleHostVoiceEvent(ev) {
    const voiceRecBtn = zonesLayer.querySelector('[data-action="voice-toggle-rec"]');
    const voicePreviewBox = zonesLayer.querySelector('#omni-new-voice-preview');
    const voiceAudioEl = zonesLayer.querySelector('#omni-voice-preview-audio');
    const voiceTimerEl = zonesLayer.querySelector('#omni-voice-timer');
    const formatDur = s => `${Math.floor(s / 60)}:${s % 60 < 10 ? '0' : ''}${s % 60}`;
    if (ev.status === 'recording') {
      hostVoiceRecording = true;
      hostVoiceStart = Date.now();
      if (voiceRecBtn) voiceRecBtn.textContent = '⏹';
      if (voicePreviewBox) voicePreviewBox.hidden = false;
      if (voiceTimerEl) voiceTimerEl.textContent = ev.via === 'browser' ? 'Browser Mic...' : '0:00';
      clearInterval(hostVoiceTimer);
      if (ev.via !== 'browser') {
        hostVoiceTimer = setInterval(() => {
          if (voiceTimerEl) voiceTimerEl.textContent = formatDur(Math.floor((Date.now() - hostVoiceStart) / 1000));
        }, 250);
      }
      syncZonePositions();
      return;
    }
    hostVoiceRecording = false;
    clearInterval(hostVoiceTimer);
    if (voiceRecBtn) voiceRecBtn.textContent = '🎙';
    if (ev.status === 'stopped' && ev.clip) {
      if (newCommentDraft) {
        newCommentDraft.voice = ev.clip;
      }
      if (voicePreviewBox) voicePreviewBox.hidden = false;
      if (voiceAudioEl) voiceAudioEl.src = ev.clip.audioUrl;
      if (voiceTimerEl) voiceTimerEl.textContent = formatDur(Math.round(ev.clip.durationSec || 0));
      syncZonePositions();
      return;
    }
    if (ev.status === 'error') {
      if (voicePreviewBox) voicePreviewBox.hidden = false;
      if (voiceTimerEl) voiceTimerEl.textContent = 'Mic unavailable';
    }
  }

  // Invariant: Retries webviewHello until OmniComment responds with setExternalComments.
  // Why: Opening a Markdown tab can race OmniComment's activation on startup.
  // Example: webviewHello sent at 0ms, 400ms, 800ms until setExternalComments sets hostConnected = true.
  function sendWebviewHello() {
    if (hostConnected || !window.vscodeEvent) return;
    window.vscodeEvent.emit('command', ['omnicomment.webviewHello', { webviewId, uri: documentUri }]);
  }
  sendWebviewHello();
  let helloAttempts = 0;
  helloTimer = setInterval(() => {
    if (hostConnected || ++helloAttempts > 8) {
      clearInterval(helloTimer);
      helloTimer = null;
      return;
    }
    sendWebviewHello();
  }, 400);

  // Collapse state inside the Markdown view
  const collapsedComments = new Set(); // commentIds whose inline box is collapsed to a 1-line header bar
  const collapsedReplies = new Set(); // commentIds whose responses list is collapsed
  const draftReplyTexts = new Map(); // commentId -> unposted reply text preserved when hidden via Esc
  const draftReplyVoices = new Map(); // commentId -> unposted reply VoiceClip
  const draftEditTexts = new Map(); // commentId -> unposted edit text preserved across re-renders
  let activeEditCommentId = null;
  let activeReplyCommentId = null;
  // Id of the specific item (root comment or reply) the open composer answers; null = whole thread.
  let activeReplyTargetId = null;
  let activeBlockCounts = new Map(); // blockEl -> number of active comments on this block
  let activeGutterTargets = new Map(); // gutterTargetEl (e.g. TR or blockEl) -> number of active comments

  // Configurable comment box state
  let commentBoxConfig = {
    widthMode: 'standard',
    placement: 'inline',
    uiStyle: 'default',
    minWidth: 320,
    maxWidth: 460,
    fontSize: 12,
    enableMarkdown: true,
    showAvatars: true,
    showThreadGuide: true,
    showResolved: true,
    defaultAuthor: ''
  };

  try {
    const storedConfig = localStorage.getItem('omnicomment.commentBoxConfig');
    if (storedConfig) {
      commentBoxConfig = { ...commentBoxConfig, ...JSON.parse(storedConfig) };
    }
  } catch {}

  let activeConfigPopoverZoneId = null;

  // Invariant: Resolves pixel boundaries and font size from current commentBoxConfig.
  // Why: Provides dynamic layout calculation for compact, standard, wide, and custom densities.
  // Example: resolveEffectiveDimensions() returns { minWidth: 280, maxWidth: 360, fontSize: 11 } for compact.
  function resolveEffectiveDimensions() {
    const mode = commentBoxConfig.widthMode || 'standard';
    if (mode === 'compact') {
      return {
        minWidth: 280,
        maxWidth: 360,
        fontSize: commentBoxConfig.fontSize || 11
      };
    }
    if (mode === 'wide') {
      return {
        minWidth: 420,
        maxWidth: 640,
        fontSize: commentBoxConfig.fontSize || 13
      };
    }
    if (mode === 'custom') {
      const minW = Math.max(160, commentBoxConfig.minWidth || 320);
      const maxW = Math.max(minW, commentBoxConfig.maxWidth || 460);
      return {
        minWidth: minW,
        maxWidth: maxW,
        fontSize: commentBoxConfig.fontSize || 12
      };
    }
    return {
      minWidth: 320,
      maxWidth: 460,
      fontSize: commentBoxConfig.fontSize || 12
    };
  }

  // Invariant: Merges new configuration updates, persists to localStorage, and updates UI.
  // Why: Guarantees instantaneous visual responsiveness when users adjust comment box settings.
  // Example: applyConfig({ widthMode: 'wide' }) immediately broadens cards and saves to localStorage.
  function applyCustomStyleOverrides(el, cs) {
    if (!el) return;
    const style = cs && typeof cs === 'object' ? cs : {};
    const shadowMap = {
      none: 'none',
      subtle: '0 1px 4px rgba(0, 0, 0, 0.10)',
      medium: '0 3px 12px rgba(0, 0, 0, 0.18)',
      elevated: '0 6px 22px rgba(0, 0, 0, 0.28), 0 2px 6px rgba(0, 0, 0, 0.14)'
    };
    const padMap = { compact: '4px 8px', normal: '8px 12px', spacious: '12px 16px' };
    const entries = [
      ['custom-bg', '--omni-custom-bg', style.backgroundColor],
      ['custom-border', '--omni-custom-border', style.borderColor],
      ['custom-accent', '--omni-custom-accent', style.accentColor],
      ['custom-text', '--omni-custom-text', style.textColor],
      ['custom-radius', '--omni-custom-radius', typeof style.borderRadius === 'number' ? style.borderRadius + 'px' : ''],
      ['custom-bw', '--omni-custom-border-width', typeof style.borderWidth === 'number' ? style.borderWidth + 'px' : ''],
      ['custom-shadow', '--omni-custom-shadow', style.shadow && shadowMap[style.shadow] ? shadowMap[style.shadow] : ''],
      ['custom-padding', '--omni-custom-padding', style.padding && padMap[style.padding] ? padMap[style.padding] : '']
    ];
    for (const [attr, cssVar, val] of entries) {
      if (val) {
        el.setAttribute('data-' + attr, '1');
        el.style.setProperty(cssVar, String(val));
      } else {
        el.removeAttribute('data-' + attr);
        el.style.removeProperty(cssVar);
      }
    }
  }

  function applyConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    const prevShowResolved = commentBoxConfig.showResolved !== false;
    commentBoxConfig = { ...commentBoxConfig, ...cfg };
    try {
      localStorage.setItem('omnicomment.commentBoxConfig', JSON.stringify(commentBoxConfig));
    } catch {}
    if ((commentBoxConfig.showResolved !== false) !== prevShowResolved) {
      refreshHighlights();
      return;
    }
    syncZonePositions();
    renderInlineZones();
  }

  // Inline new-comment draft state
  let newCommentDraft = null; // { anchorText: string, blockEl: Element | null, occurrenceIndex: number }
  let lastKnownSelection = { text: '', blockEl: null, occurrenceIndex: 0 };

  // Hook into imagePath.js restoreWorkspaceBaseUrls so Vditor's getValue() and input() always preserve the latest comments block
  window.__omniSyncMarkdownBlock = function (md) {
        if (typeof md !== 'string') return md;
    if (externalStore || !latestSerializedBlock) return md;
    return replaceOrAppendCommentsBlock(md, latestSerializedBlock);
  };

  function syncFromExternalUpdate(markdownContent) {
    if (typeof markdownContent !== 'string' || externalStore) return;
    const span = findCommentBlockSpan(markdownContent);
    latestSerializedBlock = span ? span.blockText : '';
    const parsed = parseOmniComments(markdownContent);
    if (parsed.length > 0 && parsed[0].author) {
      cachedAuthor = parsed[0].author;
    }
  }

  function applyLocalCommentAction(actionPayload) {
    if (!actionPayload || !actionPayload.type) return;

    const currentMd = getMarkdownValue?.() || '';
    const comments = loadCommentsFor(currentMd);
    if (comments.length > 0 && comments[0].author) {
      cachedAuthor = comments[0].author;
    }
    const nowIso = new Date().toISOString();

    switch (actionPayload.type) {
      case 'addComment': {
        const kind = actionPayload.kind || 'comment';
        const content = (actionPayload.content || '').trim();
        const hasVoice = Boolean(actionPayload.voice && actionPayload.voice.audioUrl);
        if (!content && kind !== 'highlight' && kind !== 'bookmark' && !hasVoice) return;
        const anchor = findAnchorInMarkdown(
          currentMd,
          actionPayload.anchorText || '',
          actionPayload.occurrenceIndex || 0
        );
        const newComment = {
          id: generateId(),
          anchor,
          content,
          author: cachedAuthor,
          createdAt: nowIso
        };
        if (kind !== 'comment') {
          newComment.kind = kind;
        }
        if (actionPayload.highlightColor) {
          newComment.highlightColor = actionPayload.highlightColor;
        }
        if (hasVoice) {
          newComment.voice = actionPayload.voice;
        }
        comments.push(newComment);
        focusedCommentId = newComment.id;
        collapsedComments.delete(newComment.id);
        break;
      }
      case 'addReply': {
        const target = comments.find(c => c.id === actionPayload.commentId);
        const content = (actionPayload.content || '').trim();
        const voice = actionPayload.voice;
        if (!target || (!content && !voice)) return;
        if (!Array.isArray(target.replies)) {
          target.replies = [];
        }
        const newReply = {
          id: generateId(),
          content: content || '(voice reply)',
          ...(voice ? { voice } : {}),
          author: cachedAuthor,
          createdAt: nowIso
        };
        // Invariant: inReplyTo is kept only when it names an item of this same thread.
        // Why: A dangling target would render a broken "replying to" quote.
        // Example: answering bob's reply r2 -> { ..., inReplyTo: 'r2' }.
        if (findThreadItem(target, actionPayload.inReplyTo)) {
          newReply.inReplyTo = actionPayload.inReplyTo;
        }
        target.replies.push(newReply);
        collapsedReplies.delete(target.id);
        break;
      }
      case 'editComment': {
        const target = comments.find(c => c.id === actionPayload.commentId);
        const content = (actionPayload.content || '').trim();
        if (!target || !content) return;
        target.content = content;
        target.updatedAt = nowIso;
        break;
      }
      case 'resolveComment': {
        const target = comments.find(c => c.id === actionPayload.commentId);
        if (!target) return;
        target.resolved = !target.resolved;
        target.updatedAt = nowIso;
        if (target.resolved && focusedCommentId === target.id) {
          focusedCommentId = null;
        }
        break;
      }
      case 'thumbsUpComment': {
        const target = comments.find(c => c.id === actionPayload.commentId);
        if (!target) return;
        if (!Array.isArray(target.thumbsUp)) {
          target.thumbsUp = [];
        }
        const idx = target.thumbsUp.indexOf(cachedAuthor);
        if (idx === -1) {
          target.thumbsUp.push(cachedAuthor);
        } else {
          target.thumbsUp.splice(idx, 1);
        }
        if (target.thumbsUp.length === 0) {
          delete target.thumbsUp;
        }
        break;
      }
      case 'deleteComment': {
        const idx = comments.findIndex(c => c.id === actionPayload.commentId);
        if (idx === -1) return;
        comments.splice(idx, 1);
        break;
      }
      case 'deleteReply': {
        const target = comments.find(c => c.id === actionPayload.commentId);
        if (!target || !Array.isArray(target.replies)) return;
        const rIdx = target.replies.findIndex(r => r.id === actionPayload.replyId);
        if (rIdx === -1) return;
        target.replies.splice(rIdx, 1);
        if (target.replies.length === 0) {
          delete target.replies;
        }
        break;
      }
      default:
        return;
    }

    // Invariant: Database mode saves through the extension and leaves the markdown untouched.
    // Why: Writing the block (and doSave) is exactly what made files dirty.
    // Example: add reply -> omnicomment.webviewSaveComments({ uri, comments }); no doSave.
    if (externalStore) {
      externalStore.comments = comments;
      refreshHighlights(currentMd);
      if (window.vscodeEvent) {
        window.vscodeEvent.emit('command', [
          'omnicomment.webviewSaveComments',
          { uri: externalStore.uri, comments }
        ]);
      }
      return;
    }

    latestSerializedBlock = serializeCommentsBlock(comments);
    const updatedMarkdown = replaceOrAppendCommentsBlock(
      currentMd,
      latestSerializedBlock
    );

    // Immediately re-render the inline comment boxes in the Markdown view
    refreshHighlights(updatedMarkdown);

    // Persist directly to the TextDocument and save to disk via vscode-office's built-in doSave handler
    if (window.vscodeEvent) {
      window.vscodeEvent.emit('doSave', updatedMarkdown);
    }
  }

  // 1. Dynamic stylesheet in <head> that reserves exact vertical space (margin-bottom) beneath commented blocks
  let zoneStyleEl = document.getElementById('omni-zone-styles');
  if (!zoneStyleEl) {
    zoneStyleEl = document.createElement('style');
    zoneStyleEl.id = 'omni-zone-styles';
    document.head.appendChild(zoneStyleEl);
  }

  // 2. Inline Zones Overlay Layer (scroll-locked & clipped to the Markdown viewport, outside contenteditable)
  // Invariant: Tag zonesLayer with vditor-cm-chrome so Vditor's P7() focus guard treats comment inputs as embedded editors.
  // Why: Without vditor-cm-chrome, Vditor's focusHost/blur handlers call e[currentMode].element.focus() and steal focus from textareas.
  // Example: Clicking #omni-inline-new-comment-input keeps focus inside the textarea instead of jumping back to Vditor.
  let zonesLayer = document.getElementById('omni-inline-zones-layer');
  if (!zonesLayer) {
    zonesLayer = document.createElement('div');
    zonesLayer.id = 'omni-inline-zones-layer';
    zonesLayer.className = 'omni-inline-zones-layer vditor-cm-chrome';
    document.body.appendChild(zonesLayer);
  } else {
    zonesLayer.classList.add('vditor-cm-chrome');
  }

  // Invariant: Returns true when a pointer event target is a non-text-input interactive control inside zonesLayer.
  // Why: Preventing default mousedown on buttons stops the browser from blurring Vditor or open textareas mid-click.
  // Example: isNonInputActionTarget(<button data-action="start-edit">) => true; <textarea> => false.
  function isNonInputActionTarget(target) {
    if (!(target instanceof Element)) return false;
    if (target.closest('textarea, input')) return false;
    return Boolean(target.closest('button, [data-action], [data-config-set]'));
  }

  if (!zonesLayer.dataset.omniPointerBound) {
    zonesLayer.dataset.omniPointerBound = '1';
    zonesLayer.addEventListener('pointerdown', e => {
      e.stopPropagation();
    });
    zonesLayer.addEventListener('mousedown', e => {
      e.stopPropagation();
      if (isNonInputActionTarget(e.target)) {
        e.preventDefault();
      }
    });
  }

  // 2b. Dedicated Gutter Chip Layer (DOM-level bulletproof reliability across all block types & headings)
  let gutterLayer = document.getElementById('omni-gutter-layer');
  if (!gutterLayer) {
    gutterLayer = document.createElement('div');
    gutterLayer.id = 'omni-gutter-layer';
    gutterLayer.className = 'omni-gutter-layer';
    document.body.appendChild(gutterLayer);
  }

  // 3. Floating Selection Bar (💬 Comment, 1-click Highlight swatches, 📝 Note, 🔖 Mark)
  const selectionChipBar = document.createElement('div');
  selectionChipBar.className = 'omni-selection-chip-bar';
  selectionChipBar.hidden = true;

  const selectionChip = document.createElement('button');
  selectionChip.type = 'button';
  selectionChip.className = 'omni-selection-chip';
  selectionChip.innerHTML = '💬 Comment';
  const onChipTrigger = e => {
    e.preventDefault();
    e.stopPropagation();
    const info = getEditorSelectionInfo();
    openAddCommentComposer(info.text, info.blockEl);
    selectionChipBar.hidden = true;
  };
  selectionChip.addEventListener('mousedown', e => {
    e.preventDefault();
    e.stopPropagation();
  });
  selectionChip.addEventListener('click', onChipTrigger);
  selectionChipBar.appendChild(selectionChip);

  for (const col of ['yellow', 'green', 'blue', 'pink']) {
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'omni-selection-swatch is-' + col;
    sw.title = '1-click ' + col + ' highlight';
    sw.setAttribute('data-omni-quick-hl', col);
    sw.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
    });
    sw.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      const info = getEditorSelectionInfo();
      selectionChipBar.hidden = true;
      if (info.text) {
        applyLocalCommentAction({
          type: 'addComment',
          kind: 'highlight',
          highlightColor: col,
          anchorText: info.text,
          occurrenceIndex: info.occurrenceIndex || 0,
          content: ''
        });
      }
    });
    selectionChipBar.appendChild(sw);
  }

  const quickNoteBtn = document.createElement('button');
  quickNoteBtn.type = 'button';
  quickNoteBtn.className = 'omni-selection-action';
  quickNoteBtn.textContent = '📝 Note';
  quickNoteBtn.setAttribute('data-omni-quick-note', '1');
  quickNoteBtn.addEventListener('mousedown', e => {
    e.preventDefault();
    e.stopPropagation();
  });
  quickNoteBtn.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    const info = getEditorSelectionInfo();
    selectionChipBar.hidden = true;
    openAddCommentComposer(info.text, info.blockEl, 'note');
  });
  selectionChipBar.appendChild(quickNoteBtn);

  const quickMarkBtn = document.createElement('button');
  quickMarkBtn.type = 'button';
  quickMarkBtn.className = 'omni-selection-action';
  quickMarkBtn.textContent = '🔖 Mark';
  quickMarkBtn.setAttribute('data-omni-quick-mark', '1');
  quickMarkBtn.addEventListener('mousedown', e => {
    e.preventDefault();
    e.stopPropagation();
  });
  quickMarkBtn.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    const info = getEditorSelectionInfo();
    selectionChipBar.hidden = true;
    if (info.text) {
      applyLocalCommentAction({
        type: 'addComment',
        kind: 'bookmark',
        highlightColor: 'purple',
        anchorText: info.text,
        occurrenceIndex: info.occurrenceIndex || 0,
        content: ''
      });
    }
  });
  selectionChipBar.appendChild(quickMarkBtn);

  document.body.appendChild(selectionChipBar);

  function ensureToolbarCommentButton() {
    const toolbar = document.querySelector('.vditor-toolbar');
    if (!toolbar) return;
    if (toolbar.querySelector('[data-type="add-comment"]')) return;
    const saveBtn = toolbar.querySelector('[data-type="save"]')?.closest('.vditor-toolbar__item');
    const item = document.createElement('div');
    item.className = 'vditor-toolbar__item right';
    const btn = document.createElement('button');
    btn.setAttribute('data-type', 'add-comment');
    btn.className = 'vditor-tooltipped vditor-tooltipped__s';
    btn.setAttribute('aria-label', 'Add Comment');
    btn.innerHTML = '<span class="codicon codicon-comment" aria-hidden="true"></span>';
    btn.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      openAddCommentComposer();
    });
    item.appendChild(btn);
    if (saveBtn && saveBtn.nextSibling) {
      saveBtn.parentNode.insertBefore(item, saveBtn.nextSibling);
    } else {
      toolbar.appendChild(item);
    }
  }

  function ensureContextMenuCommentItem() {
    const menu = document.getElementById('context-menu');
    if (!menu) return;
    if (menu.querySelector('[data-action="addComment"]')) return;
    const group = document.createElement('div');
    group.className = 'vditor-context-menu__group';
    group.setAttribute('role', 'group');
    group.innerHTML = `
      <button class="vditor-context-menu__item" type="button" data-action="addComment" role="menuitem">
        <span class="vditor-context-menu__icon" aria-hidden="true">
          <span class="codicon codicon-comment"></span>
        </span>
        <span class="vditor-context-menu__label">Add Comment</span>
        <span class="vditor-context-menu__shortcut" aria-hidden="true"></span>
      </button>
    `;
    const sep = document.createElement('div');
    sep.className = 'vditor-context-menu__separator';
    sep.setAttribute('role', 'separator');

    const copyBtn = menu.querySelector('[data-action="copy"]')?.closest('.vditor-context-menu__group');
    if (copyBtn) {
      menu.insertBefore(sep, copyBtn);
      menu.insertBefore(group, copyBtn);
    } else {
      menu.appendChild(sep);
      menu.appendChild(group);
    }
  }

  ensureToolbarCommentButton();
  ensureContextMenuCommentItem();
  setTimeout(() => {
    ensureToolbarCommentButton();
    ensureContextMenuCommentItem();
  }, 100);

  // Active zone descriptors: Array of { zoneId, blockEl, zoneEl, anchorRange }
  let activeZones = [];

  function getContentRoot() {
    const root = document.getElementById('vditor');
    if (!root) return null;

    // Check visible panels according to active mode (wysiwyg, ir, sv)
    const panels = [
      root.querySelector('.vditor-wysiwyg'),
      root.querySelector('.vditor-ir'),
      root.querySelector('.vditor-sv')
    ].filter(Boolean);

    for (const panel of panels) {
      const isHidden =
        panel.classList.contains('vditor-panel--none') ||
        panel.style.display === 'none' ||
        (panel.offsetWidth === 0 && panel.offsetHeight === 0 && panel.getClientRects().length === 0);
      if (!isHidden) {
        const resetEl = panel.querySelector('.vditor-reset');
        if (resetEl) return resetEl;
        return panel;
      }
    }

    return (
      root.querySelector('.vditor-wysiwyg:not(.vditor-panel--none) .vditor-reset') ||
      root.querySelector('.vditor-ir:not(.vditor-panel--none) .vditor-reset') ||
      root.querySelector('.vditor-sv:not(.vditor-panel--none) .vditor-reset') ||
      root.querySelector('.vditor-wysiwyg .vditor-reset') ||
      root.querySelector('.vditor-ir .vditor-reset') ||
      root.querySelector('.vditor-sv .vditor-reset') ||
      root.querySelector('.vditor-reset') ||
      root
    );
  }

  // Invariant: Checks whether the current DOM selection is a non-empty range inside contentRoot.
  // Why: Distinguishes active user text selections in Markdown content from selections inside comment inputs.
  // Example: hasNonEmptyContentSelection(sel, contentRoot) => true when "heading" is selected.
  function hasNonEmptyContentSelection(selection, contentRoot) {
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
    if (!contentRoot || zonesLayer.contains(selection.anchorNode)) return false;
    return contentRoot.contains(selection.anchorNode) && contentRoot.contains(selection.focusNode);
  }

  // Invariant: Extracts visible plain text from a DOM element while stripping Vditor IR/WYSIWYG syntax markers.
  // Why: Prevents expanded .vditor-ir__marker tokens (**, `, link URLs) in table cells from polluting comment anchors.
  // Example: extractCleanElementText(irStrongNode) => "only tie-breakers" without "**" markers.
  function extractCleanElementText(el) {
    if (!el) return '';
    const clone = el.cloneNode(true);
    if (clone && typeof clone.querySelectorAll === 'function') {
      clone
        .querySelectorAll(
          '.vditor-ir__marker, .vditor-wysiwyg__marker, .omni-storage-block, .markco-storage-block'
        )
        .forEach(node => node.remove());
    }
    return (clone.textContent || '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\u00A0/g, ' ')
      .trim();
  }

  // Invariant: Extracts visible plain text from a DOM Selection while excluding Vditor IR/WYSIWYG syntax markers.
  // Why: Selecting text inside an expanded IR node in a table cell includes hidden/expanded markdown syntax in selection.toString().
  // Example: extractCleanSelectionText(selection) => "HloBuffer" when "`HloBuffer`" is expanded in IR mode.
  function extractCleanSelectionText(selection) {
    if (!selection || selection.rangeCount === 0) return '';
    try {
      const container = document.createElement('div');
      for (let i = 0; i < selection.rangeCount; i++) {
        container.appendChild(selection.getRangeAt(i).cloneContents());
      }
      container
        .querySelectorAll(
          '.vditor-ir__marker, .vditor-wysiwyg__marker, .omni-storage-block, .markco-storage-block'
        )
        .forEach(node => node.remove());
      const cleaned = (container.textContent || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\u00A0/g, ' ')
        .trim();
      if (cleaned) return cleaned;
    } catch {
      // Fall back to selection.toString()
    }
    return selection
      .toString()
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\u00A0/g, ' ')
      .trim();
  }

  // Invariant: Resolves the finest-grained inline cell element or boundary element at a collapsed cursor position.
  // Why: Clicking inside <td><code>HloBuffer</code></td> and adding a comment should anchor to "HloBuffer" or the cell, not the whole table.
  // Example: resolveCursorTargetElement(codeTextNode, contentRoot) => <code>HloBuffer</code>.
  function resolveCursorTargetElement(anchorNode, contentRoot) {
    if (!anchorNode || !contentRoot) return null;
    const el = anchorNode.nodeType === 1 ? anchorNode : anchorNode.parentElement;
    if (!el) return null;
    const inlineEl = el.closest('code, strong, em, a');
    if (inlineEl && contentRoot.contains(inlineEl) && !inlineEl.closest('pre')) {
      return inlineEl;
    }
    return resolveTextBoundaryElement(anchorNode, contentRoot) || resolveBlockElement(anchorNode, contentRoot);
  }

  // Invariant: Collapses expanded Vditor IR syntax nodes inside tables and hides stale Vditor table handles.
  // Why: Leaving .vditor-ir__node--expand or .vditor-table-handle--visible active while commenting breaks table cell layout.
  // Example: cleanupTableEditorArtifacts(root) removes .vditor-ir__node--expand in table cells and hides .vditor-table-handle.
  function cleanupTableEditorArtifacts(root) {
    if (!root) return;
    root.querySelectorAll('table .vditor-ir__node--expand').forEach(el => {
      el.classList.remove('vditor-ir__node--expand');
    });
    root.querySelectorAll('.vditor-table-handle--visible').forEach(el => {
      el.classList.remove('vditor-table-handle--visible');
    });
  }

  // Invariant: Returns all start indices where needle appears in haystack.
  // Why: Allows selecting the occurrence inside the target numbered list item when needle repeats in the document.
  // Example: collectAllSubstringIndices("a VMEM b VMEM", "VMEM") => [2, 9].
  function collectAllSubstringIndices(haystack, needle) {
    if (!haystack || !needle) return [];
    const indices = [];
    let fromIdx = 0;
    while (fromIdx <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, fromIdx);
      if (idx === -1) break;
      indices.push(idx);
      fromIdx = idx + Math.max(1, needle.length);
    }
    return indices;
  }

  // Invariant: Resolves the 0-based occurrence index of searchText in domMap.text that corresponds to selectionRange or blockEl.
  // Why: Selecting a token (e.g. "sorCore kern" or "VMEM") in a numbered list must anchor to that list item, not an earlier line.
  // Example: resolveDomOccurrenceIndex("VMEM", thirdLiEl, range, contentRoot) => 2.
  function resolveDomOccurrenceIndex(searchText, blockEl, selectionRange, contentRoot) {
    if (!searchText || !contentRoot) return 0;
    const norm = stripMarkdownSyntax(searchText);
    if (!norm) return 0;
    const domMap = buildDomTextMap(contentRoot);
    let matches = collectAllSubstringIndices(domMap.text, norm);
    if (matches.length === 0) {
      matches = collectAllSubstringIndices(domMap.text.toLowerCase(), norm.toLowerCase());
    }
    if (matches.length <= 1) return 0;
    if (selectionRange && typeof selectionRange.intersectsNode === 'function') {
      for (let k = 0; k < matches.length; k++) {
        const pos = domMap.positions[matches[k]];
        try {
          if (pos?.node && selectionRange.intersectsNode(pos.node)) {
            return k;
          }
        } catch {}
      }
    }
    if (blockEl) {
      for (let k = 0; k < matches.length; k++) {
        const pos = domMap.positions[matches[k]];
        if (pos?.node && resolveBlockElement(pos.node, contentRoot) === blockEl) {
          return k;
        }
      }
    }
    return 0;
  }

  function getEditorSelectionInfo() {
    const selection = document.getSelection();
    const contentRoot = getContentRoot();
    if (!selection || !contentRoot) {
      return { text: '', blockEl: null, occurrenceIndex: 0 };
    }
    if (hasNonEmptyContentSelection(selection, contentRoot)) {
      const raw = extractCleanSelectionText(selection);
      const blockEl = resolveBlockElement(selection.anchorNode, contentRoot);
      const range = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
      if (raw) {
        const occurrenceIndex = resolveDomOccurrenceIndex(raw, blockEl, range, contentRoot);
        lastKnownSelection = { text: raw, blockEl, occurrenceIndex };
        return { text: raw, blockEl, occurrenceIndex };
      }
    }
    if (
      lastKnownSelection.text &&
      lastKnownSelection.blockEl &&
      contentRoot.contains(lastKnownSelection.blockEl)
    ) {
      return {
        text: lastKnownSelection.text,
        blockEl: lastKnownSelection.blockEl,
        occurrenceIndex: lastKnownSelection.occurrenceIndex || 0
      };
    }
    if (selection.anchorNode && contentRoot.contains(selection.anchorNode)) {
      const blockEl = resolveBlockElement(selection.anchorNode, contentRoot);
      const textEl = resolveCursorTargetElement(selection.anchorNode, contentRoot);
      if (blockEl && textEl && !blockEl.classList.contains('omni-storage-block')) {
        const text = extractCleanElementText(textEl);
        const occurrenceIndex = resolveDomOccurrenceIndex(text, blockEl, null, contentRoot);
        return { text, blockEl, occurrenceIndex };
      }
    }
    return { text: '', blockEl: null, occurrenceIndex: 0 };
  }

  // Invariant: Resolves enclosing block element for candidate anchor text across raw and stripped representations.
  // Why: Guarantees reliable block anchoring for both code blocks (raw exact) and formatted markdown prose.
  // Example: findBlockForAnchorText("return amount * 0.15;", root, 0) => <pre class="vditor-wysiwyg__pre...">
  function findBlockForAnchorText(anchorText, contentRoot, occurrenceIndex = 0) {
    if (!contentRoot) return null;
    const raw = (anchorText || '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\u00A0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const norm = stripMarkdownSyntax(anchorText);
    const domMap = buildDomTextMap(contentRoot);
    let idx = -1;
    if (raw) {
      idx = findNthIndexOf(domMap.text, raw, occurrenceIndex);
    }
    if (idx === -1 && norm) {
      idx = findNthIndexOf(domMap.text, norm, occurrenceIndex);
      if (idx === -1) {
        idx = findNthIndexOf(domMap.text.toLowerCase(), norm.toLowerCase(), occurrenceIndex);
      }
    }
    if (idx === -1 && raw) {
      idx = findNthIndexOf(domMap.text.toLowerCase(), raw.toLowerCase(), occurrenceIndex);
    }
    if (idx !== -1 && domMap.positions[idx]) {
      const block = resolveBlockElement(domMap.positions[idx].node, contentRoot);
      if (block) return block;
    }
    return getFallbackBlock(contentRoot);
  }

  // Invariant: Returns true when an existing new-comment draft matches the requested anchor (or no new anchor was supplied).
  // Why: Prevents duplicate command dispatches from wiping out an open or hidden draft and losing focus/typed text.
  // Example: shouldReuseNewCommentDraft(draft, '') => true when draft is already open at "bold text".
  function shouldReuseNewCommentDraft(draft, candidate) {
    if (!draft) return false;
    return !candidate || candidate === draft.anchorText;
  }

  // Invariant: Submits an active inline comment, reply, or edit input when Ctrl+Enter is routed via the host command.
  // Why: VS Code's workbench ctrl+enter keybinding dispatches openAddCommentInEditor('') before webview keydown fires.
  // Example: Pressing Ctrl+Enter while typing in #omni-inline-new-comment-input submits the draft immediately.
  function submitFocusedCommentInputIfReady(selectedText, preferredBlockEl) {
    if (selectedText || preferredBlockEl) return false;
    const active = document.activeElement;
    if (active && active.id === 'omni-inline-new-comment-input') {
      if (active.value.trim()) {
        zonesLayer.querySelector('[data-action="submit-new-comment"]')?.click();
      }
      return true;
    }
    if (active && active.classList?.contains('omni-inline-reply-input')) {
      if (active.value.trim()) {
        const cid = active.getAttribute('data-comment-id');
        const container = cid
          ? zonesLayer.querySelector(`[data-reply-container="${CSS.escape(cid)}"]`)
          : null;
        container?.querySelector('[data-action="submit-reply"]')?.click();
      }
      return true;
    }
    if (active && active.id?.startsWith('omni-edit-input-')) {
      if (active.value.trim()) {
        zonesLayer.querySelector('[data-action="save-edit"]')?.click();
      }
      return true;
    }
    return false;
  }

  function applyDraftInputFocus(targetBlock) {
    ensureVditorRange();
    const textarea = zonesLayer.querySelector('#omni-inline-new-comment-input');
    const anchorInput = zonesLayer.querySelector(
      '#omni-inline-new-comment-anchor:not([type="hidden"])'
    );
    if (textarea && (newCommentDraft?.anchorText || !anchorInput)) {
      textarea.focus({ preventScroll: true });
    } else if (anchorInput) {
      anchorInput.focus({ preventScroll: true });
    } else if (textarea) {
      textarea.focus({ preventScroll: true });
    }
    if (targetBlock) {
      targetBlock.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function focusNewCommentDraftInput(targetBlock) {
    applyDraftInputFocus(null);
    setTimeout(() => applyDraftInputFocus(targetBlock), 40);
  }

  function openAddCommentComposer(selectedText = '', preferredBlockEl = null) {
    if (submitFocusedCommentInputIfReady(selectedText, preferredBlockEl)) {
      return;
    }
    ensureVditorRange();
    const contentRoot = getContentRoot();
    const selInfo = getEditorSelectionInfo();
    const candidate = (selectedText || selInfo.text || '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\u00A0/g, ' ')
      .trim();
    const explicitBlock = preferredBlockEl || selInfo.blockEl;
    const initialOccurrence =
      typeof selInfo.occurrenceIndex === 'number' ? selInfo.occurrenceIndex : 0;
    const targetBlock =
      explicitBlock ||
      (candidate ? findBlockForAnchorText(candidate, contentRoot, initialOccurrence) : null) ||
      newCommentDraft?.blockEl ||
      findBlockForAnchorText(candidate, contentRoot, initialOccurrence);
    const occurrenceIndex =
      initialOccurrence > 0
        ? initialOccurrence
        : resolveDomOccurrenceIndex(candidate, targetBlock, null, contentRoot);

    if (shouldReuseNewCommentDraft(newCommentDraft, candidate)) {
      newCommentDraft.collapsed = false;
      if (candidate) {
        newCommentDraft.anchorText = candidate;
      }
      if (explicitBlock) {
        newCommentDraft.blockEl = explicitBlock;
      } else if (!newCommentDraft.blockEl && targetBlock) {
        newCommentDraft.blockEl = targetBlock;
      }
      newCommentDraft.occurrenceIndex = occurrenceIndex;
    } else {
      newCommentDraft = {
        anchorText: candidate,
        draftAnchorText: '',
        blockEl: targetBlock,
        occurrenceIndex,
        draftText: '',
        collapsed: false
      };
    }

    renderInlineZones();
    cleanupTableEditorArtifacts(document.getElementById('vditor'));
    focusNewCommentDraftInput(newCommentDraft.blockEl || targetBlock);
  }

  window.__omniOpenAddComment = openAddCommentComposer;
  window.__markcoOpenAddComment = openAddCommentComposer;
  
  // Invariant: Verifies that the commented block is currently visible in the active scroll viewport.
  // Why: Avoids rendering floating gutter chips for blocks scrolled past the top toolbar or bottom edge.
  // Example: isBlockVisibleInViewport({ top: 580, bottom: 608 }, 36, 0) => true
  function isBlockVisibleInViewport(bRect, clipTop, clipBottom) {
    if (bRect.bottom <= clipTop) return false;
    if (bRect.top >= window.innerHeight - clipBottom) return false;
    if (bRect.width === 0 && bRect.height === 0) return false;
    return true;
  }

  // Invariant: Calculates pixel-precise gutter chip horizontal offset to the left of the commented block.
  // Why: Ensures chips never clip into the outline sidebar or wander offscreen while maintaining breathing room from headline text.
  // Example: calculateGutterChipLeft(240, 180) => 210
  function calculateGutterChipLeft(blockLeft, viewportLeft) {
    const minAllowedLeft = Math.max(4, Math.round(viewportLeft + 4));
    const desiredLeft = Math.round(blockLeft - 30);
    return Math.max(minAllowedLeft, desiredLeft);
  }

  // Invariant: Calculates vertical pixel placement for gutter chip aligned to block, table row, or code line.
  // Why: Table rows and code lines require row-centered alignment, while standard paragraph blocks align near top edge.
  // Example: calculateGutterChipTop(cmLineEl, { top: 254, height: 28 }) => 257
  function calculateGutterChipTop(targetEl, bRect) {
    if (targetEl.tagName === 'TR' || targetEl.classList?.contains('cm-line')) {
      return Math.round(bRect.top + Math.max(0, (bRect.height - 22) / 2));
    }
    return Math.round(
      bRect.top + (bRect.height > 32 ? 6 : Math.max(0, (bRect.height - 22) / 2))
    );
  }

  // Invariant: Resolves horizontal anchor element to measure left gutter offset for a comment target.
  // Why: Table rows and code lines inherit left margin from enclosing table or pre block rather than arbitrary inner boundaries.
  // Example: resolveGutterAnchorBlock(cmLineEl) => preElement
  function resolveGutterAnchorBlock(targetEl) {
    if (targetEl.tagName === 'TR') {
      return targetEl.closest('table') || targetEl;
    }
    if (targetEl.classList?.contains('cm-line')) {
      return targetEl.closest('pre') || targetEl;
    }
    return targetEl;
  }

  // Invariant: Returns true if every active comment associated with the given target element is collapsed.
  // Why: Determines whether the gutter bubble chip should display the collapsed styling (.is-collapsed).
  // Example: isCommentCollapsedOnTarget(trEl, [{ comment: { id: 'c1' } }]) => true
  function isCommentCollapsedOnTarget(targetEl, items) {
    const targetItems = items.filter(
      i => i.gutterTargetEl === targetEl || (!i.gutterTargetEl && i.blockEl === targetEl)
    );
    if (targetItems.length === 0) return false;
    return targetItems.every(i => collapsedComments.has(i.comment.id));
  }

  // Invariant: Toggles the collapsed state for all comments associated with the target element.
  // Why: Enables clicking a row's gutter bubble icon to expand or collapse that specific row's comments.
  // Example: toggleCommentsForTarget(trEl, commentRanges) => flips collapsed state of row comments
  function toggleCommentsForTarget(targetEl, items) {
    const targetItems = items.filter(
      i => i.gutterTargetEl === targetEl || (!i.gutterTargetEl && i.blockEl === targetEl)
    );
    if (targetItems.length === 0) return;
    const allCollapsed = targetItems.every(i => collapsedComments.has(i.comment.id));
    for (const item of targetItems) {
      if (allCollapsed) {
        collapsedComments.delete(item.comment.id);
        focusedCommentId = item.comment.id;
      } else {
        collapsedComments.add(item.comment.id);
      }
    }
    renderInlineZones();
  }

  function syncZonePositions() {
    const root = document.getElementById('vditor');
    const contentRoot = getContentRoot();
    if (!root || !contentRoot) {
      zoneStyleEl.textContent = '';
      if (gutterLayer) gutterLayer.replaceChildren();
      return;
    }

    const viewportRect = contentRoot.getBoundingClientRect();
    const toolbarBottom =
      root.querySelector('.vditor-toolbar')?.getBoundingClientRect().bottom || 0;
    const clipTop = Math.max(0, viewportRect.top, toolbarBottom);
    const clipBottom = Math.max(0, window.innerHeight - viewportRect.bottom);
    const clipLeft = Math.max(0, viewportRect.left);
    const clipRight = Math.max(0, window.innerWidth - viewportRect.right);
    const placement = commentBoxConfig.placement || 'inline';
    if (zonesLayer) {
      zonesLayer.setAttribute('data-omni-placement', placement);
    }
    zonesLayer.style.clipPath =
      placement === 'sidebar'
        ? 'none'
        : `inset(${clipTop}px ${clipRight}px ${clipBottom}px ${clipLeft}px)`;

    const cssRules = [];
    for (const zone of activeZones) {
      if (placement !== 'inline') {
        continue;
      }
      const { zoneId, blockEl, zoneEl } = zone;
      if (!blockEl || !blockEl.isConnected || !zoneEl || !zoneEl.isConnected) {
        continue;
      }
      if (zoneEl.style.display === 'none') {
        continue;
      }

      const zoneHeight = zoneEl.offsetHeight;
      if (zoneHeight <= 0) {
        continue;
      }
      cssRules.push(
        `[data-omni-zone="${zoneId}"] { margin-bottom: ${zoneHeight + 2}px !important; }`
      );
    }

    const nextCss = cssRules.join('\n');
    if (zoneStyleEl.textContent !== nextCss) {
      zoneStyleEl.textContent = nextCss;
    }

    for (const zone of activeZones) {
      const { blockEl, zoneEl, anchorRange } = zone;
      if (!blockEl || !blockEl.isConnected || !zoneEl || !zoneEl.isConnected) {
        continue;
      }
      if (zoneEl.style.display === 'none') {
        continue;
      }
      const blockRect = blockEl.getBoundingClientRect();
      const dims = resolveEffectiveDimensions();

      zoneEl.setAttribute('data-omni-placement', placement);
      zoneEl.style.bottom = '';
      if (placement === 'sidebar') {
        zoneEl.style.top = '';
        zoneEl.style.left = '';
      } else if (placement === 'margin-right') {
        zoneEl.style.top = `${Math.max(44, Math.round(blockRect.top))}px`;
        zoneEl.style.left = `${Math.max(Math.round(blockRect.right + 16), window.innerWidth - dims.maxWidth - 20)}px`;
      } else if (placement === 'margin-left') {
        zoneEl.style.top = `${Math.max(44, Math.round(blockRect.top))}px`;
        zoneEl.style.left = '12px';
      } else if (placement === 'floating') {
        zoneEl.style.top = 'auto';
        zoneEl.style.bottom = '18px';
        zoneEl.style.left = `${Math.max(12, window.innerWidth - dims.maxWidth - 20)}px`;
      } else {
        zoneEl.style.top = `${Math.round(blockRect.bottom + 2)}px`;
        zoneEl.style.left = `${Math.round(blockRect.left)}px`;
      }

      // Invariant: Apply configured width boundaries and typography parameters to the inline comment card.
      // Why: Respects user-configured density (compact, standard, wide, custom) and visual toggles.
      // Example: zoneEl styled with minWidth 280px, maxWidth 360px, fontSize 11px in compact mode.
      zoneEl.style.width = 'fit-content';
      zoneEl.style.maxWidth = `${dims.maxWidth}px`;
      zoneEl.style.minWidth = `${dims.minWidth}px`;
      zoneEl.style.setProperty('--omni-comment-min-width', `${dims.minWidth}px`);
      zoneEl.style.setProperty('--omni-comment-max-width', `${dims.maxWidth}px`);
      zoneEl.style.setProperty('--omni-comment-font-size', `${dims.fontSize}px`);
      zoneEl.setAttribute('data-omni-style', commentBoxConfig.uiStyle || 'default');
      applyCustomStyleOverrides(zoneEl, commentBoxConfig.customStyle);

      if (!commentBoxConfig.showAvatars) {
        zoneEl.classList.add('no-avatars');
      } else {
        zoneEl.classList.remove('no-avatars');
      }

      if (!commentBoxConfig.showThreadGuide) {
        zoneEl.classList.add('no-thread-guide');
      } else {
        zoneEl.classList.remove('no-thread-guide');
      }

      const arrowEl = zoneEl.querySelector('.omni-inline-zone__arrow');
      if (arrowEl) {
        let arrowOffset = 20;
        if (anchorRange) {
          const rects = anchorRange.getClientRects();
          if (rects.length > 0) {
            const cardWidth = zoneEl.offsetWidth || 240;
            arrowOffset = Math.max(
              12,
              Math.min(cardWidth - 24, Math.round(rects[0].left - blockRect.left + 8))
            );
          }
        }
        arrowEl.style.left = `${arrowOffset}px`;
      }
    }

    // Render interactive DOM gutter chips for all blocks or table rows with comments
    if (gutterLayer) {
      gutterLayer.replaceChildren();
      for (const [targetEl, count] of activeGutterTargets.entries()) {
        if (!targetEl || !targetEl.isConnected || !contentRoot.contains(targetEl)) {
          continue;
        }
        const bRect = targetEl.getBoundingClientRect();
        if (!isBlockVisibleInViewport(bRect, clipTop, clipBottom)) {
          continue;
        }

        const isCollapsed = isCommentCollapsedOnTarget(targetEl, commentRanges);

        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `omni-gutter-chip ${isCollapsed ? 'is-collapsed' : ''}`;
        chip.setAttribute(
          'aria-label',
          `${isCollapsed ? 'Expand' : 'Collapse'} comments (${count})`
        );
        chip.title = `${isCollapsed ? 'Click to show' : 'Click to hide'} ${count} ${
          count === 1 ? 'comment' : 'comments'
        }`;

        const chipTop = calculateGutterChipTop(targetEl, bRect);
        const anchorBlock = resolveGutterAnchorBlock(targetEl);
        const chipLeft = calculateGutterChipLeft(
          anchorBlock.getBoundingClientRect().left,
          viewportRect.left
        );

        chip.style.top = `${chipTop}px`;
        chip.style.left = `${chipLeft}px`;

        chip.innerHTML = `💬${
          count > 1 ? `<span class="omni-gutter-chip__badge">${count}</span>` : ''
        }`;

        chip.addEventListener('click', e => {
          e.stopPropagation();
          e.preventDefault();
          toggleCommentsForTarget(targetEl, commentRanges);
        });

        gutterLayer.appendChild(chip);
      }
    }
  }

  // Invariant: Constructs the interactive configuration popover HTML anchored to a comment card.
  // Why: Allows in-place adjustment of comment box density, typography, markdown parsing, and thread guide.
  // Example: renderConfigPopoverHtml('c1') generates popover with segmented buttons and toggle checkboxes.
  function renderConfigPopoverHtml(targetId) {
    const dims = resolveEffectiveDimensions();
    const mode = commentBoxConfig.widthMode || 'standard';
    const placement = commentBoxConfig.placement || 'inline';
    const uiStyle = commentBoxConfig.uiStyle || 'default';
    const fs = dims.fontSize;

    return `
      <div class="omni-config-popover" data-popover-target="${escapeHtml(targetId)}">
        <div class="omni-config-popover__title">
          <span>Comment Box Settings</span>
          <button type="button" class="omni-config-popover__close" data-action="close-config-popover" title="Close">
            <i class="codicon codicon-close"></i>
          </button>
        </div>
        <div class="omni-config-popover__section">
          <label class="omni-config-popover__label">Placement</label>
          <div class="omni-config-segmented omni-config-segmented--wrap">
            <button type="button" class="omni-config-seg-btn ${placement === 'inline' ? 'is-active' : ''}" data-config-set="placement" data-config-val="inline">Inline</button>
            <button type="button" class="omni-config-seg-btn ${placement === 'margin-right' ? 'is-active' : ''}" data-config-set="placement" data-config-val="margin-right">Right</button>
            <button type="button" class="omni-config-seg-btn ${placement === 'margin-left' ? 'is-active' : ''}" data-config-set="placement" data-config-val="margin-left">Left</button>
            <button type="button" class="omni-config-seg-btn ${placement === 'sidebar' ? 'is-active' : ''}" data-config-set="placement" data-config-val="sidebar">Sidebar</button>
            <button type="button" class="omni-config-seg-btn ${placement === 'floating' ? 'is-active' : ''}" data-config-set="placement" data-config-val="floating">Float</button>
          </div>
        </div>
        <div class="omni-config-popover__section">
          <label class="omni-config-popover__label">UI Style</label>
          <div class="omni-config-segmented omni-config-segmented--wrap">
            <button type="button" class="omni-config-seg-btn ${uiStyle === 'default' ? 'is-active' : ''}" data-config-set="uiStyle" data-config-val="default">Default</button>
            <button type="button" class="omni-config-seg-btn ${uiStyle === 'google-docs' ? 'is-active' : ''}" data-config-set="uiStyle" data-config-val="google-docs">Docs</button>
            <button type="button" class="omni-config-seg-btn ${uiStyle === 'notion' ? 'is-active' : ''}" data-config-set="uiStyle" data-config-val="notion">Notion</button>
            <button type="button" class="omni-config-seg-btn ${uiStyle === 'github' ? 'is-active' : ''}" data-config-set="uiStyle" data-config-val="github">GitHub</button>
            <button type="button" class="omni-config-seg-btn ${uiStyle === 'sticky-note' ? 'is-active' : ''}" data-config-set="uiStyle" data-config-val="sticky-note">Sticky</button>
            <button type="button" class="omni-config-seg-btn ${uiStyle === 'glass' ? 'is-active' : ''}" data-config-set="uiStyle" data-config-val="glass">Glass</button>
            <button type="button" class="omni-config-seg-btn ${uiStyle === 'minimal' ? 'is-active' : ''}" data-config-set="uiStyle" data-config-val="minimal">Minimal</button>
            <button type="button" class="omni-config-seg-btn ${uiStyle === 'bordered' ? 'is-active' : ''}" data-config-set="uiStyle" data-config-val="bordered">Bordered</button>
            <button type="button" class="omni-config-seg-btn ${uiStyle === 'high-contrast' ? 'is-active' : ''}" data-config-set="uiStyle" data-config-val="high-contrast">Contrast</button>
          </div>
        </div>
        <div class="omni-config-popover__section">
          <label class="omni-config-popover__label">Size / Width</label>
          <div class="omni-config-segmented">
            <button type="button" class="omni-config-seg-btn ${mode === 'compact' ? 'is-active' : ''}" data-config-set="widthMode" data-config-val="compact">Compact</button>
            <button type="button" class="omni-config-seg-btn ${mode === 'standard' ? 'is-active' : ''}" data-config-set="widthMode" data-config-val="standard">Standard</button>
            <button type="button" class="omni-config-seg-btn ${mode === 'wide' ? 'is-active' : ''}" data-config-set="widthMode" data-config-val="wide">Wide</button>
          </div>
        </div>
        <div class="omni-config-popover__section">
          <label class="omni-config-popover__label">Font Size</label>
          <div class="omni-config-segmented">
            <button type="button" class="omni-config-seg-btn ${fs === 11 ? 'is-active' : ''}" data-config-set="fontSize" data-config-val="11">11px</button>
            <button type="button" class="omni-config-seg-btn ${fs === 12 ? 'is-active' : ''}" data-config-set="fontSize" data-config-val="12">12px</button>
            <button type="button" class="omni-config-seg-btn ${fs === 14 ? 'is-active' : ''}" data-config-set="fontSize" data-config-val="14">14px</button>
          </div>
        </div>
        <div class="omni-config-popover__section omni-config-toggles">
          <label class="omni-config-checkbox-label">
            <input type="checkbox" data-config-toggle="enableMarkdown" ${commentBoxConfig.enableMarkdown ? 'checked' : ''} />
            <span>Markdown formatting</span>
          </label>
          <label class="omni-config-checkbox-label">
            <input type="checkbox" data-config-toggle="showAvatars" ${commentBoxConfig.showAvatars ? 'checked' : ''} />
            <span>Author avatars</span>
          </label>
          <label class="omni-config-checkbox-label">
            <input type="checkbox" data-config-toggle="showThreadGuide" ${commentBoxConfig.showThreadGuide ? 'checked' : ''} />
            <span>Thread connector line</span>
          </label>
          <label class="omni-config-checkbox-label">
            <input type="checkbox" data-config-toggle="showResolved" ${commentBoxConfig.showResolved !== false ? 'checked' : ''} />
            <span>Show resolved comments</span>
          </label>
          <label class="omni-config-checkbox-label">
            <input type="checkbox" data-config-toggle="voiceEnabled" ${commentBoxConfig.voiceEnabled !== false ? 'checked' : ''} />
            <span>Voice comments &amp; notes</span>
          </label>
        </div>
        <div class="omni-config-popover__footer">
          <button type="button" class="omni-config-more-btn" data-action="open-ui-customizer">🎨 Customize UI...</button>
          <button type="button" class="omni-config-more-btn" data-action="open-full-settings">More settings...</button>
        </div>
      </div>
    `;
  }

  // Invariant: A reply aimed at a specific earlier item shows a quote naming that item.
  // Why: Replies stay in chronological order; the quote shows which message each one answers.
  // Example: <div class="omni-inline-reply-quote">↪ @bob: “use a mutex here”</div>.
  function renderReplyQuoteHtml(comment, inReplyTo) {
    const target = findThreadItem(comment, inReplyTo);
    if (!target) return '';
    return `<div class="omni-inline-reply-quote" data-quote-target="${escapeHtml(target.id)}" title="${escapeHtml(
      target.content
    )}"><i class="codicon codicon-reply"></i><span class="omni-inline-reply-quote__author">@${escapeHtml(
      target.author || 'User'
    )}</span><span class="omni-inline-reply-quote__text">“${escapeHtml(replySnippet(target.content))}”</span></div>`;
  }

  // Invariant: The open composer names its target when replying to a specific item.
  // Why: Users must see (and be able to clear) which message they are answering.
  // Example: "Replying to @bob: “use a mutex…” ✕".
  function renderReplyTargetChipHtml(comment) {
    const target = findThreadItem(comment, activeReplyTargetId);
    if (!target) return '';
    return `<div class="omni-inline-reply-target"><i class="codicon codicon-reply"></i><span>Replying to <b>@${escapeHtml(
      target.author || 'User'
    )}</b>: “${escapeHtml(replySnippet(target.content, 50))}”</span><button type="button" class="omni-inline-item-btn" data-action="clear-reply-target" data-comment-id="${escapeHtml(
      comment.id
    )}" title="Reply to the whole thread instead"><i class="codicon codicon-close"></i></button></div>`;
  }

  function renderThreadHtml(comment) {
    if (collapsedComments.has(comment.id)) {
      return '';
    }

    const isFocused = comment.id === focusedCommentId;
    const replies = comment.replies || [];
    const hasReplies = replies.length > 0;
    const areRepliesCollapsed = collapsedReplies.has(comment.id);
    const isEditing = activeEditCommentId === comment.id;
    const isReplying = activeReplyCommentId === comment.id;
    const isConfigOpen = activeConfigPopoverZoneId === comment.id;
    const editDraftValue = draftEditTexts.has(comment.id)
      ? draftEditTexts.get(comment.id)
      : comment.content;
    const thumbsCount = (comment.thumbsUp || []).length;

    return `
      <div class="omni-inline-thread ${isFocused ? 'is-focused' : ''} ${
      comment.resolved ? 'is-resolved' : ''
    } ${isConfigOpen ? 'has-open-popover' : ''}" data-comment-id="${escapeHtml(comment.id)}">
        <!-- Compact Header with Avatar -->
        <div class="omni-inline-thread__header">
          <div class="omni-inline-thread__header-left" data-action="toggle-collapse-comment" data-comment-id="${escapeHtml(
            comment.id
          )}" title="Click to toggle collapse">
            <span class="omni-inline-avatar">${escapeHtml(getAuthorInitial(comment.author))}</span>
            <span class="omni-inline-author">${escapeHtml(comment.author || 'User')}</span>
            <span class="omni-inline-sep">·</span>
            <span class="omni-inline-time">${escapeHtml(
              formatCompactTime(comment.createdAt)
            )}</span>
            ${
              comment.kind === 'highlight'
                ? '<span class="omni-inline-status-badge is-highlight">🖍 Highlight</span>'
                : comment.kind === 'note'
                  ? '<span class="omni-inline-status-badge is-note">📝 Note</span>'
                  : comment.kind === 'bookmark'
                    ? '<span class="omni-inline-status-badge is-bookmark">🔖 Mark</span>'
                    : ''
            }
            ${
              comment.resolved
                ? '<span class="omni-inline-status-badge is-resolved">Resolved</span>'
                : ''
            }
          </div>
          <div class="omni-inline-thread__header-actions">
            <button type="button" class="omni-inline-header-btn omni-hover-action ${
              isConfigOpen ? 'is-active' : ''
            }" data-action="configure-comment-box" data-comment-id="${escapeHtml(
              comment.id
            )}" aria-expanded="${isConfigOpen ? 'true' : 'false'}" title="Configure Comment Box">
              <i class="codicon codicon-settings-gear"></i>
            </button>
            <button type="button" class="omni-inline-header-btn omni-hover-action" data-action="thumbs-up" data-comment-id="${escapeHtml(
              comment.id
            )}" title="Thumbs up">
              <i class="codicon codicon-thumbsup"></i>${thumbsCount > 0 ? `<span class="omni-inline-thumbs-count">${thumbsCount}</span>` : ''}
            </button>
            <button type="button" class="omni-inline-header-btn omni-hover-action ${
              isEditing ? 'is-active' : ''
            }" data-action="start-edit" data-comment-id="${escapeHtml(
              comment.id
            )}" aria-expanded="${isEditing ? 'true' : 'false'}" title="Edit comment">
              <i class="codicon codicon-edit"></i>
            </button>
            <button type="button" class="omni-inline-header-btn omni-hover-action is-danger" data-action="delete-comment" data-comment-id="${escapeHtml(
              comment.id
            )}" title="Delete comment thread">
              <i class="codicon codicon-trash"></i>
            </button>
            <button type="button" class="omni-inline-header-btn" data-action="open-reply" data-comment-id="${escapeHtml(
              comment.id
            )}" title="Reply">
              <i class="codicon codicon-reply"></i>
            </button>
            <button type="button" class="omni-inline-header-btn" data-action="toggle-resolve" data-comment-id="${escapeHtml(
              comment.id
            )}" title="${comment.resolved ? 'Reopen comment' : 'Resolve comment'}">
              <i class="codicon codicon-${comment.resolved ? 'issue-reopened' : 'check'}"></i>
            </button>
            <button type="button" class="omni-inline-header-btn omni-collapse-chevron" data-action="toggle-collapse-comment" data-comment-id="${escapeHtml(
              comment.id
            )}" title="Collapse comment">
              <i class="codicon codicon-chevron-up"></i>
            </button>
          </div>
        </div>

        ${isConfigOpen ? renderConfigPopoverHtml(comment.id) : ''}

        <div class="omni-inline-thread__body">
            <!-- Root Comment Text with Markdown Support -->
            <div class="omni-inline-item omni-inline-item--root">
              ${
                isEditing
                  ? `
                <div class="omni-inline-edit-box">
                  <textarea id="omni-edit-input-${escapeHtml(
                    comment.id
                  )}" class="omni-inline-textarea" rows="2">${escapeHtml(
                      editDraftValue
                    )}</textarea>
                  <div class="omni-inline-form-actions">
                    <button type="button" class="omni-inline-btn is-secondary" data-action="cancel-edit" data-comment-id="${escapeHtml(
                      comment.id
                    )}">Cancel</button>
                    <button type="button" class="omni-inline-btn is-primary" data-action="save-edit" data-comment-id="${escapeHtml(
                      comment.id
                    )}">Save</button>
                  </div>
                </div>
              `
                  : `<div class="omni-inline-item__text">${
                      commentBoxConfig.enableMarkdown
                        ? renderCommentMarkdown(comment.content)
                        : escapeHtml(comment.content).replace(/\n/g, '<br>')
                    }</div>${renderVoicePlayerHtml(comment.voice, commentBoxConfig.voiceEnabled !== false)}`
              }
            </div>

            <!-- Responses / Replies Thread -->
            ${
              hasReplies
                ? `
              <div class="omni-inline-replies-section">
                <button type="button" class="omni-inline-replies-toggle" data-action="toggle-collapse-replies" data-comment-id="${escapeHtml(
                  comment.id
                )}">
                  <i class="codicon codicon-${areRepliesCollapsed ? 'chevron-right' : 'chevron-down'}"></i>
                  <span>${replies.length} ${
                    replies.length === 1 ? 'reply' : 'replies'
                  }</span>
                </button>
                ${
                  areRepliesCollapsed
                    ? ''
                    : `
                  <div class="omni-inline-replies-list">
                    ${replies
                      .map(
                        r => `
                      <div class="omni-inline-item omni-inline-item--reply" data-reply-id="${escapeHtml(
                        r.id
                      )}">
                        <div class="omni-inline-item__meta">
                          <span class="omni-inline-avatar is-reply">${escapeHtml(getAuthorInitial(r.author))}</span>
                          <span class="omni-inline-item__author">${escapeHtml(
                            r.author
                          )}</span>
                          <span class="omni-inline-item__time">${escapeHtml(
                            formatCompactTime(r.createdAt)
                          )}</span>
                          <div class="omni-inline-item__actions">
                            <button type="button" class="omni-inline-item-btn" data-action="open-reply" data-comment-id="${escapeHtml(
                              comment.id
                            )}" data-reply-to="${escapeHtml(r.id)}" title="Reply to ${escapeHtml(
                              r.author || 'this response'
                            )}"><i class="codicon codicon-reply"></i></button>
                            <button type="button" class="omni-inline-item-btn is-danger" data-action="delete-reply" data-comment-id="${escapeHtml(
                              comment.id
                            )}" data-reply-id="${escapeHtml(
                              r.id
                            )}" title="Delete response"><i class="codicon codicon-trash"></i></button>
                          </div>
                        </div>
                        ${renderReplyQuoteHtml(comment, r.inReplyTo)}
                        <div class="omni-inline-item__text">${
                          commentBoxConfig.enableMarkdown
                            ? renderCommentMarkdown(r.content)
                            : escapeHtml(r.content).replace(/\n/g, '<br>')
                        }</div>
                      </div>
                    `
                      )
                      .join('')}
                  </div>
                `
                }
              </div>
            `
                : ''
            }

            <!-- On-Demand Inline Reply Composer -->
            ${
              isReplying
                ? `
              <div class="omni-inline-reply-container is-active" data-reply-container="${escapeHtml(
                comment.id
              )}">
                ${renderReplyTargetChipHtml(comment)}
                <textarea
                  id="omni-reply-input-${escapeHtml(comment.id)}"
                  class="omni-inline-textarea omni-inline-reply-input"
                  rows="2"
                  data-comment-id="${escapeHtml(comment.id)}"
                  placeholder="Reply... (${commentBoxConfig.enableMarkdown ? 'Markdown supported, ' : ''}Ctrl+Enter to reply, Esc to hide)"
                >${escapeHtml(draftReplyTexts.get(comment.id) || '')}</textarea>
                ${draftReplyVoices.get(comment.id) ? renderVoicePlayerHtml(draftReplyVoices.get(comment.id), commentBoxConfig.voiceEnabled !== false) : ''}
                <div class="omni-inline-reply-actions">
                  ${commentBoxConfig.voiceEnabled !== false ? `<button type="button" class="omni-inline-btn is-secondary" data-action="reply-voice-rec" data-comment-id="${escapeHtml(comment.id)}" title="Record voice for this reply">🎙</button>` : ''}
                  <button type="button" class="omni-inline-btn is-secondary" data-action="cancel-reply" data-comment-id="${escapeHtml(
                    comment.id
                  )}">Cancel</button>
                  <button type="button" class="omni-inline-btn is-primary" data-action="submit-reply" data-comment-id="${escapeHtml(
                    comment.id
                  )}">Reply</button>
                </div>
              </div>
            `
                : `
              <div class="omni-inline-reply-container" data-reply-container="${escapeHtml(
                comment.id
              )}">
                <button type="button" class="omni-inline-reply-trigger" data-action="open-reply" data-comment-id="${escapeHtml(
                  comment.id
                )}" title="Add a reply">
                  <i class="codicon codicon-reply"></i>
                  <span>Reply...</span>
                </button>
              </div>
            `
            }
          </div>
      </div>
    `;
  }

  function renderNewCommentDraftHtml(draft) {
    const isConfigOpen = activeConfigPopoverZoneId === 'new-comment';
    return `
      <div class="omni-inline-thread omni-inline-new-comment is-focused ${
        isConfigOpen ? 'has-open-popover' : ''
      }">
        <div class="omni-inline-thread__header">
          <div class="omni-inline-thread__header-left">
            <span class="omni-inline-avatar">💬</span>
            <span class="omni-inline-author">New Comment</span>
            ${
              draft.anchorText
                ? `<span class="omni-inline-anchor-pill">&ldquo;${escapeHtml(
                    draft.anchorText
                  )}&rdquo;</span>`
                : ''
            }
          </div>
          <div class="omni-inline-thread__header-actions">
            <button type="button" class="omni-inline-header-btn ${
              isConfigOpen ? 'is-active' : ''
            }" data-action="configure-comment-box" data-comment-id="new-comment" aria-expanded="${
              isConfigOpen ? 'true' : 'false'
            }" title="Configure Comment Box">
              <i class="codicon codicon-settings-gear"></i>
            </button>
            <button type="button" class="omni-inline-header-btn" data-action="cancel-new-comment" title="Cancel">
              <i class="codicon codicon-close"></i>
            </button>
          </div>
        </div>
        ${isConfigOpen ? renderConfigPopoverHtml('new-comment') : ''}
        <div class="omni-inline-thread__body">
          ${
            !draft.anchorText
              ? `
            <div class="omni-inline-field">
              <input id="omni-inline-new-comment-anchor" class="omni-inline-anchor-input" type="text" placeholder="Target text in Markdown..." value="${escapeHtml(
                draft.draftAnchorText || ''
              )}" />
            </div>
          `
              : `<input id="omni-inline-new-comment-anchor" type="hidden" value="${escapeHtml(
                  draft.anchorText
                )}" />`
          }
          <textarea
            id="omni-inline-new-comment-input"
            class="omni-inline-textarea"
            rows="2"
            placeholder="Add a comment... (${commentBoxConfig.enableMarkdown ? 'Markdown & $LaTeX$ supported, ' : ''}Ctrl+Enter to save)"
          >${escapeHtml(draft.draftText || '')}</textarea>
          <div class="omni-math-preview" id="omni-new-math-preview" hidden></div>
          <div class="omni-handwrite-panel" id="omni-new-handwrite-panel" hidden>
            <div class="omni-handwrite-head">
              <span>✒ Handwrite Math (Stylus / Pen)</span>
              <div class="omni-handwrite-btns">
                <button type="button" class="omni-inline-btn" data-action="hw-undo">Undo</button>
                <button type="button" class="omni-inline-btn" data-action="hw-clear">Clear</button>
              </div>
            </div>
            <svg class="omni-handwrite-pad" id="omni-hw-pad" viewBox="0 0 320 110"></svg>
            <div class="omni-handwrite-result">
              <input type="text" id="omni-hw-latex" class="omni-inline-reply-input" placeholder="Recognized LaTeX (editable)..." />
              <button type="button" class="omni-inline-btn is-primary" data-action="hw-insert">Insert $...$</button>
            </div>
            <div class="omni-math-preview" id="omni-hw-preview" hidden></div>
          </div>
          <div class="omni-voice-card" id="omni-new-voice-preview" ${draft.voice ? '' : 'hidden'}>
            <span class="omni-voice-dur" id="omni-voice-timer">0:00</span>
            <audio id="omni-voice-preview-audio" class="omni-voice-player" controls ${draft.voice ? `src="${escapeHtml(draft.voice.audioUrl)}"` : ''}></audio>
          </div>
          <div class="omni-inline-form-actions">
            <button type="button" class="omni-inline-btn is-secondary" data-action="toggle-handwrite-math" title="Handwrite math equation with stylus">✒ Math</button>
            ${commentBoxConfig.voiceEnabled !== false ? '<button type="button" class="omni-inline-btn is-secondary" data-action="voice-toggle-rec" title="Record voice for this comment/note">🎙</button>' : ''}
            <button type="button" class="omni-inline-btn is-secondary" data-action="cancel-new-comment">Cancel</button>
            <button type="button" class="omni-inline-btn is-primary" data-action="submit-new-comment">Comment</button>
          </div>
        </div>
      </div>
    `;
  }

  // Invariant: Focuses the active inline edit textarea and places the caret at the end of its content.
  // Why: Ensures immediate keyboard input readiness after clicking the comment card's top-right edit icon.
  // Example: focusEditTextarea('c1') focuses #omni-edit-input-c1 and moves caret to end.
  function focusEditTextarea(commentId) {
    ensureVditorRange();
    const input = zonesLayer.querySelector(`#omni-edit-input-${CSS.escape(commentId)}`);
    if (!input) return;
    input.focus({ preventScroll: true });
    if (typeof input.setSelectionRange === 'function') {
      const len = (input.value || '').length;
      try {
        input.setSelectionRange(len, len);
      } catch {}
    }
  }

  // Invariant: Toggles inline editing for a comment thread while closing any open config popover and preserving drafts.
  // Why: Prevents popover overlap on the edit box and ensures Vditor range/focus guard are active before focus.
  // Example: handleStartEditAction('c1') opens #omni-edit-input-c1 and focuses it.
  function handleStartEditAction(commentId) {
    if (!commentId) return;
    activeConfigPopoverZoneId = null;
    if (activeEditCommentId === commentId) {
      activeEditCommentId = null;
      draftEditTexts.delete(commentId);
      renderInlineZones();
      return;
    }
    ensureVditorRange();
    activeEditCommentId = commentId;
    focusedCommentId = commentId;
    collapsedComments.delete(commentId);
    const existing = activeComments.find(c => c.id === commentId);
    if (existing && !draftEditTexts.has(commentId)) {
      draftEditTexts.set(commentId, existing.content || '');
    }
    renderInlineZones();
    focusEditTextarea(commentId);
    setTimeout(() => focusEditTextarea(commentId), 20);
  }

  // Invariant: Toggles the comment box configuration popover for the specified comment or draft card.
  // Why: Expands the target card in-place and elevates its zone stacking order above sibling threads.
  // Example: handleConfigureCommentBoxAction('c1') toggles activeConfigPopoverZoneId and syncs zone layout.
  function handleConfigureCommentBoxAction(commentId) {
    if (!commentId) return;
    ensureVditorRange();
    activeConfigPopoverZoneId = activeConfigPopoverZoneId === commentId ? null : commentId;
    renderInlineZones();
    syncZonePositions();
  }

  function bindZoneEvents() {
    zonesLayer.querySelectorAll('[data-action]').forEach(el => {
      el.addEventListener('click', e => {
        e.stopPropagation();
        const action = el.getAttribute('data-action');
        const commentId = el.getAttribute('data-comment-id');
        const replyId = el.getAttribute('data-reply-id');

        switch (action) {
          case 'toggle-collapse-comment':
            if (commentId) {
              if (collapsedComments.has(commentId)) {
                collapsedComments.delete(commentId);
              } else {
                collapsedComments.add(commentId);
              }
              renderInlineZones();
            }
            break;
          case 'toggle-collapse-replies':
            if (commentId) {
              if (collapsedReplies.has(commentId)) {
                collapsedReplies.delete(commentId);
              } else {
                collapsedReplies.add(commentId);
              }
              renderInlineZones();
            }
            break;
          case 'toggle-resolve':
            if (commentId) {
              applyLocalCommentAction({
                type: 'resolveComment',
                commentId
              });
            }
            break;
          case 'delete-comment':
            if (commentId) {
              applyLocalCommentAction({
                type: 'deleteComment',
                commentId
              });
            }
            break;
          case 'thumbs-up':
            if (commentId) {
              applyLocalCommentAction({
                type: 'thumbsUpComment',
                commentId
              });
            }
            break;
          case 'start-edit':
            handleStartEditAction(commentId);
            break;
          case 'cancel-edit':
            if (commentId) {
              draftEditTexts.delete(commentId);
            } else if (activeEditCommentId) {
              draftEditTexts.delete(activeEditCommentId);
            }
            activeEditCommentId = null;
            renderInlineZones();
            break;
          case 'save-edit':
            if (commentId) {
              const input = zonesLayer.querySelector(
                `#omni-edit-input-${CSS.escape(commentId)}`
              );
              const content = input ? input.value.trim() : '';
              if (content) {
                draftEditTexts.delete(commentId);
                activeEditCommentId = null;
                applyLocalCommentAction({
                  type: 'editComment',
                  commentId,
                  content
                });
              }
            }
            break;
          case 'delete-reply':
            if (commentId && replyId) {
              applyLocalCommentAction({
                type: 'deleteReply',
                commentId,
                replyId
              });
            }
            break;
          case 'open-reply':
            if (commentId) {
              ensureVditorRange();
              activeConfigPopoverZoneId = null;
              activeReplyCommentId = commentId;
              activeReplyTargetId = el.getAttribute('data-reply-to') || null;
              renderInlineZones();
              const replyInput = zonesLayer.querySelector(
                `#omni-reply-input-${CSS.escape(commentId)}`
              );
              replyInput?.focus({ preventScroll: true });
              setTimeout(() => {
                const input = zonesLayer.querySelector(
                  `#omni-reply-input-${CSS.escape(commentId)}`
                );
                input?.focus({ preventScroll: true });
              }, 20);
            }
            break;
          case 'clear-reply-target':
            activeReplyTargetId = null;
            renderInlineZones();
            break;
          case 'cancel-reply':
            if (commentId) {
              draftReplyTexts.delete(commentId);
            }
            activeReplyCommentId = null;
            activeReplyTargetId = null;
            renderInlineZones();
            break;
          case 'submit-reply':
            if (commentId) {
              const input = zonesLayer.querySelector(
                `#omni-reply-input-${CSS.escape(commentId)}`
              );
              const content = input ? input.value.trim() : '';
              const voice = draftReplyVoices.get(commentId);
              if (content || voice) {
                const inReplyTo = activeReplyTargetId || undefined;
                draftReplyTexts.delete(commentId);
                draftReplyVoices.delete(commentId);
                activeReplyCommentId = null;
                activeReplyTargetId = null;
                collapsedReplies.delete(commentId);
                applyLocalCommentAction({
                  type: 'addReply',
                  commentId,
                  content,
                  ...(voice ? { voice } : {}),
                  inReplyTo
                });
              }
            }
            break;
          case 'reply-voice-rec':
            if (commentId) {
              if (hostVoiceRecording) {
                window.vscodeEvent?.emit('command', [
                  'omnicomment.hostVoiceRecord',
                  { action: 'stop', target: 'markdown', webviewId, uri: externalStore?.uri || documentUri }
                ]);
              } else {
                const startHost = () => window.vscodeEvent?.emit('command', [
                  'omnicomment.hostVoiceRecord',
                  { action: 'start', target: 'markdown', webviewId, uri: externalStore?.uri || documentUri }
                ]);
                if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
                  startHost();
                } else {
                  navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
                    const mimeType = MediaRecorder.isTypeSupported?.('audio/webm') ? 'audio/webm' : 'audio/ogg';
                    const chunks = [];
                    const startedAt = Date.now();
                    let transcript = '';
                    let speechRec = null;
                    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
                    if (SpeechRec) {
                      try {
                        speechRec = new SpeechRec();
                        speechRec.lang = navigator.language || 'en-US';
                        speechRec.continuous = true;
                        speechRec.onresult = ev => {
                          for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
                            if (ev.results[i].isFinal && ev.results[i][0]) {
                              transcript += (transcript ? ' ' : '') + ev.results[i][0].transcript.trim();
                            }
                          }
                        };
                        speechRec.start();
                      } catch { speechRec = null; }
                    }
                    const rec = new MediaRecorder(stream, { mimeType });
                    rec.ondataavailable = ev => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
                    rec.onstop = () => {
                      if (speechRec) { try { speechRec.stop(); } catch {} }
                      stream.getTracks().forEach(t => t.stop());
                      const durationSec = Math.max(0.1, Number(((Date.now() - startedAt) / 1000).toFixed(1)));
                      const blob = new Blob(chunks, { type: mimeType });
                      const fr = new FileReader();
                      fr.onloadend = () => {
                        draftReplyVoices.set(commentId, {
                          audioUrl: String(fr.result || ''),
                          mimeType,
                          durationSec,
                          ...(transcript ? { transcript } : {})
                        });
                        renderInlineZones();
                      };
                      fr.readAsDataURL(blob);
                    };
                    rec.start();
                    btn.textContent = '⏹';
                    btn.onclick = () => { if (rec.state !== 'inactive') rec.stop(); };
                  }).catch(startHost);
                }
              }
            }
            break;
          case 'cancel-new-comment':
            newCommentDraft = null;
            lastKnownSelection = { text: '', blockEl: null, occurrenceIndex: 0 };
            renderInlineZones();
            break;
          case 'configure-comment-box':
            handleConfigureCommentBoxAction(commentId);
            break;
          case 'close-config-popover':
            activeConfigPopoverZoneId = null;
            renderInlineZones();
            break;
          case 'open-ui-customizer':
            activeConfigPopoverZoneId = null;
            renderInlineZones();
            if (window.vscodeEvent) {
              window.vscodeEvent.emit('command', 'omnicomment.openUiCustomizer');
            }
            break;
          case 'open-full-settings':
            activeConfigPopoverZoneId = null;
            renderInlineZones();
            if (window.vscodeEvent) {
              window.vscodeEvent.emit('command', 'omnicomment.configureCommentBox');
            }
            break;
          case 'toggle-handwrite-math': {
            const hwPanel = zonesLayer.querySelector('#omni-new-handwrite-panel');
            if (hwPanel) {
              hwPanel.hidden = !hwPanel.hidden;
              syncZonePositions();
            }
            break;
          }
          case 'submit-new-comment': {
            const anchorEl = zonesLayer.querySelector('#omni-inline-new-comment-anchor');
            const contentEl = zonesLayer.querySelector('#omni-inline-new-comment-input');
            const anchorText = anchorEl
              ? anchorEl.value.trim()
              : newCommentDraft?.anchorText || '';
            const content = contentEl ? contentEl.value.trim() : '';
            const voiceClip = newCommentDraft?.voice;
            if (content || voiceClip) {
              const occurrenceIndex = newCommentDraft?.occurrenceIndex || 0;
              const kind = newCommentDraft?.kind || 'comment';
              newCommentDraft = null;
              lastKnownSelection = { text: '', blockEl: null, occurrenceIndex: 0 };
              applyLocalCommentAction({
                type: 'addComment',
                kind,
                voice: voiceClip,
                anchorText,
                content,
                occurrenceIndex
              });
            }
            break;
          }
        }
      });
    });

    // Invariant: Bind segmented density and font-size buttons inside the comment box configuration popover.
    // Why: Updates active comment box bounds instantly and persists preference to local storage and VS Code.
    // Example: clicking 'Compact' sets widthMode to 'compact' and triggers live card resize.
    zonesLayer.querySelectorAll('[data-config-set]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const prop = btn.getAttribute('data-config-set');
        let val = btn.getAttribute('data-config-val');
        if (prop === 'fontSize') {
          val = parseInt(val, 10);
        }
        applyConfig({ [prop]: val });
        if (window.vscodeEvent) {
          window.vscodeEvent.emit('command', ['omnicomment.saveCommentBoxConfig', { [prop]: val }]);
        }
      });
    });

    // Invariant: Bind toggle checkboxes for markdown parsing, avatars, and thread guide lines.
    // Why: Allows immediate customization of comment card visual complexity directly from the header popover.
    // Example: unchecking 'enableMarkdown' switches from formatted markdown to plain text with line breaks.
    zonesLayer.querySelectorAll('[data-config-toggle]').forEach(chk => {
      chk.addEventListener('change', e => {
        e.stopPropagation();
        const prop = chk.getAttribute('data-config-toggle');
        const val = chk.checked;
        applyConfig({ [prop]: val });
        if (window.vscodeEvent) {
          window.vscodeEvent.emit('command', ['omnicomment.saveCommentBoxConfig', { [prop]: val }]);
        }
      });
    });

    zonesLayer.querySelectorAll('.omni-inline-reply-input').forEach(input => {
      isolateCommentInputEvents(input);
      const commentId = input.getAttribute('data-comment-id');
      const container = commentId
        ? zonesLayer.querySelector(`[data-reply-container="${CSS.escape(commentId)}"]`)
        : null;

      input.addEventListener('focus', () => {
        container?.classList.add('is-active');
        if ('rows' in input && input.rows < 2) {
          input.rows = 2;
        }
        syncZonePositions();
      });

      input.addEventListener('input', () => {
        if (commentId) {
          draftReplyTexts.set(commentId, input.value);
        }
        container?.classList.add('is-active');
        syncZonePositions();
      });

      input.addEventListener('keydown', e => {
        e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          container?.querySelector('[data-action="submit-reply"]')?.click();
        } else if (e.key === 'Enter' && !e.shiftKey && input.tagName !== 'TEXTAREA') {
          e.preventDefault();
          container?.querySelector('[data-action="submit-reply"]')?.click();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          handleEscapeOnReplyInput(commentId, input);
        }
      });
    });

    const newAnchorInput = zonesLayer.querySelector('#omni-inline-new-comment-anchor');
    if (newAnchorInput && newAnchorInput.type === 'text') {
      isolateCommentInputEvents(newAnchorInput);
      newAnchorInput.addEventListener('input', () => {
        if (newCommentDraft) {
          newCommentDraft.draftAnchorText = newAnchorInput.value;
        }
      });
      newAnchorInput.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          handleEscapeOnNewCommentDraft(zonesLayer.querySelector('#omni-inline-new-comment-input'));
        }
      });
    }

    const newCommentInput = zonesLayer.querySelector('#omni-inline-new-comment-input');
    if (newCommentInput) {
      isolateCommentInputEvents(newCommentInput);
      const updateMathPreview = () => {
        const previewEl = zonesLayer.querySelector('#omni-new-math-preview');
        if (!previewEl) return;
        const val = newCommentInput.value || '';
        const hasMath = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\(.+?\\\)|(^|[^\\$])\$(?!\s)[^\n$]*?\S\$(?!\d)/.test(val);
        if (hasMath) {
          previewEl.innerHTML = renderCommentMarkdown(val);
          previewEl.hidden = false;
        } else {
          previewEl.innerHTML = '';
          previewEl.hidden = true;
        }
      };
      updateMathPreview();
      newCommentInput.addEventListener('input', () => {
        if (newCommentDraft) {
          newCommentDraft.draftText = newCommentInput.value;
        }
        updateMathPreview();
        syncZonePositions();
      });

      // Stylus Handwriting Math Pad wiring
      const hwPad = zonesLayer.querySelector('#omni-hw-pad');
      const hwLatexInput = zonesLayer.querySelector('#omni-hw-latex');
      const hwPreview = zonesLayer.querySelector('#omni-hw-preview');
      if (hwPad && hwLatexInput) {
        isolateCommentInputEvents(hwLatexInput);
        let hwStrokes = [];
        let activeHw = null;
        const renderHwStrokes = () => {
          hwPad.innerHTML = hwStrokes
            .map(s => {
              const d = s.points.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${(p.x * 320).toFixed(1)} ${(p.y * 110).toFixed(1)}`).join(' ');
              return `<path d="${d}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />`;
            })
            .join('');
        };
        const boxOf = arr => {
          let minX = 1, minY = 1, maxX = 0, maxY = 0;
          for (const s of arr) for (const p of s.points) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
          return { minX, minY, maxX, maxY, w: Math.max(0.001, maxX - minX), h: Math.max(0.001, maxY - minY), cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
        };
        const recognizeLocal = strokes => {
          if (!strokes.length) return '';
          const isH = s => { const b = boxOf([s]); return b.w > b.h * 3.2 && b.w > 0.03; };
          const isV = s => { const b = boxOf([s]); return b.h > b.w * 3.0 && b.h > 0.03; };
          const barIdx = strokes.findIndex(s => {
            if (!isH(s)) return false;
            const bb = boxOf([s]);
            return strokes.some(o => o !== s && boxOf([o]).cy < bb.minY) && strokes.some(o => o !== s && boxOf([o]).cy > bb.maxY);
          });
          if (barIdx !== -1) {
            const bb = boxOf([strokes[barIdx]]);
            const above = strokes.filter((s, idx) => idx !== barIdx && boxOf([s]).cy < bb.minY);
            const below = strokes.filter((s, idx) => idx !== barIdx && boxOf([s]).cy > bb.maxY);
            return `\\frac{${recognizeLocal(above)}}{${recognizeLocal(below)}}`;
          }
          const sorted = strokes.slice().sort((a, b) => boxOf([a]).minX - boxOf([b]).minX);
          const groups = [];
          for (const s of sorted) {
            const sb = boxOf([s]);
            const prev = groups[groups.length - 1];
            if (prev && Math.min(prev.box.maxX, sb.maxX) - Math.max(prev.box.minX, sb.minX) > -0.01) {
              prev.strokes.push(s);
              prev.box = boxOf(prev.strokes);
            } else {
              groups.push({ strokes: [s], box: sb });
            }
          }
          return groups.map(g => {
            if (g.strokes.length === 1) {
              if (isH(g.strokes[0])) return '-';
              if (isV(g.strokes[0])) return '1';
              return 'x';
            }
            if (g.strokes.length === 2) {
              if (isH(g.strokes[0]) && isH(g.strokes[1])) return '=';
              if (isH(g.strokes[0]) || isH(g.strokes[1])) return '+';
              return 'x';
            }
            return 'x';
          }).join(' ');
        };
        const syncHwPreview = () => {
          const tex = hwLatexInput.value.trim();
          if (hwPreview) {
            if (tex) {
              hwPreview.innerHTML = renderLatexMath(tex, false);
              hwPreview.hidden = false;
            } else {
              hwPreview.innerHTML = '';
              hwPreview.hidden = true;
            }
          }
        };
        hwPad.addEventListener('pointerdown', e => {
          e.preventDefault();
          e.stopPropagation();
          const r = hwPad.getBoundingClientRect();
          const pt = { x: Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 320))), y: Math.max(0, Math.min(1, (e.clientY - r.top) / (r.height || 110))) };
          activeHw = { points: [pt] };
          hwStrokes.push(activeHw);
          renderHwStrokes();
        });
        hwPad.addEventListener('pointermove', e => {
          if (!activeHw) return;
          const r = hwPad.getBoundingClientRect();
          activeHw.points.push({ x: Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 320))), y: Math.max(0, Math.min(1, (e.clientY - r.top) / (r.height || 110))) });
          renderHwStrokes();
        });
        const endHw = () => {
          if (!activeHw) return;
          activeHw = null;
          hwLatexInput.value = recognizeLocal(hwStrokes);
          syncHwPreview();
          syncZonePositions();
        };
        hwPad.addEventListener('pointerup', endHw);
        hwPad.addEventListener('pointercancel', endHw);
        hwLatexInput.addEventListener('input', syncHwPreview);
        zonesLayer.querySelector('[data-action="hw-undo"]')?.addEventListener('click', () => {
          hwStrokes.pop();
          renderHwStrokes();
          hwLatexInput.value = recognizeLocal(hwStrokes);
          syncHwPreview();
        });
        zonesLayer.querySelector('[data-action="hw-clear"]')?.addEventListener('click', () => {
          hwStrokes = [];
          renderHwStrokes();
          hwLatexInput.value = '';
          syncHwPreview();
        });
        zonesLayer.querySelector('[data-action="hw-insert"]')?.addEventListener('click', () => {
          const tex = hwLatexInput.value.trim();
          if (!tex) return;
          const sep = newCommentInput.value && !/\s$/.test(newCommentInput.value) ? ' ' : '';
          newCommentInput.value += `${sep}$${tex}$`;
          if (newCommentDraft) newCommentDraft.draftText = newCommentInput.value;
          updateMathPreview();
          const hwPanel = zonesLayer.querySelector('#omni-new-handwrite-panel');
          if (hwPanel) hwPanel.hidden = true;
          syncZonePositions();
        });
      }

      // Inline voice recorder button inside comment/note composer
      const voiceRecBtn = zonesLayer.querySelector('[data-action="voice-toggle-rec"]');
      const voicePreviewBox = zonesLayer.querySelector('#omni-new-voice-preview');
      const voiceAudioEl = zonesLayer.querySelector('#omni-voice-preview-audio');
      const voiceTimerEl = zonesLayer.querySelector('#omni-voice-timer');
      if (voiceRecBtn) {
        let mediaRec = null;
        let recStream = null;
        let recChunks = [];
        let recStart = 0;
        let recTimer = null;
        const formatDur = s => `${Math.floor(s / 60)}:${s % 60 < 10 ? '0' : ''}${s % 60}`;
        voiceRecBtn.addEventListener('click', async () => {
          if (hostVoiceRecording) {
            window.vscodeEvent?.emit('command', [
              'omnicomment.hostVoiceRecord',
              { action: 'stop', target: 'markdown', webviewId, uri: externalStore?.uri || documentUri }
            ]);
            return;
          }
          if (mediaRec && mediaRec.state !== 'inactive') {
            mediaRec.stop();
            return;
          }
          try {
            if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
              throw new Error('Webview microphone unavailable');
            }
            recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const mimeType = MediaRecorder.isTypeSupported?.('audio/webm') ? 'audio/webm' : 'audio/ogg';
            recChunks = [];
            recStart = Date.now();
            let transcript = '';
            let speechRec = null;
            const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
            if (SpeechRec) {
              try {
                speechRec = new SpeechRec();
                speechRec.lang = navigator.language || 'en-US';
                speechRec.continuous = true;
                speechRec.onresult = ev => {
                  for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
                    if (ev.results[i].isFinal && ev.results[i][0]) {
                      transcript += (transcript ? ' ' : '') + ev.results[i][0].transcript.trim();
                    }
                  }
                };
                speechRec.start();
              } catch { speechRec = null; }
            }
            mediaRec = new MediaRecorder(recStream, { mimeType });
            mediaRec.ondataavailable = ev => { if (ev.data && ev.data.size > 0) recChunks.push(ev.data); };
            mediaRec.onstop = async () => {
              if (speechRec) { try { speechRec.stop(); } catch {} }
              clearInterval(recTimer);
              if (recStream) recStream.getTracks().forEach(t => t.stop());
              const durationSec = Math.max(0.1, Number(((Date.now() - recStart) / 1000).toFixed(1)));
              const blob = new Blob(recChunks, { type: mimeType });
              const audioUrl = await new Promise(res => {
                const fr = new FileReader();
                fr.onloadend = () => res(String(fr.result || ''));
                fr.readAsDataURL(blob);
              });
              if (newCommentDraft) {
                newCommentDraft.voice = { audioUrl, mimeType, durationSec, ...(transcript ? { transcript } : {}) };
              }
              if (voicePreviewBox) voicePreviewBox.hidden = false;
              if (voiceAudioEl) voiceAudioEl.src = audioUrl;
              voiceRecBtn.textContent = '🎙';
              syncZonePositions();
            };
            mediaRec.start();
            voiceRecBtn.textContent = '⏹';
            if (voicePreviewBox) voicePreviewBox.hidden = false;
            recTimer = setInterval(() => {
              if (voiceTimerEl) voiceTimerEl.textContent = formatDur(Math.floor((Date.now() - recStart) / 1000));
            }, 250);
          } catch {
            if (window.vscodeEvent) {
              if (voicePreviewBox) voicePreviewBox.hidden = false;
              if (voiceTimerEl) voiceTimerEl.textContent = 'Starting mic...';
              window.vscodeEvent.emit('command', [
                'omnicomment.hostVoiceRecord',
                { action: 'start', target: 'markdown', webviewId, uri: externalStore?.uri || documentUri }
              ]);
            } else {
              if (voicePreviewBox) voicePreviewBox.hidden = false;
              if (voiceTimerEl) voiceTimerEl.textContent = 'Mic unavailable';
            }
          }
        });
      }
      newCommentInput.addEventListener('keydown', e => {
        e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          zonesLayer.querySelector('[data-action="submit-new-comment"]')?.click();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          handleEscapeOnNewCommentDraft(newCommentInput);
        }
      });
    }

    if (activeEditCommentId) {
      const editInput = zonesLayer.querySelector(
        `#omni-edit-input-${CSS.escape(activeEditCommentId)}`
      );
      if (editInput) {
        isolateCommentInputEvents(editInput);
        editInput.addEventListener('input', () => {
          if (activeEditCommentId) {
            draftEditTexts.set(activeEditCommentId, editInput.value);
          }
          syncZonePositions();
        });
        editInput.addEventListener('keydown', e => {
          e.stopPropagation();
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            zonesLayer.querySelector('[data-action="save-edit"]')?.click();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            const cid = activeEditCommentId;
            if (cid) {
              draftEditTexts.delete(cid);
            }
            activeEditCommentId = null;
            renderInlineZones();
          }
        });
      }
    }
  }

  // Invariant: Stops keyboard, clipboard, and pointer events inside comment inputs from bubbling to Vditor or window.
  // Why: Vditor's contenteditable and window shortcut listeners intercept keystrokes and paste events if they bubble up.
  // Example: Typing or pressing Ctrl+V in #omni-inline-new-comment-input stays inside the textarea without triggering Vditor.
  function isolateCommentInputEvents(inputEl) {
    if (!inputEl) return;
    const stopBubble = e => {
      e.stopPropagation();
    };
    for (const evt of [
      'mousedown',
      'mouseup',
      'click',
      'dblclick',
      'keyup',
      'keypress',
      'beforeinput',
      'input',
      'paste',
      'cut',
      'copy',
      'compositionstart',
      'compositionupdate',
      'compositionend'
    ]) {
      inputEl.addEventListener(evt, stopBubble);
    }
  }

  // Invariant: Returns true when the active DOM element is an editable input or textarea inside zonesLayer.
  // Why: Prevents background Vditor DOM mutations from re-rendering zonesLayer while the user is typing a comment.
  // Example: isCommentInputFocused() => true when #omni-inline-new-comment-input has focus.
  function isCommentInputFocused() {
    const active = document.activeElement;
    if (!active || !zonesLayer.contains(active)) return false;
    return active.tagName === 'TEXTAREA' || active.tagName === 'INPUT';
  }

  // Invariant: Pressing Esc on a new comment draft dismisses it if empty, or hides it while keeping typed text if non-empty.
  // Why: Prevents losing unposted comment text when the user presses Esc to hide the comment box.
  // Example: User types "check bounds" and presses Esc -> newCommentDraft.collapsed = true, draftText = "check bounds".
  function handleEscapeOnNewCommentDraft(inputEl) {
    if (!newCommentDraft) return;
    const rawText = inputEl ? inputEl.value : (newCommentDraft.draftText || '');
    if (rawText.trim().length > 0) {
      newCommentDraft.draftText = rawText;
      newCommentDraft.collapsed = true;
    } else {
      newCommentDraft = null;
    }
    renderInlineZones();
  }

  // Invariant: Pressing Esc inside a thread reply composer hides (collapses) the thread and preserves any unposted reply text.
  // Why: Existing threads already have text, and any typed reply draft should remain intact when the thread is reopened.
  // Example: User types "agreed" in reply box and presses Esc -> draftReplyTexts keeps "agreed", collapsedComments adds commentId.
  function handleEscapeOnReplyInput(commentId, inputEl) {
    if (!commentId) return;
    const rawText = inputEl ? inputEl.value : (draftReplyTexts.get(commentId) || '');
    if (rawText.trim().length > 0) {
      draftReplyTexts.set(commentId, rawText);
      activeReplyCommentId = commentId;
    } else {
      draftReplyTexts.delete(commentId);
      if (activeReplyCommentId === commentId) {
        activeReplyCommentId = null;
        activeReplyTargetId = null;
      }
    }
    collapsedComments.add(commentId);
    renderInlineZones();
  }

  function renderInlineZones() {
    const root = document.getElementById('vditor');
    const contentRoot = getContentRoot();
    if (!root || !contentRoot) return;

    root.querySelectorAll('[data-omni-zone]').forEach(el => {
      el.removeAttribute('data-omni-zone');
    });

    const blockZoneMap = new Map();
    const fallbackBlock = getFallbackBlock(contentRoot);

    const sortedItems = [...commentRanges].sort((a, b) => {
      const lineDiff =
        (a.comment.anchor?.startLine ?? 0) - (b.comment.anchor?.startLine ?? 0);
      if (lineDiff !== 0) return lineDiff;
      return (
        (a.comment.anchor?.startChar ?? 0) - (b.comment.anchor?.startChar ?? 0)
      );
    });

    for (const item of sortedItems) {
      const targetBlock = item.blockEl || fallbackBlock;
      if (!targetBlock) continue;
      if (!blockZoneMap.has(targetBlock)) {
        blockZoneMap.set(targetBlock, { comments: [], hasNewDraft: false });
      }
      blockZoneMap.get(targetBlock).comments.push(item);
    }

    const focusedInputEl = isCommentInputFocused() ? document.activeElement : null;
    const focusedInputId = focusedInputEl ? focusedInputEl.id : '';
    const focusedSelectionStart =
      focusedInputEl && typeof focusedInputEl.selectionStart === 'number'
        ? focusedInputEl.selectionStart
        : null;
    const focusedSelectionEnd =
      focusedInputEl && typeof focusedInputEl.selectionEnd === 'number'
        ? focusedInputEl.selectionEnd
        : null;

    const existingNewInput = zonesLayer.querySelector('#omni-inline-new-comment-input');
    if (existingNewInput && newCommentDraft) {
      newCommentDraft.draftText = existingNewInput.value;
    }
    const existingAnchorInput = zonesLayer.querySelector('#omni-inline-new-comment-anchor');
    if (existingAnchorInput && existingAnchorInput.type === 'text' && newCommentDraft) {
      newCommentDraft.draftAnchorText = existingAnchorInput.value;
    }
    zonesLayer.querySelectorAll('.omni-inline-reply-input').forEach(inp => {
      const cid = inp.getAttribute('data-comment-id');
      if (cid) {
        draftReplyTexts.set(cid, inp.value);
      }
    });
    if (activeEditCommentId) {
      const existingEditInput = zonesLayer.querySelector(
        `#omni-edit-input-${CSS.escape(activeEditCommentId)}`
      );
      if (existingEditInput) {
        draftEditTexts.set(activeEditCommentId, existingEditInput.value);
      }
    }

    if (newCommentDraft && !newCommentDraft.collapsed) {
      const draftBlock =
        (newCommentDraft.blockEl && newCommentDraft.blockEl.isConnected
          ? newCommentDraft.blockEl
          : null) ||
        findBlockForAnchorText(
          newCommentDraft.anchorText,
          contentRoot,
          newCommentDraft.occurrenceIndex || 0
        ) ||
        fallbackBlock;
      if (draftBlock) {
        newCommentDraft.blockEl = draftBlock;
        if (!blockZoneMap.has(draftBlock)) {
          blockZoneMap.set(draftBlock, { comments: [], hasNewDraft: false });
        }
        blockZoneMap.get(draftBlock).hasNewDraft = true;
      }
    }

    zonesLayer.replaceChildren();
    activeZones = [];

    // Invariant: Returns true when an inline composer, editor, or config popover is open inside zonesLayer.
    // Why: Prevents Vditor's window focus handler (bve -> j1 -> Sve) from stealing focus back to the document.
    // Example: hasOpenInteractiveZoneState() => true when editing a comment or configuring the comment box.
    const hasOpenComposer = Boolean(
      (newCommentDraft && !newCommentDraft.collapsed) ||
        activeReplyCommentId ||
        activeEditCommentId ||
        activeConfigPopoverZoneId
    );
    if (hasOpenComposer) {
      ensureVditorRange();
      cleanupTableEditorArtifacts(root);
      const focusGuard = document.createElement('span');
      focusGuard.className = 'vditor-sponsor-popup';
      focusGuard.style.display = 'none';
      focusGuard.setAttribute('aria-hidden', 'true');
      zonesLayer.appendChild(focusGuard);
    }

    let zoneCounter = 0;
    for (const [blockEl, group] of blockZoneMap.entries()) {
      const visibleComments = group.comments.filter(
        item => !collapsedComments.has(item.comment.id)
      );
      const isZoneVisible = visibleComments.length > 0 || group.hasNewDraft;

      if (!isZoneVisible) {
        blockEl.removeAttribute('data-omni-zone');
        continue;
      }

      const zoneId = `omni-zone-${zoneCounter++}`;
      blockEl.setAttribute('data-omni-zone', zoneId);

      const zoneHasOpenPopover = Boolean(
        activeConfigPopoverZoneId &&
          (visibleComments.some(item => item.comment.id === activeConfigPopoverZoneId) ||
            (group.hasNewDraft && activeConfigPopoverZoneId === 'new-comment'))
      );

      const zoneEl = document.createElement('div');
      zoneEl.className = `omni-inline-zone${zoneHasOpenPopover ? ' has-open-popover' : ''}`;
      zoneEl.setAttribute('data-zone-id', zoneId);

      const threadsHtml = visibleComments
        .map(item => renderThreadHtml(item.comment))
        .join('');
      const draftHtml = group.hasNewDraft
        ? renderNewCommentDraftHtml(newCommentDraft)
        : '';

      zoneEl.innerHTML = `
        <div class="omni-inline-zone__arrow"></div>
        <div class="omni-inline-zone__stack">
          ${threadsHtml}
          ${draftHtml}
        </div>
      `;

      zonesLayer.appendChild(zoneEl);
      activeZones.push({
        zoneId,
        blockEl,
        zoneEl,
        anchorRange: visibleComments[0]?.range || null,
        isVisible: true
      });
    }

    bindZoneEvents();
    if (focusedInputId) {
      const restoredEl = zonesLayer.querySelector(`#${CSS.escape(focusedInputId)}`);
      if (restoredEl && typeof restoredEl.focus === 'function') {
        restoredEl.focus({ preventScroll: true });
        if (
          typeof focusedSelectionStart === 'number' &&
          typeof focusedSelectionEnd === 'number' &&
          typeof restoredEl.setSelectionRange === 'function'
        ) {
          try {
            restoredEl.setSelectionRange(focusedSelectionStart, focusedSelectionEnd);
          } catch {
            // Ignore selection restoration errors on unsupported input types
          }
        }
      }
    }
    syncZonePositions();
    requestAnimationFrame(syncZonePositions);
  }

  // Invariant: Resolves an inline element (code, strong, em, b, i) only when the comment spans that single element.
  // Why: Prevents applying outline boxes to Vditor IR wrapper spans or entire bold/code nodes when only a substring is commented.
  // Example: resolveDirectInlineHighlightElement(startPos, endPos, 9, root) => <code>HloBuffer</code>; partial match => null.
  function resolveDirectInlineHighlightElement(startPos, endPos, matchedLen, contentRoot) {
    if (!startPos?.node || !endPos?.node || !contentRoot) return null;
    const selector = 'code, strong, em, b, i';
    const startInline = startPos.node.parentElement?.closest(selector);
    const endInline = endPos.node.parentElement?.closest(selector);
    if (!startInline || startInline !== endInline) return null;
    if (!contentRoot.contains(startInline) || startInline.closest('pre')) return null;
    const cleanInlineText = extractCleanElementText(startInline);
    if (!cleanInlineText || matchedLen < cleanInlineText.length) return null;
    return startInline;
  }

  // Invariant: Converts 0-based (line, character) coordinates into a clamped character offset in text.
  // Why: Maps comment.anchor.startLine/startChar to a character offset in Markdown for occurrence disambiguation.
  // Example: lineCharToOffset("ab\ncd", 1, 1) => 4.
  function lineCharToOffset(text, line, character) {
    if (!text || typeof line !== 'number' || line < 0) return 0;
    const lines = text.split('\n');
    let offset = 0;
    for (let i = 0; i < line && i < lines.length; i++) {
      offset += lines[i].length + 1;
    }
    offset += Math.max(0, character || 0);
    return Math.min(offset, text.length);
  }

  // Invariant: Selects the occurrence of needle in haystack that aligns with comment.anchor.startLine/startChar.
  // Why: When two comments in a document or numbered list share or repeat a substring, indexOf(needle) would pin both to the first match.
  // Example: findBestDomMatchIndex(domMap.text, "sorCore kern", commentAtLine25, searchableMd, normMd) => match index on line 25.
  function findBestDomMatchIndex(haystack, needle, comment, searchableMd, normMdMap) {
    const matches = collectAllSubstringIndices(haystack, needle);
    if (matches.length === 0) return -1;
    if (matches.length === 1) return matches[0];
    const startLine = comment?.anchor?.startLine;
    if (typeof startLine !== 'number' || !searchableMd) {
      return matches[0];
    }
    const targetMdOffset = lineCharToOffset(
      searchableMd,
      startLine,
      comment?.anchor?.startChar || 0
    );
    const normNeedle = buildNormalizedMarkdownMap(needle).value;
    if (normNeedle && normMdMap?.value) {
      const normMatches = collectAllSubstringIndices(
        normMdMap.value.toLowerCase(),
        normNeedle.toLowerCase()
      );
      if (normMatches.length > 0) {
        let bestK = 0;
        let bestDist = Infinity;
        for (let k = 0; k < normMatches.length; k++) {
          const mdOff = normMdMap.offsets[normMatches[k]] ?? 0;
          const dist = Math.abs(mdOff - targetMdOffset);
          if (dist < bestDist) {
            bestDist = dist;
            bestK = k;
          }
        }
        if (bestK < matches.length) {
          return matches[bestK];
        }
      }
    }
    const targetRatio = targetMdOffset / Math.max(1, searchableMd.length);
    let bestIdx = matches[0];
    let bestRatioDiff = Infinity;
    for (const idx of matches) {
      const ratioDiff = Math.abs(idx / Math.max(1, haystack.length) - targetRatio);
      if (ratioDiff < bestRatioDiff) {
        bestRatioDiff = ratioDiff;
        bestIdx = idx;
      }
    }
    return bestIdx;
  }

  // Invariant: Attempts a prefix or suffix match (>= 24 chars) when the full anchor text was partially edited or truncated.
  // Why: Keeps comments attached to their target numbered list item instead of falling back to the top-of-document heading.
  // Example: findPartialDomMatch(lower, "MSA's constraints ...: file.cc:833-847", ...) => { matchIdx, matchedSearchLen }.
  function findPartialDomMatch(normDomLower, searchNorm, comment, searchableMd, normMdMap) {
    if (!searchNorm || searchNorm.length < 24) {
      return { matchIdx: -1, matchedSearchLen: 0 };
    }
    const sliceLen = Math.min(56, Math.max(24, Math.floor(searchNorm.length * 0.5)));
    const prefix = searchNorm.slice(0, sliceLen).trim();
    if (prefix.length >= 20) {
      const idx = findBestDomMatchIndex(
        normDomLower,
        prefix.toLowerCase(),
        comment,
        searchableMd,
        normMdMap
      );
      if (idx !== -1) return { matchIdx: idx, matchedSearchLen: prefix.length };
    }
    const suffix = searchNorm.slice(-sliceLen).trim();
    if (suffix.length >= 20) {
      const idx = findBestDomMatchIndex(
        normDomLower,
        suffix.toLowerCase(),
        comment,
        searchableMd,
        normMdMap
      );
      if (idx !== -1) return { matchIdx: idx, matchedSearchLen: suffix.length };
    }
    return { matchIdx: -1, matchedSearchLen: 0 };
  }

  // Invariant: Resolves the best DOM text match index and length for a comment across raw, normalized, wrapped, and partial tiers.
  // Why: Separates pure DOM match resolution from highlight/zone DOM mutation in refreshHighlights.
  // Example: resolveCommentDomMatch(comment, domMap, normDomLower, searchableMd, normMdMap) => { matchIdx: 412, matchedSearchLen: 16 }.
  function resolveCommentDomMatch(comment, domMap, normDomLower, searchableMd, normMdMap) {
    const rawAnchor = (comment.anchor?.text || '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\u00A0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const searchNorm = stripMarkdownSyntax(comment.anchor?.text || '');
    if (rawAnchor) {
      const idx = findBestDomMatchIndex(domMap.text, rawAnchor, comment, searchableMd, normMdMap);
      if (idx !== -1) return { matchIdx: idx, matchedSearchLen: rawAnchor.length };
    }
    if (searchNorm) {
      const idx = findBestDomMatchIndex(domMap.text, searchNorm, comment, searchableMd, normMdMap);
      if (idx !== -1) return { matchIdx: idx, matchedSearchLen: searchNorm.length };
      const lowerIdx = findBestDomMatchIndex(
        normDomLower,
        searchNorm.toLowerCase(),
        comment,
        searchableMd,
        normMdMap
      );
      if (lowerIdx !== -1) return { matchIdx: lowerIdx, matchedSearchLen: searchNorm.length };
      const wrappedVariants = [
        `**${searchNorm}**`,
        `\`${searchNorm}\``,
        `*${searchNorm}*`,
        `_${searchNorm}_`,
        `__${searchNorm}__`
      ];
      for (const variant of wrappedVariants) {
        const vIdx = findBestDomMatchIndex(domMap.text, variant, comment, searchableMd, normMdMap);
        if (vIdx !== -1) return { matchIdx: vIdx, matchedSearchLen: variant.length };
      }
    }
    if (rawAnchor) {
      const rawLowerIdx = findBestDomMatchIndex(
        normDomLower,
        rawAnchor.toLowerCase(),
        comment,
        searchableMd,
        normMdMap
      );
      if (rawLowerIdx !== -1) return { matchIdx: rawLowerIdx, matchedSearchLen: rawAnchor.length };
    }
    return findPartialDomMatch(normDomLower, searchNorm, comment, searchableMd, normMdMap);
  }

  // Invariant: Records block and gutter-chip counts for every active comment, including resolved ones.
  // Why: Resolved comments still render inline cards; omitting them from gutterTargetsMap removes their 💬 chip so they cannot be hidden/reopened from the gutter.
  // Example: recordBlockAndGutterCounts(blockCounts, gutterTargetsMap, blockEl, gutterTargetEl) increments both maps.
  function recordBlockAndGutterCounts(blockCounts, gutterTargetsMap, blockEl, gutterTargetEl) {
    if (blockEl) {
      blockCounts.set(blockEl, (blockCounts.get(blockEl) || 0) + 1);
    }
    if (gutterTargetEl) {
      gutterTargetsMap.set(
        gutterTargetEl,
        (gutterTargetsMap.get(gutterTargetEl) || 0) + 1
      );
    }
  }

  function refreshHighlights(markdownContent) {
    const root = document.getElementById('vditor');
    const contentRoot = getContentRoot();
    if (!root || !contentRoot) return;

    hideStorageBlocks(root);

    if (typeof markdownContent === 'string' && !externalStore) {
      const span = findCommentBlockSpan(markdownContent);
      if (span) {
        latestSerializedBlock = span.blockText;
      }
    }

    const md =
      typeof markdownContent === 'string'
        ? markdownContent
        : getMarkdownValue?.() || '';
    activeComments = loadCommentsFor(md);
    if (activeComments.length > 0 && activeComments[0].author) {
      cachedAuthor = activeComments[0].author;
    }

    root.querySelectorAll('[data-omni-comments]').forEach(el => {
      el.removeAttribute('data-omni-comments');
    });
    root.querySelectorAll('[data-omni-inline-highlight]').forEach(el => {
      el.removeAttribute('data-omni-inline-highlight');
    });

    commentRanges = [];
    const fallbackBlock = getFallbackBlock(contentRoot);

    if (activeComments.length > 0) {
      const domMap = buildDomTextMap(contentRoot);
      const normDomLower = domMap.text.toLowerCase();
      const mdSpan = findCommentBlockSpan(md);
      const searchableMd = mdSpan
        ? md.substring(0, mdSpan.startIdx) + md.substring(mdSpan.endIdx)
        : md;
      const normMdMap = buildNormalizedMarkdownMap(searchableMd);

      const normalHighlightRanges = [];
      const focusedHighlightRanges = [];
      const blockCounts = new Map();
      const gutterTargetsMap = new Map();

      for (const comment of activeComments) {
        if (comment.resolved && commentBoxConfig.showResolved === false) {
          continue;
        }
        const { matchIdx, matchedSearchLen } = resolveCommentDomMatch(
          comment,
          domMap,
          normDomLower,
          searchableMd,
          normMdMap
        );

        if (matchIdx !== -1 && matchedSearchLen > 0) {
          const startPos = domMap.positions[matchIdx];
          const endPos = domMap.positions[matchIdx + matchedSearchLen - 1];
          if (startPos && endPos) {
            try {
              const range = new Range();
              range.setStart(startPos.node, startPos.offset);
              range.setEnd(
                endPos.node,
                Math.min((endPos.node.nodeValue || '').length, endPos.offset + 1)
              );

              const blockEl =
                resolveBlockElement(startPos.node, contentRoot) || fallbackBlock;
              const gutterTargetEl = resolveGutterTargetElement(range, blockEl);
              commentRanges.push({ comment, range, blockEl, gutterTargetEl });
              recordBlockAndGutterCounts(blockCounts, gutterTargetsMap, blockEl, gutterTargetEl);

              // Only highlight text for unresolved comments; when resolved, clear highlight
              if (!comment.resolved) {
                const isFocused = comment.id === focusedCommentId;
                if (isFocused) {
                  focusedHighlightRanges.push(range);
                } else {
                  normalHighlightRanges.push(range);
                }

                const inlineParent = resolveDirectInlineHighlightElement(
                  startPos,
                  endPos,
                  matchedSearchLen,
                  contentRoot
                );
                if (inlineParent) {
                  inlineParent.setAttribute(
                    'data-omni-inline-highlight',
                    isFocused ? 'focused' : 'normal'
                  );
                }
              }
              continue;
            } catch {
              // Fall through to block fallback
            }
          }
        }

        if (fallbackBlock) {
          const gutterTargetEl = resolveGutterTargetElement(null, fallbackBlock);
          commentRanges.push({
            comment,
            range: null,
            blockEl: fallbackBlock,
            gutterTargetEl
          });
          recordBlockAndGutterCounts(
            blockCounts,
            gutterTargetsMap,
            fallbackBlock,
            gutterTargetEl
          );
        }
      }

      for (const [targetEl, count] of gutterTargetsMap.entries()) {
        targetEl.setAttribute('data-omni-comments', String(count));
      }
      for (const [blockEl, count] of blockCounts.entries()) {
        blockEl.setAttribute('data-omni-comments', String(count));
      }
      activeBlockCounts = blockCounts;
      activeGutterTargets = gutterTargetsMap;

      if (window.CSS && CSS.highlights && window.Highlight) {
        if (normalHighlightRanges.length > 0) {
          CSS.highlights.set(
            'omni-comment',
            new Highlight(...normalHighlightRanges)
          );
        } else {
          CSS.highlights.delete('omni-comment');
        }
        if (focusedHighlightRanges.length > 0) {
          CSS.highlights.set(
            'omni-comment-focused',
            new Highlight(...focusedHighlightRanges)
          );
        } else {
          CSS.highlights.delete('omni-comment-focused');
        }
      }
    } else {
      activeBlockCounts = new Map();
      activeGutterTargets = new Map();
      root.querySelectorAll('[data-omni-inline-highlight]').forEach(el => {
        el.removeAttribute('data-omni-inline-highlight');
      });
      if (window.CSS && CSS.highlights) {
        CSS.highlights.delete('omni-comment');
        CSS.highlights.delete('omni-comment-focused');
      }
    }

    renderInlineZones();
  }

  function findMatchingItemsAtPoint(clientX, clientY) {
    const matched = [];
    for (const item of commentRanges) {
      if (!item.range || item.comment.resolved) continue;
      const rects = item.range.getClientRects();
      for (const rect of rects) {
        if (
          clientX >= rect.left - 4 &&
          clientX <= rect.right + 4 &&
          clientY >= rect.top - 4 &&
          clientY <= rect.bottom + 4
        ) {
          matched.push(item);
          break;
        }
      }
    }
    return matched;
  }

  // Invariant: Returns true when a click target is outside the open configuration popover and its trigger button.
  // Why: Clicking anywhere outside the open comment box configuration popover should dismiss it cleanly.
  // Example: shouldDismissConfigPopoverOnClick(paragraphEl) => true when activeConfigPopoverZoneId is set.
  function shouldDismissConfigPopoverOnClick(target) {
    if (!activeConfigPopoverZoneId) return false;
    if (!(target instanceof Element)) return true;
    if (target.closest('.omni-config-popover')) return false;
    if (target.closest('[data-action="configure-comment-box"]')) return false;
    return true;
  }

  // Invariant: Toggles the collapsed state of all comment threads in the active Markdown document.
  // Why: Supports the editor title bar's Collapse/Expand All Comments button in Markdown custom editor mode.
  // Example: toggleCollapseAllComments() collapses all threads if any are expanded, or expands all if all are collapsed.
  function toggleCollapseAllComments() {
    if (activeComments.length === 0) return;
    const allCollapsed = activeComments.every(c => collapsedComments.has(c.id));
    if (allCollapsed) {
      collapsedComments.clear();
    } else {
      for (const c of activeComments) {
        collapsedComments.add(c.id);
      }
    }
    renderInlineZones();
  }

  // Invariant: Returns true when the click target is inside an OmniComment UI overlay layer.
  // Why: Prevents clicks inside inline comment zones, selection chip, or gutter chips from triggering document-level comment toggles.
  // Example: isInsideAnnotationOverlay(zonesLayerChild) => true.
  function isInsideAnnotationOverlay(target) {
    if (!target) return false;
    if (zonesLayer.contains(target) || selectionChipBar.contains(target)) {
      return true;
    }
    return Boolean(gutterLayer && gutterLayer.contains(target));
  }

  document.addEventListener('click', e => {
    if (shouldDismissConfigPopoverOnClick(e.target)) {
      activeConfigPopoverZoneId = null;
      renderInlineZones();
    }
    if (isInsideAnnotationOverlay(e.target)) {
      return;
    }
    if (hasNonEmptyContentSelection(document.getSelection(), getContentRoot())) {
      return;
    }

    const targetEl =
      e.target instanceof Element
        ? e.target.closest('[data-omni-comments]')
        : null;
    if (targetEl) {
      const blockRect = targetEl.getBoundingClientRect();
      const isGutterClick =
        !e.isTrusted ||
        (e.clientX === 0 && e.clientY === 0) ||
        e.clientX <= blockRect.left + 8;
      if (isGutterClick) {
        toggleCommentsForTarget(targetEl, commentRanges);
        return;
      }
    }

    const matches = findMatchingItemsAtPoint(e.clientX, e.clientY);
    if (matches.length > 0) {
      const cid = matches[0].comment.id;
      if (focusedCommentId === cid && !collapsedComments.has(cid)) {
        collapsedComments.add(cid);
      } else {
        focusedCommentId = cid;
        collapsedComments.delete(cid);
      }
      renderInlineZones();
    }
  });

  // Invariant: Returns true when the keyboard event is Ctrl+Enter, Cmd+Enter, or Ctrl+Shift+Enter / Cmd+Shift+Enter.
  // Why: Vditor binds Mod+Enter (insertLineAfter) and Mod+Shift+Enter (insertLineBefore) to h7(), which mutates <table data-block="0">.
  // Example: isCommentShortcutKeydown({ ctrlKey: true, key: 'Enter', altKey: false }) => true.
  function isCommentShortcutKeydown(e) {
    if (e.key !== 'Enter' || e.altKey) return false;
    return Boolean(e.ctrlKey || e.metaKey);
  }

  // Invariant: Intercepts Ctrl+Enter and Ctrl+Shift+Enter in capture phase before Vditor's table/block h7() handler runs.
  // Why: Pressing Ctrl+Enter or Ctrl+Shift+Enter inside a table cell otherwise inserts a paragraph after/before the table and loses cell selection.
  // Example: Selecting <td><code>HloBuffer</code></td> and pressing Ctrl+Enter opens the comment composer without mutating the table.
  document.addEventListener(
    'keydown',
    e => {
      if (!isCommentShortcutKeydown(e)) return;
      if (isCommentInputFocused()) {
        e.preventDefault();
        e.stopPropagation();
        submitFocusedCommentInputIfReady('', null);
        return;
      }
      const contentRoot = getContentRoot();
      const selection = document.getSelection();
      if (contentRoot && selection?.anchorNode && contentRoot.contains(selection.anchorNode)) {
        e.preventDefault();
        e.stopPropagation();
        openAddCommentComposer();
      }
    },
    true
  );

  // Invariant: Pressing Esc anywhere in the Markdown document dismisses an empty draft or hides an active draft/thread.
  // Why: Ensures Esc works consistently even when focus is on a comment card header or outside the textarea.
  // Example: Pressing Esc while a comment thread is expanded collapses it; pressing Esc with typed draft hides it.
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (activeConfigPopoverZoneId) {
      e.preventDefault();
      activeConfigPopoverZoneId = null;
      renderInlineZones();
      return;
    }
    if (newCommentDraft && !newCommentDraft.collapsed) {
      e.preventDefault();
      const inputEl = zonesLayer.querySelector('#omni-inline-new-comment-input');
      handleEscapeOnNewCommentDraft(inputEl);
      return;
    }
    if (focusedCommentId && !collapsedComments.has(focusedCommentId)) {
      e.preventDefault();
      collapsedComments.add(focusedCommentId);
      renderInlineZones();
      return;
    }
    const anyExpanded = activeComments.some(c => !collapsedComments.has(c.id));
    if (anyExpanded) {
      e.preventDefault();
      activeComments.forEach(c => collapsedComments.add(c.id));
      renderInlineZones();
    }
  });

  function updateSelectionChip() {
    const selection = document.getSelection();
    const contentRoot = getContentRoot();
    if (!hasNonEmptyContentSelection(selection, contentRoot)) {
      selectionChipBar.hidden = true;
      return;
    }
    const text = extractCleanSelectionText(selection);
    if (!text) {
      selectionChipBar.hidden = true;
      return;
    }
    const blockEl = resolveBlockElement(selection.anchorNode, contentRoot);
    const range = selection.getRangeAt(0);
    const occurrenceIndex = resolveDomOccurrenceIndex(text, blockEl, range, contentRoot);
    lastKnownSelection = { text, blockEl, occurrenceIndex };
    let rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      const clientRects = range.getClientRects();
      if (clientRects && clientRects.length > 0) {
        rect = clientRects[0];
      }
    }
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      selectionChipBar.hidden = true;
      return;
    }
    selectionChipBar.hidden = false;
    const top = Math.max(44, rect.top - 36);
    const left = Math.min(
      window.innerWidth - 260,
      Math.max(12, rect.right - 30)
    );
    selectionChipBar.style.top = `${top}px`;
    selectionChipBar.style.left = `${left}px`;
  }

  document.addEventListener('mouseup', () => {
    setTimeout(updateSelectionChip, 30);
  });
  document.addEventListener('keyup', () => {
    setTimeout(updateSelectionChip, 30);
  });
  let selectionChangeTimer = null;
  document.addEventListener('selectionchange', () => {
    if (selectionChangeTimer) clearTimeout(selectionChangeTimer);
    selectionChangeTimer = setTimeout(updateSelectionChip, 40);
  });

  document.addEventListener('scroll', syncZonePositions, true);
  window.addEventListener('resize', syncZonePositions);

  const rootEl = document.getElementById('vditor');
  if (rootEl && window.ResizeObserver) {
    const ro = new ResizeObserver(() => {
      syncZonePositions();
    });
    ro.observe(rootEl);
  }

  if (rootEl && window.MutationObserver) {
    let modeDebounceTimer = null;
    const mo = new MutationObserver(mutations => {
      let shouldRefresh = false;
      for (const m of mutations) {
        if (
          m.type === 'attributes' &&
          (m.attributeName === 'class' || m.attributeName === 'style')
        ) {
          const target = m.target;
          if (
            target &&
            (target.classList?.contains('vditor-wysiwyg') ||
              target.classList?.contains('vditor-ir') ||
              target.classList?.contains('vditor-sv') ||
              target.id === 'vditor')
          ) {
            shouldRefresh = true;
            break;
          }
        } else if (m.type === 'childList') {
          const target = m.target;
          if (
            target &&
            !zonesLayer.contains(target) &&
            !(gutterLayer && gutterLayer.contains(target)) &&
            target.id !== 'omni-inline-zones-layer' &&
            target.id !== 'omni-gutter-layer'
          ) {
            shouldRefresh = true;
            break;
          }
        }
      }
      if (shouldRefresh) {
        if (modeDebounceTimer) clearTimeout(modeDebounceTimer);
        modeDebounceTimer = setTimeout(() => {
          if (isCommentInputFocused()) {
            syncZonePositions();
            return;
          }
          refreshHighlights();
          syncZonePositions();
        }, 80);
      }
    });
    mo.observe(rootEl, {
      attributes: true,
      attributeFilter: ['class', 'style'],
      childList: true,
      subtree: true
    });
  }

  function focusCommentById(commentId, anchorText) {
    focusedCommentId = commentId;
    collapsedComments.delete(commentId);
    refreshHighlights();

    let targetItem = commentRanges.find(item => item.comment.id === commentId);
    if (!targetItem && anchorText) {
      const norm = stripMarkdownSyntax(anchorText);
      targetItem = commentRanges.find(
        item => stripMarkdownSyntax(item.comment.anchor?.text || '') === norm
      );
    }
    if (targetItem && targetItem.blockEl) {
      targetItem.blockEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(syncZonePositions, 100);
    }
  }

  function getInlineState() {
    const contentRoot = getContentRoot();
    const threadElsMap = new Map();
    zonesLayer.querySelectorAll('.omni-inline-thread[data-comment-id]').forEach(el => {
      const cid = el.getAttribute('data-comment-id');
      if (cid) {
        threadElsMap.set(cid, el);
      }
    });

    syncZonePositions();
    const threads = activeComments.map(comment => {
      const el = threadElsMap.get(comment.id);
      const isCollapsed = collapsedComments.has(comment.id);
      const isHidden =
        isCollapsed ||
        !el ||
        el.offsetParent === null ||
        window.getComputedStyle(el).display === 'none';
      const zoneEl =
        el?.closest('.omni-inline-zone[data-zone-id]') ||
        el?.closest('[data-zone-id]');
      const zoneId = zoneEl?.getAttribute('data-zone-id');
      const matchedZone = activeZones.find(z => z.zoneId === zoneId);
      const blockEl =
        matchedZone?.blockEl ||
        (zoneId
          ? document.querySelector(`[data-omni-zone="${CSS.escape(zoneId)}"]`)
          : null);
      const blockRect = blockEl ? blockEl.getBoundingClientRect() : null;
      const threadRect = el ? el.getBoundingClientRect() : null;

      return {
        commentId: comment.id,
        isCollapsed,
        isHidden,
        isResolved: Boolean(comment.resolved),
        isEditing: activeEditCommentId === comment.id,
        isConfigOpen: activeConfigPopoverZoneId === comment.id,
        text: el ? (el.textContent || '') : (comment.content || ''),
        content: comment.content || '',
        replyCount: el
          ? el.querySelectorAll('.omni-inline-item--reply').length
          : (comment.replies || []).length,
        hasReplyBox: el
          ? Boolean(
              el.querySelector(
                '.omni-inline-reply-container, .omni-inline-reply-input, .omni-inline-reply-trigger, [data-action="open-reply"]'
              )
            )
          : false,
        isBelowBlock: Boolean(
          blockRect && threadRect && !isHidden && threadRect.top >= blockRect.bottom - 2
        )
      };
    });

    return {
      zoneCount: activeZones.length,
      totalZoneCount: activeZones.length,
      threadCount: threads.length,
      visibleThreadCount: threads.filter(t => !t.isHidden).length,
      hasNewDraft: Boolean(newCommentDraft && !newCommentDraft.collapsed),
      hasHiddenDraft: Boolean(newCommentDraft && newCommentDraft.collapsed),
      draftText: newCommentDraft?.draftText || '',
      activeEditCommentId,
      activeConfigPopoverZoneId,
      commentBoxConfig: { ...commentBoxConfig },
      highlightCount:
        (window.CSS && CSS.highlights && window.Highlight)
          ? (CSS.highlights.get('omni-comment')?.size || 0) +
            (CSS.highlights.get('omni-comment-focused')?.size || 0)
          : 0,
      threads,
      gutterChipCount: gutterLayer ? gutterLayer.querySelectorAll('.omni-gutter-chip').length : 0,
      gutterChips: gutterLayer
        ? Array.from(gutterLayer.querySelectorAll('.omni-gutter-chip')).map(c => {
            const rect = c.getBoundingClientRect();
            const cs = window.getComputedStyle(c);
            return {
              top: c.style.top,
              left: c.style.left,
              width: Math.round(rect.width),
              height: Math.round(rect.height),
              transform: cs.transform,
              className: c.className,
              isCollapsed: c.classList.contains('is-collapsed'),
              text: c.textContent
            };
          })
        : [],
      inlineHighlightElements: contentRoot
        ? Array.from(contentRoot.querySelectorAll('[data-omni-inline-highlight]')).map(el => ({
            tag: el.tagName,
            text: extractCleanElementText(el),
            mode: el.getAttribute('data-omni-inline-highlight')
          }))
        : [],
      activeBlockCountsSize: activeBlockCounts.size,
      activeGutterTargetsSize: activeGutterTargets.size,
      activeGutterTargets: Array.from(activeGutterTargets.keys()).map(
        b => {
          if (!b || typeof b.getBoundingClientRect !== 'function') {
            return { tag: 'unknown', top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
          }
          const rect = b.getBoundingClientRect();
          return {
            tag: b.tagName,
            top: rect.top,
            bottom: rect.bottom,
            left: rect.left,
            right: rect.right,
            width: rect.width,
            height: rect.height
          };
        }
      ),
      activeBlocks: Array.from(activeBlockCounts.keys()).map(
        b => {
          if (!b || typeof b.getBoundingClientRect !== 'function') {
            return { tag: 'unknown', top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
          }
          const rect = b.getBoundingClientRect();
          return {
            tag: b.tagName,
            top: rect.top,
            bottom: rect.bottom,
            left: rect.left,
            right: rect.right,
            width: rect.width,
            height: rect.height
          };
        }
      ),
      viewportRect: (contentRoot && typeof contentRoot.getBoundingClientRect === 'function') ? (() => {
        const r = contentRoot.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
      })() : null,
      commentRangesCount: commentRanges.length,
      commentRangesDetails: commentRanges.map(cr => {
        const rects = cr.range ? cr.range.getClientRects() : [];
        const firstRect = rects.length > 0 ? rects[0] : null;
        return {
          commentId: cr.comment.id,
          blockTag: cr.blockEl?.tagName,
          gutterTargetTag: cr.gutterTargetEl?.tagName,
          hasRange: Boolean(cr.range),
          rectsLength: rects.length,
          rangeTop: firstRect ? firstRect.top : null,
          rangeBottom: firstRect ? firstRect.bottom : null,
          rangeLeft: firstRect ? firstRect.left : null
        };
      }),
      commentRangesBlocks: commentRanges.map(cr => cr.blockEl?.tagName || '')
    };
  }

  window.__omniGetInlineState = getInlineState;

  if (!document.getElementById('omni-icon-hint')) {
    const tip = document.createElement('div');
    tip.id = 'omni-icon-hint';
    tip.className = 'omni-icon-hint';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    let activeTarget = null;
    const showHint = el => {
      const text = el.getAttribute('title') || el.getAttribute('data-omni-hint');
      if (!text) return;
      if (el.hasAttribute('title')) {
        el.setAttribute('data-omni-hint', text);
        el.removeAttribute('title');
      }
      activeTarget = el;
      tip.textContent = text;
      tip.classList.add('is-visible');
      const rect = el.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();
      const left = Math.max(6, Math.min(window.innerWidth - tipRect.width - 6, rect.left + (rect.width - tipRect.width) / 2));
      let top = rect.top - tipRect.height - 6;
      if (top < 6) top = rect.bottom + 6;
      tip.style.left = Math.round(left) + 'px';
      tip.style.top = Math.round(top) + 'px';
    };
    const hideHint = () => {
      if (activeTarget && activeTarget.hasAttribute('data-omni-hint')) {
        activeTarget.setAttribute('title', activeTarget.getAttribute('data-omni-hint'));
      }
      activeTarget = null;
      tip.classList.remove('is-visible');
    };
    document.addEventListener('mouseover', e => {
      const btn = e.target?.closest?.('.omni-inline-zone button[title], .omni-inline-zone button[data-omni-hint], .omni-selection-chipbar button[title], .omni-selection-chipbar button[data-omni-hint]');
      if (btn) showHint(btn);
      else hideHint();
    });
    document.addEventListener('mouseout', e => {
      if (activeTarget && (!e.relatedTarget || !activeTarget.contains(e.relatedTarget))) hideHint();
    });
    document.addEventListener('mousedown', hideHint, true);
    window.addEventListener('scroll', hideHint, true);
  }
  
  return {
    refreshHighlights,
    focusCommentById,
    openAddCommentComposer,
    toggleCollapseAllComments,
    syncFromExternalUpdate,
    setExternalComments,
    getInlineState,
    applyConfig,
    getConfig: () => ({ ...commentBoxConfig })
  };
}

