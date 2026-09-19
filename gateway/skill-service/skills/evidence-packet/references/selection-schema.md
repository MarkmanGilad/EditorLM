# Selection schema

Use schemaVersion 4 for new sectioned packets. Save the selection under `.editorlm/tmp/` and pass its path as `selection_path` to `editorlm_build_evidence_pdf`. Schema 3 remains supported only for existing or flat selections; do not use its page-by-page index for a new document-based packet.

## Approved page selection

- `schemaVersion`: 4; `outputPath`: a new PDF under `work/`; `index`: `{ "title": "Evidence packet" }`; `sections`: a nonempty ordered array.
- Each section has unique `id` (letters/digits/underscores/hyphens, not `flat`), readable `title`, grounded `summary`, approved ordered `pages`, and explicit `documents`.
- Each page retains `sourcePath`, positive physical `pageNumber`, and `reason`. Sources are registered original PDFs under `sources/`, outside reserved non-evidence subtrees. Preserve all approved page occurrences and their order; the same page may repeat across approved sections, never within one section.
- Do not add or remove evidence during a design change. Group by impairment when requested; grouping does not authorize new occurrences.

## Document records

Each document must provide these separate fields:

| Field | Meaning |
| --- | --- |
| `id` | Stable unique document ID within the section, up to 80 characters. |
| `title` | Readable short document name, up to 140 characters. |
| `date` | Known date or range at its actual precision, or an explicit unknown label; up to 80 characters. |
| `dateType` | `visit`, `test`, `interpretation`, `document`, `followup`, `updated`, or `unknown`. Never substitute print date for visit date. |
| `summary` | Short finding relevant to this section (the selected topic or impairment), up to 300 characters. Preserve suspicion, patient report, normal/contrary findings and uncertainty. Do not turn past surgery into a current limitation. |
| `sourceLabel` | Short source name without a path, up to 100 characters. |
| `kind` | `document`, `followup`, or `record-sequence`. Explicitly identify grouped visits rather than calling them one document. |
| `firstOccurrence`, `lastOccurrence` | Inclusive 1-based positions in this section's approved `pages` array, not PDF page numbers. |
| `summaryBasis` | Exact source references or working evidence-index anchors grounding this summary in the approved evidence, up to 1000 characters; recorded in the manifest, not displayed. |

- Keep one row per distinct document or visit, even when several share a physical page.
- Order rows by `firstOccurrence`, allowing equal starts. Ranges may overlap or be nested.
- Together, the ranges must cover every approved occurrence without gaps. Each range belongs to one original source.
- Include a shared page only once in the section's `pages`. Each document row links to its own first occurrence; several rows may link to the same packet page.
- Repeat a source page in another section only when that occurrence is approved. Its links target the copy in that section.
- Determine boundaries from the approved evidence and any existing index, not adjacent pages or identical descriptions alone.
- Report missing continuation pages and obtain approval before adding them.
- The builder checks structure and links, not the factual correctness of boundaries, dates or summaries.

Medical example document covering the first two selected pages:

```json
{"id":"visit1","title":"Imaging report","date":"2019","dateType":"test","summary":"Possible chronic root involvement.","sourceLabel":"Medical record","kind":"document","firstOccurrence":1,"lastOccurrence":2,"summaryBasis":"work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md#editorlm-back-001"}
```

Shared-page example: if visit A occupies selected page 1 and visit B starts there and continues on selected page 2, use separate rows with ranges `1..1` and `1..2`. Keep just two entries in `pages`, not three. Both row links lead to the first selected page in this section.

## Rendering and verification

- Main contents: one black text label per section (by impairment when requested) and a distinct clickable packet-page number. No paths or per-page evidence descriptions.
- Section openings: document title in bold, concise finding, date/type, short source label, original page range(s), and clickable number opening the document's first occurrence. Only page numbers are links. Continuation tables repeat chapter and column headings; document rows stay together. Back links return to contents; sections receive PDF bookmarks.
- The builder owns navigation rendering, including its internal Writer row-layout pass. Never replace its navigation pages with an ad hoc script or alter managed project tools. If an approved design is unsupported, report the product limitation for development.
- Final page numbers are recalculated until both contents and section-cover counts stabilize. The local manifest retains original hashes, page occurrences, explicit document ranges, summary basis, final targets and link rectangles. Technical checks reopen the PDF and verify page order, navigation and bookmarks.
- Output PDF/manifest pairs are not overwritten. Resolve named validation errors without changing approved evidence; report unexplained failures with their code instead of retrying unchanged input.
- `visualReview: not_performed` remains truthful until every navigation page has been rendered and inspected. Opening or structural checks alone do not verify layout or claim support. Report the PDF name and its `work/` folder; use the existing PDF viewer.
