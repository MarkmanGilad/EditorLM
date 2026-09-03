---
name: finalize
description: Cloud-managed workflow for producing or updating a validated DOCX, PPTX, PDF, or HTML deliverable from project work. Use when the user asks to export, convert, finalize, deliver, or visually verify a document.
---

# Finalize

## 1. Choose output

1. Offer DOCX, PPTX, PDF, or HTML if unspecified.
2. Create output under `work/`; distinguish intermediate from final.
3. Note a missing review recommendation once; honor a direct request.

## 2. Build

1. Preserve originals and use MCP tools only.
2. HTML/PDF: `editorlm_finalize_document`; read [Hebrew HTML](references/hebrew-html.md) when needed.
3. DOCX: read [DOCX templates](references/docx-templates.md), then `editorlm_finalize_word`.
4. Hebrew/mixed DOCX: also read [Hebrew DOCX](references/hebrew-docx.md).

## 3. Verify and respond

1. Validate structure, content, and citations.
2. Inspect every affected view when a renderer exists; do not install one.
3. If visual QA is unavailable, report structural validation only.
4. Call `editorlm_open_project_file`, then report the output name and folder.
