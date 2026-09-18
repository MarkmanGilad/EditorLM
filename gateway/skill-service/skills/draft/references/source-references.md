# Working references and delivery

- Choose and combine the corpus map, source summaries, semantic search, canonical text and original locations according to the task. No retrieval or reading route has priority or a required order. Summaries and search results aid navigation; ground material claims in original evidence.
- For machine-readable source references in multi-source Markdown use `[sources/path#L12-L25]` or `[sources/path#L12]`. Encode `%`, `[`, `]`, `#` inside paths; leave Hebrew and spaces readable. Use one raw `#L` delimiter.
- In user-facing working documents, accompany every PDF line citation with a clickable original-page link labeled with the source name and physical page. Place the line citation immediately after its readable link in a reserved hidden comment: `<!-- editorlm-source-ref: [sources/example.pdf#L12-L25] -->`. The model reads this exact source/range from the Markdown and the checker validates it; retain source-version metadata too. Do not put the citation in an ordinary comment or code span, which the checker ignores. Use the matching `locations[].link` and `sourceLocation` returned by `editorlm_read_source_text` for the cited lines: `[Source name, p. 2](vscode://editorlm.editorlm/open-pdf?path=sources%2Fexample.pdf&page=2)`. For citations spanning pages, link each supporting page. Never infer a physical page from line numbers or printed page labels; report missing mappings as unresolved.
- Visible link labels contain only the readable document name (normally without its file extension) and physical page number, e.g. `אוסמו תיק רפואי, עמ׳ 42`. This is a formatting example, not a verified page for an existing source. Never display `sources/`, URL encoding, `#L`, or a technical line range in the label. Keep paths intact in link targets and reserved comments; use separate page links when needed and separate the link from the preceding sentence with a space.
- Audit that each PDF citation has its matching page link before handoff, including reused evidence entries. The reference checker validates existing references and page targets; it does not detect a missing link, prove that a page supports a claim, or exercise the viewer. Report structural validation separately from actual click/open testing; claim the latter only when performed in the target app.
- For PPTX/notebooks, link the original file and label its mapped slide/cell and output when applicable; retain the canonical line citation and version. File links open the file only: never invent a slide/cell fragment or link a rendered PDF derivative. At delivery, preserve a supported file link or a readable source/unit label and report any link limitation.
- Keep one `<!-- editorlm-source-versions: {"schemaVersion":1,"sources":{...}} -->` comment. Each decoded NFC source path maps to the exact `{sourceSha256, canonicalTextSha256}` returned when read.
- Recheck every affected citation before changing a source's recorded version. Never relabel old findings with a fresh hash.
- Registered source summaries use `[L12-L25]` and their registry version instead; do not duplicate metadata.
- For a waived law/regulation, use the corpus description, bounded canonical search and available retrieval tools, then verify against the original. No summary is required; the description and search results are navigation, not evidence. Follow Corpus Map's Summary policy.
- Only code spans and fenced blocks are literal examples. Indentation alone does not hide citations; fence indented code examples. A citation used as a link label is checked both as a citation and a link.
- Run `editorlm_check_references` with `documents` for technical checks. Resolve reported failures; report unchecked or stale items honestly. This does not verify claims.
- Use explicit working anchors such as `<a id="editorlm-findings"></a>` and `#editorlm-findings`; do not invent heading slugs.
- Local Markdown links with fragments resolve relative to the linking file; anchors must exist exactly once in the target file. The same ID may occur once in each file. A local file's existence alone does not validate its fragment.
- Version entries require an existing canonical text and full SHA-256 strings. The checker does not compare an approved scope or detect missing coverage; specialized skills own any coverage meaning of additional version entries.

## Requested artifacts

- Draft directly when writing is requested. Create a plan, gap review or separate verification only when requested.
- Share one unique document ID across `work/<id>.md`, `<id>.PLAN.md`, `<id>.VERIFICATION.md`, `<id>.delivery.md` and exported formats. Identify the target document in a plan or verification; never overwrite another document's artifacts.
- Limit review to the requested scope. A research answer may stay in chat.

## Finalize

- For managed finalization starting from Markdown, prepare `work/<id>.delivery.md` separately; preserve working Markdown and its version metadata. Refresh the delivery copy after substantive changes. This intermediate copy is not required for an existing document or one produced directly with another available generator; do not convert that artifact back to Markdown just to deliver it.
- Replace citations with source name + checked physical page/location using `editorlm_read_source_text`. Preserve uncertainty when exact original locations are unavailable.
- Remove internal version metadata and reserved `editorlm-source-ref` comments after converting their references. Convert working anchors/links to supported output references, or readable section labels without links.
- Send a prepared Markdown delivery copy to the creation finalizer; it does not resolve citations. Validate an existing DOCX with `render_only` and an existing HTML/PDF with `mode: "validate"` and no output. For another format use available format-specific validation, preserve originals and report any unsupported check. Every creation route must convert citations, preserve templates and Hebrew directionality, and honor separate external-service or installation approval.
- Check output structure, remaining links, footnotes and text boxes; no active reserved references or internal metadata may remain. Literal code examples may remain.
- Perform available visual checks and state limitations. Report actual content-verification status; do not create a verification report merely to deliver.
