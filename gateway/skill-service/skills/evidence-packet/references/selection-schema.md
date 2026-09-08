# Selection schema

Use schemaVersion 3 only. Save the selection JSON under `.editorlm/tmp/` and pass its path as `selection_path` to `editorlm_build_evidence_pdf`.

| Field | Value |
| --- | --- |
| `schemaVersion` | `3`; older versions and unknown fields are rejected. |
| `outputPath` | New PDF under `work/`; existing PDF/manifest pairs are not overwritten. |
| `pages` or `sections` | Exactly one non-empty array. |
| `pages[]` | Flat ordered page selection, without covers. |
| `sections[]` | Ordered objects with `id`, `title`, `summary`, `pages`; the builder renders a cover for each section. |
| Section `id` | Unique letters/digits/underscores/hyphens; `flat` is reserved. |
| Section `title`, `summary` | Non-empty plain text; summary grounded in the selected evidence. |
| Page `sourcePath` | Registered original PDF under `sources/`, outside starter/examples/templates/excluded. |
| Page `pageNumber` | Positive physical page number, starting at 1. |
| Page `reason` | Non-empty reason for inclusion, as plain text. |
| `index` | Optional `{ "title": "Index" }`; omit for no index. |

- Paths use `/`, are relative to the project, and contain no empty, `.` or `..` components.
- No duplicate source/page within one section or flat selection. The same page may appear in different approved sections; each occurrence gets its own destination.
- The index comes first, followed by each section's complete cover and selected original pages. Covers may span several pages.
- Each index row shows the source label/path, physical source page, reason and final packet page. Section headings link to covers; evidence rows link to their exact occurrences. Sections also receive PDF bookmarks, even without an index.
- Write the cover/index text directly; no extra prior approval is needed. The user reviews it after generation. Do not add evidence pages or repeated occurrences beyond the approved selection.
- Do not create cover PDFs, call a separate finalizer or supply `coverPdfPath`. The builder owns all temporary rendering files.

Flat selection:

```json
{
  "schemaVersion": 3,
  "outputPath": "work/evidence.pdf",
  "pages": [{"sourcePath": "sources/report.pdf", "pageNumber": 2, "reason": "Supporting finding"}]
}
```

Sections with an index:

```json
{
  "schemaVersion": 3,
  "outputPath": "work/sectioned-evidence.pdf",
  "index": {"title": "Evidence index"},
  "sections": [{
    "id": "s1",
    "title": "Findings",
    "summary": "Documented findings relevant to the request.",
    "pages": [{"sourcePath": "sources/report.pdf", "pageNumber": 2, "reason": "Supporting finding"}]
  }]
}
```

## Result and recovery

- The response names the PDF and `.editorlm/knowledge/evidence/` manifest, with technical verification results. The manifest records source hashes, final page order, link rectangles/destinations and section bookmarks.
- Changed or missing source hashes require registration refresh and review of the approved pages. Never silently substitute evidence.
- Rendering/navigation failures include the detected LibreOffice version, or an explicit unknown status. Report the code and supported recovery action; do not retry unchanged input after an unexplained failure.
- `visualReview: not_performed` is not full verification. Inspect all generated index/cover pages with an available compatible renderer; otherwise open the PDF for the user and report visual review as pending. Source-page viewing tools do not accept PDFs under `work/`.
