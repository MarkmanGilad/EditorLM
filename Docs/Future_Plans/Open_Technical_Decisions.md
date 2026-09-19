# Open Technical Decisions

Decisions that the delivered work did not settle, collected so that the Project Book can describe the system as it is. Nothing here is committed work; a decision is removed from this list when it is taken and recorded in the relevant Project Book chapter and its history appendix ([Chapter 11](../Project_Book/11_Current_State_Verification.md)). Chapter 9 of the book ([Future Planning and Known Gaps](../Project_Book/09_Future_Planning_and_Known_Gaps.md)) summarizes this list; this document is the detailed record.

## Evaluation-driven decisions

| Decision | Current position | What settles it |
| --- | --- | --- |
| Chunking baseline for semantic retrieval | `src/embedding/chunker.ts`: document-aware units joined to a target of 6,000 characters with 500 characters of overlap, never exceeding the 8,192-token provider limit (`maximumEmbeddingInputTokens`), boundaries of pages, headings, paragraphs and slides preserved. The design figure "about 800 tokens" predates the character-based implementation. | A representative evaluation corpus with legal and academic sources, multilingual material, PDF, DOCX, PPTX, Markdown, spreadsheets, images and long documents; measure recall and result usefulness before changing target size, overlap or result count. |
| Minimum retrieval performance target (corpus size, query latency, incremental-update time) and whether exact local cosine ranking in SQLite needs an acceleration layer or a native vector extension | Exact cosine ranking over Float32 BLOBs in `.editorlm/index.sqlite` through Node's built-in SQLite; no vector extension. | Measurements on the same evaluation corpus. Do not add a native SQLite vector extension without that evidence. |
| Representative evaluation corpus | None exists. The standing evaluation checklist in Chapter 9 names the corpus properties (labelled passages, multilingual/legal/academic sources, long documents, difficult formats, scanned pages). | Owner decision to assemble and label one; it must not contain client material that cannot be retained. |
| Process cancellation and resume rules for multi-batch source processing beyond the current per-batch checkpointing | Automatic extraction, OCR jobs and embedding batches each checkpoint independently; there is no user-facing pause/cancel control (the panel deliberately has none). | Agent-session evaluation of interrupted runs. |
| Validation of extraction fallbacks for unusual PDF/DOCX/PPTX/HTML/CSV variants | The coverage contract (`source_coverage.py`) publishes alternative results and opaque registrations for content the converters cannot map. | The complex-format evaluation; improve fallbacks only from reproducible failures. |

## Agents and model policy

### Model routing for delegated tasks

A server-side policy service (`resolve_model`, name provisional) was proposed to recommend a model for a delegated source-processing task by logical role (`EXTRACTION`, `SUMMARY`, `VISION`, `CLASSIFICATION`; `REVIEW` and `WRITING` out of scope) and performance mode (economy, balanced, maximum quality), constrained by what the agent environment actually allows. It would invoke no model, never change the principal model, add no panel selector, receive metadata only (no content, path or source identifier), cache with expiry, and return an explicit "no recommendation" state. The proposal is not approved; it is revived only after the delegation plan ([Subagents and Parallel Processing](13_Subagents_and_Parallel_Processing.md)) produces measurements showing that built-in host model selection is insufficient. The original proposal is archived ([14_Model_Routing](../Archive/Document_plan/implementation/14_Model_Routing.md)).

| Open decision | Recommendation recorded in the proposal |
| --- | --- |
| Whether a router is needed at all | Complete the delegation experiment first and test whether the host's built-in model selection already covers the need; no new server may become a precondition for sub-agents without measured benefit. |
| Setting location and precedence | An ordinary extension setting at user level with a workspace override, no panel component; one source for the effective value (an account-side default, if ever kept, needs explicit precedence). A panel selector contradicts the approved panel boundary. |
| Cache validity and failure behaviour | Decide cache lifetime, retry count and when the principal may continue serially; without a valid policy use the existing route only when the approved task can be performed there; no silent use of an expired policy. |
| Accounting scope | A policy recommendation without new accounting; sub-agent usage accounting stays out of scope until reliable usage data is shown to exist. A router call proves neither that a model ran nor what it consumed. |

### Delegation

Whole-document delegation to sub-agents is an approved, unimplemented plan with its own document: [Subagents and Parallel Processing](13_Subagents_and_Parallel_Processing.md), including the feasibility evidence and measured cost results. Its open decisions (write-boundary enforcement, sample and quality threshold, cancellation behaviour, shared result contract, verified location mapping for sub-agents) are listed there.

## Provider and platform options

| Option | Position |
| --- | --- |
| Alternative embedding providers or a local embedding model | Not planned. Re-evaluate only when the evaluation corpus, cost or regional/privacy requirements justify it; the gateway boundary is replaceable and vectors are stored locally either way. A local model would need download, disk, CPU/GPU and platform support plus quality testing. |
| Default agent models, processing prompts and safe request settings where the host allows configuration | Left to the agent host; EditorLM does not manage model selection. Revisit only if a host exposes settings that materially change processing quality (see model routing above). |
| Agent-host compatibility, licensing and usage-limit constraints (Codex, Claude Code) | Tracked against host releases; the installed-host evaluation in Chapter 9's checklist is the check. |
| In-app update detection and installation | Not implemented. Intent: EditorLM detects an available update, notifies the user, and offers download and installation of the matching packages (extension, viewers, runtimes, capability packages) while preserving projects, content and settings; it keeps the application, components and managed guidance compatible with one another and distinguishes an update needed on the user's computer from one on the EditorLM service side. Today the managed-service manifest's `minimumClientVersion` and the installer are the only update mechanism. A detailed plan is deferred. |
| Remote notebook retrieval from Drive, Colab or GitHub links | Local `.ipynb` processing exists (`notebook_source.py`: cells never executed, output and image limits, cell locations). What remains future is fetching a notebook the user names by a Drive or Colab link or a Drive-synced folder convention (`drive.google.com/uc?export=download`, `gdown` for large files, `raw.githubusercontent.com` for Colab GitHub links, a browser fallback through `colab.global.notebookModel.getIpynbJson()` when direct download is blocked). Any such fetch is an external action needing explicit approval and would land under a staging path, not directly in `sources/`. The exploratory `colab2md.py` script document is archived ([Colab_Notebook_Agent_Access](../Archive/Future_Plans/Colab_Notebook_Agent_Access.md)). |
| macOS support | [macOS Feature Parity](23_macOS_Feature_Parity.md), deferred. |
| Standalone Code - OSS desktop distribution with EditorLM branding | Later product stage; not scheduled. Must avoid Microsoft VS Code naming and branding unless the rules allow it, and must not duplicate functions the editor or agent extensions already provide. |
| Windows code signing and public distribution | The installer is unsigned and SmartScreen warns; signing, store or public download distribution, formal support and broad support operations are outside the beta. |
| Automatic translation of managed default skills into arbitrary conversation languages | Outside the beta; default skills are served in the conversation language only for the languages the managed catalog carries. |
| "My Skills" user-level skill library | Deferred until host user-level skill discovery is validated; today user skills live per project under `user Skills/` and are reused by copying the folder. |
| Processing pause/cancel controls and token-usage display in the panel | Not planned; the panel deliberately exposes no processing controls, and usage is shown on the Account page from `.editorlm/usage.sqlite`. |
| Custom export engine or export UI, formal citation formatting, reference-manager integrations, legal data connectors | Deliberately outside scope; the agent's existing capabilities are used instead. |

## Product decisions carried by other documents

- Payments, pricing, packs, company accounts and refund rules: [Accounts and Billing — Future Plans](Accounts_and_Billing_Future_Plans.md).
- Operations at scale (dashboard, digest, outbox, monitoring, retention automation, repeat-grant prevention, administrator role management): [Operations at Scale](Accounts_Operations_At_Scale.md).
- One active computer per account: [Single Active Computer per Account](Single_Active_Computer_Per_Account.md).
- Directed retrieval of a missing document through the user's own browser session: [Directed Document Retrieval](11_Directed_Document_Retrieval_for_Evidence_Gaps.md).
- Data-security plan for AI tools: `AI_Tools_Data_Security_Plan.docx` in this folder (Word document; convert to Markdown when next revised).

## Viewer dependencies

EditorLM ships maintained copies of three viewers because upstream behaviour did not satisfy exact-page PDF navigation, Hebrew Markdown save/link handling or Office link forwarding. Each has a return-to-upstream condition.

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

### Office Open XML viewer

The maintained viewer (`editorlm.office-open-xml-viewer`, `editorlm-office-0.86.5.vsix`, source under `vendor/office-viewer-source`) forwards document links to EditorLM (PDF to page, HTML to the internal viewer, Markdown to an anchor in the RTF editor), preserves `w:anchor`, and re-initializes each recreated webview runtime when a hidden tab is restored. Keep its version pinned in `installer/Install-EditorLM.ps1` (`Assert-ProfileExtensionVersion`) and the macOS bundle in step; verify without Google-font fetches or duplicate MCP behaviour. Known limits kept as is: a failed load needs a new runtime to retry, and zoom/scroll state is not preserved across recreated runtimes. No upstream return is planned.

## Left open by the Automatic Parsing integration review (2026-09-20)

### OCR artifact path length on Windows

`ocr-source.py` stages each Tesseract invocation in a short temporary folder under `.editorlm/tmp` whenever the artifact path reaches 240 characters, because the OCR artifact layout is `processed/<id>/ocr/<64-character identity key>/<runtime signature>/run-<uuid>`. The workaround is correct; the open design question is whether to shorten the identity key and runtime signature (with collision protection and generation separation preserved) so that long Dropbox project paths do not trigger a copy per page. No change is required now.
