---
name: finalize
description: Cloud-managed workflow for producing or updating a validated DOCX, PPTX, PDF, or HTML deliverable from project work. Use when the user asks to export, convert, finalize, deliver, or visually verify a document.
---

# Finalize

- Follow [Working references and delivery](../draft/references/source-references.md).

## 1. Choose output

1. Offer DOCX, PPTX, PDF, or HTML if unspecified.
2. Create output under `work/`; distinguish intermediate from final.
3. Note a missing review recommendation once; honor a direct request.

## 2. Build

1. Preserve originals and use MCP tools only.
2. HTML/PDF: `editorlm_finalize_document`; read [Hebrew HTML](references/hebrew-html.md) when needed.
3. DOCX: read [DOCX templates](references/docx-templates.md), then `editorlm_finalize_word`.
   Use `open_in: "word"` (default) to leave the result open in Word; use `open_in: "none"` when the user says not to open it.
4. Hebrew/mixed DOCX: also read [Hebrew DOCX](references/hebrew-docx.md).

## 3. Verify and respond

1. Check output structure and citation conversion; state actual content-verification status without adding an unrequested review.
2. DOCX returns `review`: Word exports PDF and page images automatically. For an existing DOCX, call `editorlm_finalize_word` with `render_only: true`, its `source`, and `open_in: "none"`.
3. Open every `review.pages[].imagePath` using the native image viewer. `ready_for_review` is not verification. If unavailable, report the returned `reason`; do not infer that Word is missing.
4. For DOCX, honor `open_in`; do not open another viewer automatically. For other outputs, call `editorlm_open_project_file`. Report the output name and folder.
5. End by asking the user to review the named output before use or sharing.
6. If visual checks were unavailable, state that clearly. Ask the user to check the affected pages.
7. On failure, preserve outputs and give one supported recovery action. Do not claim delivery is complete.
