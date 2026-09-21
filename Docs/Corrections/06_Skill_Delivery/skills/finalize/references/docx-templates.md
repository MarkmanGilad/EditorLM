# DOCX delivery and templates

## Word first

Use the local Word application through `editorlm_finalize_word` with the selected template. Follow its tool contract for creation, validation of existing DOCX files and opening the output.

If the Word finalizer reports `viewing.status` as `failed` or `unavailable`, use `editorlm_open_project_file` unless the user requested no opening; report if opening remains unavailable.

## Preserve the template

Templates supply formatting only and remain protected. Use the explicitly selected DOTX. Otherwise check `.editorlm/templates/defaults/` and `sources/templates/` for a suitable template, applying any language-specific default below: use one clearly suitable template, ask when several fit, and offer no template or a user-supplied one when none fits. A content starter is not a formatting template.

Use existing styles without direct formatting or changes to styles, theme, section layout, headers or footers unless requested. Ask when a required style or content destination is missing; do not silently substitute an unsupported template requirement. New list instances may only reuse existing abstract numbering and restart at 1. Keep technical paths LTR and left-aligned. These requirements apply to any generator.

## Hebrew or mixed Hebrew/English

Unless the user explicitly selected another template, use `.editorlm/templates/defaults/Hebrew-Template.dotx` for Hebrew/RTL output.

Use directional runs, language metadata and native Word lists; do not type literal bullet or number prefixes. Permitted additions are directionality/language metadata and list references or instances under the template rules above. Check mixed-language text and list direction in the rendered pages.

## References and checks

Preserve verified source/page links and readable labels. Resolve supporting local links relative to the working document; for local Word delivery, use encoded `file:` targets with verified fragments. Keep the working Markdown unchanged. Local links are not portable: agree a portable reference format before external sharing. Check both the link address and Word's separate `w:anchor`; opening a file does not prove section navigation.

Supply the selected template when validating an existing DOCX. Read the returned validation results, including unchecked dimensions. Inspect the rendered pages for mixed-language text, lists, page numbers and references. Apply Finalize's shared verification and failure rules.
