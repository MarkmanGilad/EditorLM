# Stage 6 — Format Processing and Source Locations

**Status:** Implemented and automated-tested for Stage 6.1–6.7. Stage 6.8 is implemented as approval-gated Codex-vision guidance; OCR is planned separately in Stage 10 and is not implemented yet. A real Codex session must still validate the user-facing approval conversation and generated Level A–C knowledge artifacts.

## Local extraction environment

Stage 6 uses deterministic local Python libraries, not a provider or a second agent. The development package list is pinned in [`python-requirements-dev.txt`](../../python-requirements-dev.txt): Beautiful Soup for HTML, Python's built-in `csv` module for CSV, `openpyxl` for `.xlsx`, `xlrd` for `.xls`, `pypdf` for selectable-text PDFs, `python-docx` for DOCX, and `python-pptx` for PPTX. `xlwt` is a development test-fixture library only.

During development, these packages are installed manually in the developer's Python environment. They are not installed inside an EditorLM project and are not part of the VSIX. The Windows and macOS installers create and verify one EditorLM-owned private Python runtime per user, including when the user has no suitable Python. Projects invoke that fixed runtime explicitly. Installation provisions the deterministic local libraries; source contents are not read and extraction does not run until the user approves the relevant work.

## Intended goal

Process source formats that need extraction or visual understanding, one format at a time. Automatic Basic Source Processing records each file's presence and format only; it never invokes Codex or a provider. Generated parsed text is created during the user-approved AI Source Processing run and is stored under `.editorlm/processed/<source-id>/parsed-text.txt`, while the original source remains unchanged in `sources/`.

CSV and Excel are source inputs, not working documents. The user can view them in VS Code, while EditorLM later creates only the local text/location artifacts needed for Codex to reason over their content.

## Stage 6 sub-stage sequence

### Stage 6.1 — HTML and HTM

Implemented. The preferred `tools/extract-source.py` command handles HTML/HTM and the other locally extractable formats; the earlier `tools/extract-html.py` remains available for compatibility. After the user explicitly approves a registered HTML/HTM source, Codex runs the documented private-runtime command for the current operating system from the project root. The tool uses Beautiful Soup to extract local static HTML only: it never downloads pages, executes JavaScript, follows links, uses a browser, or calls a provider. It writes parsed text and a tag/row-to-text-line location map under `.editorlm/processed/<source-id>/`, then updates the existing registry and processing log. It accepts one source below `sources/` per invocation and preserves the original unchanged.

Automated tests cover metadata-only automatic registration, headings, links, tables, ignored script content, malformed markup, source preservation, parsed-text output, location-map output, and registry/log updates. A real Codex session must still validate the approval prompt and the subsequent Level A–C knowledge-artifact workflow.

### Stage 6.2 — CSV

Implemented. `extract-source.py` reads local CSV with UTF-8 BOM, UTF-8, or Latin-1 fallback and delimiter detection. It writes deterministic pipe-separated rows with row-number source locations. Automated coverage includes headers, quoted delimiters, values containing commas, source preservation, and location output. Multiline fields, unusual encodings, very large files, and malformed rows remain follow-up evaluation cases.

### Stage 6.3 — Excel workbooks

Implemented. `extract-source.py` reads `.xlsx` with `openpyxl` and legacy `.xls` with `xlrd`. It emits sheet headings, row values, and sheet/cell references such as `Findings!C2`; `.xlsx` formula expressions are preserved. Automated coverage includes both workbook types, sheet names, rows, cells, and formulas. Cached displayed formula values, merged cells, hidden sheets, and very large workbooks remain follow-up evaluation cases.

### Stage 6.4 — PDF

Implemented. `extract-source.py` extracts selectable text locally with `pypdf` and preserves page-level locations. A PDF from which no selectable text is recovered records a retryable failure that explicitly points to the later OCR or image-vision workflow; it does not attempt OCR. Automated coverage includes selectable text, page locations, source preservation, and this empty-text failure. Multi-column pages, footnotes, and bookmarks remain follow-up evaluation cases. The setup stage installs a read-only PDF viewer extension so the user can open the original PDF in VS Code while Codex works with it.

### Stage 6.5 — DOCX

Implemented. `extract-source.py` uses `python-docx` to preserve heading level, paragraphs, document-order tables, and paragraph/table-row locations. Automated coverage includes headings, a paragraph, a table, and row locations. Footnotes, comments, and complex Word features remain follow-up evaluation cases.

### Stage 6.6 — PPTX

Implemented. `extract-source.py` uses `python-pptx` to preserve slide headings, text shapes, tables, speaker notes, and slide/shape/note locations. Automated coverage includes each of those text-bearing elements. Visual diagrams and images are handled by the Stage 6.8 Codex-vision rule rather than a local text extractor.

### Stage 6.7 — RTF

Implemented. `extract-source.py` locally converts RTF without an additional dependency. It omits formatting-only groups such as font and colour tables, preserves readable paragraphs, tabs, escaped characters, and standard RTF Unicode escapes, and provides paragraph locations. The original RTF remains unchanged. Embedded objects, images, and unusual legacy character encodings remain follow-up evaluation cases.

### Stage 6.8 — Images

Implemented as Codex guidance, not a custom image-processing engine. Only after the user approves the source scope, Codex may use vision to describe a chart, diagram, photograph, layout, or short visible label. It must mark the saved description and corpus-map reference as AI-derived visual interpretation. If an image is primarily long or dense text, Codex must stop and report that OCR is not implemented yet; it must not transcribe, guess, or call an OCR service. Stage 10 plans local OCR with targeted vision review only where OCR output remains unclear.

Each sub-stage must preserve originals, write a precise location map where the format permits, show a retryable failure for unsupported variants, and pass its representative tests before the next format begins.

## Source-to-text map

Stage 6 creates or extends `knowledge/corpus/CORPUS_MAP.md` as the agent-facing connection between each original source and its derived text/location artifacts. Stage 5 already creates the map for directly readable Markdown and text sources. It is not a replacement for VS Code Explorer: it exists only because generated text is not the original source.

```text
sources/cases/Smith v Jones.pdf
        ↓
.editorlm/processed/<artifact-id>/parsed-text.txt
.editorlm/processed/<artifact-id>/location-map.json
        ↓
knowledge/corpus/CORPUS_MAP.md
```

The map is a grouped Markdown list, not a table. For each extracted source it links to the original source, its parsed text, and its location map. For example:

```markdown
## Extracted sources

- Original: [cases/Smith v Jones.pdf](../../sources/cases/Smith%20v%20Jones.pdf)
  - Parsed text: [Open](../../.editorlm/processed/smith-v-jones/parsed-text.txt)
  - Source locations: [Open](../../.editorlm/processed/smith-v-jones/location-map.json)
  - Status: Ready for AI Source Processing
```

Stage 5 extends the same source entry with links to its general summary and context-directed summaries after the source has usable text. Codex begins with `docs/PROJECT_MAP.md`, then opens this map when it needs the relationship between original sources, extracted text, and generated knowledge.
