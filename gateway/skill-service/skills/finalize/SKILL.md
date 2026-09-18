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

1. Preserve originals. Use an available generator suitable for the requested format; keep editable and generated outputs under `work/` and internal temporary files outside it. Do not install tools, call external services or weaken template/RTL requirements without the applicable approval.
2. HTML/PDF: `editorlm_finalize_document`; read [Hebrew HTML](references/hebrew-html.md) when needed.
3. DOCX: read [DOCX templates](references/docx-templates.md), then `editorlm_finalize_word`.
   Use `open_in: "word"` (default) to leave the result open in Word; use `open_in: "none"` when the user says not to open it.
4. Hebrew/mixed DOCX: also read [Hebrew DOCX](references/hebrew-docx.md).
5. The managed creation tools remain available for text-origin exports. A document created with another available tool goes directly to format-specific validation and available rendering; do not recreate it or convert it back to Markdown merely to deliver it. A `.delivery.md` copy is required only for the Markdown-to-managed-finalizer route. Citation conversion, protected templates, structure and truthful verification requirements apply to every route.

## 3. Verify and respond

1. Check output structure and citation conversion; state actual content-verification status without adding an unrequested review.
   DOCX/HTML/PDF validators also check supported project-local link targets: file existence, HTML anchors, DOCX bookmarks and explicit PDF page fragments in `work/`. They preserve targets, handle Word's separate anchor and do not open network/application URLs, paths outside the project or linked files. Source fragments still require canonical source-location verification. A valid location does not prove evidence support or a successful viewer click; unsupported targets remain unchecked.
2. DOCX returns `review`: Word exports PDF and page images automatically. For an existing DOCX, call `editorlm_finalize_word` with `render_only: true`, its `source`, and `open_in: "none"`.
   For an existing HTML/PDF, call `editorlm_finalize_document` with `mode: "validate"`, `source` and matching `format`, omitting `output`. It preserves the input and returns separate structure/reference/template/visual results. HTML checks decoding/document inventory and local anchors; PDF checks parsing, page rectangles and local destinations. Neither verifies external links or evidence support. `not_checked` is not a pass. PDF rendering uses an available local renderer; HTML reports an unavailable isolated renderer until one is configured.
3. Open every `review.pages[].imagePath` using the native image viewer. `ready_for_review` is not verification. If unavailable, report the returned `reason`; do not infer that Word is missing.
4. For DOCX, honor `open_in`; do not open another viewer automatically. For other outputs, call `editorlm_open_project_file`. Report the output name and folder.
5. End by asking the user to review the named output before use or sharing.
6. If visual checks were unavailable, state that clearly. Ask the user to check the affected pages.
7. On failure, preserve outputs and give one supported recovery action. Do not claim delivery is complete.
