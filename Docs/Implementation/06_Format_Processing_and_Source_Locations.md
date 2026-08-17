# Stage 6 — Format Processing and Source Locations

**Status:** Planned as independently approved and tested format sub-stages. No sub-stage begins until its preceding sub-stage passes its format-specific tests.

## Intended goal

Process source formats that need extraction or visual understanding, one format at a time. Automatic Basic Source Processing records each file's presence and format only; it never invokes Codex or a provider. Generated parsed text is created during the user-approved AI Source Processing run and is stored under `.editorlm/processed/<source-id>/parsed-text.txt`, while the original source remains unchanged in `sources/`.

CSV and Excel are source inputs, not working documents. The user can view them in VS Code, while EditorLM later creates only the local text/location artifacts needed for Codex to reason over their content.

## Stage 6 sub-stage sequence

### Stage 6.1 — HTML and HTM

Extract local static HTML/HTM without downloading pages, executing JavaScript, following links, or using a browser. Select and package one local HTML parser only when this sub-stage is approved. Test headings, links, tables, malformed markup, and source-to-text locations.

### Stage 6.2 — CSV

Handle UTF-8 and documented delimiter/encoding variants of `.csv` files. Preserve headers, row numbers, column names, and cell values in a deterministic text representation and location map. Test quoted delimiters, multiline values, empty cells, large files, and malformed rows.

### Stage 6.3 — Excel workbooks

Handle `.xlsx` and `.xls` source workbooks. Preserve workbook name, sheet name, row, column, and cell references in the derived text/location map. Decide the local parsing approach and any approved runtime dependency in this sub-stage. Test multiple sheets, formulas and displayed values, blank cells, merged cells, hidden sheets, and a representative large workbook.

### Stage 6.4 — PDF

Use Codex's existing PDF/document capabilities during user-approved AI Source Processing where they are sufficient, while preserving page-level locations. Test selectable-text PDFs, multi-column pages, footnotes, bookmarks, and failure reporting. The setup stage installs a read-only PDF viewer extension so the user can open the original PDF in VS Code while Codex works with it.

### Stage 6.5 — DOCX

Use Codex's existing document capabilities during user-approved AI Source Processing. Preserve headings, paragraphs, tables, and the most precise available locations. Test headings, tables, footnotes, comments where accessible, and a representative complex document.

### Stage 6.6 — PPTX

Use Codex's existing presentation capabilities during user-approved AI Source Processing. Preserve slide, speaker-note, and visible-element locations where available. Test slides with text, notes, tables, diagrams, and images.

### Stage 6.7 — Images

Use Codex/model vision only during user-approved AI Source Processing to produce labeled visual interpretation or visible-text transcription. Do not add dedicated OCR in this sub-stage. Test diagrams, charts, photos, and short text images; clearly label all AI-derived visual content.

Each sub-stage must preserve originals, write a precise location map where the format permits, show a retryable failure for unsupported variants, and pass its representative tests before the next format begins.

## Source-to-text map

Stage 6 creates `knowledge/corpus/CORPUS_MAP.md` as the agent-facing connection between each original source and its derived text/location artifacts. It is not a replacement for VS Code Explorer: it exists only because generated text is not the original source.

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

Stage 9 extends the same source entry with links to its general summary and any context-directed summaries. Codex begins with `docs/PROJECT_MAP.md`, then opens this map when it needs the relationship between original sources, extracted text, and generated knowledge.
