# HTML and PDF layout

Use this reference for HTML/PDF creation and validation in Finalize. For Markdown conversion, preserve the approved wording, headings, emphasis, lists, tables and readable citations. Conversion is not content revision. Validate an existing PDF directly; do not rebuild it unless the user requested a new rendition.

## Render from styled HTML

1. Preserve the working Markdown. Prepare a delivery copy with citation cleanup from `shared.source-references`. Keep HTML, CSS, clean rendering copies, browser profiles and page images under a hidden internal directory such as `.editorlm/tmp/md-to-pdf/<document-id>/`. Only requested deliverables belong in `work/`; an HTML intermediate is not an extra deliverable. The configured Delivery intermediate is needed only when using the managed Markdown creation tool, as described in the core.
2. Discover installed local tools and fonts; do not copy machine-specific executable paths from another project. Use an available Markdown-to-HTML converter (for example Pandoc), then an installed browser capable of local PDF printing. Use local assets, with no remote fonts or external rendering service. Missing software follows the existing installation approval boundary; report the missing capability instead of silently switching to a lossy export.
3. Create standalone UTF-8 HTML, add explicit screen/print CSS, and verify that it actually affects the rendered document. For Markdown-to-PDF, use **Markdown -> HTML -> print CSS -> browser PDF**. Do not use the current `editorlm_finalize_document` PDF creation route when it passes HTML through LibreOffice and loses custom print styling. The tool's `mode="validate"` remains suitable for structural validation of the resulting HTML/PDF under `work/`.
4. Match the intended Markdown appearance: readable local fonts, heading hierarchy, emphasis, spacing and alignment. Start from the CSS below and adapt column widths and typography to the document. Default to A4 unless requested otherwise. Use approximately 10.5-11 pt body and 9-10 pt table text; these are defaults, not a reason to override an approved template. Keep text selectable. Wait for local fonts and images to finish loading before printing.
5. Disable browser-added dates, URLs and titles in print headers/footers. If page numbers are needed, add intentional page numbering and verify it. Print with the specified paper size, margins, scale and background styles; avoid an accidental second set of browser margins.

## Tables, lists and mixed directions

- For a Hebrew document, set `lang="he"` and `dir="rtl"` on HTML/body. In an English document, scope RTL to the Hebrew blocks and RTL tables. Set the table's direction to RTL and preserve logical column order: the first logical column appears on the right. Do not reverse the columns a second time. Override converter-generated left alignment where right alignment is intended. Preserve intentional numeric-column alignment.
- Use visible cell borders, a distinct header, top-aligned contents and document-specific column widths. Reduce table text modestly before shrinking the whole document. Repeat headers across pages, avoid splitting ordinary rows, and keep a short table together when it fits. Allow a long table to span pages; a row taller than a page needs an explicit layout adjustment rather than a blanket no-break rule.
- Isolate numeric ranges, case numbers and short mixed-direction tokens using `<bdi dir="ltr" class="numeric-token">...</bdi>` where appropriate. Keep a short numeric range on one line. Do not reverse its digits or apply no-wrap to whole paragraphs, long citations or URLs. Where markup cannot be retained, use Unicode directional isolates and inspect the actual result; isolates alone do not prevent line breaks.
- Use real `<ul><li>` and `<ol><li>` structures with visible markers, correct-side indentation, spacing and preserved inline bold text. Do not simulate lists with loose bullet characters.
- Keep headings with following text and avoid isolated lines, clipping and overlap. Preserve readable citation labels and supported link destinations through rendering; visual quality does not verify their legal or evidentiary correctness.

## Print CSS baseline

This CSS is part of the server-delivered reference. Copy it into the internal rendering stylesheet; there is no assumed local skill asset path. Adapt it to the approved document and confirm the result visually.

```css
* { box-sizing: border-box; }
html[dir="rtl"], html[dir="rtl"] body { direction: rtl; text-align: right; }
body {
  font-family: "Noto Sans Hebrew", "Noto Sans", Arial, sans-serif;
  font-size: 14px; line-height: 1.65;
  color: #24292f; background: #fff;
}
h1, h2, h3 { break-after: avoid; }
h1 { font-size: 24px; line-height: 1.35; }
h2 { font-size: 19px; margin: 1.2em 0 .6em; border-bottom: 1px solid #d0d7de; }
p { margin: 0 0 .8em; orphans: 3; widows: 3; }
a { color: #0969da; text-decoration: underline; }
ul, ol { padding-inline-start: 1.5em; padding-inline-end: 0; }
ul { list-style-type: disc; }
li { margin-bottom: .6em; padding-inline-start: .3em; }
.numeric-token { direction: ltr; unicode-bidi: isolate; white-space: nowrap; }
table {
  width: 100%; border-collapse: collapse;
  table-layout: fixed; direction: inherit;
  font-size: 12.5px; line-height: 1.5;
}
th, td {
  border: 1px solid #c5cbd2; padding: .6em .7em;
  vertical-align: top; text-align: start;
  overflow-wrap: break-word;
}
html[dir="rtl"] th, html[dir="rtl"] td { text-align: right; }
th { background: #f2f4f7; font-weight: 700; }
tbody tr:nth-child(even) { background: #fafbfc; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
.keep-together { break-inside: avoid; }
@page { size: A4; margin: 17mm 18mm 18mm; }
@media print {
  body { margin: 0; padding: 0; font-size: 10.5pt; line-height: 1.58; }
  h1 { font-size: 17pt; }
  h2 { font-size: 13pt; }
  table { font-size: 9.2pt; line-height: 1.46; }
  th, td { padding: 6pt 7pt; }
  body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}
```

## Verify and deliver

Compare visible HTML text with the prepared delivery copy, including headings, table cells, lists and citations. Check the final PDF text and links for omissions or unintended substitutions; do not treat extraction order alone as proof of a visual RTL defect. Check font availability/embedding where inspection tools support it.

Render and inspect **every final PDF page**: borders, column order, numeric ranges, list indentation, fonts, wrapping, page breaks, headers/footers, clipping and overlaps. Check relevant link destinations without claiming untested links are verified. Structural validation and generated page images do not replace viewing the pages. Report unavailable checks honestly.

If styling disappears, fix the HTML/browser-print route instead of repeating the same lossy export. Re-render after layout corrections and inspect the affected pages and pagination again. Confirm that the named final file exists and opens. Follow the core's opening, reporting and user-review rules; preserve originals and keep internal intermediates hidden.
