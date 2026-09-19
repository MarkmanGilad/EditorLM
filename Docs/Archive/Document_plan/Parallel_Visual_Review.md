> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Parallel Visual Review for Long Scanned Sources

> Historical proposal: superseded by [stage 13 — native delegation](implementation/13_Subagents_and_Parallel_Processing.md) and [stage 14 — model policy](implementation/14_Model_Routing.md). Retained as background only; instructions below to create section files or section summaries do not apply to the current plan.

> **Not planned.** Moved out of Stage 10 on 2026-09-04. Stage 10 is delivered; this is an
> unimplemented performance proposal for long scanned sources. If it is revived it becomes a
> numbered stage in `Docs/Implementation/`.

### Goal

Reduce elapsed time for large scanned sources that need visual transcription while preserving page provenance, resumability, and one canonical publication step.

### Workflow: serial versus parallel

1. **Serial — prepare and OCR one source.** Render each required page once at 300 DPI and retain its page number, source fingerprint, image fingerprint, and review state. Run local OCR for every non-selectable page, then queue pages under the implemented confidence, empty-output, and character-noise rules. Do not add a visual sample.
2. **Parallel — independent page transcription.** The coordinator assigns the queued pages to separate, non-overlapping page ranges; a document map is not needed for this fixed page-range split. Each Codex native subagent writes only immutable per-page JSON review records under the processed-source directory. A record includes page number, corrected transcription or unresolved note, status, and source/image fingerprints.
3. **Serial — publish canonical text.** The coordinator validates complete page coverage and fingerprints, then merges records in page order into `ocr/corrections.jsonl`, `parsed-text.txt`, and the location map. No worker writes these shared canonical files.
4. **Serial — map a long document.** One coordinator creates `DOCUMENT_MAP.md` from the complete canonical text: the chronological structure, physical section boundaries, page ranges, and each section's scope. This is the sole document map for the source; workers never create or change it.
5. **Parallel — section summaries.** After canonical text and the document map are complete, Codex may assign independent mapped sections to native subagents for both a neutral section summary and a Project-Subject section summary. Workers cite only their assigned original page ranges and write separate section-summary files.
6. **Serial — synthesize and publish.** The coordinator checks that every mapped section has both summaries, resolves duplication or contradiction, writes the two source-level summaries, then updates corpus records. It embeds only when no unresolved material remains or the user explicitly skips it.
7. **Serial — unresolved reporting.** Treat batches as internal context and scheduling limits. After source-processing approval, Codex continues through all batches without requesting another user confirmation. Unresolved pages are recorded but do not interrupt remaining approved pages; only after all processing are they listed for Resolve Unclear Sources.
8. Checkpoint each page and section. An interrupted run resumes only unfinished work.

### Evaluation and acceptance

- Test a representative corpus of at least 100 scanned Hebrew pages containing handwriting, tables, blank pages, and printed text.
- Compare sequential execution with two-, three-, and four-way Codex-native page ranges.
- Measure elapsed time, complete page coverage, duplicate or missing records, restart behavior, visual-transcription quality, and model/rate-limit failures.
- Start with at most three concurrent page ranges. Raise the limit only when the representative evaluation shows no quality or reliability regression.
