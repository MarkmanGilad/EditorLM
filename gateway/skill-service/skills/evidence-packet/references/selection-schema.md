# Selection schema

Use these exact, case-sensitive JSON fields. Paths are project-relative, use `/`, and must not contain `..`.

| Field | Required value |
| --- | --- |
| `schemaVersion` | `1`: flat pages; `2`: sections with covers. |
| `outputPath` | New PDF under `work/`; existing outputs are not overwritten. |
| `pages[]` | Schema 1: ordered page objects. |
| `sections[]` | Schema 2: ordered sections, each with the fields below. |
| `sections[].id` | Unique non-empty section identifier. |
| `sections[].title` | Section heading. |
| `sections[].summary` | Short evidence-grounded description. |
| `sections[].coverPdfPath` | Existing, verified single-page PDF under `.editorlm/tmp/`. |
| `sections[].pages[]` | Ordered page objects; no duplicate page within a section. |
| Page `sourcePath` | Registered original PDF under `sources/`. |
| Page `pageNumber` | Positive physical page number, starting at 1. |
| Page `reason` | Non-empty reason for inclusion. |

```json
{
  "schemaVersion": 2,
  "outputPath": "work/evidence.pdf",
  "sections": [{
    "id": "s1",
    "title": "Findings",
    "summary": "Documented findings relevant to the request.",
    "coverPdfPath": ".editorlm/tmp/cover-s1.pdf",
    "pages": [{"sourcePath": "sources/report.pdf", "pageNumber": 2, "reason": "Supporting finding"}]
  }]
}
```

## Covers and delivery

1. For schema 2, create cover Markdown in a uniquely named temporary subfolder of `work/`. Use `editorlm_finalize_document` to create its PDF there.
2. Verify appearance; copy the cover PDF to `.editorlm/tmp/` using normal file tools. Remove only those temporary cover files from `work/`. The builder rejects covers with more than one page.
3. Save the selection JSON under `.editorlm/tmp/`; pass its path as `selection_path` to `editorlm_build_evidence_pdf`.
4. For schema 1, use top-level `pages` instead of `sections`; omit covers. Do not silently drop requested sections.
