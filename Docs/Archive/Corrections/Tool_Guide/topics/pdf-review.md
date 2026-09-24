> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Topic: PDF review

Load before any PDF review-queue work. Queue filters, submission fields and mapping shapes are in the `editorlm_get_source_review_queue` and `editorlm_submit_source_page_review` schemas; Source Processing determines the review sequence.

## Page classification (`pdf:5`)

- Mandatory appearance review covers detected independent raster images, not every physical page. Text-only pages and classified page scans have no separate appearance requirement. A page scan is one non-stencil raster covering at least 95% of the CropBox area and of each dimension, plus only valid ImageMask stencils contained in its visible polygon; selectable OCR overlays are allowed; SMask/Mask do not qualify an additional raster. Every additional image still requires review. Inside a scan, visual detection relies on OCR signals or later findings; embedded selectable text has no invented confidence score.
- Current inventory is required for coverage publication. Preserve `pdf-uninterpreted-content` for actual annotation, resource or traversal gaps.

## Queue rows and OCR reasons

- The queue returns one row per page with actual review work. Use its documented filter for transcription, visual work or both; do not infer work from a physical page alone.
- All three OCR reasons are mandatory: `empty-output`, `character-noise` and `low-confidence-rate` (more than 20% of content words below 70% confidence; exactly 20% or exactly 70% do not qualify). Read `ocrReviewReasons` as returned; never recompute them.
- Extraction publishes OCR text and valid locations before review, retaining review reasons and pending counts. Explicitly scoped use or embedding of that text does not waive mandatory review. Completion republishes the reviewed corrections; missing required decisions reject completion without deleting valid text. Same-source decisions survive OCR publication.

## Independent images

- Submit an independent-image decision through the documented visual route with the returned identity, current version and a whole-original-page mapping. Inspect the complete original page before a reviewed or not-material decision; OCR confirmation and crops alone cannot certify it. Reviewed appearance requires visual text and origin; unresolved uses a note without mapping.

## Vector-only proposals

- A vector-only drawing is an optional visible proposal with no quantity threshold or materiality classifier. It never blocks completion and remains visible in status and search metadata. Present one combined proposal per source; one user decision covers its source and version scope, so do not ask again per page or batch. A decline remains in history without a review claim or repeated prompts, and never waives a mandatory image or OCR item. Selectable labels do not prove graph data or meaning.

## Attachments

- The attachment inventory scans catalog-reachable holders (embedded files, associated files, page annotations, structure elements) with limits and cycle handling. Only a completed scan with no declarations supports absence within its recorded scope. `attachmentsStatus=unknown` without findings neither blocks completion nor proves absence; scan limits without a declaration remain nonblocking unknown coverage. Actual declarations and malformed, unreadable or cyclic structures require focused handling. Payloads, external resources and unreachable objects are never opened. Report source-specific scan limitations in completion notes and corpus navigation.

## Original-page links

- `locations[].link` from `editorlm_get_source_line_metadata` is bound to the registered `sourceId`, `versionId` and page; canonical-text citations also carry `canonicalRevision`. Renames resolve to the current path; deleted or ambiguous identities open no substitute; a changed version opens the current document at its beginning without verifying the old citation. Path-only evidence links display an identity-verification limitation before opening, and the reference checker marks them unverifiable.
