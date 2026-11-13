# OmniComment PDF E2E tests

Runs the PDF annotation layer from this repo (`media/pdf-viewer/omniPdfAnnotations.{js,css}`)
inside the **real pdf.js viewers** used by VS Code PDF extensions, in headless Chrome:

| Profile      | Extension                        | pdf.js |
|--------------|----------------------------------|--------|
| `tomoki`     | `tomoki1207.pdf` (Pdf Preview)   | 3.x    |
| `mathematic` | `mathematic.vscode-pdf` (PDF View) | 5.x  |

```bash
npm run test:e2e:pdf
OMNI_PDF_VIEWERS=mathematic npm run test:e2e:pdf   # one viewer
OMNI_E2E_STRICT=1 npm run test:e2e:pdf             # fail (not skip) if Chrome/viewers are missing
CHROME_BIN=/path/to/chrome npm run test:e2e:pdf
```

- `runPdfE2E.js` builds a small test PDF, serves the viewer + OmniComment assets over a local HTTP
  server, stubs `acquireVsCodeApi` (recording every `pdfSaveComments` post), and reads the JSON report
  out of Chrome's `--dump-dom`.
- `pdfScenarios.js` holds the expected behavior. Add a `scenario(...)` there when you fix a PDF bug.

Covered behavior: panel boot, host `omniSetComments` rendering, selection chip, draft box visible
and linked, submit + save, a single Docs-style elbow connector for the active comment only, highlight
click always reveals its card (repeated clicks, collapsed cards), clicking away clears the link, hover
preview, edit root comment (Ctrl+Enter / Esc / empty rejected), edit reply, reply composer.
