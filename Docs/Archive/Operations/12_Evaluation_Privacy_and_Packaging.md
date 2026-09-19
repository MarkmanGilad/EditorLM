> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Stage 12 — Evaluation, Privacy, and Packaging

**Status:** **Standing release gate, not a stage that completes.** [Release Readiness](Release_Readiness.md) is the consolidated checklist; this document retains the detailed evaluation procedures. Packaging itself is documented in [Windows Installer](Windows_Installer.md) and [macOS Installer](macOS_Installer.md).

## Intended goal

Establish evaluation cases, privacy controls, reliability handling, and release-readiness requirements for a release beyond the closed beta.

## Required long-document workflow evaluation

Run an end-to-end evaluation in a real initialized EditorLM project using a synthetic document containing more than 30,000 tokens, known chapter boundaries, and unique boundary markers. This test validates agent behavior rather than only generated skill wording.

The evaluation passes only when:

- The agent reads the single canonical source in bounded ranges and incrementally updates one combined `GENERAL_SUMMARY.md`.
- The summary uses searchable chapter or topic headings and bounded canonical line references; no persistent section files, section summaries or separate `DOCUMENT_MAP.md` are created.
- The recorded progress marker identifies the end of the continuously read and summarized range, not merely the highest cited line, and can be resumed only against the same source version.
- The original source and complete parsed text remain unchanged.
- The registry retains one source record and one combined-summary path.
- Evidence that crosses reading boundaries remains complete and retains the correct original page, paragraph, slide, sheet, row or line locations available for its format.
- The final summary covers the full source continuously, contains all initially known contexts, has no progress marker, and passes its version and line-reference checks.
- A fresh agent task can search the combined summary's headings and open the relevant canonical ranges without loading the complete source.

Record the generated artifact tree, source and canonical-text hashes, registry state, summary progress/completion reports, tool trace, and any deviations.

## Required OCR evaluation

Run the reproducible English/Hebrew OCR corpus on every supported operating system (currently Windows; macOS when Stage 23 delivers it). Include scanned and mixed PDFs, text-heavy images, rotation, columns, poor contrast, empty output, low-confidence text, and an intentionally overconfident recognition failure. Verify original hashes, page and bounding-box provenance, raw/reviewed-text separation, required agent review of every flagged region, honest unresolved-text reporting, interruption/resume behavior, and downstream summary/embedding gating. Record engine and language-data versions, input/output hashes, review records, timing, and measured accuracy. Failure blocks OCR release approval.

## Required writing and rendered-deliverable evaluation

Run the Stage 9 behavioral evaluations in a real initialized EditorLM project. Generated skill-text assertions do not prove that the agent can preserve a starter document, use examples without treating them as evidence, verify claims, or create a correct final deliverable.

First add a small reproducible Stage 9 capability package: fixed Markdown/DOCX/PPTX inputs, an exact command sequence or evaluation script, original/output hashes, tool and runtime versions, rendered-preview checks, and a generated evidence report. Another supported EditorLM environment must be able to repeat the run; the earlier temporary capability spike is manual evidence only.

The release evaluation must include:

- A DOCX starter document whose original hash remains unchanged while a working copy and final DOCX are developed.
- A non-editable base such as PDF or image, proving the agent uses it as a reference and creates a separate editable artifact.
- Multiple files under `sources/examples/`, proving their approved structure/style affects the result while their factual content, citations, and references do not become evidence.
- An intentionally unsupported claim inherited from a starter document, which must remain unsupported until corrected, removed, or explicitly accepted.
- A final DOCX and PPTX rendered to pages/slides and visually inspected for clipping, overflow, broken multilingual text, missing content, and unreadable references.
- Source/reference checks proving that final claims and citations resolve to original registered evidence and precise locations.
- Registry and corpus-map checks proving that the reserved direct source subtrees (`starter/`, `examples/`, `templates/`, `excluded/`) and `work/` never became sources, summaries, chunks, or embeddings, while same-named nested evidence folders still do.

Record the input/output hashes, artifact tree, verification record, rendered previews, registry state, and deviations.

## Privacy controls to verify

- Installers and the extension never collect passwords, API keys, ChatGPT/Claude credentials or source documents; the agent's own sign-in stays in its own panel.
- Only normalized chunks or focused query text reach the embedding gateway; no paths, names, summaries, vectors or conversations. Verify with the gateway contract tests and a hosted request inspection.
- Managed-service requests carry only the minimum query or provision identifier; schedule lookups never contain patient identifiers, medical narrative or project documents.
- Production logs on the account website, managed service and Edge Function retain no request bodies, authorization headers or source content.

## Packaging

The Windows delivery is one unsigned `EditorLM-Setup-<version>.exe` (Inno Setup) around the matching VSIX; developers may use the VSIX directly. The macOS bundle is deferred with Stage 23. Code signing, offline VS Code bundles, enterprise-managed installation, automatic updates, Linux packaging and a standalone Code - OSS desktop app remain later work.
