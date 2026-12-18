# Source citations and versions

## Working citations

Original links belong in user-facing findings and documents.

- **Original links:** reuse a current link; otherwise call `editorlm_get_source_line_metadata` with the source path, saved full version (from the source read), `detail: "links"` and selected citation anchors. A span such as `L123-L145` describes the passage, not a request to fetch every line's links: normally use `line_ranges: [123, 145]`, or one endpoint if sufficient. Use judgment; add an interior line or a full range only when the chosen citation needs it. Batch up to 20 selectors per call. Never read source text only to obtain a link or infer physical pages from line numbers or printed page labels; report missing mappings as unresolved.
- `versionStatus: "changed"` means the version relied on is no longer current: do not cite through it. Reread the current text, then derive the citation again. Never relabel old findings with a fresh hash.
- In multi-source Markdown, put a machine-readable citation right after the visible source link: `<!-- editorlm-source-ref: [sources/example.pdf#L12-L25] -->` (`#L12` for one line). Percent-encode `%`, `[`, `]` and `#` inside the path; Hebrew and spaces stay readable.
- For PDFs, use the `locations[].link` returned by the metadata tool, labelled with the readable document name and physical page, e.g. `Document name, p. 42`. Labels never show paths, encoding or line ranges.
- For PowerPoint (PPTX), use the `slide[N]` prefix of each cited line’s `sourceLocation`, including nested locations. Check both ends of a range. Flag missing mappings as unresolved.
- When creating or correcting citations, copy the exact `locations[].link` targeting the first cited slide. Keep every `/open-slide` parameter, including the original line. Link the whole label. For `מצגת 4.2, שקף 2` target slide 2. For `מצגת 4.2, שקפים 26–27` target slide 26 and show the full range. In Hebrew, isolate the numeric range left-to-right (U+2066 before the first digit, U+2069 after the last) in the label only. Link nonconsecutive slides separately.
- If only the presentation path is returned, link just the name and put the slide numbers beside it as plain text. In Markdown, resolve that path relative to the document and encode each path segment once. Explain once that the link opens the whole file. Never invent a fragment or substitute a rendered copy.
- For notebooks, link the original file and label the mapped cell. Never invent a cell fragment or link a rendered derivative.
- A path is not source identity: report deleted, ambiguous or changed targets; never substitute another file or a new version's same-numbered page. Do not rewrite documents merely to upgrade path-only links.

## Source versions

- Keep one `<!-- editorlm-source-versions: {"schemaVersion":1,"sources":{...}} -->` comment mapping each decoded NFC source path to the `{sourceId, versionId, canonicalRevision, sourceSha256, canonicalTextSha256}` returned when it was read.
- For disability-regulation RAG combined with `search_impairment_schedule`, the registered copy's `sourceSha256` must equal the lookup's `source_sha256`; otherwise label the results unverified against the structured schedule.

## Reference checks

- Run `editorlm_check_references` with `documents`, resolve failures and report unchecked or stale items. It validates references and targets, not claim support, approved scope or coverage. Separately check original-page links for PDF citations in user-facing material.
- For PPTX, compare each label and destination with the mapped lines. A valid file link alone cannot confirm navigation. Treat a mismatched target or range as an error and look up the original lines again. When testing, click two different citations to the same presentation in the editor, keeping it open between clicks, and verify the first slide of a cited range.
- Use explicit anchors (`<a id="editorlm-findings"></a>`, `#editorlm-findings`), never guessed heading slugs; local links resolve relative to the linking file.
- Report structural validation, claim verification and actual open/click testing separately; claim viewer testing only when performed.
- Put literal citation examples in code spans or fences, or the checker validates them.

## Delivery

- Convert working citations to readable source names and checked physical pages/locations; keep supported original links, keep readable labels where a link is unsupported, and state the limitation or remaining uncertainty.
- Remove `editorlm-source-ref` comments, the source-versions comment and working anchors; convert internal working links. The managed Markdown finalizer rejects remaining active references, version metadata or working anchors/links.
