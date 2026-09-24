> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Topic: DOCX and XLSX occurrence review

Load before viewing or reviewing a DOCX or XLSX occurrence. View kinds, modes and mapping shapes are in the `editorlm_get_rendered_source_page` and `editorlm_submit_source_page_review` schemas; Source Processing determines the review sequence.

## Viewing a derivative page

- View a DOCX through its Writer derivative; sheet views are navigation only. An existing LibreOffice installation is required; never install it automatically. Keep the returned derivative identity and writer-page label, but keep citations tied to the original logical location: rendered pages are not verified component mappings.
- For a completed occurrence with retained evidence, use the documented review route and its returned review identity. The server resolves retained evidence; never supply a path. Viewing it needs no Office installation, and cache cleanup does not delete it.

## Submitting a Writer or Calc mapping

- Reviewed and not-material submissions use the derivative identity and inspected page range returned by viewing, with a basis showing how the occurrence was identified. The retained snapshot does not prove the semantic judgment. Keep ambiguous mappings unresolved and use the shared visual queue for DOCX occurrences.

## Embedded-image route

- When the queue marks an embedded image eligible, inspect the original image with its logical occurrence context. If those resolve the occurrence, use the documented embedded-image mapping and explain the basis; identical image bytes never merge distinct occurrences. If layout is material or context ambiguous, use Writer or leave it unresolved. Floating, transformed or unsupported components, and any occurrence without the eligibility flag, require Writer or approved re-extraction. Changing retained evidence invalidates its review. Neither route closes all coverage domains by itself.

## What the private Writer copy shows

- Links: passive hyperlinks keep their displayed text; external destinations are removed only from the private rendering copy, which records the copy hash and removed relationship identities. External images and templates and disguised active link references remain blocked.
- Fields: simple and balanced complex fields render their stored results only, including supported nested fields; instructions and controls are removed, nothing is recalculated or loaded. A stored PAGE result may therefore differ from the temporary Writer page number. The derivative records each frozen field and a stored-content-only limitation: judge its meaning and currency independently before closing coverage. Missing results, malformed field boundaries and unevaluated revision field instructions stay blocked with a diagnostic; never enable updates or network loading to bypass them.
- Revisions and comments (current view): inserted and moved-to content is kept; deleted and moved-from content, comments and earlier property revisions are excluded; surviving field results are then frozen. Original bytes and component addresses stay in provenance; this is not acceptance of the changes. Inspect the result before resolving a revision or comment gap. Deleted paragraph or row markers, cell revisions and custom-XML revision ranges stay blocked with `writer_revision_structure_unverified`; do not claim those views were verified.
- Headers and footers have separate logical occurrences and may be inherited. Use the inventory's eligibility and display conditions; an eligible variant need not appear on a physical page. Do not equate section index with page number or infer a printed occurrence without inspecting the derivative. Older inventories require approved re-extraction; nothing is reprocessed automatically.
- SmartArt and charts: extraction and Writer both use the supported AlternateContent fallback only. Writer removes inactive choices in the private copy, records the selection with the original address, and refuses a missing or ambiguous fallback with `writer_alternate_fallback_unavailable`. This verifies the selected fallback view, not every alternate layout; available labels or a successful conversion do not prove the diagram appeared or its relationships were understood.
- Unknown components: extraction preserves readable descendants of unknown Word blocks while recording an explicit gap, including empty components; property subtrees stay explicit review gaps. Inventory/binding v5 and `docx:7` coverage reject prior approvals; approved re-extraction and review are required.

## Retained evidence and availability

- Saved mappings bind the original source, occurrence, context, evidence and inspected range. Current Writer, Calc or font changes alone do not reopen them, nor does a derivative-policy version change; a demonstrated fidelity fault reopens only affected occurrences. Queue and status reads use this evidence without launching Office or rewriting reviews.
- A missing or changed retained snapshot marks only the dependent occurrences `unresolved`/`evidenceUnavailable`, preserving their recorded text and unrelated review work; affected visual locations carry `verification: "evidence_unavailable"` and text and search metadata expose `unverifiedVisualItems`. Restore the recorded evidence or publish an inspected mapping. Reads never repair evidence or write readiness, and a retained transcription alone does not imply verification.
