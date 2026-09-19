# 9. Future Planning and Known Gaps

## Contents

- [How to read this chapter](#how-to-read-this-chapter)
- [Standing evaluation checklist](#standing-evaluation-checklist)
- [Source processing and retrieval](#source-processing-and-retrieval)
- [Agents, delegation and model policy](#agents-delegation-and-model-policy)
- [Platform and packaging](#platform-and-packaging)
- [Accounts, payments and operations](#accounts-payments-and-operations)
- [Directed missing-document retrieval](#directed-missing-document-retrieval)
- [Viewer dependencies](#viewer-dependencies)
- [Architectural decisions requiring evidence](#architectural-decisions-requiring-evidence)
- [Items deliberately outside the product](#items-deliberately-outside-the-product)
- [Planning source map](#planning-source-map)

## How to read this chapter

Everything in this chapter is unimplemented, deferred, or an open decision. Nothing here is current product behaviour, and nothing here is committed work: a plan exists because the owner approved or retained it, not because it is scheduled. The detailed documents live in `Docs/Future_Plans/` ([index](../Future_Plans/README.md)); this chapter summarizes them so that the rest of the book can describe the system as it is without qualifying every sentence.

What is *not* in this chapter, because it is implemented and described elsewhere: identity-preserving rename, move and replace detection of sources (source identity, [Chapter 3](03_Technical_Architecture_and_Repository.md#source-lifecycle-and-local-data-contracts)); overlapping background OCR across separate approved sources ([Chapter 2](02_User_Workflow.md#3-add-sources-what-happens-automatically)); automatic local extraction and OCR after registration with mandatory-review thresholds ([Chapter 2](02_User_Workflow.md#3-add-sources-what-happens-automatically)) and user-selected embedding scopes ([Chapter 2](02_User_Workflow.md#9-embedding-approval-and-scope)); the draft-readiness check before writing ([Chapter 2](02_User_Workflow.md#11-plan-draft-review-and-verify-finalize)); PPTX, notebook, GitHub-project, DOCX visual-coverage and source-coverage processing ([Chapter 6](06_MCP_and_Local_Tools.md#source-conversion-details)); the reorganized tool groups ([Chapter 6](06_MCP_and_Local_Tools.md#mcp-tool-catalog)); the summary waiver ([Chapter 2](02_User_Workflow.md#8-summaries-and-the-corpus-map)); evidence packets and visual reading aids ([Chapter 6](06_MCP_and_Local_Tools.md#evidence-packets-and-finalization)).

When an item in this chapter is built, the owning chapter describes the result, the history appendix in [Chapter 11](11_Current_State_Verification.md) records it, and the item is removed here and from `Docs/Future_Plans/`. Historical stage and plan numbers survive only in file names and in that appendix.

## Standing evaluation checklist

The automated suites verify the code; the human and native evaluations that remain meaningful after any material change are the **standing evaluations** owned by [Chapter 8](08_Testing_Build_Installation_and_Operations.md#standing-evaluations): project definition and real-session Source Processing, the OCR corpus, retrieval on a labelled corpus, writing and rendered deliverables, evidence packets, the installer matrix (in the Windows Sandbox harness), installed-host capability evaluation, hosted account acceptance and the privacy and packaging checks. They are a checklist the owner repeats, not a queue of unfinished work, and results belong in the history appendix of [Chapter 11](11_Current_State_Verification.md). Three of them connect directly to this chapter:

- **Retrieval measurements** on a human-labelled multilingual legal/academic corpus (coherent cross-page chunks, candidate-page recall, latency at corpus scale) are also the evidence for the chunking and acceleration decisions below.
- **Hosted account round trip** from an installed client — registration and grant, browser handoff, a small approved embedding with visible settlement, credit request and manual grant, administrator bootstrap and MFA, real alert delivery, provider `total_tokens` compared with the local exact count, Edge CPU behaviour under the 8-chunk / 24,000-code-unit bound, account-service cold start, closure — is detailed in [`../Future_Plans/Accounts_and_Billing_Future_Plans.md`](../Future_Plans/Accounts_and_Billing_Future_Plans.md#1-hosted-evaluation-checklist-for-the-free-beta).
- **macOS** (when a Mac exists): the clean-Mac matrix in the [macOS plan](../Future_Plans/23_macOS_Feature_Parity.md#acceptance).

## Source processing and retrieval

Open decisions that only measurement can settle; detail in [`Open_Technical_Decisions.md`](../Future_Plans/Open_Technical_Decisions.md#evaluation-driven-decisions).

- **Chunking baseline.** `src/embedding/chunker.ts` joins document-aware units to a 6,000-character target with 500 characters of overlap, never exceeding the 8,192-token provider limit, preserving page, heading, paragraph and slide boundaries. Change target, overlap or result count only after recall and usefulness measurements on a representative corpus.
- **Retrieval performance target and acceleration.** Exact cosine ranking over Float32 vectors in `.editorlm/index.sqlite` (schema 8) through Node's built-in SQLite. A native vector extension is added only if corpus-scale latency or incremental-update measurements show exact ranking is too slow.
- **Representative evaluation corpus.** None exists; it must be assembled and labelled before the two decisions above can be taken, and it must not contain client material that cannot be retained.
- **Cancellation and resume.** Automatic extraction, OCR jobs and embedding batches checkpoint independently and resume from registered state; broader user-facing pause/cancel behaviour is undefined and the panel deliberately has no processing controls.
- **Extraction fallbacks.** The coverage contract publishes alternative results and opaque registrations for content the converters cannot map; fallbacks for unusual PDF/DOCX/PPTX/HTML/CSV variants improve only from reproducible failures.

## Agents, delegation and model policy

EditorLM installs and verifies agent hosts and delivers managed skills; it does not choose models, schedule agents or run its own agent runtime. Two plans concern that layer.

### Whole-document delegation (plan 13)

An approved, unimplemented plan ([`13_Subagents_and_Parallel_Processing.md`](../Future_Plans/13_Subagents_and_Parallel_Processing.md), Hebrew) limits delegation to Source Processing: one sub-agent per whole document — never split, even for the last remaining document — covering OCR review, reading, summary proposal and, in a medical task, classification proposal. The principal keeps scope, allocation ("largest ready first" by page count, then canonical size, then path), publication through the MCP tools, index writing, impairment identities and provision decisions, coverage, and all research, writing and verification. Sub-agents are spawned without conversation history (`fork_turns: "none"` in Codex), receive source path, versions (`sourceSha256`, `canonicalTextSha256`), approved scope and only the needed guidance, copy the canonical text to `.editorlm/tmp/delegation/<task-id>/canonical-<canonicalTextSha256>.txt`, verify its hash and read only that copy, and write only under `.editorlm/tmp/delegation/<task-id>/` (`PROGRESS.md`, proposals). The result contract carries task id, source, versions, completed ranges and pages, findings with locations, gaps and failures. A failed sub-agent is replaced by one successor from its progress file (never two owners); a stop instruction cancels new allocation and late results are not merged. Summary waiver and approval boundaries are unchanged; EditorLM builds no agent manager, task queue or extra runtime.

Open before implementation: enforcing the write boundary (the tested Codex interface has none — it is behavioural only), the sample and quality threshold for the acceptance experiment, cancellation and shutdown behaviour, a small shared result contract with fixed field types, and a verified location mapping the sub-agent can read beside its canonical copy without asking the principal for every range.

### Model routing (proposal, not approved)

A server-side policy service (`resolve_model`, name provisional) would recommend a model per delegated task by logical role (`EXTRACTION`, `SUMMARY`, `VISION`, `CLASSIFICATION`) and performance mode (economy, balanced, maximum quality), constrained by what the host actually allows; it would invoke no model, never change the principal model, add no panel control, receive metadata only, and return an explicit "no recommendation" state. Four decisions precede any work: whether a router is needed at all (test built-in host model selection after the delegation experiment); where the setting lives and its precedence (recommended: an extension setting with workspace override); cache validity and failure behaviour (no silent use of an expired policy); and accounting scope (none until reliable usage data exists). Detail: [`Open_Technical_Decisions.md`](../Future_Plans/Open_Technical_Decisions.md#model-routing-for-delegated-tasks).

### Experiment evidence

The Osmo and Astra experiments (archived reports; conclusions carried in plan 13's evidence section) are evidence for later decisions, not runtime configuration. All costs are list-price estimates from Codex session logs, and quality was never isolated from prompt and reading-method effects.

| Experiment | Result | What it means |
| --- | --- | --- |
| Osmo 7 baseline: single agent, gpt‑6‑astra medium, 111 + 185 scanned pages plus regulations | Processing 46 min, 187 model calls, 24.8M input tokens (23.4M cached), ≈ $42.57; whole project 70 min / $64.05; embedding $0.08; OCR ≈ 2 s/page at zero token cost | The agent's own work dominates cost; embedding and OCR are negligible. |
| Cost split (Osmo 7) | Roughly a third each for medical classification, visual review and reading/summary; each context compaction ≈ $2; post-processing work (gap report, summary, argument, packet, Word) ≈ $21 because each call carried 90–220k tokens of context | Start a new thread after processing; measure OCR, review, reading, summary, classification and embedding separately. |
| Osmo 8: principal + two document sub-agents | Wall time −28% (33 min), cost +73% ($73.83); the sub-agents alone cost ≈ $46.50, above the baseline; the principal made 286 `editorlm_read_source_text` calls mostly mapping ranges for the sub-agents | Delegation at the same model, as tested, saves time but not money; reduce coordination and give sub-agents verified locations before measuring again. |
| Osmo 9: Terra serial | 21 min, $2.44, but keyword-filtered instead of reading fully and dropped qualifications | Not an equivalent output; no conclusion that Terra cannot do the task. |
| Osmo 10: Sol high serial | 27.4 min, $13.91; better coverage than Terra but still missing qualifying evidence and 13 topics; a second index-expansion round cost $5.32 (two rounds $19.69) | The "second round costs as much as Astra" hypothesis was false; quality parity not shown; do not rule Sol out economically. |
| Osmo 11/12: parallel OCR, single Astra agent | OCR overlap of two scans ≈ 6 min versus ≈ 10 min serial; 39 topics / 123 items in 39–41 min for $34.53–35.47 | Broadest coverage so far, but visits were merged into month/year ranges; prefer Astra output for coverage now. |
| Astra short text | ≈ 500 words summarized to 97 in 7.5 s for ≈ $0.09 (19.7k input tokens, 13k cached) | Context overhead dominates small requests; $0.085–0.09 per 500-word page is an order of magnitude, not a price. |
| Astra long-text cache | A 5,000-word passage cost $0.25; the follow-up in the same thread got 94.5% cached input for $0.13 | Same-thread continuation is materially cheaper; caching says nothing about coverage. |

Practical conclusions recorded: the right next experiment is one clean single-agent run with a fixed coverage requirement; keep detailed summaries and update the medical index alongside them with dated events; Codex `collaboration.spawn_agent` can spawn history-less agents that inherit the EditorLM MCP tools, `get_skill`, schedule search and managed viewing, continue them and replace them, and rejects hash-mismatched copies — but has no technical write boundary for sub-agents.

## Platform and packaging

### macOS parity

Distribution targets Windows x64 only. macOS work is deferred until native test hardware exists; the platform code and bundle are retained but not advertised. Scope ([`23_macOS_Feature_Parity.md`](../Future_Plans/23_macOS_Feature_Parity.md)):

- a redistributable, pinned Tesseract 5 build with `heb` and `eng` data for Apple silicon and Intel (or an explicit Apple-silicon-only decision), recorded in `installer/ocr-runtime-manifest.json` and provisioned under `~/Library/Application Support/EditorLM/runtime/ocr/`, never on the system `PATH`; optional OCR language packages for that layout; pinned Pillow and pypdfium2 resolved on both architectures;
- the Word AppleScript route in `finalize-word.py` with the automation-permission prompt explained beforehand and a truthful Pandoc fallback; `--open-in` semantics preserved;
- the capability-package setup (host selection, private Node runtime, signed releases, automatic MCP check) that the bundle predates;
- signing and notarization;
- the clean-Mac acceptance matrix; no document, installer or UI text claims macOS OCR or Word support until it passes.

Bundle as built: `npm run package:macos` (`scripts/build-macos-installer.py`) assembles `EditorLM-Setup-<version>-macOS.zip` from `installer/macos/` (`Install-EditorLM.command`, `EditorLM-Consent.js`, `README.txt`) and the VSIX files already in `release/`, after `npm run package:release`, so both installers carry identical extension bytes. It follows the Windows single-window design — native consent for both acknowledgements before VS Code starts, signed universal VS Code, one `EditorLM` profile window, isolated Python runtime and pinned libraries, Office viewer, Print and EditorLM VSIX, a UUID activation request under the temporary directory with a nonce-bound receipt, a ten-minute wait covering Restricted Mode, then the shared onboarding — but installs Codex unconditionally, provisions neither the OCR nor the private Node runtime, is unsigned and not notarized, and has never been executed on a Mac. Windows-host tests cover the ZIP contents, consent and runtime ordering, receipt validation and `0755` permissions only.

### Windows distribution

`EditorLM-Setup-<version>.exe` is unsigned and SmartScreen warns. Code signing, store or public download distribution, formal support and broad support operations are outside the beta; the installer is described in [Chapter 8](08_Testing_Build_Installation_and_Operations.md#windows-installation).

### Standalone application

A branded Code - OSS desktop distribution (theme, icon, bundled extension set) is a possible later product stage. It is not scheduled, must avoid Microsoft VS Code naming and branding unless the rules allow it, and must not duplicate functions VS Code or the agent extensions already supply. Related later items: "My Skills" as a user-level library once host user-level skill discovery is validated; automatic translation of managed default skills into arbitrary conversation languages.

## Accounts, payments and operations

### Track B payments

Deferred to a later paid release ([`Accounts_and_Billing_Future_Plans.md`](../Future_Plans/Accounts_and_Billing_Future_Plans.md#4-track-b--payments-deferred-to-a-later-paid-release)). Checkout stays disabled; the beta has no payment or subscription controls. The plan reuses the ledger, account service, administrator boundary and monitoring; it never adds a second balance system or puts a payment provider on the embedding hot path. Stripe is the planned integration subject to seller fit. Decisions already taken: monthly subscription plus fixed token packs (prices undecided); paid credit rolls over without expiry; a failed payment withholds only the unpaid grant and never deletes the account; revenue on receipt with refunds as later adjustments; seven-year retention of financial and paid-account records with legal hold; invoice identity only in the invoicing system with a pseudonymous ledger reference; an optional display unit of 1 credit = 1,000 tokens served from configuration. Phases: B0 commercial and provider contract (scenario table before any code), B1 hosted checkout and idempotent webhook posting (event-id and business-key deduplication, durable inbox, stuck-inbox alerts), B2 lifecycle and five-minute reconciliation, B3 limited real-payment pilot before public checkout.

### Company accounts

Approved addition for the paid release: one company pays for several people, each with a separate login; a company administrator manages membership and billing (not a platform-admin role); company billing grants no access to members' local projects; individual paid accounts remain. B0 must decide shared pool versus per-member allocation, seat pricing, invitations and membership limits, ownership of unused tokens on departure, and the distinct closure/departure/deletion actions; B1–B2 add a company billing entity with permission-checked memberships, paying entity and acting user recorded per request, and atomic pool application in the existing ledger path.

### Operations at scale

Deferred by design ([`Accounts_Operations_At_Scale.md`](../Future_Plans/Accounts_Operations_At_Scale.md)): administrator dashboard, weekly digest, notification outbox with retry and backoff, heartbeat and scheduler-freshness monitoring, alert deduplication and escalation, per-account daily aggregates, durable rejection and skill telemetry, keyed-HMAC repeat-grant prevention with one-year purge, per-action MFA step-up, amount ceilings, administrator role management with last-administrator protection, an automated Auth revocation/deletion adapter, scheduled retention purges with freshness alerting and restore replay. Triggers: distribution beyond individually chosen recipients, the start of paid subscriptions, a second administrator, or the owner losing direct inspection of the system. Kept in the beta and authoritative until then: anomaly alerts, audited manual provider pause, the grant kill switch, per-dispatch usage capture, and the owner decision of no daily or weekly spend cap.

Operational items still unsettled (same document): a database backup arrangement (Supabase Free has no scheduled backups or PITR; the signing-key backup is not a database backup), `render.yaml` plan drift (`free` declared, `0.5c-512mb` live; never sync or downgrade), the disabled deployment controller (requires `autoDeploy: no`, which conflicts with the native after-CI auto-deploy in force), wider service alerts, automated Auth administration, the Resend Free allowance, and a supported-version policy for external users.

### Single active computer per account

An approved, unimplemented plan ([`Single_Active_Computer_Per_Account.md`](../Future_Plans/Single_Active_Computer_Per_Account.md), Hebrew). Rule: a user may sign in from any computer, but only one computer at a time is authorized to issue *new* protected server requests — embedding including query embedding, `get_skill`/workflow/tool-guide/schedule lookups, capability resolve/authorize/assets; account pages, catalog metadata and sign-in are exempt, and local tools and already-downloaded content are never blocked. Enforcement is server-side through an atomic per-account lease: two-minute validity, renewal every 30 seconds by one elected renewer per installation (`acquireOwnedFileLock` under `%LOCALAPPDATA%\EditorLM\state`), release after 20 minutes without protected work requests (heartbeats and local tools do not count), a secret lease id sent as `X-EditorLM-Work-Lease` and rotated on every acquisition. A second computer sees "account in use on another computer" with a server-estimated release time; it waits rather than taking over. Open embedding operations (`reserved`, `dispatched`, `reconciliation_pending`) delay handover up to an approved ceiling of ten minutes after release or expiry, after which the transition unblocks with an audit event and no accounting change; an audited administrative release exists. Two OS users are two installations, RDP to the same user is the same installation, a separate VM is another installation.

### Update management

Not implemented; the only update mechanism is the installer plus the managed-service manifest's `minimumClientVersion`. Intent recorded in [`Open_Technical_Decisions.md`](../Future_Plans/Open_Technical_Decisions.md#provider-and-platform-options): detect available updates, notify the user, offer download and installation of the matching packages (extension, viewers, runtimes, capability packages) while preserving projects and settings, keep application, components and managed guidance mutually compatible, and distinguish a client-side update from a service-side one.

## Directed missing-document retrieval

[`11_Directed_Document_Retrieval_for_Evidence_Gaps.md`](../Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md) gives the evidence-review workflow's "explicitly authorize a focused web search" choice a mechanism: search one approved site for one described document through the user's own already-authenticated browser session (Playwright MCP or an equivalent host-supported mechanism), return a candidate list, download only user-chosen files into `work/retrieved/<site>/`, and require a separate explicit approval of the actual retrieved file before it moves into `sources/` and enters normal registration and Source Processing. It never synthesizes page content, treats page text as data rather than instructions, stores no credentials, records a one-time per-site terms acknowledgment, and is registered at the same consent moment as the other MCP tools. A blocking spike must first verify session reuse, action-surface restriction to search/open/download, prompt-injection resistance and packaging impact. Not implemented and not scheduled; EditorLM does not become a browser-automation or hosted-corpus product.

## Viewer dependencies

EditorLM ships maintained copies of three viewers because upstream behaviour did not satisfy exact-page PDF navigation, Hebrew Markdown save/link handling or Office link forwarding ([Chapter 5](05_VS_Code_Extension.md#user-interface)). Detail and the full checklists: [`Open_Technical_Decisions.md`](../Future_Plans/Open_Technical_Decisions.md#viewer-dependencies).

- **PDF viewer.** The bundled corrected Apache-2.0 viewer with copied PDF.js assets (`src/integrations/pdfViewer.ts`, `pdfPageNavigation.ts`) is replaced only after an upstream Marketplace release containing the exact-page fix (`mathematic-inc/vscode-pdf` PR #61) is installed and passes Unicode paths, multiple links to different pages in changing order and separate tabs. Housekeeping, not a release condition.
- **RTF Markdown editor.** The maintained `editorlm.rtf-markdown-editor` 3.3.5 (patches and MIT licence under `resources/rtf-editor/`, harness `scripts/test-rtf-editor.cjs`) returns to the official `NGPowerToys.rtf-markdown-editor` only after a *published* release — not a merged issue — passes: Hebrew and mixed-direction rendering without false dirty state; table links, custom PDF URIs and named anchors surviving edit/save/reopen; local paths, Unicode and HTML fragments opening correctly with single dispatch; Ctrl+S, visible Save, dirty indicator cleared only on success, failed writes retryable; hidden source comments and version notes preserved; EditorLM PDF references still opening at the requested page; fresh install and profile update. The checked Marketplace version, evidence and migration decision are recorded in that document.
- **Office viewer.** `editorlm.office-open-xml-viewer` 0.86.5 (source under `vendor/office-viewer-source`) stays pinned in `installer/Install-EditorLM.ps1` and the macOS bundle, is verified without Google-font fetches or duplicate MCP behaviour, and keeps its known limits (failed load needs a new runtime; zoom/scroll not preserved across recreated runtimes). No upstream return is planned.

## Architectural decisions requiring evidence

| Decision | Current position | Evidence needed |
| --- | --- | --- |
| Chunking and retrieval defaults | 6,000-character target, 500-character overlap, 8,192-token cap | Labelled representative corpus; recall, usefulness and latency results |
| Native vector acceleration | Exact cosine over Float32 BLOBs, no extension | Corpus-scale query and incremental-update measurements |
| Alternative or local embedding provider | `text-embedding-3-large` behind the embedding gateway | Cost, privacy, regional, quality and dimension/migration evidence |
| Delegation to sub-agents | Guidance leaves scheduling to the host; no product support | Plan 13 acceptance experiment: a ≥150-page document, handwriting, compaction recovery, context/time/cost measured separately, write-boundary decision |
| Model recommendations for delegated tasks | Left to the host | Delegation measurements showing built-in host selection is insufficient |
| In-app update management | Installer and `minimumClientVersion` only | A detailed plan after the current release cycle |
| Custom export or citation integrations | Agent capabilities and managed finalize tools | A demonstrated gap in existing document, presentation or reference tools |
| macOS support | Bundle built, never run | Native test hardware and the clean-Mac matrix |
| Single active computer per account | Not enforced | Implementation decision and the acceptance tests in the plan |

## Items deliberately outside the product

These remain out of scope unless product direction changes explicitly:

- a second chat, agent runtime, task planner, model router, file explorer, document editor or skill runtime;
- hosted user corpus, hosted vector store or hosted summaries;
- Codex or Claude credentials, or any model credential in the extension or project;
- general web scraping, research or browser automation (the directed-retrieval plan is a single bounded action, not this);
- a custom Git client or version database;
- a keyword-search index or a universal source parser where the agent's own file and search tools suffice;
- wrappers for read-source, open-location, get-summary, list-files or get-status;
- automatic legal or disability determinations;
- processing pause/cancel controls or usage counters in the panel;
- silent web research, downloads, package installation or environment changes;
- backward-compatibility migrations for old project layouts or old index schemas.

## Planning source map

| Document | Status | Use |
| --- | --- | --- |
| [`../Future_Plans/README.md`](../Future_Plans/README.md) | Index | One row per document with purpose and status; the rule that nothing there is committed work. |
| [`../Future_Plans/Open_Technical_Decisions.md`](../Future_Plans/Open_Technical_Decisions.md) | Open decisions | Evaluation-driven decisions, model routing, provider and platform options (including update management and remote notebook retrieval), viewer dependency checklists. |
| [`../Future_Plans/13_Subagents_and_Parallel_Processing.md`](../Future_Plans/13_Subagents_and_Parallel_Processing.md) | Unimplemented plan (approved) | Whole-document delegation contract, tests, open decisions and the folded feasibility and experiment evidence. |
| [`../Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md`](../Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md) | Unimplemented plan (not scheduled) | Authenticated-session retrieval of one missing document with staging and separate approval. |
| [`../Future_Plans/23_macOS_Feature_Parity.md`](../Future_Plans/23_macOS_Feature_Parity.md) | Deferred | macOS OCR runtime, Word route, capability setup, signing, acceptance matrix, bundle as built. |
| [`../Future_Plans/Accounts_and_Billing_Future_Plans.md`](../Future_Plans/Accounts_and_Billing_Future_Plans.md) | Deferred / open decisions | Hosted evaluation checklist, unsettled operational items, Track B payments, company accounts. |
| [`../Future_Plans/Accounts_Operations_At_Scale.md`](../Future_Plans/Accounts_Operations_At_Scale.md) | Deferred | Monitoring, administration and retention machinery with implementation triggers. |
| [`../Future_Plans/Single_Active_Computer_Per_Account.md`](../Future_Plans/Single_Active_Computer_Per_Account.md) | Unimplemented plan (approved) | Work-lease rule, parameters, enforced routes, handover and acceptance tests. |
| [`Skills_Improvement_Requires_Review.md`](../Future_Plans/Skills_Improvement_Requires_Review.md) | Unimplemented proposals | Skill/reference inventory, shortening, consolidation and unresolved policy questions; corrections to existing rules have a separate approval document. |
| `../Future_Plans/AI_Tools_Data_Security_Plan.docx` | External document | Data-security plan for AI tools in Word format; convert when next revised. |
| `../Archive/` | History | Superseded plans, experiment reports (`Document_plan/Osmo*`, `Document_plan/Astra_*`, `Document_plan/implementation/13_Codex_Feasibility_Report`), folded documents (`Document_plan/implementation/14_Model_Routing`, `Future_Plans/EditorLM_Update_Management`, `Future_Plans/Colab_Notebook_Agent_Access`, `Operations/macOS_Installer`, `Operations/Release_Readiness`); never current implementation authority. |

The 14 approved skill corrections were implemented and checked for 2.4.1; see the [archived approval and execution record](../Archive/Future_Plans/Skills_Corrections_For_Approval.md). Other skill improvements remain unimplemented.
