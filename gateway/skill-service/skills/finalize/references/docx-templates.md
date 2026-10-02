# DOCX delivery and templates

## Word first

Use `editorlm_finalize_word` to prepare, validate, render and open Word documents. Use an explicitly selected DOTX or ordinary DOCX as the protected original; the user does not need to add tags or bookmarks.

For a document with several regions (for example claimants, representatives, defendants, title and pleading body), or a template without a single insertion marker, call `editorlm_finalize_word` with `prepare_template: true`, `source` set to the original DOTX/DOCX and `output` set to a new `work/` DOCX. This produces only an editable copy, not a completed document. Inspect its paragraphs, tables, existing styles and layout with available native document capabilities. Decide where each part of the approved content belongs from that structure; fill or replace the relevant regions in the copy, preserving surrounding formatting. Do not ask the user to mark obvious destinations. Ask a focused question only when a destination or required fact is materially ambiguous. Never invent party details or carry sample facts from the original into the user's document as evidence.

A DOCX containing reusable text may be a starter as well as a formatting reference: use only the content role authorized by the user. Keep the original unchanged. Do not replace the entire body merely because markers are absent. Use existing document editing capabilities; EditorLM does not implement a second document editor or a heuristic field matcher.

After agent editing, call `editorlm_finalize_word` with `render_only: true`, `open_in: "none"`, `source` set to the working DOCX and `template` set to the original, then inspect every available rendered page. Keep Word viewing off throughout editing, repairs and repeated review. Preparation and render-only default to no viewing. Open the final document once, after all required checks pass; an explicit repeated Word request activates the existing document instead of creating another instance. Preparation never counts as structural, visual or content verification. If suitable native editing is unavailable, report that limitation; do not require tags as the only recovery.

For simple single-body conversion, the existing Markdown conversion route may still use an `EditorLMContent` control or `EDITORLM_CONTENT` bookmark. These markers are optional conveniences, not a requirement for working with Word templates.

If the final Word viewing request reports `viewing.status` as `failed` or `unavailable`, read `viewing.reason`. For a busy existing document or a timed-out Word call, stop opening attempts and report the saved file and the need to dismiss Word's dialog; do not create another viewing session. Otherwise use `editorlm_open_project_file` once unless the user requested no opening; report if opening remains unavailable. Do not reopen an intermediate or retry viewing during a validation/repair loop. A viewing failure does not mean the saved DOCX must be regenerated.

## Preserve the template

Templates supply formatting only and remain protected. Use the explicitly selected DOTX or DOCX. Otherwise check `.editorlm/templates/defaults/` and `sources/templates/` for a suitable template, applying any language-specific default below: use one clearly suitable template, ask when several fit, and offer no template or a user-supplied one when none fits. A content starter is not a formatting template.

Use existing styles without direct formatting or changes to styles, theme, section layout, headers or footers unless requested. Ask when a required style is missing or a content destination remains ambiguous after inspecting the document; do not silently substitute an unsupported template requirement. New list instances may only reuse existing abstract numbering and restart at 1. Keep technical paths LTR and left-aligned. These requirements apply to any generator.

## Hebrew or mixed Hebrew/English

Unless the user explicitly selected another template, use `.editorlm/templates/defaults/Hebrew-Template.dotx` for Hebrew/RTL output.

Use directional runs, language metadata and native Word lists; do not type literal bullet or number prefixes. Permitted additions are directionality/language metadata and list references or instances under the template rules above. Check mixed-language text and list direction in the rendered pages.

## References and checks

Preserve verified source/page links and readable labels. Resolve supporting local links relative to the working document; for local Word delivery, use encoded `file:` targets with verified fragments. Keep the working Markdown unchanged. Local links are not portable: agree a portable reference format before external sharing. Check both the link address and Word's separate `w:anchor`; opening a file does not prove section navigation.

Supply the selected template when validating an existing DOCX. Read the returned validation results, including unchecked dimensions. Inspect the rendered pages for mixed-language text, lists, page numbers and references. Apply Finalize's shared verification and failure rules.

## Windows Word saving

When editing through PowerShell COM, pass explicitly typed primitive arguments to `SaveAs2`: `[string]$savePath = ...`, `[int]$saveFormat = 16`, then `$document.SaveAs2([ref]$savePath, [ref]$saveFormat)`. An untyped value returned by `Join-Path` can remain wrapped as a PowerShell `PSObject`; this reproduced a non-returning SaveAs2 call in Windows PowerShell, while typed arguments saved the same edited document. Do not diagnose it as a damaged template or a Dropbox permission failure without evidence. Bound the automation attempt, retain its full diagnostic output, and identify only the Word instance owned by that attempt for cleanup. Never close unrelated user documents. Reopen the saved DOCX and validate/render it before delivery; successful saving alone is not verification.

## Optional disability-package pleading template

When medical.il-disability supplies `.editorlm/law/templates/Claim-Template.dotx`, offer it for a court pleading. This is a protected formatting template with generic placeholders, not legal evidence or a completed claim. The same package includes `.editorlm/law/templates/Hebrew-Template.dotx` for ordinary Hebrew documents. Use the pleading template only when selected by the user; the ordinary Hebrew default remains unchanged.
