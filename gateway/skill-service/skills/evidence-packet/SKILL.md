---
name: editorlm-evidence-packet
description: Create a PDF containing another document's appendices, grouped by topic, from a user-approved linked Markdown table of contents.
---

# Evidence Packet

## 1. Contents

Create one PDF with copies of the appendices referenced by the parent document. Keep the approved Markdown contents editable.

- Use the parent's sections, chapters or impairments as topics. If absent, propose topics in the Markdown contents or a single topic when no grouping helps.
- Unless requested otherwise, include each document under every relevant topic, earliest first.
- Provide clickable main contents listing each topic's documents and a separator with local contents for each topic.

## 2. Contents row

- Give each distinct document or visit its own row, even on a shared page or in a compiled file. A multi-page record remains one row. Preserve repeat visits and updated reports.
- Include duplicate scans or photographs only once per topic. Flag uncertain identity before omitting a copy.
- Keep title and finding distinct. Choose a clear layout without requiring separate columns or layout approval.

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
5. Open the PDF unless declined. Report verification gaps and ask for review before sharing.

## 4. Tools

- Load `shared.source-references` through `get_skill_reference` before creating or revising linked contents.
- Normal file tools: read the parent document and edit the Markdown contents.
- `editorlm_read_source_text`, `editorlm_get_source_line_metadata` and available source viewers: inspect evidence and obtain identity-bound original-page links.
- `editorlm_open_project_file`: open the Markdown contents and PDF; report each file's name and folder when presenting it.
- `editorlm_build_evidence_pdf`: assemble the PDF and navigation from the approved selection, using its MCP input contract. Keep internal selection files under `.editorlm/tmp/`; the tool owns rendering, numbering, technical validation and the evidence manifest.

## 5. Additional rules

- Preserve originals and disclose uncertainty. For medical evidence, distinguish documented findings from reports or suspicions; do not infer a diagnosis.
- If the tool cannot produce the approved result, report the limitation and preserve the working file. Do not replace the builder or edit managed tools. Follow returned recovery guidance without changing approved evidence or retrying unchanged failed input.
