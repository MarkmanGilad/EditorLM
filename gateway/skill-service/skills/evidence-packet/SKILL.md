---
name: editorlm-evidence-packet
description: Create a PDF containing another document's appendices, grouped by topic, from a user-approved linked Markdown table of contents.
---

# Evidence Packet

## 1. Purpose and output

- Create one PDF containing all appendices referenced by another document, grouped by topic.
- Topics follow the parent document's own division (its sections, chapters or impairments, where each appendix is cited). When the parent document has no such division, propose a grouping in the Markdown contents for the user's approval, or a single topic if none is useful.
- Order documents chronologically from earliest to latest within each topic, unless requested otherwise.
- Include clickable main contents listing every document under its topic, and a separator with local contents for each topic.
- Include copies of the referenced originals; repeat a document under each relevant topic unless requested otherwise.
- Keep the approved Markdown contents as the editable working file.

## 2. Contents row

- Give each distinct document or visit its own row, even when documents share a page; do not merge documents by month or other grouping.
- A compiled medical file contains separate documents. A single clinical record spanning several pages remains one document and one row.
- Identify duplicate scans or photographs of the same document across pages and sources and include only one copy of it; a document repeated under several topics is not a duplicate.
- Keep distinct repeat visits and updated reports as separate documents. If duplicate identity is uncertain, flag it before omitting a copy.
- Choose clear wording and layout; keep title and finding distinct without prescribing separate columns or seeking layout approval.

| Content | Meaning |
| --- | --- |
| Document | Short readable title of the document. |
| Finding | The finding relevant to this topic, grounded in the original; kept separate from the title. |
| Date | Actual date and its meaning (visit, test, etc.); preserve precision and mark unknown dates. Do not substitute a print date. |
| Source | Readable short source name and original page range. |
| Link | Original-page link in Markdown; the corresponding document copy in the final PDF. |

## 3. Process

1. Create linked contents in the configured `Packet contents` path pattern for user review.
2. Present the Markdown contents and wait for approval before building the PDF. A request to create the PDF is not contents approval; only an explicit waiver skips this review.
3. Build the approved PDF under `work/` using the managed tool. Changes to the selected evidence require renewed approval.
4. Verify that included documents and link targets match the parent document's references; report mismatches. Inspect the contents/separator pages visually, or report that visual review remains pending.
5. Open the PDF unless declined, report its name and folder and any verification gaps, and ask the user to review it before sharing.

## 4. Tools

- Load `shared.source-references` through `get_skill_reference` before creating or revising linked contents.
- Normal file tools: read the parent document and edit the Markdown contents.
- `editorlm_read_source_text`, `editorlm_get_source_line_metadata` and available source viewers: inspect evidence and obtain identity-bound original-page links.
- `editorlm_open_project_file`: open the Markdown contents and PDF; report each file's name and folder when presenting it.
- `editorlm_build_evidence_pdf`: assemble the PDF and navigation from the approved selection, using its MCP input contract. Keep internal selection files under `.editorlm/tmp/`; the tool owns rendering, numbering, technical validation and the evidence manifest.

## 5. Additional rules

- Preserve originals and disclose uncertainty. For medical evidence, distinguish documented findings from reports or suspicions; do not infer a diagnosis.
- If the tool cannot produce the approved result, report the limitation and preserve the working file. Do not replace the builder or edit managed tools. Follow returned recovery guidance without changing approved evidence or retrying unchanged failed input.
