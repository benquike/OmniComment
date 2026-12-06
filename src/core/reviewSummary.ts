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
