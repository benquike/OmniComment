// Helpers that expose module-private functions of the webview scripts to Node unit tests,
// without changing the shipped files. Webview code runs in the browser; here we load the
// top-level (pure) part of each script and hand back the functions under test.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Minimal DOM stub so helpers like escapeHtml (div.textContent -> div.innerHTML) work in Node.
const documentStub = {
  createElement() {
    let text = '';
    return {
      set textContent(v) {
        text = String(v);
      },
      get innerHTML() {
        return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      }
    };
  }
};

// Loads everything in media/markdown-editor/omniAnnotations.js above initOmniAnnotations()
// (pure helpers: anchoring, storage block, rendering) and returns the named functions.
export function loadMarkdownWebviewHelpers() {
  const file = path.join(REPO, 'media', 'markdown-editor', 'omniAnnotations.js');
  const src = fs.readFileSync(file, 'utf8');
  const cut = src.indexOf('export function initOmniAnnotations');
  if (cut < 0) throw new Error('initOmniAnnotations not found in ' + file);
  const body = src.slice(0, cut).replace(/^export function /gm, 'function ');
  const names = [
    'sanitizeForStorage', 'restoreFromStorage', 'stripMarkdownSyntax', 'isInsideCodeContext',
    'findCommentBlockSpan', 'parseOmniComments', 'findThreadItem', 'replySnippet',
    'serializeCommentsBlock', 'replaceOrAppendCommentsBlock', 'offsetToLineChar',
    'buildNormalizedMarkdownMap', 'hasUnmatchedLinkBrackets', 'hasBalancedInlineDelimiters',
    'findNthIndexOf', 'findAnchorInMarkdown', 'escapeHtml', 'getAuthorInitial',
    'renderCommentMarkdown', 'formatLineLabel', 'formatCompactTime'
  ];
  // eslint-disable-next-line no-new-func
  return new Function('document', body + '\nreturn {' + names.join(',') + '};')(documentStub);
}

// Extracts one named function declaration from a script (brace-matched) and evaluates it.
// Used for the PDF overlay, whose helpers live inside an IIFE closure.
export function extractFunctions(relFile, names, scope = {}) {
  const src = fs.readFileSync(path.join(REPO, relFile), 'utf8');
  const decls = names.map(name => {
    const start = src.indexOf('function ' + name + '(');
    if (start < 0) throw new Error('function ' + name + ' not found in ' + relFile);
    let depth = 0;
    let i = src.indexOf('{', start);
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) break;
    }
    return src.slice(start, i + 1);
  });
  const scopeNames = Object.keys(scope);
  // eslint-disable-next-line no-new-func
  return new Function(...scopeNames, decls.join('\n') + '\nreturn {' + names.join(',') + '};')(
    ...scopeNames.map(k => scope[k])
  );
}
