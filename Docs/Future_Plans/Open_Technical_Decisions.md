# Open Technical Decisions

Decisions that the delivered work did not settle, collected so that the Project Book can describe the system as it is. Nothing here is committed work; a decision is removed from this list when it is taken and recorded in the relevant Project Book chapter and its history appendix ([Chapter 11](../Project_Book/11_Current_State_Verification.md)). Chapter 9 of the book ([Future Planning and Known Gaps](../Project_Book/09_Future_Planning_and_Known_Gaps.md)) summarizes this list; this document is the detailed record.

## Retire the temporary Codex message-queue workaround

At the owner's explicit request on 3 October 2026, EditorLM applies the two fixes from [OpenAI issue 49975](https://github.com/openai/codex/issues/49975#issuecomment-5948285058) to compatible Windows Codex builds throughout **26.930.x**, without restricting sub-versions or whole-bundle hashes. All other version families are skipped. Unique code anchors, required queue-method structure, vendor identity, full preflight and concurrent-change protection remain mandatory. Incompatible future code is refused rather than edited blindly. No automatic download or version pin is added. The owner will follow OpenAI's upstream resolution.

After OpenAI releases a fix, verify normal sending, active-run follow-ups, receipt-based queue removal and preservation of undelivered messages without the workaround. Then delete `src/integrations/codexQueuePatch.ts`, `src/integrations/codexQueuePatchIntegration.ts`, their activation hook and dedicated tests; update both Project Book editions. Publication of a newer build alone does not establish that OpenAI fixed the bug. Do not extend this approval beyond the 26.930 family without a new owner decision.

## Evaluation-driven decisions

| Decision | Current position | What settles it |
| --- | --- | --- |
| Retrieval defaults: chunking (`src/embedding/chunker.ts`: 1,500-character target, maximum 1,800, 200-character overlap, 8,192-token cap, page/heading/paragraph/slide boundaries preserved), result count, and exact cosine ranking over Float32 BLOBs in `.editorlm/index.sqlite` without a vector extension | Implemented and published in 2.5.19: 12 results by default, full excerpts and budgeted continuation through 50 candidates. See Correction 12 verification. | Recall, usefulness and latency measurements on the representative evaluation corpus below; no chunking change and no native SQLite vector extension without that evidence. |
| Representative evaluation corpus | Frozen Osmo/regulation and academic-paper evaluations exist and informed Correction 12. Broader independent labelling and corpus-scale performance remain open. The standing evaluation checklist in Chapter 9 names the corpus properties (labelled passages, multilingual/legal/academic sources, long documents, difficult formats, scanned pages). | Owner decision to assemble and label one; it must not contain client material that cannot be retained. |

## Provider and platform options

| Option | Position |
| --- | --- |
| In-app update detection and installation | Not implemented. Intent: EditorLM detects an available update, notifies the user, and offers download and installation of the matching packages (extension, viewers, runtimes, capability packages) while preserving projects, content and settings; it keeps the application, components and managed guidance compatible with one another and distinguishes an update needed on the user's computer from one on the EditorLM service side. Today the managed-service manifest's `minimumClientVersion` and the installer are the only update mechanism. A detailed plan is deferred. |
| "My Skills" user-level skill library | Deferred until host user-level skill discovery is validated; today user skills live per project under `user Skills/` and are reused by copying the folder. |

## Product decisions carried by other documents

- Payments, pricing, packs, company accounts and refund rules: [Accounts and Billing — Future Plans](Accounts_and_Billing_Future_Plans.md).
- Operations at scale (dashboard, digest, outbox, monitoring, retention automation, repeat-grant prevention, administrator role management): [Operations at Scale](Accounts_Operations_At_Scale.md).
- macOS: [macOS Feature Parity](23_macOS_Feature_Parity.md).
- One active computer per account: [Single Active Computer per Account](Single_Active_Computer_Per_Account.md).
- Data-security plan for AI tools: `AI_Tools_Data_Security_Plan.docx` in this folder (Word document; convert to Markdown when next revised).

## Viewer dependencies

EditorLM ships maintained copies of two upstream extensions because upstream behaviour did not satisfy exact-page PDF navigation or Hebrew Markdown save/link handling. Each has a return-to-upstream condition. The Office Open XML viewer fork is permanent (no upstream return planned) and is described in Chapter 8.

### Bundled PDF viewer

EditorLM ships its own corrected Apache-2.0 viewer with copied PDF.js assets (`src/integrations/pdfViewer.ts`, `src/integrations/pdfPageNavigation.ts`) because the upstream extension mishandled exact-page links. The upstream fix ([mathematic-inc/vscode-pdf PR #61](https://github.com/mathematic-inc/vscode-pdf/pull/61), commit `5eb70112a54b89644704579d6993d32cbefee053`) is merged but no checked upstream Marketplace release contains it. When one does: install it, verify EditorLM's exact-page links against it with Unicode paths, several links to different pages of the same PDF in changing order and separate tabs, and only if it passes remove the bundled viewer and its copied assets. Housekeeping, never a release blocker.

### Return to the official RTF Markdown Editor after upstream fixes ship

EditorLM installs its maintained distribution `editorlm-rtf-3.3.5.vsix` (identity `editorlm.rtf-markdown-editor`, MIT licence and reproducible patches under `resources/rtf-editor/`). The fixes were contributed upstream as [issue #8](https://github.com/NextGenPowerToys/rtf-markdown-editor/issues/8) with English reproduction steps, the complete upstream-compatible patch (`upstream-links-save.patch`, baseline upstream 3.3.1, commit `5a7a5283aa6bcbc3b470614d67acf627dfdc6689`) and a standalone regression harness (`scripts/test-rtf-editor.cjs`), followed by the [save-lifecycle follow-up](https://github.com/NextGenPowerToys/rtf-markdown-editor/issues/8#issuecomment-5566561965) (`upstream-save-lifecycle.patch`).

At the next Markdown-editor maintenance review, check the issue, associated commits and the actual Marketplace release of `NGPowerToys.rtf-markdown-editor`. An issue closure or merged commit alone is not sufficient: identify the published version containing the fixes and test that installed package.

Acceptance before switching back:

- Hebrew and mixed Hebrew/English blocks render correctly; automatic direction detection does not create a dirty document, while manual formatting and real edits still save.
- Table links, custom PDF reference URIs and named anchors survive opening, editing, saving and reopening. Run the synthetic harness and the approved local compatibility corpus without publishing the corpus.
- Relative local paths, spaces/Unicode and supported VS Code PDF references open correctly; local `.html`/`.htm` links open in the internal browser viewer with their fragment; no duplicate link dispatch and no arbitrary command/URI execution.
- Ctrl+S persists focused edits; a visible Save control exists; Hebrew Ctrl+S works; the dirty indicator clears only after a successful save; failed writes remain dirty and retryable. Clicking a reference, changing focus or hiding an unedited document does not rewrite the file. Repeated blur does not trigger duplicate saves.
- Hidden source comments and metadata (`editorlm-source-ref`, `editorlm-source-versions`, medical progress markers) survive editing; link attributes are decoded during Markdown serialization; externally changed files are not overwritten.
- EditorLM PDF references still open at the requested page in separate tabs; this is also an EditorLM-side integration requirement, not solely an upstream fix.
- Verify a fresh installation and an update of an existing EditorLM profile. Only after these pass, replace the bundled maintained package/dependency with the official package, migrate the custom-editor association and bridge opener, and retire the fork through the normal verified release process. If generic fixes ship without the optional URI adapter, assess the remaining integration before deciding the fork can be retired.

Record the checked Marketplace version, release URL, test evidence and migration decision here. This is a future development task, not a scheduled background monitor.

## Left open by the Automatic Parsing integration review (2026-09-20)

### OCR artifact path length on Windows

`ocr-source.py` stages each Tesseract invocation in a short temporary folder under `.editorlm/tmp` whenever the artifact path reaches 240 characters, because the OCR artifact layout is `processed/<id>/ocr/<64-character identity key>/<runtime signature>/run-<uuid>`. The workaround is correct; the open design question is whether to shorten the identity key and runtime signature (with collision protection and generation separation preserved) so that long Dropbox project paths do not trigger a copy per page. No change is required now.
