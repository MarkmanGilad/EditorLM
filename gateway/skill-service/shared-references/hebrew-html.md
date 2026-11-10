# Hebrew HTML and print direction

- Start a Hebrew sentence with a natural Hebrew word when possible (e.g. `בדיקת MRI`). If a Latin term must come first, set the paragraph to `dir="rtl"` and isolate the term with `<bdi dir="ltr">MRI</bdi>`. Preserve quotations and approved wording. Check the opening and punctuation in the rendered output.
- Set each RTL table to `dir="rtl"` and write headers and cells in logical order. In the preview, verify that the first header is on the right and each value sits under its header. Set Hebrew cell paragraphs RTL and isolate English terms and numeric ranges as LTR.

In an English document, apply these rules only to Hebrew passages and RTL tables. For Hebrew documents, use this block for Markdown preview and direct printing. Wrap the content in the shown `div` and close it with `</div>`:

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

For HTML/PDF delivery, follow Finalize and its `finalize.pdf-layout` reference. Preserve the working Markdown; in the internal rendering copy, replace this preview-only block with explicit document and print styles. For a Hebrew document, confirm `lang="he"` and `dir="rtl"` on the generated HTML document and body, RTL and print CSS, and mixed-direction text in available print renderings. General validation and delivery follow Finalize and the tool contract.
