# Open Technical Decisions

Decisions that the delivered stages did not settle, collected from the product and architecture documents so those documents can describe the system as it is. Nothing here is committed work; a decision is removed from this list when it is taken and recorded in the relevant current-state document or the [Implementation Log](../Implementation/ImplementationLog.md).

## Evaluation-driven decisions

| Decision | What settles it |
| --- | --- |
| Chunking baseline for semantic retrieval (currently about 800 tokens, modest overlap, document boundaries preserved) | A representative evaluation corpus with legal and academic sources, multilingual material, PDF, DOCX, PPTX, Markdown, spreadsheets, images and long documents; measure recall and result usefulness before changing chunk size, overlap or result count. |
| Minimum retrieval performance target (corpus size, query latency, incremental-update time) and whether exact local cosine ranking in SQLite needs an acceleration layer or a native vector extension | Measurements on the same evaluation corpus. Do not add a native SQLite vector extension without that evidence. |
| Long-source decomposition threshold (initial default about 25,000 readable tokens; sections of about 5,000–10,000 tokens) | The long-document release evaluation in [Stage 12](../Operations/12_Evaluation_Privacy_and_Packaging.md). |
| Exact source-version hash behaviour for renamed or moved source files | Currently modification time and size plus a content hash at processing time; renamed files are treated as new. Decide whether to detect moves by content hash. |
| Process cancellation and resume rules for multi-batch source processing beyond the current per-batch checkpointing | Agent-session evaluation of interrupted runs. |
| Validation of agent-assisted extraction workflows and fallbacks for unusual PDF/DOCX/PPTX variants | The complex-format release evaluation. |

## Provider and platform options

| Option | Position |
| --- | --- |
| Alternative embedding providers or a local embedding model | Not planned. Re-evaluate only when the evaluation corpus, cost or regional/privacy requirements justify it; the gateway boundary is replaceable and vectors are stored locally either way. |
| Default agent models, processing prompts and safe request settings where the host allows configuration | Left to the agent host; EditorLM does not manage model selection. Revisit only if a host exposes settings that materially change processing quality. |
| Agent-host compatibility, licensing and usage-limit constraints (Codex, Claude Code) | Tracked against host releases; the installed-host evaluation in [Release Readiness](../Operations/Release_Readiness.md) is the check. |
| macOS support | [Stage 23](../Implementation/23_macOS_Feature_Parity.md), deferred. |
| Standalone Code - OSS desktop distribution with EditorLM branding | Later product stage; not scheduled. |
| Custom export engine or export UI, formal citation formatting, reference-manager integrations, legal data connectors | Deliberately outside scope; the agent's existing capabilities are used instead. |

## Product decisions carried by other documents

- Payments, pricing, packs, company accounts and refund rules: [Accounts and Billing — Future Plans](../Accounts_and_Billing/Future_Plans.md).
- Operations at scale (dashboard, digest, outbox, monitoring, retention automation, repeat-grant prevention, administrator role management): [Operations at Scale](Accounts_Operations_At_Scale.md).
- Directed retrieval of a missing document through the user's own browser session: [Stage 11](11_Directed_Document_Retrieval_for_Evidence_Gaps.md).
- Parallel visual review of long scanned sources: [Parallel Visual Review](../Document_plan/Parallel_Visual_Review.md).

## Return to the official RTF Markdown Editor after upstream fixes ship

**Status:** reported to the maintainer on 2026-09-07; awaiting review and a published release. [Upstream issue #8](https://github.com/NextGenPowerToys/rtf-markdown-editor/issues/8) includes English reproduction steps, the complete upstream-compatible patch and a standalone regression harness. Current comparison baseline: upstream 3.3.1, commit `5a7a5283aa6bcbc3b470614d67acf627dfdc6689`; maintained EditorLM distribution: 3.3.2.

At the next Markdown-editor maintenance review, check the issue, associated commits and the actual Marketplace release of `NGPowerToys.rtf-markdown-editor`. An issue closure or merged commit alone is not sufficient: identify the published version containing the fixes and test that installed package.

Acceptance before switching back:

- Hebrew and mixed Hebrew/English blocks render correctly; automatic direction detection does not create a dirty document, while manual formatting and real edits still save.
- Table links, custom PDF reference URIs and named anchors survive opening, editing, saving and reopening. Run the synthetic harness and the approved local compatibility corpus without publishing the corpus.
- Relative local paths, spaces/Unicode and supported VS Code PDF references open correctly; no duplicate link dispatch and no arbitrary command/URI execution.
- Ctrl+S persists focused edits. Clicking a reference, changing focus or hiding an unedited document does not rewrite the file. Repeated blur does not trigger duplicate saves.
- EditorLM PDF references still open at the requested page in separate tabs; this is also an EditorLM-side integration requirement, not solely an upstream fix.
- Verify a fresh installation and an update of an existing EditorLM profile. Only after these pass, replace the bundled maintained package/dependency with the official package, migrate the custom-editor association and bridge opener, and retire the fork through the normal verified release process. If generic fixes ship without our optional URI adapter, assess the remaining integration before deciding the fork can be retired.

Record the checked Marketplace version, release URL, test evidence and migration decision here. This is a future development task, not a scheduled background monitor.

RTF upstream acceptance must also cover the [save-lifecycle follow-up](https://github.com/NextGenPowerToys/rtf-markdown-editor/issues/8#issuecomment-5566561965): a visible Save control, Hebrew Ctrl+S, dirty indicator cleared only after success, and failed writes remaining dirty and retryable. The maintained editor baseline for these checks is now 3.3.3.
