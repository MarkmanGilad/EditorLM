> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Stage 6 — Format Processing and Source Locations

**Status:** **Finished.** Stage 6.1–6.7 extraction is implemented and automated-tested; Stage 6.8 uses approved Codex vision for non-text content and routes text-heavy images or scanned pages to Stage 10. Release evaluation is tracked in [Release Readiness](../Operations/Release_Readiness.md).

## Local extraction environment

Stage 6 uses deterministic local Python libraries, not a provider or a second agent. The development package list is pinned in [`python-requirements-dev.txt`](../../python-requirements-dev.txt): Beautiful Soup for HTML, Python's built-in `csv` module for CSV, `openpyxl` for `.xlsx`, `xlrd` for `.xls`, `pypdf` for selectable-text PDFs, `python-docx` for DOCX, and `python-pptx` for PPTX. `xlwt` is a development test-fixture library only.

During development, these packages are installed manually in the developer's Python environment. They are not installed inside an EditorLM project and are not part of the VSIX. The Windows and macOS installers create and verify one EditorLM-owned private Python runtime per user, including when the user has no suitable Python. Projects invoke that fixed runtime explicitly. Installation provisions the deterministic local libraries; source contents are not read and extraction does not run until the user approves the relevant work.

## Intended goal

Process source formats that need extraction or visual understanding, one format at a time. Automatic Basic Source Processing records each file's presence and format only; it never invokes Codex or a provider. Generated parsed text is created during the user-approved AI Source Processing run and is stored under `.editorlm/processed/<source-id>/parsed-text.txt`, while the original source remains unchanged in `sources/`.

CSV and Excel are source inputs, not working documents. The user can view them in VS Code, while EditorLM later creates only the local text/location artifacts needed for Codex to reason over their content.

## Stage 6 sub-stage sequence

### Stage 6.1 — HTML and HTM

Implemented. The preferred `tools/extract-source.py` command handles HTML/HTM and the other locally extractable formats; the earlier `tools/extract-html.py` remains available for compatibility. After the user explicitly approves a registered HTML/HTM source, Codex runs the documented private-runtime command for the current operating system from the project root. The tool uses Beautiful Soup to extract local static HTML only: it never downloads pages, executes JavaScript, follows links, uses a browser, or calls a provider. It writes parsed text and a tag/row-to-text-line location map under `.editorlm/processed/<source-id>/`, then updates the existing registry and processing log. It accepts one source below `sources/` per invocation and preserves the original unchanged.

Automated tests cover metadata-only automatic registration, headings, links, tables, ignored script content, malformed markup, source preservation, parsed-text output, location-map output, and registry/log updates. Real-session and complex-format release validation is consolidated in [Release Readiness](../Operations/Release_Readiness.md).

### Stage 6.2 — CSV

Implemented. `extract-source.py` reads local CSV with UTF-8 BOM, UTF-8, or Latin-1 fallback and delimiter detection. It writes deterministic pipe-separated rows with row-number source locations. Automated coverage includes headers, quoted delimiters, values containing commas, source preservation, and location output. Complex-format release cases are consolidated in [Release Readiness](../Operations/Release_Readiness.md).

### Stage 6.3 — Excel workbooks

Implemented. `extract-source.py` reads `.xlsx` with `openpyxl` and legacy `.xls` with `xlrd`. It emits sheet headings, row values, and sheet/cell references such as `Findings!C2`; `.xlsx` formula expressions are preserved. Automated coverage includes both workbook types, sheet names, rows, cells, and formulas. Cached displayed formula values, merged cells, hidden sheets, and very large workbooks remain follow-up evaluation cases.

### Stage 6.4 — PDF

Implemented. `extract-source.py` extracts selectable text locally with `pypdf` and preserves page-level locations. A PDF from which no selectable text is recovered records a retryable failure that explicitly points to the later OCR or image-vision workflow; it does not attempt OCR. Automated coverage includes selectable text, page locations, source preservation, and this empty-text failure. Multi-column pages, footnotes, and bookmarks remain follow-up evaluation cases. The setup stage installs a read-only PDF viewer extension so the user can open the original PDF in VS Code while Codex works with it.

### Stage 6.5 — DOCX

The original basic DOCX extractor is superseded locally by `docx_source.py`, called by `extract-source.py`. It inventories OOXML parts, preserves paragraph/table/story locations (including nested/merged tables, text boxes and referenced notes), and records unsupported components as explicit coverage gaps. Current-view extraction excludes deleted content and comments while retaining their inventory decisions. Image assets and visual occurrences have separate identities; Writer or original-image review publishes verified content through the shared visual queue. Plain text with zero visual assets still requires a valid inventory and explicit coverage, but does not require rendering.

The binding specification is [plan 19](../Document_plan/implementation/19_DOCX_Visual_Coverage.md); implementation, experiments and remaining acceptance gates are tracked in [group 11](<../Rearange tools/11_DOCX_Visual_Tools.md>). Inventory/binding v5, coverage `docx:7` and Writer policy v6 are local development contracts, not a claim of installed-host acceptance or release. Legacy records require approved reprocessing; setup does not convert sources automatically.

### Stage 6.6 — PPTX

Implemented. `extract-source.py` uses `python-pptx` to preserve slide headings, text shapes, tables, speaker notes, and slide/shape/note locations. Automated coverage includes each of those text-bearing elements. Visual diagrams and images are handled by the Stage 6.8 Codex-vision rule rather than a local text extractor.

The managed [PPTX procedure](../../gateway/skill-service/skills/source-processing/references/pptx-sources.md) defines complete slide coverage, direct use of application rendering, targeted visual inspection, preserved slide provenance, and summary/embedding completion. The source-viewing MCP currently accepts only PDF and OCR images: connecting PPTX application rendering to that route remains an implementation gap. Do not ask users to convert originals or claim visual completion when this integration blocks required inspection. This guidance change is local and has not been deployed.

### Stage 6.7 — RTF

Implemented. `extract-source.py` locally converts RTF without an additional dependency. It omits formatting-only groups such as font and colour tables, preserves readable paragraphs, tabs, escaped characters, and standard RTF Unicode escapes, and provides paragraph locations. The original RTF remains unchanged. The current RTF extractor, inventory and coverage adapter are version 4. Picture occurrences, including nested shape/fallback groups, retain original byte locations and enter the shared mandatory coverage-review queue without decoding payloads. Image-only RTFs publish an empty text artifact and pending image work. Reviews retain their inspected image/page evidence; unresolved content does not block independently valid text. Unknown objects, font-specific interpretation and rendered fallback fidelity remain explicit coverage limits.

### Stage 6.8 — Images

Implemented as two narrow paths after source-scope approval. Codex vision describes charts, diagrams, photographs, layouts, or short visible labels and marks the result as AI-derived. Supported text-heavy images and scanned PDF pages use local Stage 10 OCR; Codex visually reviews its queue, never guesses unreadable text, and completes canonical text only after recording corrections or uncertainty.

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

Stage 5 reports the source description and links one combined `GENERAL_SUMMARY.md` when required by policy; optional later-context summaries are added only after initial processing and with user approval. Codex begins with `.editorlm/PROJECT_MAP.md`, then opens the generated corpus map when it needs the relationship between original sources, extracted text, locations and generated knowledge.

## Local candidate update — 2026-09-14

Client 2.2.7 adds notebook extraction, typed schema-5 locations, stored image assets, visual review publication and coverage-aware readiness. Text truncation limits remain visible and do not independently block completion. PPTX extraction and the shared Impress path are implemented locally, but PPTX completion remains disabled after the native PowerPoint comparison exposed Hebrew fidelity differences. Installed-host acceptance and publication remain open; see [the local verification record](../Document_plan/implementation/16_17_Local_Implementation_Verification.md).
