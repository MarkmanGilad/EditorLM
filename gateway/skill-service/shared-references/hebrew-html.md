# Hebrew HTML and print direction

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

For HTML/PDF delivery, follow Finalize and its `finalize.pdf-layout` reference. Preserve the working Markdown; in the internal rendering copy, replace this preview-only block with explicit document and print styles. With any generator, confirm `lang="he"` and `dir="rtl"` on the generated HTML document and body, RTL and print CSS, and mixed-direction text in available print renderings. General validation and delivery follow Finalize and the tool contract.
