# DOCX sources

Use this reference for an approved DOCX source, together with [Convertible sources](convertible-sources.md) for coverage, summary and completion. No extra approval is needed for local extraction/rendering within that scope. Installation, acquisition and external transmission retain their separate approval boundaries.

## Inventory and source locations

Read the reported `docxInventory` fields for text, visual occurrences, sections and gaps. Extraction retains body/table/textbox/story text and stored chart/SmartArt labels; labels, alternative descriptions and orphan media are not verified visual meaning. Unknown components and property subtrees remain explicit review gaps. An empty visual list does not prove a complete scan.

Locations identify the original part, structural address and logical paragraph/table/story. They are not page numbers. Headers/footers have separate section/default/first/even occurrences, including inheritance. Eligibility does not prove printing: a one-page section with a first-page header may never display its default header.

Current inventory/binding version is 5 and coverage is `docx:7`. Older approvals require approved re-extraction and review; setup never reprocesses sources automatically. Preserve useful existing work and inspect the reported gap before deciding the next action.

## View and identify each occurrence

Use `editorlm_get_source_review_queue` with `item_type: "visual"`, filters and cursors; resolved decisions are in history. Use `editorlm_get_rendered_source_page` for a Writer page/crop or `view_kind: "sheet"` navigation. Existing LibreOffice is required for Writer; never install it automatically. Retain the returned derivative identity. A successful PDF export does not prove that every diagram appeared.

Match the exact occurrence against the page and source context. A paragraph/table may span pages, its floating image may appear on a later page, and identical captions/assets can identify different occurrences. Keep ambiguous, clipped or unseen content unresolved; do not invent a page from an anchor or image hash. Citations retain the original DOCX logical location; label a derivative page explicitly as a temporary Writer page.

## Publish the verified reading

Submit through `editorlm_submit_source_page_review`, `item_type: "visual"`, individually or in batches of up to 50 against one queue version/map hash. `reviewed` needs complete checked text and its origin; `not_material` needs a contextual reason; `unresolved` preserves a gap. Never edit canonical text, maps or registry files manually.

For Writer decisions, supply `mapping` with the viewed `derivative_path`, `derivative_id`, `derivative_sha256`, inspected `page_start`/`page_end` and a `basis` identifying the exact occurrence. Optional normalized `crop` applies to one page. The tool preserves hashed evidence but cannot prove the agent's semantic judgment.

When `embeddedImageReviewEligible: true`, the original image can be viewed with `asset_id` and the current source hash. Only if original bytes plus occurrence context suffice, submit `mapping: {kind: "embedded_image", asset_id, asset_sha256, basis, context_basis}`. Explain both content and context. Eligibility is not proof that the image is fully visible: paragraph line height, clipping, captions or spatial relationships can still require Writer. Floating, cropped, transformed, grouped and unsupported images cannot use this route. Identical bytes never merge occurrence decisions.

## Writer's selected view and freshness

- Rendering uses a private copy and preserves original bytes. Passive hyperlink text remains; destinations are removed. External images/templates and active references remain blocked.
- Stored field results are frozen, without recalculation or loading external content. A cached PAGE value can differ from the Writer page. Missing results or malformed boundaries remain blocked; inspect meaning and currency independently.
- Inserted/moved-to content remains; deleted/moved-from content, comments and previous property revisions are excluded. This does not accept changes in the original. Unsupported structural revisions remain blocked with `writer_revision_structure_unverified`.
- Both extraction and Writer select the supported AlternateContent fallback; inactive branches are excluded. Missing/ambiguous fallback blocks Writer with `writer_alternate_fallback_unavailable`. This verifies the selected fallback, not every native SmartArt layout. Stored diagram labels alone do not verify the rendered nodes or relationships.
- Saved reviews depend on the unchanged original, occurrence/context mapping and retained evidence hashes, not the current Writer or fonts. Queue/status reads do not render or rewrite reviews. For an existing decision, use the page-viewing tool with mode review, review_element_id, source_sha256 and location_map_sha256. Omit page for a single-page mapping or embedded image; select a derivative page within a multi-page mapping. The tool opens the retained PDF/image without Office, including after cache cleanup. Missing or damaged evidence is a focused error, never a silent fresh render. A policy-version change alone does not invalidate a decision; a demonstrated relevant source, mapping or fidelity failure does. New renders and new mappings still validate their rendering environment.

## Finish the approved scope

Reread affected canonical ranges after publication, retain the returned version, and refresh affected summaries. Visual decisions do not automatically close every coverage domain. Apply the explicit coverage procedure in Convertible sources, preserve remaining limitations and use the aggregate source status before declaring completion. Current canonical text remains available for explicitly scoped embedding while visual obligations stay open. Another incomplete source does not stop work on this approved source; valid portions retain the shared evidence-use policy.

A missing or changed retained review image/PDF affects only its dependent occurrences. The queue exposes them as `unresolved` with `evidenceUnavailable`; their recorded readings remain in canonical text, without a current verification claim. Continue unrelated review work. Text reads and search metadata report `unverifiedVisualItems`, and affected visual locations carry `verification: "evidence_unavailable"`. Restore the recorded evidence or publish a newly inspected mapping; do not silently rerender or discard prior readings. Restoring unchanged evidence requires no repeated semantic review. Status reads project these facts without writing; an explicit readiness refresh may publish them.
