# 9. Future Planning and Known Gaps

**Active delivery policy — 2026-10-08:** EditorLM is cloud-only in the browser on Azure. The owner confirmed that desktop installations have only been used for testing and retired Windows/macOS development and distribution. Desktop installation/release/parity text below is retained historical material, not a supported product or active acceptance requirement. “Local” processing and project storage in the current product mean the personal Azure workspace. Company-owned Azure deployment is a discussion only, not implemented self-hosted support. See [the approved decision](../Implementation_Plans/Cloud_Only_Product_Decision_2026-10-08_HE.md).

## Contents

- [How to read this chapter](#how-to-read-this-chapter)
- [Existing project migration](#existing-project-migration)
- [Standing evaluation checklist](#standing-evaluation-checklist)
- [Source processing and retrieval](#source-processing-and-retrieval)
- [Bounded tool outputs](#bounded-tool-outputs)
- [Agents, delegation and model policy](#agents-delegation-and-model-policy)
- [Platform and packaging](#platform-and-packaging)
- [Accounts, payments and operations](#accounts-payments-and-operations)
- [Directed missing-document retrieval](#directed-missing-document-retrieval)
- [Viewer dependencies](#viewer-dependencies)
- [Architectural decisions requiring evidence](#architectural-decisions-requiring-evidence)
- [Items deliberately outside the product](#items-deliberately-outside-the-product)
- [Planning source map](#planning-source-map)

## How to read this chapter

This chapter separates remaining implementation, acceptance of delivered work and undecided proposals. `Docs/Future_Plans/` is reserved for ideas whose implementation has not been decided. Approved or ongoing work belongs to [Implementation Plans](../Implementation_Plans/README.md) or its topic folder (`Billing`, `Installation`, `Corrections`). Folder placement does not grant implementation or external-action permission.

When implementation finishes, describe current behavior in the owning book chapter and move the plan/evidence to `Docs/Archive/`. Retain unresolved acceptance here and its historical evidence in Chapter 11; never claim it passed merely because the plan was archived.

## Existing project migration

The bounded, explicitly authorized upgrade and retained-embedding fix are implemented and published in 2.6.15; see Chapter 11 and the [archived verification](../Archive/Corrections/17_Implementation_Verification_HE.md). Native Mac acceptance and separately authorized use on a real project remain distinct. No additional migration scope is approved.

## Standing evaluation checklist

The automated suites verify the code; the human and native evaluations that remain meaningful after any material change are the **standing evaluations** owned by [Chapter 8](08_Testing_Build_Installation_and_Operations.md#standing-evaluations): writing entry and real-session Source Processing, the OCR corpus, retrieval on a labelled corpus, writing and rendered deliverables, evidence packets, the installer matrix (in the Windows Sandbox harness), installed-host capability evaluation, hosted account acceptance and the privacy and packaging checks. They are a checklist the owner repeats, not a queue of unfinished work, and results belong in the history appendix of [Chapter 11](11_Current_State_Verification.md). Three of them connect directly to this chapter:

- **Retrieval measurements** on a human-labelled multilingual legal/academic corpus (coherent cross-page chunks, candidate-page recall, latency at corpus scale) are also the evidence for the chunking and acceleration decisions below.
- **Hosted account round trip** from an installed client — registration and grant, browser handoff, a small approved embedding with visible settlement, credit request and manual grant, administrator bootstrap and MFA, real alert delivery, provider `total_tokens` compared with the local exact count, Edge CPU behaviour under the 16-chunk / 24,000-code-unit bound, account-service cold start, closure — is detailed in [`../Billing/01_Development_Order_HE.md`](../Billing/01_Development_Order_HE.md).
- **macOS** (when a Mac exists): the clean-Mac matrix in the [macOS plan](../Archive/Installation/23_macOS_Feature_Parity.md#acceptance).

## Source processing and retrieval

Open decisions that only measurement can settle; detail in [`Open_Technical_Decisions.md`](../Future_Plans/Open_Technical_Decisions.md#evaluation-driven-decisions).

- **Chunking baseline.** `src/embedding/chunker.ts` joins document-aware units to a 1,500-character target (maximum 1,800) with 200 characters of overlap, never exceeding the 8,192-token provider limit, preserving page, heading, paragraph and slide boundaries. Change target, overlap or result count only after recall and usefulness measurements on a representative corpus.
- **Retrieval performance target and acceleration.** Exact cosine ranking over Float32 vectors in `.editorlm/index.sqlite` (schema 8) through Node's built-in SQLite. A native vector extension is added only if corpus-scale latency or incremental-update measurements show exact ranking is too slow.
- **Representative evaluation corpus.** Frozen Osmo/regulation and academic-paper evaluations informed the current defaults (Correction 12). Broader independently labelled multilingual coverage and corpus-scale latency remain evaluation work; retained fixtures must respect source privacy.
- **Cancellation and resume.** Automatic extraction, OCR jobs and embedding batches checkpoint independently and resume from registered state; broader user-facing pause/cancel behaviour is undefined and the panel deliberately has no processing controls.
- **Extraction fallbacks.** The coverage contract publishes alternative results and opaque registrations for content the converters cannot map; fallbacks for unusual PDF/DOCX/PPTX/HTML/CSV variants improve only from reproducible failures.

## Bounded tool outputs

[Correction 11](../Archive/Corrections/11_Tool_Result_Aggregation_Plan.md) remains unimplemented: separate tool outputs in startup/recovery guidance, bounded source-processing status and reference-check responses, and complete snapshot-bound continuation. The existing 9,500-token source-read/search budget is not a universal MCP limit. Corrections 08, 10 and 12 are delivered; remaining native/quality acceptance must not be confused with absent implementation.

## Agents, delegation and model policy

EditorLM installs and verifies agent hosts and delivers managed skills; it does not choose models, schedule agents or run its own agent runtime. How work inside an approved scope is organized — parallel steps, delegation to sub-agents, across sources or within one document — is the agent's own decision (`gateway/skill-service/workflow/WORKFLOW.md`); EditorLM adds no caps, queues, delegation contract or model-selection service, and no such plan is open. Model selection stays with the agent host. The experiments below remain as evidence for anyone measuring delegation or model choice again.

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

Practical conclusions recorded: the right next experiment is one clean single-agent run with a fixed coverage requirement; the former recommendation to maintain internal summaries is superseded by Correction 13; maintain the approved medical index with dated events; Codex `collaboration.spawn_agent` can spawn history-less agents that inherit the EditorLM MCP tools, `get_skill`, schedule search and managed viewing, continue them and replace them, and rejects hash-mismatched copies — but has no technical write boundary for sub-agents.

## Platform and packaging

### macOS parity

Mac installers and signed/notarized publication are delivered; Chapter 11 records owner-reported installation and the exact receipt limits. Desktop parity work is retired by the cloud-only decision; the archived [macOS parity plan](../Archive/Installation/23_macOS_Feature_Parity.md) records the remaining items: native clean-install and agent/MCP coverage on supported architectures, private OCR runtime/language parity and a native Word automation route with truthful fallback. Do not describe already published signing as an unimplemented feature.

### Desktop acceptance and optional distribution changes

Windows clean-install/Hyper-V coverage and current-release native checks remain separate from archive/build verification. Signing/support operations and optional broader distribution need their own decisions. Desktop release still pairs Windows/macOS at one version.

### Optional standalone desktop

A branded Code-OSS desktop distribution remains an undecided possibility; it is distinct from the implemented code-server cloud edition. User-level skill libraries and additional managed-guidance languages also remain optional proposals, not prerequisites to cloud use.

## Accounts, payments and operations

### Track B payments

Deferred to a later paid release ([`01_Development_Order_HE.md`](../Billing/01_Development_Order_HE.md)). Checkout stays disabled; the beta has no payment or subscription controls. The plan reuses the ledger, account service, administrator boundary and monitoring; it never adds a second balance system or puts a payment provider on the embedding hot path. Stripe is the planned integration subject to seller fit. Decisions already taken: monthly subscription plus fixed token packs (prices undecided); paid credit rolls over without expiry; a failed payment withholds only the unpaid grant and never deletes the account; revenue on receipt with refunds as later adjustments; seven-year retention of financial and paid-account records with legal hold; invoice identity only in the invoicing system with a pseudonymous ledger reference; an optional display unit of 1 credit = 1,000 tokens served from configuration. Phases: B0 commercial and provider contract (scenario table before any code), B1 hosted checkout and idempotent webhook posting (event-id and business-key deduplication, durable inbox, stuck-inbox alerts), B2 lifecycle and five-minute reconciliation, B3 limited real-payment pilot before public checkout.

### Company accounts

Approved addition for the paid release: one company pays for several people, each with a separate login; a company administrator manages membership and billing (not a platform-admin role); company billing grants no access to members' local projects; individual paid accounts remain. B0 must decide shared pool versus per-member allocation, seat pricing, invitations and membership limits, ownership of unused tokens on departure, and the distinct closure/departure/deletion actions; B1–B2 add a company billing entity with permission-checked memberships, paying entity and acting user recorded per request, and atomic pool application in the existing ledger path.

### Operations at scale

Deferred by design ([`13_Operations_and_Retention.md`](../Billing/13_Operations_and_Retention.md)): administrator dashboard, weekly digest, notification outbox with retry and backoff, heartbeat and scheduler-freshness monitoring, alert deduplication and escalation, per-account daily aggregates, durable rejection and skill telemetry, keyed-HMAC repeat-grant prevention with one-year purge, per-action MFA step-up, amount ceilings, administrator role management with last-administrator protection, an automated Auth revocation/deletion adapter, scheduled retention purges with freshness alerting and restore replay. Triggers: distribution beyond individually chosen recipients, the start of paid subscriptions, a second administrator, or the owner losing direct inspection of the system. Kept in the beta and authoritative until then: anomaly alerts, audited manual provider pause, the grant kill switch, per-dispatch usage capture, and the owner decision of no daily or weekly spend cap.

Operational items still unsettled (same document): a database backup arrangement (Supabase Free has no scheduled backups or PITR; the signing-key backup is not a database backup), `render.yaml` plan drift (`free` declared, `0.5c-512mb` live; never sync or downgrade), the disabled deployment controller (requires `autoDeploy: no`, which conflicts with the native after-CI auto-deploy in force), wider service alerts, automated Auth administration, the Resend Free allowance, and a supported-version policy for external users.

### Single active computer per account

An approved, unimplemented plan ([`Single_Active_Computer_Per_Account.md`](../Implementation_Plans/Single_Active_Computer_Per_Account.md), Hebrew). Rule: a user may sign in from any computer, but only one computer at a time is authorized to issue *new* protected server requests — embedding including query embedding, `get_skill`/workflow/tool-guide/schedule lookups, capability resolve/authorize/assets; account pages, catalog metadata and sign-in are exempt, and local tools and already-downloaded content are never blocked. Enforcement is server-side through an atomic per-account lease: two-minute validity, renewal every 30 seconds by one elected renewer per installation (`acquireOwnedFileLock` under `%LOCALAPPDATA%\EditorLM\state`), release after 20 minutes without protected work requests (heartbeats and local tools do not count), a secret lease id sent as `X-EditorLM-Work-Lease` and rotated on every acquisition. A second computer sees "account in use on another computer" with a server-estimated release time; it waits rather than taking over. Open embedding operations (`reserved`, `dispatched`, `reconciliation_pending`) delay handover up to an approved ceiling of ten minutes after release or expiry, after which the transition unblocks with an audit event and no accounting change; an audited administrative release exists. Two OS users are two installations, RDP to the same user is the same installation, a separate VM is another installation.

### Update management

Not implemented; the only update mechanism is the installer plus the managed-service manifest's `minimumClientVersion`. Intent recorded in [`Open_Technical_Decisions.md`](../Future_Plans/Open_Technical_Decisions.md#provider-and-platform-options): detect available updates, notify the user, offer download and installation of the matching packages (extension, viewers, runtimes, capability packages) while preserving projects and settings, keep application, components and managed guidance mutually compatible, and distinguish a client-side update from a service-side one.

## Directed missing-document retrieval

No product work is planned. When evidence review finds a specific document missing, the agent asks for approval, uses the agent host's own web and browser tools, stages candidates under `work/retrieved/<site>/` and, once the user approves, saves the original under `sources/`, where automatic registration and extraction pick it up (`research` skill, section 3). EditorLM does not build a browser-automation or site-search layer.

## Viewer dependencies

EditorLM ships maintained copies of three viewers because upstream behaviour did not satisfy exact-page PDF navigation, Hebrew Markdown save/link handling or Office link forwarding ([Chapter 5](05_VS_Code_Extension.md#user-interface)). Detail and the full checklists: [`Open_Technical_Decisions.md`](../Future_Plans/Open_Technical_Decisions.md#viewer-dependencies).

- **PDF viewer.** The bundled corrected Apache-2.0 viewer with copied PDF.js assets (`src/integrations/pdfViewer.ts`, `pdfPageNavigation.ts`) is replaced only after an upstream Marketplace release containing the exact-page fix (`mathematic-inc/vscode-pdf` PR #61) is installed and passes Unicode paths, multiple links to different pages in changing order and separate tabs. Housekeeping, not a release condition.
- **RTF Markdown editor.** The maintained `editorlm.rtf-markdown-editor` 3.3.5 (patches and MIT licence under `resources/rtf-editor/`, harness `scripts/test-rtf-editor.cjs`) returns to the official `NGPowerToys.rtf-markdown-editor` only after a *published* release — not a merged issue — passes: Hebrew and mixed-direction rendering without false dirty state; table links, custom PDF URIs and named anchors surviving edit/save/reopen; local paths, Unicode and HTML fragments opening correctly with single dispatch; Ctrl+S, visible Save, dirty indicator cleared only on success, failed writes retryable; hidden source comments and version notes preserved; EditorLM PDF references still opening at the requested page; fresh install and profile update. The checked Marketplace version, evidence and migration decision are recorded in that document.
- **Office viewer.** `editorlm.office-open-xml-viewer` 0.86.5 (source under `vendor/office-viewer-source`) stays pinned in `installer/Install-EditorLM.ps1` and the macOS bundle, is verified without Google-font fetches or duplicate MCP behaviour, and keeps its known limits (failed load needs a new runtime; zoom/scroll not preserved across recreated runtimes). No upstream return is planned.

## Architectural decisions requiring evidence

| Decision | Current position | Evidence needed |
| --- | --- | --- |
| Chunking and retrieval defaults | 1,500-character target, maximum 1,800, 200-character overlap; 12 results by default, 8,192-token cap | Labelled representative corpus; recall, usefulness and latency results |
| Native vector acceleration | Exact cosine over Float32 BLOBs, no extension | Corpus-scale query and incremental-update measurements |
| Alternative or local embedding provider | `text-embedding-3-large` behind the embedding gateway | Cost, privacy, regional, quality and dimension/migration evidence |
| In-app update management | Installer and `minimumClientVersion` only | A detailed plan after the current release cycle |
| Custom export or citation integrations | Agent capabilities and managed finalize tools | A demonstrated gap in existing document, presentation or reference tools |
| macOS support | Bundle built, never run | Native test hardware and the clean-Mac matrix |
| Single active computer per account | Not enforced | Implementation decision and the acceptance tests in the plan |

## Items deliberately outside the product

These remain out of scope unless product direction changes explicitly:

- a second chat, agent runtime, task planner, model router, file explorer, document editor or skill runtime;
- a shared cross-user corpus/vector service outside the personal workspace; cloud-hosted personal project files are implemented;
- Codex or Claude credentials, or any model credential in the extension or project;
- general web scraping, research or browser automation (the directed-retrieval plan is a single bounded action, not this);
- a custom Git client or version database;
- a keyword-search index or a universal source parser where the agent's own file and search tools suffice;
- wrappers for read-source, open-location, get-summary, list-files or get-status;
- automatic legal or disability determinations;
- processing pause/cancel controls or usage counters in the panel;
- silent web research, downloads, package installation or environment changes;
- general backward-compatibility migrations beyond the bounded existing-project upgrade in Plan 17.

## Cloud operational acceptance and remaining implementation

Cloud is implemented and primary; [Chapter 13](13_Cloud_Edition.md) describes it. Remaining work is not a proposal to build the cloud edition again:

- Verify full cross-account/browser isolation, representative concurrent users and recovery/backup restoration. Existing owner-binding, negative access tests and same-disk wake evidence do not prove all of these.
- Resolve Azure capacity: last recorded quota is 50 cores; application limits of 50 saved / 20 active environments exceed that capacity at D4 size. The prepared 210-core request remains unsubmitted in the verification record.
- Complete live acceptance of native agent activity/scheduling combinations, personal-browser wake and actual reconnect/outage prompts. Unknown activity must continue to prevent automatic stop.
- Keep gallery-image/retained-overlay/new-workspace bootstrap and existing-fleet versions aligned; accept new-environment provisioning independently of updating existing VMs. The separate subscription remains an external billing dependency.
- Incomplete-registration cleanup after the selected 24-hour interval is not implemented. Broader fleet administration, inactive-user archival/restore and coordinated account/data deletion remain undecided proposals, not delivered idle-compute behavior.
- The graphical project popup mentioned in Chapter 11 remains a local change awaiting hierarchy clarification; it is not part of the verified native project-tree rollout. Controlled embedding recovery has local verification; do not infer its deployment from other cloud updates.

## Acceptance retained after archiving completed plans

| Delivered implementation | Remaining evidence / boundary |
| --- | --- |
| Copilot integration, central host registry and skill delivery | Current-host restart/resume/compaction and clean-install combinations; the incomplete three-host medical comparison remains incomplete. Synthetic delivery and released code do not prove equivalent model quality. |
| Corrections 13–16: no internal source summaries/project-subject stage, automatic embedding, source origin/startup guidance | Representative live-agent quality and any release-specific acceptance not explicitly recorded in Chapter 11. |
| Correction 17: explicit existing-project upgrade with preserved valid embeddings | Native Mac acceptance and separately approved use on each real project; published Windows checks do not authorize another migration. |
| Correction 18: one setup review and native trust preflight | Full clean-install/Hyper-V flow and platform matrix. The cloud Documents trust decision is a separate, later platform-specific contract. |
| Correction 19: Word conversion/template corrections | Native Mac parity and out-of-scope wide-table behavior; Windows conversion and rendered evidence are recorded. |
| PDF inventory resource limits | Live indexing of the representative acceptance project, installed-release/platform acceptance and outstanding source-page reviews. A published parser does not complete a source review. |
| Email-code sign-in | Fresh email/code and multi-account/multi-project acceptance where not explicitly recorded; keep resend, expiry, privacy and desktop continuation checks. SMS/TOTP are not implemented. |

Correction 11 (bounded separate tool outputs) remains unimplemented; its plan is archived under `Docs/Archive/Corrections/` without implementation. Archived plan language records its original checkpoint, not the present product status. See the active topic indexes and Chapter 11 for exact evidence.

## Planning source map

The [cloud user administration and resource lifecycle proposal (Hebrew)](../Billing/12_Cloud_User_Administration_and_Resource_Lifecycle_HE.md) extends the existing administrator surface with fleet visibility, incomplete-registration cleanup, inactive-environment archive/restore and explicit coordinated deletion. It distinguishes the delivered idle compute release from proposed archival and account/data removal. It is now Billing 12, integrated with Billing 01/11/13; the owner requested the guarded designated test-reset tool immediately. That tool has local acceptance only. New archival thresholds, production deletion and operator permissions remain explicit gates.

| Document | Status | Use |
| --- | --- | --- |
| [`../Future_Plans/README.md`](../Future_Plans/README.md) | Undecided proposals | Only ideas without an implementation decision; committed work is indexed separately. |
| [`../Future_Plans/Open_Technical_Decisions.md`](../Future_Plans/Open_Technical_Decisions.md) | Open decisions | Retrieval defaults and evaluation corpus, in-app update management, user-level skill library, viewer upstream-return checklists, OCR path length. |
| [`../Future_Plans/23_macOS_Feature_Parity.md`](../Archive/Installation/23_macOS_Feature_Parity.md) | Remaining work | macOS OCR runtime, Word route, signing and native acceptance. |
| [`../Billing/01_Development_Order_HE.md`](../Billing/01_Development_Order_HE.md) | Deferred / open decisions | Hosted evaluation checklist, unsettled operational items, Track B payments, company accounts. |
| [`../Billing/13_Operations_and_Retention.md`](../Billing/13_Operations_and_Retention.md) | Deferred | Monitoring, administration and retention machinery with implementation triggers. |
| [`../Future_Plans/Single_Active_Computer_Per_Account.md`](../Implementation_Plans/Single_Active_Computer_Per_Account.md) | Unimplemented plan (approved) | Work-lease rule, parameters, enforced routes, handover and acceptance tests. |
| [`Skills_Improvement_Requires_Review.md`](../Archive/Future_Plans/Skills_Improvement_Requires_Review.md) | Historical inventory | Old skill inventory is archived; remaining optional proposals are listed separately in Future_Plans. |
| `../Future_Plans/AI_Tools_Data_Security_Plan.docx` | External document | Data-security plan for AI tools in Word format; convert when next revised. |
| `../Archive/` | History | Superseded plans, experiment reports (`Document_plan/Osmo*`, `Document_plan/Astra_*`, `Document_plan/implementation/13_Codex_Feasibility_Report`, `13_Subagents_and_Parallel_Processing`, `14_Model_Routing`, `Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps`), folded documents (`Document_plan/implementation/14_Model_Routing`, `Future_Plans/EditorLM_Update_Management`, `Future_Plans/Colab_Notebook_Agent_Access`, `Operations/macOS_Installer`, `Operations/Release_Readiness`); never current implementation authority. |

The 14 approved skill corrections were implemented and checked for 2.4.1; see the [archived approval and execution record](../Archive/Future_Plans/Skills_Corrections_For_Approval.md). Other skill improvements remain unimplemented.


## Requested institutional Linux installation

The [client-hosted Linux installation plan](../Implementation_Plans/Institutional_Linux_Deployment_Plan_HE.md) is requested design work, not implemented institutional support. Open work is a supported baseline, trusted site routing/enrollment, the non-Azure infrastructure profile, customer controller/worker installation, private-network reachability, isolation and recovery acceptance, and integration with the unimplemented self-update design. There is no authorization for customer deployment or migration.

## Project transfer between accounts

The [project transfer plan](../Implementation_Plans/Project_Transfer_Between_Users_Plan_HE.md) is implemented locally through stage 4, with owner-requested security and correctness review fixes on 2026-10-09 (section 15): stable recipient IDs, checked SQLite/project snapshots, exact reserved sizes, bounded expansion, nginx routing and persistent late-write cleanup. Open work is stage 5: storage/role provisioning, authenticated recipient RPC activation, controller configuration and route rollout, live SAS/ARM/uncommitted-block cleanup verification, cost assessment including transient SAS upload exposure and repeated cleanup, deployment and two-account acceptance. No deployment occurred. Recipient email notification still requires a separate provider decision.
