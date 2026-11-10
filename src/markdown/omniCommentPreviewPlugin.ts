/**
 * markdown-it plugin for OmniComment preview highlighting.
 * Wraps commented anchor text in <span class="omni-highlight"> elements.
 */

import type MarkdownIt from 'markdown-it';
import { MarkdownStorageAdapter } from '../storage/MarkdownStorageAdapter';
import { Comment, CommentData } from '../core/types';

interface Token {
  type: string;
  tag: string;
  nesting: number;
  content: string;
  map?: [number, number] | null;
  children?: Token[] | null;
}

interface TokenConstructor {
  new(type: string, tag: string, nesting: number): Token;
}

function parseCommentsFromSource(src: string): Comment[] {
  const adapter = new MarkdownStorageAdapter();
  return adapter.parseCommentsFromText(src).filter(c => !c.orphaned && !c.resolved);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function groupCommentsByLine(comments: Comment[]): Map<number, Comment[]> {
  const lineMap = new Map<number, Comment[]>();
  for (const comment of comments) {
    const startLine = comment.anchor.startLine;
    const endLine = comment.anchor.endLine;
    for (let line = startLine; line <= endLine; line++) {
      if (!lineMap.has(line)) {
        lineMap.set(line, []);
      }
      lineMap.get(line)!.push(comment);
    }
  }
  return lineMap;
}

function processFenceTokens(
  tokens: Token[],
  lineComments: Map<number, Comment[]>,
  TokenCtor: TokenConstructor
): void {
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== 'fence' || !token.map) {
      continue;
    }

    const [startLine, endLine] = token.map;
    const relevantComments: Comment[] = [];
    for (let line = startLine; line < endLine; line++) {
      const comments = lineComments.get(line);
      if (comments) {
        for (const c of comments) {
          if (!relevantComments.includes(c)) {
            relevantComments.push(c);
          }
        }
      }
    }

    if (relevantComments.length === 0) {
      continue;
    }

    const isResolved = relevantComments.every(c => c.resolved);
    const tooltip = relevantComments.map(c => `@${c.author}: ${c.content}`).join('\n---\n');

    const openToken = new TokenCtor('html_block', '', 0);
    openToken.content = `<div class="omni-code-commented" title="${escapeHtml(tooltip)}">\n`;

    const closeToken = new TokenCtor('html_block', '', 0);
    closeToken.content = '</div>\n';

    tokens.splice(i, 0, openToken);
    tokens.splice(i + 2, 0, closeToken);
    i += 2;
  }
}

function isEligibleInlineToken(token: Token): boolean {
  return token.type === 'inline' && Boolean(token.children && token.children.length > 0);
}

// Invariant: Strips inline markdown delimiters (**, __, ~~, `) from an anchor text string.
// Why: markdown-it strips inline delimiters from token.content, so anchors like "`HloBuffer`" or "**bold**" need normalized matching.
// Example: stripInlineMarkdownDelimiters("`HloBuffer`") => "HloBuffer".
function stripInlineMarkdownDelimiters(text: string): string {
  return (text || '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .trim();
}

// Invariant: Resolves the substring inside tokenContent that matches either raw anchorText or its delimiter-stripped form.
// Why: Allows preview highlighting to match both literal text anchors and formatted cell anchors (`code`, **bold**).
// Example: resolveAnchorMatchInTokenContent("HloBuffer", "`HloBuffer`") => "HloBuffer".
function resolveAnchorMatchInTokenContent(tokenContent: string, anchorText: string): string | null {
  if (!tokenContent || !anchorText) {
    return null;
  }
  if (tokenContent.includes(anchorText)) {
    return anchorText;
  }
  const stripped = stripInlineMarkdownDelimiters(anchorText);
  if (stripped && tokenContent.includes(stripped)) {
    return stripped;
  }
  return null;
}

// Invariant: Resolves comments relevant to an inline token via line map or fallback anchor text match.
// Why: Table cells and nested list items often have null token.map; fallback guarantees preview highlights.
// Example: Table cell without map matching anchor text "architecture" receives highlight span.
function resolveCommentsForInlineToken(
  token: Token,
  lineComments: Map<number, Comment[]>
): Comment[] {
  if (token.map) {
    const [startLine, endLine] = token.map;
    const relevantComments: Comment[] = [];
    for (let line = startLine; line < endLine; line++) {
      const comments = lineComments.get(line);
      if (comments) {
        for (const c of comments) {
          if (!relevantComments.includes(c)) {
            relevantComments.push(c);
          }
        }
      }
    }
    return relevantComments;
  }

  const matched: Comment[] = [];
  const textContent = (token.children || []).map(ch => ch.content || '').join(' ');
  for (const comments of lineComments.values()) {
    for (const c of comments) {
      if (!matched.includes(c) && resolveAnchorMatchInTokenContent(textContent, c.anchor.text)) {
        matched.push(c);
      }
    }
  }
  return matched;
}

// Invariant: Appends highlighted token children for a matched text or code_inline child token.
// Why: Separates token wrapping mutation from token iteration to support both plain text and inline code cells cleanly.
// Example: appendHighlightedTokenChildren(child, "HloBuffer", comment, newChildren, TokenCtor) wraps `HloBuffer` in .omni-highlight.
function appendHighlightedTokenChildren(
  child: Token,
  matchedTerm: string,
  comment: Comment,
  newChildren: Token[],
  TokenCtor: TokenConstructor
): void {
  const openTag = new TokenCtor('html_inline', '', 0);
  const resolvedClass = comment.resolved ? ' omni-resolved' : '';
  openTag.content = `<span class="omni-highlight${resolvedClass}" title="${escapeHtml(`@${comment.author}: ${comment.content}`)}">`;

  const closeTag = new TokenCtor('html_inline', '', 0);
  closeTag.content = '</span>';

  if (child.type === 'code_inline') {
    newChildren.push(openTag, child, closeTag);
    return;
  }

  const idx = child.content.indexOf(matchedTerm);
  const beforeText = child.content.substring(0, idx);
  const afterText = child.content.substring(idx + matchedTerm.length);

  if (beforeText) {
    const beforeToken = new TokenCtor('text', '', 0);
    beforeToken.content = beforeText;
    newChildren.push(beforeToken);
  }

  newChildren.push(openTag);
  const matchToken = new TokenCtor('text', '', 0);
  matchToken.content = matchedTerm;
  newChildren.push(matchToken);
  newChildren.push(closeTag);

  if (afterText) {
    const afterToken = new TokenCtor('text', '', 0);
    afterToken.content = afterText;
    newChildren.push(afterToken);
  }
}

function processInlineTokens(
  tokens: Token[],
  lineComments: Map<number, Comment[]>,
  TokenCtor: TokenConstructor
): void {
  for (const token of tokens) {
    if (!isEligibleInlineToken(token)) {
      continue;
    }

    const relevantComments = resolveCommentsForInlineToken(token, lineComments);
    if (relevantComments.length === 0) {
      continue;
    }

    for (const comment of relevantComments) {
      const anchorText = comment.anchor.text;
      const newChildren: Token[] = [];

      for (const child of token.children!) {
        const isMatchableType = child.type === 'text' || child.type === 'code_inline';
        const matchedTerm = isMatchableType
          ? resolveAnchorMatchInTokenContent(child.content, anchorText)
          : null;
        if (!matchedTerm) {
          newChildren.push(child);
          continue;
        }
        appendHighlightedTokenChildren(child, matchedTerm, comment, newChildren, TokenCtor);
      }

      token.children = newChildren;
    }
  }
}

export function omniCommentPreviewPlugin(md: MarkdownIt): void {
  md.core.ruler.push('omnicomment_highlight', (state) => {
    const src = state.src;
    const comments = parseCommentsFromSource(src);
    if (comments.length === 0) {
      return;
    }

    const lineComments = groupCommentsByLine(comments);
    const TokenCtor = state.Token as unknown as TokenConstructor;

    processFenceTokens(state.tokens, lineComments, TokenCtor);
    processInlineTokens(state.tokens, lineComments, TokenCtor);
  });
}

export default omniCommentPreviewPlugin;
