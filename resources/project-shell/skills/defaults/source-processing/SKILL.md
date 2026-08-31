---
name: source-processing
description: Process an approved source scope into local summaries, navigation, and embedding-ready records.
---

# Source Processing

Read and follow the shared language, brevity, approval, evidence, writing, and next-action rules in project `AGENTS.md`.

## Activation

If the user explicitly requests one existing source, that file is the complete scope. Apply the shared skipped-step rule without another choice question; the request approves its local reading, conversion, and summarization. Inspect only its registry record and required tool guidance—not the subject, corpus map, or other sources.

For unscoped **Assess Source Processing**, inspect `work/PROJECT_SUBJECT.md`, the registry, and corpus map. If complete, continue to **Review Evidence Gaps**.

## Scanned-document rule

For a Hebrew, mixed-language, or no-selectable-text scan, use agent vision to transcribe every page — not merely view it — per [targeted-visual-verification.md](references/targeted-visual-verification.md). A missing or failed local OCR engine is not a blocker and never requires stopping or permission. Mark the source unprocessed only when agent vision cannot inspect the pages, stating that exact limit.

## Workflow

This is one continuous sequence — do not stop after step 3 to report progress; steps 4–7 are still part of the same approved scope.

1. For normal assessment, use the subject as compact direction and propose the smallest relevant cross-format scope.
2. Proposed scopes need approval; a direct named-source instruction already supplies it. Web use, downloads, non-EditorLM providers, packages, and environment changes need separate approval.
3. Read approved text/code normally and convert binaries through `.editorlm/tools/README.md`. For scans, apply the scanned-document rule; conventional English print may use local OCR first. For exceptionally long text, also follow [long-document-decomposition.md](references/long-document-decomposition.md).
4. **Continuous approved work:** when the user approves a full source scope or asks to continue or complete it consecutively, process the remaining approved pages and sources in the same turn.
   - Do not stop merely to report a batch, ask for permission again, or promise background work after responding.
   - For an exceptionally large scope, ask once before starting whether to complete the whole scope in one continuous run.
   - If a genuine technical or turn boundary prevents completion, record the exact completed pages or sections and state that limit plainly.
5. Finish conversion or transcription, required visual verification, summaries, and embedding for the entire approved scope before creating any derived evidence map, draft, annex list, or other downstream artifact.
   - Then create the corpus overview entry, `GENERAL_SUMMARY.md`, `ACTIVE_CONTEXT_SUMMARY.md`, and `CORPUS_MAP.md` links.
   - Only when one source is complete, add its exact record: `editorlm_source_processed: sources/path/to/file.ext`.
6. Immediately run the embedding skill for each completed source; installation consent replaces another embedding approval. An unavailable allowance does not block local knowledge artifacts.
7. When the scope is complete and failures/postponements are recorded, add this frontmatter atop `CORPUS_MAP.md`:

```md
---
editorlm_source_processing: complete
---
```

Never add either completion record after assessment or partial work.

