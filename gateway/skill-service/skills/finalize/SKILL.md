---
name: editorlm-finalize
description: Produce or update a validated DOCX, PPTX, PDF, or HTML deliverable from project work. Use when the user asks to export, convert, finalize, deliver, or visually verify a document.
---

# Finalize

## Route by output

Offer Word (DOCX), PDF, PowerPoint (PPTX) or HTML and ask which format the user wants, unless already specified. For another requested format, check how it can be produced. Use the route below and load its applicable references through `get_skill_reference` before the dependent action:

- DOCX creation, template selection or validation: `finalize.docx-templates`, including its Hebrew/mixed-direction section when applicable.
- HTML/PDF creation or validation: load `finalize.pdf-layout`; it defines the styled HTML/browser-print route and structural validation. Also load `shared.hebrew` for Hebrew or mixed-direction content.
- PPTX: prefer local PowerPoint for creation, editing, rendering and opening when installed and accessible through available tools; otherwise use an available presentation skill or generator. Inspect rendered slides for text overflow, overlap, clipping, directionality and readable source labels.
- Any cited delivery: also `shared.source-references` for citation conversion and removal of internal metadata.

## Shared delivery rules

- Preserve originals and protected templates. Keep editable and generated outputs under `work/`, distinguish intermediate from final, and keep internal temporary files outside it. Installation, external services and exceptions to template/directionality requirements need the applicable approval.
- Validate an existing document directly; do not recreate it or round-trip it through Markdown. For the Markdown-to-managed-finalizer route, create the configured `Delivery intermediate` path pattern under `shared.source-references` (converted citations, no internal metadata), pass it to the finalizer, and delete it after the output is created; the working Markdown stays unchanged. Every creation route follows the same format and citation requirements.
- Check structure and inspect every available rendered page or slide. Distinguish structural, visual and content verification: `not_checked` and `ready_for_review` are not passes. Report missing visual checks and actual content-verification status without adding an unrequested review. Note a missing review recommendation once and honor a direct delivery request.
- At delivery, open the output for the user unless the user explicitly requests no opening: follow the DOCX reference for Word and prefer PowerPoint for PPTX as above; use `editorlm_open_project_file` for HTML/PDF or when PowerPoint opening is unavailable. Report its filename and containing folder, and ask the user to review and approve the named output before use or sharing. If visual checks were unavailable, ask the user to inspect the affected pages or slides.
- On failure, preserve outputs, report the supported reason and give one recovery action; do not claim delivery is complete.
