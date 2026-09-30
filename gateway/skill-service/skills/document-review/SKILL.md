---
name: editorlm-document-review
description: Review document quality and verify material claims against registered original evidence. Use when the user asks to review, fact-check, verify, or assess a document.
---

# Document Review and Verification

## Load before a dependent action

Load `shared.source-references` before checking or correcting cited material. Load `handwriting.transcription` before inspecting handwriting or leaving it unresolved.

## 1. Review

1. Review only the requested scope against the existing plan and user requirements. A general document review covers both document quality and source support; a narrower request covers only that dimension or section.
2. For document quality, assess structure, clarity, internal consistency, repetition and compliance with requirements. Report concrete findings at their document locations, separately from evidence findings.
3. For source verification, check cited-source readiness through `editorlm_project_status` or `editorlm_get_source_processing_status`, then verify each material claim against original evidence. Canonical text read with `editorlm_read_source_text` is numbered lines only; original locations and page links come from `editorlm_get_source_line_metadata` for those line numbers. Technical reference validation does not verify a claim or complete source processing.

## 2. Record

1. Classify evidence findings as **verified**, **verified with qualification**, **unsupported**, or **not verifiable from available sources**. For a claim whose evidence is absent from the project, name the exact source or clarification needed.
2. For a requested full review, create or update the configured `Verification` path pattern, identifying the reviewed document, scope, quality findings, evidence findings with source locations, and remaining corrections or gaps. A focused check reports within its requested scope without creating a full-review record.

## 3. Correct the document

A review request alone does not authorize rewriting. For approved corrections to an existing user-facing working or deliverable document, start at the beginning: present one concrete correction, wait for approval, apply it, then present the next. If the user asks to apply all corrections together, initially or later, complete the remaining corrections without further approvals. Do not ask again for a specific correction already approved. This rule does not apply to plans or internal records.

## 4. Resolve source issues

Return source uncertainty and canonical-text corrections to `editorlm-source-processing` within the approved scope. Reuse completed visual reviews and resolved readings; do not create a separate handwriting correction document. After an approved document or source correction, recheck affected findings and update the existing verification record when present.
