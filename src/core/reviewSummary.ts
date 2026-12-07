import type { Comment } from './types';

function kindLabel(kind: Comment['kind']): string {
  switch (kind) {
    case 'highlight':
      return '🖍 Highlight';
    case 'note':
      return '📝 Note';
    case 'bookmark':
      return '🔖 Bookmark';
    case 'ink':
      return '✒ Ink';
    default:
      return '💬 Comment';
  }
}

// Invariant: Formats all annotations for a document into a portable Markdown review report.
// Why: Binary formats (PDF, EPUB, Image) and database-backed text files need an exportable summary for sharing.
// Example: formatReviewSummaryMarkdown('paper.pdf', comments) -> '# Review Summary: paper.pdf\n...'
export function formatReviewSummaryMarkdown(fileLabel: string, comments: Comment[]): string {
  const openCount = comments.filter(c => !c.resolved).length;
  const resolvedCount = comments.length - openCount;
  const lines: string[] = [
    `# Review Summary: ${fileLabel}`,
    '',
    `- **Total Annotations:** ${comments.length} (${openCount} open, ${resolvedCount} resolved)`,
    ''
  ];

  if (!comments.length) {
    lines.push('_No annotations found._');
    return lines.join('\n');
  }

  comments.forEach((c, idx) => {
    const status = c.resolved ? 'Resolved' : 'Open';
    const loc = c.anchor.pdf
      ? `Page ${c.anchor.pdf.page}`
      : c.anchor.epub?.href
        ? `Chapter ${c.anchor.epub.href}`
        : c.anchor.image
          ? `Region (${Math.round(c.anchor.image.rect.x * 100)}%, ${Math.round(c.anchor.image.rect.y * 100)}%)`
          : `Line ${c.anchor.startLine + 1}`;
    lines.push(`## ${idx + 1}. ${kindLabel(c.kind)} · ${status} (${loc})`);
    lines.push(`- **Author:** ${c.author} · **Created:** ${c.createdAt}`);
    if (c.anchor.text) {
      lines.push(`> ${c.anchor.text.replace(/\r?\n/g, '\n> ')}`);
    }
    if (c.content) {
      lines.push('');
      lines.push(c.content);
    }
    if (c.voice) {
      const dur = `${Math.round(c.voice.durationSec)}s`;
      const tr = c.voice.transcript ? ` — "${c.voice.transcript}"` : '';
      lines.push('');
      lines.push(`- 🎙 **Voice Clip** (${dur})${tr}`);
    }
    if (c.replies && c.replies.length) {
      lines.push('');
      lines.push('**Replies:**');
      for (const r of c.replies) {
        lines.push(`- **${r.author}**: ${r.content || ''}${r.voice ? ` (🎙 ${Math.round(r.voice.durationSec)}s)` : ''}`);
      }
    }
    lines.push('');
  });

  return lines.join('\n');
}

function escapeXml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Invariant: Exports PDF annotations to Adobe XFDF XML for interoperability with Acrobat/Preview/etc.
// Why: Allows sharing PDF highlights, notes, and ink strokes in standard XFDF format without mutating the PDF binary.
// Example: formatPdfXfdf('paper.pdf', comments) -> '<?xml version="1.0"...><xfdf ...>...</xfdf>'.
export function formatPdfXfdf(pdfFileName: string, comments: Comment[]): string {
  const annots: string[] = [];
  for (const c of comments) {
    const pdf = c.anchor.pdf;
    if (!pdf) continue;
    const page = Math.max(0, (pdf.page || 1) - 1);
    const r = (pdf.rects && pdf.rects[0]) || { x: 0.1, y: 0.1, w: 0.2, h: 0.04 };
    // Map normalized top-down rect to standard 612x792 US Letter PDF coordinates (bottom-up)
    const x1 = (r.x * 612).toFixed(2);
    const x2 = ((r.x + r.w) * 612).toFixed(2);
    const y2 = ((1 - r.y) * 792).toFixed(2);
    const y1 = ((1 - (r.y + r.h)) * 792).toFixed(2);
    const contents = [c.content, ...(c.replies || []).map(rep => `${rep.author}: ${rep.content}`)].filter(Boolean).join('\n');
    const tag = c.kind === 'ink' ? 'ink' : c.kind === 'note' ? 'text' : 'highlight';
    annots.push(
      `    <${tag} page="${page}" rect="${x1},${y1},${x2},${y2}" title="${escapeXml(c.author)}" name="${escapeXml(c.id)}">` +
        `<contents>${escapeXml(contents)}</contents></${tag}>`
    );
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">',
    `  <f href="${escapeXml(pdfFileName)}" />`,
    '  <annots>',
    ...annots,
    '  </annots>',
    '</xfdf>'
  ].join('\n');
}

function unescapeXml(raw: string): string {
  return String(raw || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Parses an XFDF annotation payload back into OmniComment `Comment` objects.
 */
export function parsePdfXfdf(xml: string, defaultAuthor = 'Reviewer'): Comment[] {
  const out: Comment[] = [];
  const tagRe = /<(highlight|text|ink)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = tagRe.exec(xml))) {
    idx += 1;
    const tag = match[1].toLowerCase();
    const attrs = match[2] || '';
    const body = match[3] || '';
    const attr = (name: string) => {
      const m = new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(attrs);
      return m ? unescapeXml(m[1]) : '';
    };
    const pageZero = Math.max(0, Number(attr('page') || 0) || 0);
    const rectNums = attr('rect').split(',').map(Number);
    let rect = { x: 0.1, y: 0.1, w: 0.2, h: 0.04 };
    if (rectNums.length === 4 && rectNums.every(n => Number.isFinite(n))) {
      const [x1, y1, x2, y2] = rectNums;
      rect = {
        x: Math.max(0, Math.min(1, x1 / 612)),
        y: Math.max(0, Math.min(1, 1 - y2 / 792)),
        w: Math.max(0.01, Math.min(1, (x2 - x1) / 612)),
        h: Math.max(0.01, Math.min(1, (y2 - y1) / 792))
      };
    }
    const contentsMatch = /<contents>([\s\S]*?)<\/contents>/i.exec(body);
    const content = contentsMatch ? unescapeXml(contentsMatch[1]).trim() : '';
    const kind = tag === 'ink' ? 'ink' : tag === 'text' ? 'note' : 'highlight';
    out.push({
      id: attr('name') || `xfdf_${Date.now().toString(36)}_${idx}`,
      kind,
      anchor: {
        text: content || `[XFDF ${tag} on p.${pageZero + 1}]`,
        startLine: 0,
        startChar: 0,
        endLine: 0,
        endChar: 0,
        pdf: { page: pageZero + 1, kind: kind === 'ink' ? 'ink' : 'text', rects: [rect] }
      },
      content,
      author: attr('title') || defaultAuthor,
      createdAt: new Date().toISOString()
    });
  }
  return out;
}

/**
 * Formats a single comment thread into a concise, self-contained prompt for an AI coding agent.
 */
export function formatAgentPrompt(filePath: string, c: Comment): string {
  const lines: string[] = [`Please address the following OmniComment review thread on \`${filePath}\`:`, ''];
  const loc: string[] = [];
  if (c.anchor.pdf) loc.push(`PDF Page ${c.anchor.pdf.page}`);
  else if (c.anchor.epub) loc.push(`EPUB ${c.anchor.epub.href}`);
  else if (c.anchor.image) {
    const r = c.anchor.image.rect;
    loc.push(`Image Region (${Math.round(r.x * 100)}%, ${Math.round(r.y * 100)}%)`);
  } else if (c.anchor.media) {
    const s = Math.max(0, Math.floor(c.anchor.media.timestampSec));
    loc.push(`Timestamp ${Math.floor(s / 60)}:${s % 60 < 10 ? '0' : ''}${s % 60}`);
  } else if (c.anchor.office) {
    loc.push(`Office (${c.anchor.office.kind})`);
  } else {
    loc.push(`Line ${c.anchor.startLine + 1}`);
  }
  lines.push(`- **Location:** ${loc.join(', ')}`);
  if (c.anchor.text) lines.push(`- **Target:** \`${c.anchor.text.replace(/\s+/g, ' ').trim()}\``);
  if (c.content) lines.push(`- **Comment (${c.author}):** ${c.content}`);
  if (c.voice?.transcript) lines.push(`- **Voice Transcript:** ${c.voice.transcript}`);
  for (const r of c.replies || []) {
    lines.push(`  - **Reply (${r.author}):** ${r.content}${r.voice?.transcript ? ` (Transcript: ${r.voice.transcript})` : ''}`);
  }
  lines.push('', `Comment ID: \`${c.id}\` (use OmniComment MCP/CLI to reply or resolve when done).`);
  return lines.join('\n');
}

/**
 * Formats all unresolved threads across one or more files into a single AI agent checklist.
 */
export function formatWorkspaceAgentPrompt(entries: Array<{ filePath: string; comments: Comment[] }>): string {
  const openThreads: Array<{ filePath: string; comment: Comment }> = [];
  for (const e of entries) {
    for (const c of e.comments) {
      if (!c.resolved) openThreads.push({ filePath: e.filePath, comment: c });
    }
  }
  if (!openThreads.length) {
    return 'All OmniComment threads are resolved.';
  }
  const lines = [
    `Please resolve the following ${openThreads.length} open OmniComment review thread(s):`,
    ''
  ];
  openThreads.forEach((item, idx) => {
    lines.push(`## ${idx + 1}. \`${item.filePath}\``, formatAgentPrompt(item.filePath, item.comment), '');
  });
  return lines.join('\n');
}

/**
 * Extracts fenced ```suggestion blocks from a comment or reply body.
 */
export function extractSuggestionBlocks(content: string): string[] {
  const out: string[] = [];
  const re = /```suggestion\r?\n([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(content || '')))) {
    out.push(m[1].replace(/\r?\n$/, ''));
  }
  return out;
}
