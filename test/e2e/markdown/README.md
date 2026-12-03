# OmniComment Markdown E2E tests

Runs the Markdown annotation layer from this repo (`media/markdown-editor/`) inside the
**real Vditor editor** shipped by `cweijan.vscode-office` in headless Chrome across
**IR (`ir`)**, **WYSIWYG (`wysiwyg`)**, and **Split View (`sv`)** modes.

```bash
npm run test:e2e:markdown
OMNI_E2E_STRICT=1 npm run test:e2e:markdown   # fail (not skip) if Chrome/office ext are missing
CHROME_BIN=/path/to/chrome npm run test:e2e:markdown
```

Covered UI components & behaviors:
- Headings (`H1`), paragraphs (`P`), tables (`TABLE`/`TR`/`TD` with `code` and partial `strong`),
  numbered/bullet/task lists (`LI` stacking & partial link selections), Mermaid diagrams & code
  blocks (`PRE`), and blockquotes (`BLOCKQUOTE`).
- Comment dialog opening, focus guard, editing (`Ctrl+Enter` / `Esc`), replies & reply-to-reply,
  hiding/reopening (`^`, left `💬` gutter chip, `toggleCollapseAllOmniComments`), config popover,
  and the `Show resolved comments` toggle.
