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
