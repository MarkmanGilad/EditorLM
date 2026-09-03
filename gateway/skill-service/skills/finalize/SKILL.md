---
name: finalize
description: Cloud-managed workflow for producing or updating a validated DOCX, PPTX, PDF, or HTML deliverable from project work. Use when the user asks to export, convert, finalize, deliver, or visually verify a document.
---

# Finalize

If the user has not specified a format, offer DOCX, PPTX, PDF, or HTML. Create the selected output under `work/`; distinguish an intermediate copy from a final deliverable. If review is missing, note the recommendation once and honor a direct request.

Preserve originals. For HTML or PDF from Markdown, use `editorlm_finalize_document`; Pandoc makes HTML and LibreOffice renders PDF. For Hebrew HTML or PDF, read [Hebrew HTML](references/hebrew-html.md). For DOCX, read [DOCX templates](references/docx-templates.md), then use `editorlm_finalize_word`. For Hebrew or mixed-language DOCX, also read [Hebrew DOCX](references/hebrew-docx.md). Do not invoke managed scripts directly.

Always complete structural validation appropriate to the selected format. When a compatible renderer is already available, inspect every page, slide, or HTML view and correct material defects. Do not install a renderer. If visual QA is unavailable, report structural validation only and ask the user to inspect the file before claiming full visual verification.

Confirm content and citations. After a successful finalization, call `editorlm_open_project_file` for the created output, then report the file name and folder and say it is open.
