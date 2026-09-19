---
name: review
description: Cloud-managed workflow for reviewing a draft against registered original evidence and recording verification results. Use when the user asks to review, fact-check, verify, or assess support for a draft.
---

# Review

- Follow [Working references and delivery](../draft/references/source-references.md).

## 1. Review

1. Check the current processing status of every cited source using `editorlm_project_status` or `editorlm_get_source_processing_status`. Apply Valid portions of sources in the workflow: verify each claim from current valid passages even when other portions are incomplete. A stale passage or invalid location remains unusable until checked again.
2. Review the requested scope against available subject, plan, requirements and original evidence. Continue with supported claims; qualify or leave unverified only claims affected by material gaps.
3. Within that scope, verify every material item against originals with direct precise links.

- A successful `editorlm_check_references` result does not establish source-processing completion.
- Canonical text, including unreviewed OCR, can support work without a completed source or summary. Check the relied-on reading; pending mandatory OCR/image reviews remain open, and text availability or embedding alone does not verify a claim.

- For visual checks, use `editorlm_get_rendered_source_page` with `mode: "current"` and the expected `source_sha256`; resolve version mismatches before treating an image as support. Navigation sheets navigate only. Viewing does not submit an OCR review or correct canonical text.
- For an already completed DOCX/XLSX occurrence with retained evidence, use the tool guide's `mode: "review"` route with `review_element_id` and current source/map hashes. Reuse the bound evidence; a changed Office installation alone is not a reason to repeat its review.
- Apply the tool guide's visual version and cost contracts. For handwriting, apply the included skill's inspection, faithful-transcription and uncertainty contracts.

- Return source gaps that need resolution for the requested work to `editorlm-resolve-unclear-sources` for its general user-completion procedure; do not create a separate handwriting correction document.

## 2. Record

1. Classify: **verified**, **verified with qualification**, **unsupported**, or **not verifiable from available sources**.
2. For full review, create `work/<document-id>.VERIFICATION.md`.

## 3. Correct

1. Do not rewrite unless requested; recheck every fix.
2. Reuse completed visual OCR reviews and resolved readings.
3. Return remaining source uncertainty to Source Processing; publish resolved canonical corrections through its existing route.
4. For broad revisions, apply one or two approved changes unless asked to complete all.
5. When required corrections resolve, recommend Finalize. Do not export unless requested.

## 4. Hand off

- If corrections are needed and not already requested or approved, ask approval for the first concrete correction or small group. Otherwise apply the approved scope under Correct without asking again.
- If evidence is missing, request the exact source or clarification needed before claiming verification.
- If the review is clear, recommend the requested final format, or ask which format the user wants.
- If reviewing an already-final deliverable, ask for user acceptance; do not restart the workflow.
