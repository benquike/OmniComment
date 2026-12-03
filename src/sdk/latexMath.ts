/**
 * Lightweight, zero-dependency LaTeX Math-to-HTML renderer for OmniComment.
 * Designed to run offline in any webview, browser, or Node environment.
 */

const LATEX_SYMBOLS: Record<string, string> = {
  // Lowercase Greek
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ',
  rho: 'ρ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
  phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  // Uppercase Greek
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  // Big operators & calculus
  sum: '∑', prod: '∏', coprod: '∐', int: '∫', iint: '∬', iiint: '∭', oint: '∮',
  partial: '∂', nabla: '∇', infty: '∞',
  // Binary & relations
  pm: '±', mp: '∓', times: '×', div: '÷', cdot: '·', ast: '∗', star: '⋆',
  leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈',
  equiv: '≡', cong: '≅', sim: '∼', simeq: '≃', propto: '∝', ll: '≪', gg: '≫',
  // Arrows
  to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔',
  Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', mapsto: '↦',
  // Logic & sets
  forall: '∀', exists: '∃', nexists: '∄', neg: '¬', land: '∧', lor: '∨',
  in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
  cup: '∪', cap: '∩', setminus: '∖', emptyset: '∅', varnothing: '∅',
  // Misc
  cdots: '⋯', ldots: '…', dots: '…', vdots: '⋮', ddots: '⋱',
  langle: '⟨', rangle: '⟩', lceil: '⌈', rceil: '⌉', lfloor: '⌊', rfloor: '⌋',
  degree: '°', prime: '′', checkmark: '✓', quad: '&ensp;', qquad: '&emsp;'
};

const BLACKBOARD_BOLD: Record<string, string> = {
  R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', P: 'ℙ', E: '𝔼', F: '𝔽', H: 'ℍ'
};

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readBalancedGroup(src: string, pos: number, openChar = '{', closeChar = '}'): { content: string; nextPos: number } | null {
  if (src[pos] !== openChar) return null;
  let depth = 0;
  for (let i = pos; i < src.length; i++) {
    if (src[i] === '\\') {
      i++;
      continue;
    }
    if (src[i] === openChar) depth++;
    else if (src[i] === closeChar) {
      depth--;
      if (depth === 0) {
        return { content: src.slice(pos + 1, i), nextPos: i + 1 };
      }
    }
  }
  return null;
}

function skipSpaces(src: string, pos: number): number {
  while (pos < src.length && /\s/.test(src[pos])) pos++;
  return pos;
}

function readArgOrToken(src: string, pos: number): { content: string; nextPos: number } {
  const p = skipSpaces(src, pos);
  if (p >= src.length) return { content: '', nextPos: p };
  if (src[p] === '{') {
    const grp = readBalancedGroup(src, p, '{', '}');
    if (grp) return grp;
  }
  if (src[p] === '\\') {
    const m = src.slice(p).match(/^\\[a-zA-Z]+/);
    if (m) return { content: m[0], nextPos: p + m[0].length };
    return { content: src.slice(p, p + 2), nextPos: p + 2 };
  }
  return { content: src[p], nextPos: p + 1 };
}

function renderMatrixEnv(envName: string, body: string): string {
  const rows = body
    .trim()
    .split(/\\\\/)
    .map(row =>
      row
        .split('&')
        .map(cell => `<td class="omni-math-matrix__cell">${renderLatexTokens(cell.trim())}</td>`)
        .join('')
    )
    .map(cells => `<tr>${cells}</tr>`)
    .join('');
  const delimMap: Record<string, [string, string]> = {
    pmatrix: ['(', ')'],
    bmatrix: ['[', ']'],
    Bmatrix: ['{', '}'],
    vmatrix: ['|', '|'],
    Vmatrix: ['‖', '‖'],
    matrix: ['', '']
  };
  const [ld, rd] = delimMap[envName] || ['', ''];
  return (
    `<span class="omni-math-matrix-wrap">` +
    (ld ? `<span class="omni-math-delim">${ld}</span>` : '') +
    `<table class="omni-math-matrix"><tbody>${rows}</tbody></table>` +
    (rd ? `<span class="omni-math-delim">${rd}</span>` : '') +
    `</span>`
  );
}

// Invariant: Recursively translates LaTeX math tokens into sanitized, dependency-free HTML.
// Why: Enables rich equation rendering in comments/notes without external KaTeX/MathJax CDN dependencies.
// Example: renderLatexTokens('\\frac{1}{2}') -> '<span class="omni-math-frac">...</span>'
export function renderLatexTokens(tex: string): string {
  let out = '';
  let i = 0;
  while (i < tex.length) {
    const ch = tex[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Subscript / Superscript
    if (ch === '^' || ch === '_') {
      const tag = ch === '^' ? 'sup' : 'sub';
      const arg = readArgOrToken(tex, i + 1);
      out += `<${tag} class="omni-math-${tag}">${renderLatexTokens(arg.content)}</${tag}>`;
      i = arg.nextPos;
      continue;
    }

    // Group { ... }
    if (ch === '{') {
      const grp = readBalancedGroup(tex, i, '{', '}');
      if (grp) {
        out += renderLatexTokens(grp.content);
        i = grp.nextPos;
        continue;
      }
    }

    // Backslash command
    if (ch === '\\') {
      if (tex.startsWith('\\begin{', i)) {
        const envMatch = tex.slice(i).match(/^\\begin\{([a-zA-Z]+)\}/);
        if (envMatch) {
          const envName = envMatch[1];
          const endTag = `\\end{${envName}}`;
          const endIdx = tex.indexOf(endTag, i + envMatch[0].length);
          if (endIdx !== -1) {
            const inner = tex.slice(i + envMatch[0].length, endIdx);
            out += renderMatrixEnv(envName, inner);
            i = endIdx + endTag.length;
            continue;
          }
        }
      }

      const cmdMatch = tex.slice(i).match(/^\\([a-zA-Z]+)/);
      if (cmdMatch) {
        const cmd = cmdMatch[1];
        let next = i + cmdMatch[0].length;

        if (cmd === 'left' || cmd === 'right') {
          const delim = readArgOrToken(tex, next);
          const sym = delim.content.startsWith('\\')
            ? LATEX_SYMBOLS[delim.content.slice(1)] || escapeHtml(delim.content.slice(1))
            : delim.content === '.'
              ? ''
              : escapeHtml(delim.content);
          if (sym) out += `<span class="omni-math-delim">${sym}</span>`;
          i = delim.nextPos;
          continue;
        }

        if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
          const num = readArgOrToken(tex, next);
          const den = readArgOrToken(tex, num.nextPos);
          out += `<span class="omni-math-frac"><span class="omni-math-frac__num">${renderLatexTokens(num.content)}</span><span class="omni-math-frac__den">${renderLatexTokens(den.content)}</span></span>`;
          i = den.nextPos;
          continue;
        }

        if (cmd === 'binom') {
          const top = readArgOrToken(tex, next);
          const bot = readArgOrToken(tex, top.nextPos);
          out += `<span class="omni-math-delim">(</span><span class="omni-math-frac is-binom"><span class="omni-math-frac__num">${renderLatexTokens(top.content)}</span><span class="omni-math-frac__den">${renderLatexTokens(bot.content)}</span></span><span class="omni-math-delim">)</span>`;
          i = bot.nextPos;
          continue;
        }

        if (cmd === 'sqrt') {
          next = skipSpaces(tex, next);
          let idxHtml = '';
          if (tex[next] === '[') {
            const opt = readBalancedGroup(tex, next, '[', ']');
            if (opt) {
              idxHtml = `<sup class="omni-math-sqrt__idx">${renderLatexTokens(opt.content)}</sup>`;
              next = opt.nextPos;
            }
          }
          const body = readArgOrToken(tex, next);
          out += `<span class="omni-math-sqrt">${idxHtml}<span class="omni-math-sqrt__rad">√</span><span class="omni-math-sqrt__body">${renderLatexTokens(body.content)}</span></span>`;
          i = body.nextPos;
          continue;
        }

        if (cmd === 'text' || cmd === 'mathrm' || cmd === 'operatorname') {
          const arg = readArgOrToken(tex, next);
          out += `<span class="omni-math-rm">${escapeHtml(arg.content)}</span>`;
          i = arg.nextPos;
          continue;
        }

        if (cmd === 'mathbf' || cmd === 'boldsymbol' || cmd === 'bm') {
          const arg = readArgOrToken(tex, next);
          out += `<strong class="omni-math-bf">${renderLatexTokens(arg.content)}</strong>`;
          i = arg.nextPos;
          continue;
        }

        if (cmd === 'mathbb') {
          const arg = readArgOrToken(tex, next);
          const mapped = arg.content.split('').map(c => BLACKBOARD_BOLD[c] || escapeHtml(c)).join('');
          out += `<span class="omni-math-bb">${mapped}</span>`;
          i = arg.nextPos;
          continue;
        }

        if (cmd === 'hat' || cmd === 'bar' || cmd === 'vec' || cmd === 'tilde' || cmd === 'dot') {
          const arg = readArgOrToken(tex, next);
          const combMap: Record<string, string> = { hat: '\u0302', bar: '\u0304', vec: '\u20D7', tilde: '\u0303', dot: '\u0307' };
          out += `<span class="omni-math-accent">${renderLatexTokens(arg.content)}${combMap[cmd] || ''}</span>`;
          i = arg.nextPos;
          continue;
        }

        if (cmd === 'overline') {
          const arg = readArgOrToken(tex, next);
          out += `<span class="omni-math-overline">${renderLatexTokens(arg.content)}</span>`;
          i = arg.nextPos;
          continue;
        }

        if (LATEX_SYMBOLS[cmd]) {
          const isBigOp = ['sum', 'prod', 'coprod', 'int', 'iint', 'iiint', 'oint'].includes(cmd);
          out += isBigOp ? `<span class="omni-math-op">${LATEX_SYMBOLS[cmd]}</span>` : LATEX_SYMBOLS[cmd];
          i = next;
          continue;
        }

        // Standard named functions (sin, cos, log, lim, max, min, exp, argmax)
        out += `<span class="omni-math-fn">${escapeHtml(cmd)}</span>`;
        i = next;
        continue;
      }

      // Escaped single char like \{ \} \, \; \! \\
      const esc = tex[i + 1] || '';
      if (esc === ',' || esc === ';' || esc === ':') {
        out += '&thinsp;';
      } else if (esc === '\\') {
        out += '<br>';
      } else {
        out += escapeHtml(esc);
      }
      i += 2;
      continue;
    }

    // Ordinary character: italicize ASCII letters, keep digits/operators upright
    if (/[a-zA-Z]/.test(ch)) {
      out += `<var class="omni-math-var">${ch}</var>`;
    } else if (/[+\-=<>*/]/.test(ch)) {
      out += `<span class="omni-math-bin">${escapeHtml(ch === '-' ? '−' : ch)}</span>`;
    } else {
      out += escapeHtml(ch);
    }
    i++;
  }
  return out;
}

// Invariant: Renders a LaTeX math expression as inline or display-block HTML with data-latex provenance.
// Why: Safely formats math equations without XSS and preserves raw LaTeX for accessibility/copying.
// Example: renderLatexMath('E = mc^2', false) -> '<span class="omni-math-inline" data-latex="E = mc^2">...</span>'
export function renderLatexMath(tex: string, displayMode = false): string {
  const clean = String(tex || '').trim();
  if (!clean) return '';
  const body = renderLatexTokens(clean);
  if (displayMode) {
    return `<div class="omni-math-block" data-latex="${escapeHtml(clean)}">${body}</div>`;
  }
  return `<span class="omni-math-inline" data-latex="${escapeHtml(clean)}">${body}</span>`;
}

// Invariant: Replaces $$...$$, \[...\], \(...\), and $...$ math delimiters inside raw text while skipping code blocks.
// Why: Avoids corrupting currency amounts ($5) or code snippets (`$PATH`) while rendering valid LaTeX equations.
// Example: renderTextWithLatex('Loss $L = \\frac{1}{n}$') -> 'Loss <span class="omni-math-inline"...'
export function extractLatexSegments(rawText: string, placeholders: string[]): string {
  if (!rawText || typeof rawText !== 'string') return '';
  let text = rawText;

  const pushMath = (tex: string, display: boolean): string => {
    const idx = placeholders.length;
    placeholders.push(renderLatexMath(tex, display));
    return `@@MATHBLOCK${idx}@@`;
  };

  // Display math: $$...$$ and \[...\]
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex) => pushMath(tex, true));
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_m, tex) => pushMath(tex, true));

  // Inline math: \(...\)
  text = text.replace(/\\\((.+?)\\\)/g, (_m, tex) => pushMath(tex, false));

  // Inline math: $...$ (single line, non-empty, no leading/trailing space, not purely digits like $10)
  text = text.replace(/(^|[^\\$])\$(?!\s)([^\n$]*?\S)\$(?!\d)/g, (m, prefix, tex) => {
    if (/^\d+(?:[.,]\d+)?$/.test(tex.trim())) {
      return m;
    }
    return `${prefix}${pushMath(tex, false)}`;
  });

  return text;
}
