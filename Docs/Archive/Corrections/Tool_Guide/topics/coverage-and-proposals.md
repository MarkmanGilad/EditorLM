> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Topic: coverage gaps, linked images and optional proposals

Load before publishing coverage, reviewing a linked image, submitting a user transcription, or offering or recording an optional proposal. Field shapes are in the `editorlm_submit_source_coverage`, `editorlm_submit_source_page_review` and `editorlm_get_source_review_queue` schemas.

## Coverage gaps and fallbacks

- During approved Source Processing, a coverage gap left by a managed converter or renderer is inspected with a suitable, already available local tool within the approved scope, and the checked result is published through `editorlm_submit_source_coverage`. The Source Processing fallback contract governs scope, provenance and separate approval for external actions. Unregistered host-tool output never becomes ready evidence for writing.
- Publish a complete user transcription as unverified until the original is checked, then complete review and update affected summaries.

## Linked images (Markdown, HTML, RTF)

- Linked images and RTF picture occurrences appear in the visual review queue. Follow the Source Processing linked-image contract: inspect the original occurrence and context, then publish located coverage while preserving all domains and retained evidence. Alt text or canonical ranges alone cannot verify an image. Missing or changed evidence makes only that item unresolved; it does not invalidate independent canonical text. Reference inventory neither opens local resources nor authorizes external acquisition. RTF locations are original byte ranges, not physical pages, and these items are not OCR or page-review decisions.

## Optional proposals and declines

- An optional review the user declined stays unreviewed and is not offered again. The tools record that decision as `deferred` for a PDF vector-only page and `declined` for a context-specific non-PDF proposal; use the value for the returned item type. Neither waives mandatory review.
- Before offering a non-PDF optional follow-up, read existing proposals for the same context and continue the returned cursor to completion. A changed filter or context starts a new query.
- Record a proposal with the current version, exact location, context and finding. It is neither permission nor evidence. A decline uses the returned proposal identity and exact request quote. The decision stays bound to source, version, context and finding; a new context or finding may justify a new proposal, never a repeat of a declined one. Mandatory OCR and image items cannot be declined through this route, and proposals change no coverage, summary or canonical text.
