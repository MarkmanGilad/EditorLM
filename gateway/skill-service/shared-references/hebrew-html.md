# Hebrew Markdown, HTML and print

- Apply Workflow's Hebrew Markdown rule to sentences, headings and list items. Write `בדיקת MRI הדגימה…` instead of leading with `MRI`. Preserve approved wording, quotes, identifiers and required headings. For an unavoidable Latin opening, set the block RTL and isolate the Latin term. In HTML use `<p dir="rtl"><bdi dir="ltr">MRI</bdi> …</p>`. In plain Markdown use a supported RTL paragraph style or RLM (U+200F) before the LTR isolate (U+2066…U+2069), outside quoted text, code and links. Check punctuation in the preview.
- Write Markdown headers and every row in the same logical order. Use meaningful Hebrew column names in Hebrew tables. Set HTML tables to `dir="rtl"`. Verify the first header appears on the right and each value under its own heading. Isolate numeric ranges and Latin terms as LTR. Preserve English table direction. If alignment fails, correct the direction or style, never reorder the data.
- In an English document, scope styling to Hebrew blocks and tables. For a Hebrew Markdown document, use this single preview and print wrapper. Leave blank lines between the wrapper and Markdown content. Close it with `</div>`.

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
