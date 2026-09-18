# Hebrew HTML and print direction

- Prepare `.delivery.md` with converted citations for managed creation from Markdown only. Existing HTML/PDF created with another available generator goes directly to validation and available visual review.


Use this reference for user-facing Hebrew Markdown and for Hebrew HTML or PDF output.

A `dir="rtl"` wrapper alone is insufficient for printing. For Markdown preview and direct printing, place this managed block at the start of the Markdown, wrap the content in the shown `div`, and close it with `</div>`:

```html
<!-- editorlm-hebrew-html-start -->
<style>
html, body, .vscode-body, .markdown-body, .markdown-preview, #write {
  direction: rtl !important;
  text-align: right !important;
}
ul, ol { padding-right: 2em !important; padding-left: 0 !important; }
blockquote {
  border-right: 3px solid #999;
  border-left: 0;
  padding-right: 1rem;
  padding-left: 0;
}
@media print {
  html, body, .vscode-body, .markdown-body, .markdown-preview, #write {
    direction: rtl !important;
    text-align: right !important;
  }
}
</style>
<!-- editorlm-hebrew-html-end -->

<div dir="rtl" lang="he" style="direction: rtl !important; text-align: right !important;">
```

For managed HTML/PDF creation from Markdown, use the Finalize tool. It removes this presentation block and wrapper, then emits `lang="he"` and `dir="rtl"` on the HTML document and body together with equivalent RTL and print CSS. An alternative available generator must meet the same Hebrew document and print-direction requirements. Confirm those attributes and the RTL CSS in generated HTML. For an existing HTML/PDF use `editorlm_finalize_document` with `mode: "validate"`, matching `format` and no `output`; do not round-trip it through Markdown. Structural validation does not prove print layout: inspect available rendered pages and report unavailable visual checks.
