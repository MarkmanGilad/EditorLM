# Source citations and versions

## Working citations

Source summaries carry line references and one version header only (Source Summary owns them). Original links belong in user-facing findings and documents.

- **Original links:** reuse a current link or call `editorlm_get_source_line_metadata` with the source path, the cited line numbers or ranges, the saved full version (from the summary header, or from the read that produced the reference) and `detail: "links"`, up to 20 ranges per call. Never read source text only to obtain a link. Never infer physical pages from line numbers or printed page labels; report missing mappings as unresolved.
- `versionStatus: "changed"` means the version relied on is no longer current: do not cite through it. If it came from a summary, have the summary refreshed under Source Summary; if it came from a direct read, reread the current text; then derive the citation again. Never relabel old findings with a fresh hash.
- In multi-source Markdown, put a machine-readable citation right after the visible source link: `<!-- editorlm-source-ref: [sources/example.pdf#L12-L25] -->` (`#L12` for one line). Percent-encode `%`, `[`, `]` and `#` inside the path; Hebrew and spaces stay readable.
- For PDFs, use the `locations[].link` returned by the metadata tool, labelled with the readable document name and physical page, e.g. `Document name, p. 42`; Use judgment, but prefer the passage's start and/or end as separate line numbers (e.g. `line_ranges: [123, 134]`) over its full range. Request additional lines or ranges only when needed for the chosen citations. Labels never show paths, encoding or line ranges.
- For PPTX and notebooks, link the original file and label the mapped slide/cell; never invent a slide/cell fragment or link a rendered derivative.
- A path is not source identity: report deleted, ambiguous or changed targets; never substitute another file or a new version's same-numbered page. Do not rewrite documents merely to upgrade path-only links.

## Source versions

- Keep one `<!-- editorlm-source-versions: {"schemaVersion":1,"sources":{...}} -->` comment mapping each decoded NFC source path to the `{sourceId, versionId, canonicalRevision, sourceSha256, canonicalTextSha256}` returned when it was read.
- For disability-regulation RAG combined with `search_impairment_schedule`, the registered copy's `sourceSha256` must equal the lookup's `source_sha256`; otherwise label the results unverified against the structured schedule.

## Reference checks

- Run `editorlm_check_references` with `documents`, resolve failures and report unchecked or stale items. It validates references and targets, not claim support, approved scope or coverage. Separately check original-page links for PDF citations in user-facing material; internal source summaries are exempt.
- Use explicit anchors (`<a id="editorlm-findings"></a>`, `#editorlm-findings`), never guessed heading slugs; local links resolve relative to the linking file.
- Report structural validation, claim verification and actual open/click testing separately; claim viewer testing only when performed.
- Put literal citation examples in code spans or fences, or the checker validates them.

## Delivery

- Convert working citations to readable source names and checked physical pages/locations; keep supported original links, keep readable labels where a link is unsupported, and state the limitation or remaining uncertainty.
- Remove `editorlm-source-ref` comments, the source-versions comment and working anchors; convert internal working links. The managed Markdown finalizer rejects remaining active references, version metadata or working anchors/links.
