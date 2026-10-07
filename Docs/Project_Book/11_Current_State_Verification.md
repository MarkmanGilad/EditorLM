# 11. Verification and History

## Contents

- [Purpose](#purpose)
- [Verified snapshot](#verified-snapshot)
- [Requirement matrix](#requirement-matrix)
- [Code-to-book reconciliation](#code-to-book-reconciliation)
- [File-coverage audit](#file-coverage-audit)
- [How verification is done](#how-verification-is-done)
- [How to keep the book authoritative](#how-to-keep-the-book-authoritative)
- [Appendix A — Delivered stages register](#appendix-a--delivered-stages-register)
- [Appendix B — Release history](#appendix-b--release-history)

## Purpose

This chapter records why the book can be used as the current-state entry point: which snapshot it describes, which product requirements are satisfied where, how each repository directory maps to a chapter, how the file inventory was audited, and which commands reproduce the verification. Its two appendices are the only place in the book where implementation stages, plan numbers and release versions appear as history; every other chapter describes the present product without chronology.

## Verified snapshot

**2026-10-07 — browser-host authentication, branch `codex/cloud-transition`:** TypeScript compilation, 50 focused client tests and 253 account-service tests passed. Coverage includes unchanged native sign-in, browser approval plus PKCE possession, concurrent/replayed redemption, expiry, wrong flow/proof, policy/CSRF, uncertain provider failure, cancellation and validated session storage. The prior installed 2.6.47 experiment proved Codex file editing and browser-reload persistence, but EditorLM remained blocked at native-only callback routing. The owner-approved server-only commit d2d40f40958b9cf9e7fb0befe5d176ba3600f83e passed CI 37542066494 and automatically reached Render Live in deployment dep-db2nk1tg1s2s73fcc3vg. Live public checks passed for both desktop and browser start, PKCE rejection and cross-flow rejection. An unpacked local test extension opened the browser approval flow and the designated trial account reached the email-code screen; the owner entered the code, the website confirmed completion and the editor displayed a registered account with an active trial. The account page confirmed the designated trial identity, and authentication survived browser reload. The owner approved Trust; setup is blocked by the existing desktop-only signed capability catalog. Linux-only client/service support and unsigned candidates are prepared on the cloud branch, not deployed: see the feasibility report. Two native WSL checks, 56 capability/setup regressions, 26 UI/diagnostic checks and all 129 managed-service tests passed. The development source is 2.6.48; installed/published artifacts remain 2.6.47. Python/OCR provisioning and live project/MCP acceptance remain open. No VSIX/installer publication, project initialization, MCP/skill acceptance or source-processing acceptance is claimed. Coder and multi-user cloud workspaces are not deployed. See the cloud-editor feasibility report for scope and local receipts. Managed skills remain behind the authenticated service by owner decision. Storage/provider choice and tenant isolation remain deployment work.

**2026-10-06 — acceptance on copies of five original PDFs:** owner-approved Windows tests used SHA-256-identical originals, not manually rasterized PDFs, in two isolated temporary projects. The old inventory code reproduced its operation-limit error on all five. Both valid-cache recovery and fresh processing published usable canonical text and physical-page locations. Fresh processing made 223 real render, orientation and OCR calls; 78 pages retained native text. All 301 raw page texts and all 223 OCR image files match the original retained outputs. Continuation preserved canonical text, entries and revision. Four documents completed page mapping; the heaviest retained an explicit resource gap. Two documents retain attachment-node-limit gaps and one retains uninterpreted annotations even though their page maps completed. Thus page-map completion is not complete visual/attachment verification.

Public text/location APIs and the combined paginated review queue were checked; OCR and appearance obligations remain open, with unknown totals still unknown for incomplete mapping. Five sample pages were visually inspected; this does not verify all page contents or handwriting coverage. No saved agent corrections existed in this private sample, so correction retention evidence remains the earlier controlled tests. All five documents pass embedding readiness/chunking, but live indexing/search remains unverified because no extension bridge serves the isolated project. Rehashing found all 767 copied original/source-OCR files unchanged. The original registry changed during the run; it is not claimed unchanged, and the acceptance harness neither wrote it nor dispatched processing to that project. Private evidence stays in ignored `.test-runtime/pdf-acceptance-20261006/` and temporary projects. See the active repair plan for per-document timings and remaining coverage. No packaging, installation, publication or original-project processing occurred.

**2026-10-06 — PDF review corrections:** review reproduced a worker-exit race, spurious image obligations on partial page scans, synchronous waiting for inventory continuation and raw decoder paths in public errors. These are corrected locally. Complete validated checkpoints win concurrent supervisor stops; invalid output retains the last verified partial checkpoint with a technical gap. Partial scan candidates carry geometry evidence without becoming mandatory independent images. Agent-tool publication schedules internal inventory work through the existing owned queue and returns without waiting for the worker; failure preserves committed extraction and cannot replace an explicit OCR request. Decoder errors expose a generic public message. Attachment timeouts also qualify for continuation after full page mapping, receive five seconds instead of the initial one second, and preserve previous findings. Valid v3 OCR reuse and refusal to overwrite corrected text when its map is damaged are covered without migration.

Compilation and 220 Node tests across eleven relevant suites passed with no failures or skips. Included Python suites now cover 14 inventory-budget/retention cases and eight shared-core cases. The final attachment-retention assertion passed again after its focused change. Controlled real-worker tests cover deadline, memory and vanished-memory-read exit races, invalid output after verified findings, candidate scan/late independent image, and tool response while continuation waits behind a test barrier. Sixty further PDF attempts at concurrency six all returned complete valid maps on Windows. These results supersede the earlier local-completion assessment, not the still-open private-document, native Linux/macOS or installed-release acceptance gates. No source-project rerun, packaging or publication was performed.


**2026-10-06 — bounded PDF inventory and shared raster/OCR cores, local implementation:** the approved [repair plan](../Future_Plans/PDF_Inventory_Resource_Limits_Repair_Plan_HE.md) now implements v4 full/partial inventory with valid v3 reading, supervised parsing outside review locks, independent attachment checkpoints, one bounded continuation in the existing source job and explicit technical coverage gaps. Approved descriptions, alternatives, corrected OCR, canonical revision and finished embedding are preserved; new independent images reopen the affected review without removing approved text. Unknown total review counts remain unknown; optional vectors have bounded summaries and a paginated queue. Existing raster/OCR profiles, automatic orientation, processor version 9, engine signatures and public tool contracts remain unchanged.

Compilation and all 190 Node tests in `pdfSourceInventory`, `renderedSourcePage`, `projectWorkflow`, `automaticSourceProcessing`, `ocrReviewState`, `sourceText`, `sourceCoverage` and `pdfReview` passed without skips. The expanded Python budget suite passes nine regressions, including actual 240,003-operation input, killed eager parsing, later-page progress, partial OCR publication, canonical/embedding preservation and native re-extraction of corrected OCR. The automatic queue test verifies readable text while continuation is still running and no second text publication. The prior direct pixel/geometry comparison passed 48 display cases and the 300-DPI OCR PNG; seven shared-core tests still pass. Search attaches current registry review metadata to reused indexed text.

A synthetic Windows measurement with 65 pages and 2,080,065 operations returned partial inventory in 12.39 seconds (32 complete pages), then completed all pages in a 12.26-second continuation. These are measured local results, not performance guarantees or private-source acceptance. The 768-MiB memory threshold is sampled, not a strict allocation ceiling. Physical page identity must still be established before partial publication. Private-document comparison, macOS execution and installed-release acceptance remain open; no release, installation or original user-project rerun occurred.

### Consolidated release verification — 2026-10-04

Release 2.6.42 consolidates Copilot RTL 2.3.7 and guarded owner-test-account reset tooling on main. Mac Copilot, Word templates and account/security fixes already belonged to published 2.6.41; stale branch changes were preserved rather than reapplied. Full checks passed 1,095 tests with five existing skips, plus 19 focused checks. PR 38 and post-merge service CI passed. The packaged Office viewer passed rendering, reload, WASM and document/source-link acceptance in Chrome Headless Shell, with screenshot inspection. Matched Windows EXE, macOS ZIP and VSIX passed archive identity and live signed-catalog promotion checks. Native first-run acceptance and Apple signing remain separate gates. See [the release audit](../Copilot/Release_2.6.42_Verification_HE.md) for scope, hashes and publication status.

### Permanent administrator access — local verification, 2026-10-03

The protected enabled administrator role now supplies managed/professional access independently of a trial, while active verified identity, skill enablement, release revocation, finite funding and MFA administration remain enforced. The new billing-v2 display identifies administrator access without a trial expiry; legacy account and billing response contracts remain valid. No account conversion or token grant is included. A separate immutable function-only handoff preserves the already deployed billing update.

Full verification passed 1,075 extension tests with five optional skips, 135 real PostgreSQL groups and 26 real local Auth/SMTP/HTTP/SQL groups. The Auth probe used already available skill-service Python dependencies; its first run lacked tiktoken and did not complete. A fresh encrypted production dump was restored to an isolated localhost cluster; all records and the old account RPC were preserved through update, late-failure rollback and replay. Both billing versions validated for four active accounts including the administrator. Read-only production preflight matched the rehearsed source structure. No production update or new installer publication occurred; deployment awaits coordination with the separately prepared user dashboard.

### Installer activation wait correction — 2026-10-03, local source

The owner's clean Hyper-V run of 2.6.36 installed its components but failed the activation-receipt wait after exactly ten minutes. The owner subsequently reported an active EditorLM connection in the running app. This confirms usable startup by user report, not successful installer completion or source-processing acceptance. Both installer workers now wait up to one hour; request validity covers that interval plus five minutes for launch. The Windows wizard explicitly directs continuation in VS Code and yields focus during setup. Identity-bound receipts and native Trust checks remain enforced.

TypeScript compilation and 116 installer/workflow tests passed; after adding the final virtual-clock regression, all 12 activation/progress tests passed again. These checks cover acceptance after a simulated 40-minute delay, a genuine 60-minute timeout with cleanup and no false success, request expiry, and the user-action progress signal. New native Windows/macOS installation and packaging remain pending; the published 2.6.36 artifacts have not changed.

### Local billing development checkpoint — 2026-10-02

Hebrew browser signup and trial transfer also passed against real local Auth, SMTP, HTTP and PostgreSQL. The browser requested a test email, opened its link in the initiating browser, confirmed sign-in, rejected activation without consent and activated one 500,000-token trial after consent. A medical invitation was then prepared; cancellation preserved the original plan and confirmation changed only the plan, preserving assignment identity, start/end dates and credit with no second grant. The 25 standard Auth checks plus the interactive browser check passed (26 in this run). Only the human-verification widget/verdict was replaced locally; no live Turnstile, external email or real-account legal acceptance occurred. The private comparison is in `.test-runtime/billing-signup-browser-result.json`; the temporary database was removed.

Integrated local browser acceptance passed against real local Auth, account service and PostgreSQL: creation of a private medical plan, assignment, a 12,345-token gift, extension and the resulting user account view. Assignment and extension did not mint tokens. Assignment confirmation now shows current/proposed terms and explicitly explains that access assignment grants no tokens; UTC-labelled expiry displays are normalized to UTC. The fixture initialized browser sessions after local Auth/MFA verification, so this does not certify external email or live CAPTCHA. All 130 service tests and 25 integrated Auth checks passed. The private SQL result is under `.test-runtime/billing-browser-result.json`; the temporary database was removed after the run.

Paired 2.6.34 test candidates were built under `release/candidates/` with `npm run package:release` in offline package mode. The full test gate passed 1,066 tests with four skips; isolated VSIX/tokenizer loading, Windows compilation and Mac archive integrity/executable/shared-VSIX checks passed. No native installation, publication or production deployment occurred; the published set was retained. Artifact hashes and remaining acceptance gates are recorded in Billing document 05. The trial consent page now explains expiry, preserved local work and no automatic charge; its 15 route tests and synthetic Hebrew visual check passed.

Manual credit removal now expires unavailable free funding before a new adjustment and preserves original receipts on retry. A real PostgreSQL regression first reproduced the defect and then passed, including concurrent repeats. Seven synthetic Hebrew account/admin pages were visually inspected in the browser with production HTML/CSS; radio alignment and singular duration labels were corrected. This is layout inspection, not live browser authentication or installed-app acceptance.

Access/extension requests now have a separate authenticated route and MFA operator queue. One pending request per account grants nothing automatically; trial assignment/extension resolves it, while token gifts and plan transfers do not. Audited decline and retry receipts prevent duplicate/reopened requests. Real local Auth/HTTP/SQL acceptance passed. No outbound email; operator queue ownership remains a release gate.

On `codex/billing`, local implementation now includes versioned plans, manual access assignments/extensions, professional gifts, a protected default trial, separate plan/credit RPCs, an audited legacy-access switch and category-aware authorization. The offline forward-only schema handoff has a real synthetic dump/restore rehearsal, unchanged-record checks, rollback/replay protection and fresh-schema parity. Existing-admin-site routes add preview/confirmation, MFA/CSRF, revision conflicts, original-operation receipts and token gifts with explicit expiry. Free allocations annotate the existing ledger; reservations retain funding, expiry preserves dispatched/uncertain work, and settlement, extension and closure avoid double cancellation. Historical balances are not converted.

Atomic trial activation now binds verified Auth identity, versioned HMAC eligibility, the approved plan, legal consent and one grant in one transaction. Redemption records survive account deletion for one year, with bounded expiry cleanup and strict key-version checks. Invitation/group data operations support expiry, revision checks and competing final redemptions. The one-way website cutover leaves the legacy Auth grant unchanged until explicitly enabled, then prevents it from minting alongside a trial.

Standalone website forms now own browser-bound email PKCE and independent OAuth sessions, show trial terms and obtain version-bound consent. Account-web policy remains a narrow server capability; old unauthenticated email initiation is disabled after cutover. Shared limits cover global/email/source traffic and human-token replay. The Auth adapter delegates the one-use CAPTCHA verdict to Supabase's enabled protection, checks enablement without sending mail, and keeps withheld-email responses from disclosing account existence. Turnstile uses a dedicated, hostname-restricted widget; the adapter does not separately inspect Turnstile's `action` field. Legal versions and trial HMAC keys are optional deployment settings that fail closed for activation while preserving existing login.

The app now opens website sign-in instead of collecting email. Browser approval names the account and initiating window; a short-lived code requires the desktop PKCE verifier. A second OAuth session has independent refresh ownership through a narrow account-service relay. Consumed/uncertain callbacks preserve an existing desktop session. Auth refresh classification recognizes both OAuth and GoTrue session-revocation codes while preserving credentials on outages/configuration errors.

Website and desktop-panel display now consume a separate atomic billing RPC: plan/status/end date, expiry-aware balance and next validity boundary. The seven-column legacy account function is unchanged. Cached desktop display expires at the earliest plan/credit boundary and remains explicitly stale during outages. Plan expiry and token exhaustion have distinct user/tool guidance; rejected embedding remains pending while local files/results and cached search are preserved.

The MFA-protected website now manages personal invitations and group codes, including explicit expiry, quotas, paginated inventory and revision-checked revocation. Group codes are generated server-side and shown for copying after creation; only their hashes enter business storage. An uncertain creation retains the same code and action for a safe retry. Creation sends no email. After website cutover the old positive-credit RPC refuses new unexpiring grants while preserving original-receipt replay; the administrator UI directs new gifts to the expiring-allocation form. Active-trial transfer now requires explicit, snapshot-bound consent and preserves the allocation identity, credit and period. A private before/after receipt, rights update and offer redemption commit atomically; stale approvals require a new review and unknown outcomes retain their original terms and legal links.

An opt-in hourly Actions worker now runs bounded free-credit expiry and expired trial-identity cleanup. It checks aggregate worker-only health, never logs account/identity material or upstream error bodies, does not replay uncertain HTTP outcomes within the run and fails on unresolved incidents or remaining backlog. Eight worker tests and an actual SQL cleanup/replay scenario passed, alongside baseline/handoff validation and TypeScript compilation. The workflow remains disabled until approved launch configuration; scheduler operation and operator receipt of failure notifications have not been verified live.

Verification passed: 125 groups in the full localhost PostgreSQL suite and 44 focused billing groups covering website policy, offer inventory, grant cutover, forward-schema rehearsal, maintenance and trial transfer; 130 account-service tests; 25 real localhost Auth groups, including standalone HTTP/SMTP signup, concurrent consent activation and browser-approved desktop connection/independent refresh; 24 focused account/client checks plus eight public-error/embedding/search checks; 12 baseline/handoff Node tests; TypeScript compilation. The human verdict alone is substituted in the end-to-end local fixture; separate adapter tests cover CAPTCHA response handling and refusal when Auth protection is disabled. Earlier capability-route (13), Deno gateway (25) and Edge artifact checks apply to unchanged code. The latest full `npm test` run passed 1,066 tests with four skips and no failures, after the local Supabase test mirror was synchronized from source. The real Auth suite also covers concurrent group-code creation, inventory and revocation through the administrator website. Production-backup rehearsal, live CAPTCHA/external mail, production maintenance activation/alert receipt, operator ownership of the access-request queue and paired installer checks remain. No production deployment, installed-app update or public release was performed; paired local candidates are recorded above. See [the implementation status](../Billing/05_Stage_3_Web_Trial_And_Release_HE.md#8-סדר-מימוש-ובדיקות).


Published client: 2.6.29 removes model and reasoning defaults from project initialization, leaving these choices to the user and agent host. The matched Windows/macOS/VSIX set is published privately and available directly under `release/`. At the owner's explicit request, publication proceeded on verified build/archive/hash evidence; authenticated project-catalog verification and native/live-agent acceptance were deferred to the owner. Workflow 1.0.40/catalog 181 are live after successful native Render deployment of `0a90a68b`; health reports catalog 181 and dataset 1.0.1. Authenticated delivery and live-agent behavior remain untested in this release.

Correction 16 is included in the published client; its original local verification covered: display-only system-source markers and `userSources`, with identity assignment, reconciliation and readiness unchanged. Its original Workflow 1.0.39/catalog 180 are superseded by the current release above. TypeScript compilation passed. The 245-test targeted run passed 243 tests; after fixing Python LF bytes and the updated workflow word count, all 105 tests in the three affected suites passed. The [approved plan and verification](../Corrections/16_Source_Origin_And_Startup_Guidance_Plan_HE.md) record commands and lifecycle coverage. No VSIX packaging, deployment or live-agent verification was performed for this change.

Released client 2.6.14 implements Correction 15: automatic embedding of every usable current canonical source, independent of pending agent checks or per-source approvals; concise workflow and aligned skills. Catalog 179 / Workflow 1.0.38 require client 2.6.14 for the changed guidance. Verification and remaining live-agent and native-platform limits are recorded in the [implementation report](../Corrections/15_Implementation_Verification_HE.md). Service catalog 179 is live after automatic deployment of `4a4cb165`; matched 2.6.14 installers are authenticated, verified and published privately; requested local cleanup remains policy-blocked. Earlier release evidence remains in the history below.

Earlier Correction 10 shipped in client 2.5.17 (catalog 164, workflow 1.0.27), with evidence in [10B](../Archive/Corrections/10B_Implementation_Verification.md). Its internal-summary behavior is superseded; its historical evaluation remains unchanged.

Earlier client 2.5.3/catalog 162 acceptance is recorded in [07 verification](../Archive/Corrections/07_Implementation_Verification.md). Historical release evidence remains below.

| Fact | Current evidence |
| --- | --- |
| Extension version | `package.json` = 2.6.29; matched installer set published privately; native acceptance pending |
| Managed skill catalog | Live catalog 181 / workflow 1.0.40, deployment `0a90a68b`; client floor 2.6.14 |
| Managed skills | `gateway/skill-service/skills/`: corpus, document-review, draft, embedding, evidence-assessment, evidence-packet, finalize, medical-committee-argument, medical-evidence-classification, plan, source-acquisition, source-processing |
| MCP surface | `src/mcp/server.ts`: 25 `editorlm_*` tools plus `get_skill`, `get_skill_reference`, `get_project_workflow`, `semantic_search_sources`, and optional `search_impairment_schedule` — 30 with medical, 29 without |
| Managed Python tools | 25 files under `resources/project-shell/tools/` |
| Registry and index contracts | Registry schema 2 (`src/shared/sourceState.ts`, `src/sources/sourceRegistry.ts`); embedding index schema 8 (`src/embedding/models.ts`) |
| Capability releases | Five capability IDs under `gateway/skill-service/capability-releases/`; historical 1.4.0 and 2.1.0 preserved; 2.2.0 signed, deployed and published; exact catalog payloads verified through the authenticated app bridge |
| Bundled viewers | `editorlm-rtf-3.3.5.vsix` and `editorlm-office-0.86.5.vsix` required by `scripts/build-installer.ps1` and `installer/EditorLM.iss` |
| Supported platform | Windows x64 installer; macOS bundle built but unsupported (Chapter 8, Chapter 9) |
| Extension source | Current TypeScript sources under `src/`, compiled by `tsconfig.json`; Chapter 10 records file purposes and its original inventory snapshot |
| Test inventory | 194 current nonignored files under `test/`, plus Python service, Deno and SQL suites; private native-host artifacts remain ignored |
| Hosted service source | 29 account-service, 93 managed-service and 32 Supabase files in the current nonignored working tree, including the staged capability assets |
| Project shell | `AGENTS.md`, `PROJECT_MAP.md`, twelve native skill stubs and the managed tools under `resources/project-shell/tools/` |
| Documentation | Twelve book chapters plus `00_README.md` in English and Hebrew; `Docs/Future_Plans/`; the two temporary plans; `Docs/Archive/`; `Docs/Repository_Context.md` |

## Requirement matrix

Product requirements and where the book and the code satisfy them.

| Requirement | Where it is satisfied |
| --- | --- |
| English project book with a chapter list and per-chapter contents | `Docs/Project_Book/`, `00_README.md`, a `## Contents` section in every numbered chapter; Hebrew edition in `Docs/Project_Book_Hebrew/` |
| Non-technical product explanation and the NotebookLM distinction | [Chapter 1](01_Product_Overview.md) |
| The user signs in to Codex or Claude Code directly; EditorLM operates only the embedding path | Chapters 1, 4 and 7; `src/gateway/embeddingGatewayClient.ts`, `gateway/supabase/functions/embedding-gateway/handler.ts` |
| Local vector database and exact cosine retrieval | [Chapter 3](03_Technical_Architecture_and_Repository.md), [Chapter 5](05_VS_Code_Extension.md); `src/embedding/indexStore.ts`, `semanticRanker.ts` |
| Non-technical end-to-end workflow | [Chapter 2](02_User_Workflow.md) |
| Automatic local registration before any agent work | Chapter 2, Chapter 5; `src/sources/sourceDiscovery.ts`, `basicProcessing.ts`, `sourceReconciliation.ts`, `sourceRegistry.ts` |
| Automatic local extraction and OCR queue with run ownership, stability sampling and recovery | Chapters 2, 5 and 6; `src/sources/automaticSourceExtraction.ts`, `sourceProcessingRequests.ts`, `sourceProcessingQueue.ts`, `sourceFileStability.ts`, `sourceOperationRegistry.ts`, `src/shared/sourceOperations.ts`, `resources/project-shell/tools/registry_state.py` |
| Registry schema 2 with source identity, versions, three domains and five states | Chapter 3; `src/shared/sourceState.ts`, `src/sources/sourceRegistry.ts`, `sourceStatePublication.ts`, `resources/project-shell/tools/source_state.py` |
| Identity-preserving rename, move, copy and delete handling with unresolved-identity decisions | Chapters 3 and 5; `src/sources/sourceIdentity.ts`, `sourceReconciliation.ts`, `src/embedding/indexIdentity.ts` |
| Canonical text readable, embeddable and searchable independently of review | Chapters 3 and 6; `src/sources/canonicalTextReadiness.ts`, `src/embedding/projectCorpus.ts`, `scopedChunks.ts` |
| Mandatory versus optional visual review, coverage receipts and retained visual evidence | Chapter 6; `src/sources/visualReview.ts`, `linkedImageReview.ts`, `pdfReview.ts`, `sourceCoverage.ts`, `retainedVisualEvidence.ts`, `resources/project-shell/tools/render-source-page.py`, `source_coverage.py`, `visual_source_contract.py` |
| Identity-bound PDF evidence links | Chapters 5 and 6; `src/sources/pdfEvidenceLink.ts`, `src/integrations/pdfViewer.ts`, `src/sources/referenceChecker.ts` |
| Consolidated MCP tool surface (rendering, embedding, review-queue, status, coverage, search, delivery and opening tools) | [Chapter 6](06_MCP_and_Local_Tools.md); `src/mcp/server.ts`, `src/tools/managedToolService.ts` |
| Source processing per format (PDF, DOCX, XLSX/XLS, PPTX, notebooks, HTML, RTF, CSV, Markdown images, images, handwriting) | Chapter 6; `resources/project-shell/tools/extract-source.py`, `pdf_source.py`, `docx_source.py`, `xlsx_source.py`, `pptx_source.py`, `notebook_source.py`, `html_source.py`, `office_renderer.py`, `ocr-source.py` |
| Source descriptions, corpus map and ordinary work documents | Chapters 2, 3 and 4; `src/sources/regulationsDescription.ts`, `sourceRegistry.ts`, `gateway/skill-service/skills/corpus/SKILL.md` |
| Managed skills delivered from the managed service, native envelopes only in the project | [Chapter 4](04_Managed_Skills_and_Agent_Hosts.md); `gateway/skill-service/skill_store.py`, `resources/project-shell/skills/stubs/`, `src/gateway/skillGatewayClient.ts` |
| Capability packages, host selection, private MCP runtime | Chapters 3, 4 and 5; `src/capabilities/`, `src/integrations/mcpRuntime.ts`, `gateway/skill-service/capability-releases/` |
| Accounts, free signup, credit ledger, account website, administration, retention | [Chapter 7](07_Hosted_Services_Auth_and_Data.md); `gateway/account-service/`, `gateway/supabase/baseline/` |
| Writing, reference checking, Word/HTML/PDF delivery, evidence packets | Chapters 2 and 6; `src/sources/referenceChecker.ts`, `resources/project-shell/tools/finalize-word.py`, `finalize-document.py`, `build-evidence-pdf.py` |
| Medical organization by impairment and schedule lookup | Chapters 4, 6 and 7; `gateway/skill-service/schedule_store.py`, `src/impairmentSchedule/sourceExtractor.ts`, `src/capabilities/medicalSource.ts` |
| Local per-project token usage display | Chapter 5; `src/usage/` |
| Testing, packaging, installation and operations with exact commands | [Chapter 8](08_Testing_Build_Installation_and_Operations.md); `package.json`, `scripts/`, `installer/`, `.github/workflows/` |
| Consolidated future planning separated from current behavior | [Chapter 9](09_Future_Planning_and_Known_Gaps.md); `Docs/Future_Plans/` |
| What each maintained file does | File maps in Chapters 4–8 and the audited catalog in [Chapter 10](10_File_Catalog.md) |
| Consistent vocabulary | [Chapter 12](12_Glossary.md) |
| Current state rather than development chronology | Source-of-truth policy in `00_README.md`; history confined to the appendices of this chapter |

## Code-to-book reconciliation

The book was written from the current code, manifests and managed assets; the archived documents supplied intent and rationale only. Which chapter owns which directory:

| Repository area | Owning chapter | Supporting chapters |
| --- | --- | --- |
| `package.json`, `tsconfig.json`, `.vscodeignore`, `.gitattributes`, `.gitignore`, `.vscode/` | Chapter 8 | Chapter 10 |
| `AGENTS.md`, `CLAUDE.md`, `README.md`, `skills/` (development-team skills) | Chapter 4 | Chapter 10 |
| `src/core/`, `src/project/`, `src/ui/`, `src/usage/`, `src/extension.ts` | Chapter 5 | Chapter 3 |
| `src/sources/`, `src/shared/`, `src/embedding/` | Chapter 5 (file map) with the contracts in Chapter 3 | Chapter 6 for the tool-facing behavior |
| `src/mcp/`, `src/tools/`, `resources/project-shell/tools/` | Chapter 6 | Chapter 5 |
| `src/capabilities/`, `src/integrations/`, `src/impairmentSchedule/` | Chapter 5 | Chapters 4 and 7 |
| `src/gateway/` | Chapter 5 (client side) and Chapter 7 (server contracts) | — |
| `resources/project-shell/AGENTS.md`, `PROJECT_MAP.md`, `skills/stubs/`, `.agents/skills/` | Chapter 4 | Chapter 3 |
| `gateway/skill-service/` (service, catalog, cores, explicit references, workflow, law data, capability releases) | Chapters 4 and 7 | Chapter 8 for deployment |
| `gateway/account-service/`, `gateway/supabase/` | Chapter 7 | Chapter 8 for operations |
| `scripts/`, `installer/`, `.github/workflows/`, `render.yaml`, `render-accounts.yaml` | Chapter 8 | Chapter 7 |
| `resources/pdf-viewer/`, `resources/rtf-editor/`, `resources/runtime-dependencies/`, `vendor/`, `media/`, `resources/templates/`, `resources/Law/`, `resources/capability-trust.json` | Chapter 10 | Chapters 5, 6 and 8 |
| `test/` | Chapter 10 (catalog) and Chapter 8 (architecture and commands) | — |
| `Docs/` | Chapter 10 (documentation catalog), Chapter 9 (`Docs/Future_Plans/`) | — |

Principal reconciliations applied throughout the book:

- `package.json` and the managed manifest define the version, catalog revision and content versions; older snapshots in archived documents are not repeated.
- `gateway/skill-service/manifest.json` defines the active managed catalog; directory presence alone does not make a skill active, and the three managed skills without root activation envelopes (`corpus`, `github-projects`, `handwriting-transcription`) are still part of the catalog.
- `src/mcp/server.ts` defines the agent tool surface. Retired tool names (`editorlm_get_source_contact_sheet`, `editorlm_estimate_embedding_tokens`, `editorlm_get_source_unresolved_pages`, `editorlm_get_source_record`, `editorlm_get_source_visual_review`, `editorlm_submit_source_visual_review`) survive only as internal adapters in `src/tools/managedToolService.ts`; the retired Python assets `extract-html.py` and `build_hebrew_docx.py` survive only as compressed fixtures under `test/fixtures/`.
- `src/core/projectLayout.ts`, `src/sources/sourceDiscovery.ts` and `resources/project-shell/tools/project_layout.py` define reserved and non-evidence paths.
- `src/shared/sourceState.ts`, `src/sources/sourceRegistry.ts` and `resources/project-shell/tools/registry_state.py` / `source_state.py` define completion and currentness; Markdown completion markers are not authoritative.
- `src/sources/canonicalTextReadiness.ts` defines readability, embeddability and searchability; source completion and reviews are separate obligations.
- `src/embedding/models.ts` (index schema 8), `indexStore.ts`, `indexIdentity.ts`, `scopedChunks.ts` and the generated Edge runtime define chunking, quote, accounting, recovery, identity and query behavior.
- `render.yaml` (`autoDeployTrigger: checksPass`) defines the managed-service deployment model; the account service is deployed manually; the GitHub deployment controller in `gateway/skill-service/deployment_*.py` is tested but disabled.
- `installer/EditorLM.iss` has `Uninstallable=no`; cleanup runs through the `vscode:uninstall` hook (`src/integrations/uninstall.ts`, `registrationInventory.ts`).
- The Automatic Parsing plan and the Corrections plan are described as current behavior; where their prose and the code differ, the code was followed.

## File-coverage audit

The enumeration below preserves the original audit snapshot. Current working-tree counts appear above; new release work is recorded in the implementation verification register.

The audit combined the tracked file list (`Docs/_to_delete/git_ls_files.txt`, 1,425 paths) with the untracked working-tree entries (`Docs/_to_delete/git_status.txt`) and checked every path against Chapter 10.

- Every top-level tracked directory is accounted for: `.agents/`, `.github/`, `.vscode/`, `Claude outputs/`, `Docs/`, `gateway/`, `installer/`, `media/`, `resources/`, `scripts/`, `skills/`, `src/`, `supabase/`, `test/`, `vendor/`, plus the twelve root files.
- All 148 `src/` files (139 tracked, eight untracked automatic-parsing modules and the ignored conflict copy) are named individually in Chapter 10 and described in Chapter 5.
- The original Chapter 10 audit covered 172 `test/` files (164 tracked and eight then-untracked). Later test additions and release evidence are recorded in the current implementation verification register; this historical count is not the current inventory.
- All 56 `scripts/` files and twelve `installer/` files are named in Chapter 10 and described in Chapter 8.
- All 29 account-service, 92 managed-service and 32 Supabase files are named in Chapter 10 and described in Chapter 7; the twenty capability-release files, six law-dataset files, ten historical migrations and fourteen managed-service test modules are listed in exact ledgers.
- All 42 project-shell files are named in Chapter 10 and described in Chapters 4 and 6.
- Hidden and easily missed files — `.agents/skills/*/SKILL.md`, `gateway/account-service/.python-version`, `supabase/.temp/*`, `test/fixtures/*.gz`, license files, the zero-byte artifacts in `Docs/_to_delete/`, the Dropbox conflict copies — are explicitly classified.
- The large upstream trees are described at their ownership boundary with exact counts: 377 PDF-viewer files (three EditorLM wrapper files, `UPSTREAM.md`, `LICENSE.txt`, 372 upstream PDF.js files), 58 tokenizer-runtime files, 105 maintained RTF editor source files, 57 maintained Office viewer source files and seven Office viewer build files.
- Untracked product source (the eight `src/` modules and eight `test/` files of the automatic-parsing work) is counted as current source; untracked non-source material (`.test-release-2.2.6*.log`, two PNG files under `Claude outputs/`, the snapshot archive and listings under `Docs/_to_delete/`) is listed as hygiene.

Every chapter-local Contents anchor, every relative Markdown link between chapters, and every concrete repository path cited in backticks was checked against the working tree.

## How verification is done

The commands below reproduce the verification of a snapshot. Chapter 8 explains each layer; this section only lists what to run. Results are judged by pass/fail and by the contract each suite covers, not by counts.

| Layer | Command | What it must show |
| --- | --- | --- |
| TypeScript compilation | `npm run compile` | Clean build of `src/` and `test/` into `out/` |
| Node test suite (includes the managed-service Python suite and, on Windows, the publisher scenarios) | `npm test` with `EDITORLM_TEST_SERVICE_PYTHON=.test-runtime\Scripts\python.exe` | All tests pass; the only skips are the three optional environment-gated tests (deployed accounting integration, installed-Word rendering, real PDF rendering) |
| Windows DPAPI tests | `node --test out/test/accountSetup.test.js out/test/embeddingKeySetup.test.js out/test/protectedSigningKey.test.js` in a normal Windows user context | Pass (they fail only inside restricted sandboxes) |
| Account service | `python -m unittest` in `gateway/account-service` with `.test-runtime\Scripts\python.exe` | Pass |
| Managed service | `scripts/validate-skill-service.ps1` (VS Code task **EditorLM: validate managed service**): `python build_schedule_release.py`, `python -m unittest discover -p "test_*.py"`, `python -m py_compile` of the eleven service modules in `gateway/skill-service` | Pass; `law/editorlm_manifest.json` and `law/source_locators.json` unchanged by the rebuild |
| Edge Function | `deno test --no-config --no-npm --no-remote gateway/supabase/functions/embedding-gateway/handler_test.ts` | Pass |
| Edge runtime parity | `npm run check:embedding-edge` | Generated Edge parser/tokenizer identical to the desktop sources |
| Real-service suites (loopback only, never production) | `npm run test:accounts-db`, `npm run test:accounts-auth`, `npm run test:accounts-reset` | Pass against the private PostgreSQL cluster, pinned GoTrue and PostgREST |
| Skill and guidance validation | `node --test out/test/serverSkillAssets.test.js out/test/mcpGuidance.test.js out/test/projectWorkflow.test.js` | Managed guidance invariants, no full skill bodies in the project shell, manifest and catalog consistency |
| Automatic-parsing host acceptance | `node test/runAutomaticParsingHostAcceptance.cjs` against a real VS Code development host | Extraction triggered by file events, state publication and queue recovery observed on the host |
| Tool host acceptance | `node test/plan14_host_fixture.cjs <root>`, `node test/plan14_host_acceptance.cjs prepare <root>`, agent review, `node test/plan14_host_acceptance.cjs verify-long <root>` | Real MCP calls through the local bridge, rendered images actually inspected by the agent |
| Package verification | `npm run package:vsix` (runs `scripts/verify-capability-publication.cjs` first and `python scripts/verify-vsix.py release/candidates/editorlm-<version>.vsix` afterwards); `npm run package:release` for the Windows and macOS chain; `python scripts/verify-office-vsix.py` and `python scripts/verify-rtf-vsix.py` for the bundled viewers | VSIX identity, exclusions, isolated module/tokenizer/WASM load, viewer versions, PowerShell ASCII and 5.1 parse checks, Inno compilation |
| Deployed managed service | `./scripts/smoke-managed-service.ps1 -MedicalCapabilityVersion <installed medical version> -PythonPath ./.test-runtime/Scripts/python.exe` (VS Code task **EditorLM: smoke deployed managed service**) | Health identifiers, authenticated workflow/guide/skill bodies for both hosts, one deterministic schedule lookup |
| Documentation | Link, anchor and backtick-path check of `Docs/Project_Book/` against the working tree | Every anchor, relative link and cited path resolves |

## How to keep the book authoritative

1. Update the relevant component chapter whenever behavior, a public contract, a trust boundary, or a maintained file's purpose changes; update Chapter 6 for any MCP tool or managed Python tool change and Chapter 3 for any registry, location-map or index schema change.
2. Update Chapter 10 whenever a maintained file or Markdown document is added, deleted, renamed, or materially repurposed; update `Docs/Repository_Context.md` at the same time.
3. Update the verified snapshot only from `package.json`, `src/mcp/server.ts`, the managed manifest and the working tree; never copy an older status paragraph forward and never record test counts, commit hashes or deployment receipts.
4. Keep proposals in Chapter 9 and `Docs/Future_Plans/` until the code implements them; when a plan is implemented, describe the behavior in the component chapters, add one row to Appendix A, and archive the plan under the matching `Docs/Archive/` sub-folder by base name.
5. Add one row to Appendix B for every version increment of `package.json`.
6. Run the compilation, test, service, skill-validation and package checks above before describing a new snapshot as verified.
7. Keep the Hebrew edition in step with the English edition chapter by chapter.

## Appendix A — Delivered stages register

Stage numbers are historical labels; they never appear in user-facing text, skills or prompts. The register records what each stage delivered so that archived documents can be read in context.

### Product stages

| # | Title | Result |
| --- | --- | --- |
| 1 | Project Setup | Extension foundation, compact layout, Explorer hiding, account gate, `.gitignore` merge, initialization-only panel, VSIX packaging. |
| 1A | Project File Visibility Toggle | Delivered, then superseded by Stage 21 (managed paths hidden); archived. |
| 3 | Add Sources | Native `sources/` folder watched; no upload, move or workflow direction. |
| 4 | Source Registration and Status | Automatic local registration, SHA-256 fingerprints, readable-text validation, processing log, placement alerts; no AI. |
| 5 | Processing Readable Text Sources | Agent-led processing of an approved scope with descriptions and one combined summary per source. |
| 6 | Format Processing and Source Locations | Local converters for HTML, RTF, CSV, XLS/XLSX, PDF, DOCX, PPTX with location maps; vision for non-text images. |
| 7 | EditorLM Account and Embedding Gateway | First Supabase account schema, narrow gateway, server-side key, passwordless sign-in (superseded by Stage 22). |
| 8 | Embeddings and Semantic Retrieval | Local chunking, SQLite Float32 index, exact cosine search, quotes and recovery, allowance warnings, typed page-aware indexing. |
| 9 | Planning, Drafting, Verification and Delivery | Plan, Draft, Review and Finalize skills, Hebrew DOCX generation, structural validation, template routing, evidence packets. |
| 10 | OCR and Agent-Reviewed Text | Windows Tesseract runtime, per-page selectable/OCR/vision routing, review queue with confidence thresholds, canonical publication. |
| 11 | Directed Document Retrieval | Withdrawn; external documents are retrieved by the agent host's own tools under the `research` skill's approval rule and saved under `sources/`. Plan archived. |
| 12 | Evaluation, Privacy and Packaging | Standing release-gate procedure (now Chapter 8), not a completing stage. |
| 13 | Server Skills and Protected Hosted Assets | Managed service delivering complete skill bodies through `get_skill`; native envelopes; local bodies removed. |
| 14 | Production Deployment and Operations | Hosting, distribution, monitoring; delivered within the Accounts track (relocated to the Accounts_and_Billing series as its document 14). |
| 15 | Remaining Implementation and Release Work | Split into the completion register and the release-readiness checklist; archived. |
| 16 | Impairment Schedule Navigation | Local schedule baseline; superseded by Stage 19; archived. |
| 17 | Managed Skill Assets | Local skill assets; superseded by Stage 13; archived. |
| 18 | Word HTML Finalization | Managed Word-automation DOCX route with Hebrew templates and Pandoc fallback (Windows). |
| 19 | Server Impairment Schedule and On-Demand Law Text | Server-side structured schedule lookup with local original-law provision extraction. |
| 20 | Managed Local Operations through MCP | Every managed local operation exposed as an MCP tool over the authenticated workspace-bound bridge; no direct script invocation in guidance. |
| 21 | Capability Packages and Agent Selection | Signed capability releases (`editorlm.core`, `provider.codex`, `provider.claude-code`, `medical.il-disability`, `ocr.fra`), host selection, private MCP runtime, transactional install. |
| 22 | Accounts and Billing | Free Windows beta: consolidated database baseline, e-mail self-signup with a 2,000,000-token grant, exact-count Edge gateway, account website, administration with MFA, manual retention. |
| 23 | macOS Feature Parity | Not implemented; relocated to `Docs/Future_Plans/23_macOS_Feature_Parity.md`. |
| 24 | Local Project Token Usage | Per-project agent/embedding usage ledger `.editorlm/usage.sqlite` shown on the Account page. |

### Document-system plans

| # | Title | Result |
| --- | --- | --- |
| 00 | Corpus and Source Summaries Update | User and artifact overview that seeded the current corpus workflow. |
| 01 | Registry and Corpus | Versioned registry contract (`sourceSha256`/`canonicalTextSha256`), record/update MCP tools, automatic corpus refresh, backups. |
| 02 | Text and Locations | `editorlm_read_source_text` / `editorlm_correct_source_text`, consistent line contract, superseded corrections, user-completion provenance. |
| 03 | Source Summaries | Combined summary contract, `[L…]` references, progress marker, context summaries map, unified readiness. |
| 04 | Writing and Verification | `editorlm_check_references`, multi-source reference syntax, version note, NFC path resolution, schema-4 page counts, `.delivery.md` gate. |
| 05 | Medical Organization | Visible impairment index with stable anchors, approved scope, progress and coverage records, duplicate hints, code-point ordering. |
| 06 | Visual Reading Aids | Version-aware page/region rendering, OCR snapshots, contact sheets, leased size-capped cache. |
| 07 | Evidence Packets | Tool-rendered index and covers (HTML → LibreOffice), schema 3/4 selections, GoTo links, post-write verification. |
| 08 | Medical Evidence Integration | PDF navigation, Office viewer and RTF editor link integration for medical documents. |
| 09 | Workflow Approval Boundaries | Processing approval ends at the index; summary and argument only on request; work-log continuation record. |
| 10 | Summary Waiver Policy | `summaryRequirement` record; managed, law and user origins; regulations route. |
| 11 | Parallel OCR | Serial-OCR obligation removed; overlap of separate approved sources permitted as guidance only. |
| 12 | Managed Skill Guidance Cleanup | Agent-method guidance and tool-schema duplication removed; product contracts and progressive review kept. |
| 13 | Subagents and Parallel Processing | Superseded by the owner's decision that delegation and parallel work are the agent's own choice (`WORKFLOW.md` 1.0.21); plan archived. |
| 14 | Model Routing | Dropped; model selection stays with the agent host. Proposal archived. |
| 15 | Draft Readiness Gate | Request-level readiness check before writing, outline sufficiency, deferred actions in the work log; superseded in part by the once-per-request review notice of the Corrections plan. |
| 16 | PPTX Source Processing | Typed slide/component extraction with the shared visual schema; render-only candidates. |
| 17 | Jupyter/Colab Notebooks | Notebook extraction (`notebook_source.py`): cells never executed, output and image limits, cell locations. |
| 18 | GitHub Projects | `github-projects` managed skill for public repositories with network permission and version pinning. |
| 19 | DOCX Visual Coverage | Requirements for DOCX visual mapping; implemented through tool group 11. |
| 20 | Source Coverage and Fallback | Shared coverage contract, opaque registration, alternative-result publication, static HTML extraction with object inventory. |
| 21 | Work Document Semantic Index | Rejected: searchable work documents are copied to `sources/work/`; archived. |

### Tool reorganization groups

| Group | Title | Result |
| --- | --- | --- |
| 01 | Rendering Tools | Unified page/sheet rendering in `editorlm_get_rendered_source_page` (`view_kind: "sheet"` replaces the contact-sheet tool). |
| 02 | Embedding Tools | `editorlm_quote_embedding` with `estimate` and `quote` modes replaces the separate estimate tool. |
| 03 | Page Review Tools | Unified pending/unresolved/all review queue with a history view. |
| 04 | Source Status Tools | Read-only status by default with `detail: "record"`; `refresh: true` is the only saving path. |
| 05 | Evidence Use Tools | Valid-portions policy replaces the "only complete sources are evidence" rule. |
| 06 | Visual Review Tools | Unified type/status/history queue and atomic visual batches through the page-review submission. |
| 07 | Extraction, Correction and Coverage Tools | CSV/XLS/RTF repairs, `html_source.py` replaces `extract-html.py`, coverage submission retained as the alternative-tool route. |
| 08 | Search Tools | Per-source eligibility, provenance rechecks, ineligible candidates filtered before top-k. |
| 09 | Delivery Tools | DOCX/HTML/PDF validation, cross-document links, Pandoc version parsing; `build_hebrew_docx.py` retired. |
| 10 | Opening Tools | `editorlm_open_project_file` and `editorlm_open_source_page` retained. |
| 11 | DOCX Visual Tools | OOXML inventory, Writer derivatives, occurrence mapping. |
| 12 | XLSX Visual Tools | Occurrence inventory, Calc rendering, chart and image mapping. |
| 13 | PDF Visual Tools | Physical-page inventory, unified appearance queue. |
| 14 | Corrections Implementation Plan | Registry schema 2 identities, canonical-text readiness, mandatory-review thresholds, coverage receipts and retained visual evidence, identity-bound PDF links, index schema with identity keys, once-per-request review notice; host-accepted on Codex and Claude Code. |
| — | Automatic Parsing (documents 00–07) | Four domains × five states, automatic extraction queue with run ownership and stability sampling, source-state publication, agent completions in the next conversation, embedding maintenance with stored scopes (index schema 8), identity-preserving rename/replace/delete handling, skills and guidance updated. |

## Appendix B — Release history

One line per version with a release record. Version numbers absent from the table (2.1.5, 2.1.7, 2.2.7, 2.2.8, 2.2.11–2.2.47) were intermediate working versions — `package.json` is incremented for every local VSIX or installer build — and carry no release record.

| Version | What changed |
| --- | --- |
| 2.0.24 | Explicit page-selection Agent Vision includes selectable-text pages; completed OCR records keep the manifest pointer; Handwriting Transcription skill (Hebrew/English/mixed) delivered through included references; Resolve Unclear Sources owns `work/UNREADABLE_PAGES.md`. |
| 2.0.25 | Bundled maintained RTF Markdown editor 3.3.2 as the Markdown default with migrated associations and separate PDF citation tabs; `npm run package:rtf` builder. |
| 2.0.26 | Installer applies the Copilot profile default to existing named EditorLM profiles with JSONC-preserving backup; capability settings page explains assistant visibility and links native extension details. |
| 2.0.27 | RTF 3.3.3: visible Save button, Ctrl+S on Hebrew layouts, `workspace.save`-based save lifecycle. |
| 2.0.28 | Restored the shared assistant sidebar (`chat.disableAIFeatures: false`) with a repair migration; VSIX-only update. |
| 2.1.0 | Document-workflow candidate; all five capability packages rebuilt and signed as 2.1.0 and published alongside 1.4.0; Accounts CI handoff allows both reviewed versions. |
| 2.1.1 | Source readiness requires a canonical-text fingerprint; `source_ocr_required` guidance; `invalid_schedule_request` replaces the misleading bridge error. |
| 2.1.2 | Resilient registry locks (10-second stale-lock grace, bounded retries, `registry_busy`); bundled `registry_state.py` refreshed on activation; HTML/HTM associated with the built-in browser. |
| 2.1.3 | Setup rollback may retire core envelopes when the recorded baseline lacked core, so a failed provider install can be retried. |
| 2.1.4 | Visible medical evidence index at `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`, readable page labels with hidden canonical ranges, RTF 3.3.5 anchor navigation and conflict-safe saves, HTML anchor reference checking. |
| 2.1.6 | Evidence-packet schema 4 (document rows, chapter tables, numeric navigation); maintained Office viewer 0.86.3 routes DOCX links; installer bundles Office 0.86.3 and RTF 3.3.5; two lock races fixed. |
| 2.1.8 | Restored the Office-viewer dependency and packaging integration; blank navigation page after schema-4 tables fixed; stronger VSIX identity and exclusion checks. |
| 2.1.9 | Workflow approval boundaries: processing completes summaries, embedding and the medical index; writing approval survives inquiry; shared guidance replaces duplicated rules. |
| 2.1.10 | Installers install the new Office viewer and main extension before removing the legacy viewer; medical-index migration removed; platform packaging consumes prebuilt VSIX files. |
| 2.1.11 | Summary-waiver policy bound to source content with signed managed-source identity; batch identity verification and lazy reconciliation. |
| 2.2.0 | Medical gap review explicitly proposes the missing impairment summary; "No additions, continue" approves it. |
| 2.2.1 | Office viewer 0.86.4 loads parser WASM in the webview and hands a data URL to the worker. |
| 2.2.2 | Full installers force-install the bundled Office viewer and verify its exact version in the profile. |
| 2.2.3 | Medical capability setup publishes and registers the impairment schedule as `sources/regulations/DisabilityStatue.html` with digest verification and idempotent repair on project open. |
| 2.2.4 | Regulation search matches ancestor titles to return child provisions; reference checker accepts medical-progress provenance. |
| 2.2.5 | Evidence-packet schema 4 supports separate rows sharing physical pages; Evidence Packet skill 1.0.7. |
| 2.2.6 | Managed-process failure diagnostics (missing files, unsupported formats, runtime failures, limits) without exposing tracebacks; registry publication retries. |
| 2.2.9 | PPTX and notebook processing with typed slide/cell locations, explicit visual coverage and atomic batch review; Impress theme repair; readiness from current extraction, summaries and coverage. |
| 2.2.10 | Office viewer 0.86.5 re-initializes recreated webviews when returning to hidden Office tabs; Office packaging gate compares packaged bytes with a fresh build. |
| 2.2.48 | Tool reorganization release: consolidated MCP tool catalog (core tools plus the optional medical tool), managed catalog with matching workflow, guide and skills, client rejects obsolete managed bodies; native Render auto-deploy after CI adopted. |
| 2.2.49 | Review corrections: OCR text provenance, read-only source text access, legacy CSV/RTF coverage rejection, PDF inventory gates, DOCX inventory metadata, Pandoc version parsing, rendering diagnostics, consolidated XLSX guidance. |
| 2.3.0 | Version milestone on the 2.2.49 implementation. |
| 2.3.1 (working version) | Automatic source parsing (processing queue, state publication, canonical-text readiness, source identity and operation registry, reconciliation, embedding maintenance with stored scopes) and the Corrections plan; 25 `editorlm_*` MCP tools plus `get_skill`, `get_project_workflow`, `get_project_tool_guide`, `semantic_search_sources` and the optional `search_impairment_schedule`; `editorlm_read_source_text` returns compact numbered text and `editorlm_get_source_line_metadata` resolves citation locations, including a links-only detail mode; managed catalog revision 153, `WORKFLOW.md` 1.0.23, `TOOL_GUIDE.md` 1.1.2. |

| 2.4.0 | Windows beta release of automatic source parsing, approved completion/embedding maintenance and the accumulated identity, visual-review and retrieval corrections. Skills improvement proposals remain unimplemented. |

### 2.4.0 release verification — 2026-09-20

- Full Node gate: 848 passed, 0 failed, 1 optional deployed-accounting check skipped (849 total); managed-service suite: 145 passed. Installed Word and real evidence rendering were enabled; Windows DPAPI checks passed.
- Release blockers corrected in tests and checkout policy only: OCR tests now assert automatic publication and reuse when no review remains, including the existing Windows short-path staging route; the generated Writer probe is pinned to LF for exact reproducibility. No product logic or managed skill content was changed by this release task.
- Maintained RTF package verified; Office viewer: 24 tests passed, fresh package byte comparison and browser navigation acceptance passed. Main VSIX identity/exclusions, isolated module loading and tokenizer/WASM execution passed; PowerShell validation and Inno Setup compilation passed. EXE ProductVersion is 2.4.0.
- Local evidence: `output/release-2.4.0-build.log`, `output/release-2.4.0-focused.log`, `output/release-2.4.0-final-build.log`. The initial five failures are retained in the first log; all pass in the final gate.
- This release has not been installed or tested on a fresh Windows machine in this run. Existing manual installation/host acceptance gates remain; no macOS artifact or live accounting verification is claimed. Hosted deployment is separate from this package verification.

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `editorlm-2.4.0.vsix` | 19882963 | `496f3c9f4eafdb7f07fe3f76cd6d0fd301dec4921db5b02a2268b87da8daae47` |
| `EditorLM-Setup-2.4.0.exe` | 31600062 | `5d2e10a6182dcf4d88423b8aef10b9907d5cc20445492203db4baddad8943fc2` |

### 2.4.1 release verification — 2026-09-20

- Implemented all fourteen approved skill/guidance corrections, preserving product code and schemas. The approval record is archived under `Docs/Archive/Future_Plans/Skills_Corrections_For_Approval.md`; general shortening/policy proposals remain unimplemented.
- Managed catalog 147, workflow 1.0.22, tool guide 1.0.87; thirteen skill versions advanced, including consumers of shared references and the previously approved GitHub headings/XLSX paragraph breaks. Client templates remove the erroneous pre-embedding Resolve description and blanket impairment-summary readiness gate.
- Full Node gate: 850 tests; 845 passed in the restricted environment, four Windows DPAPI/installed-Word checks failed under that restriction and passed on focused reruns outside it; one optional live-accounting check skipped. Combined result: 849 passed, zero unresolved failures. The new two-marker reference regression and all 17 reference-checker tests passed; managed-service suite 145 passed, focused skill-store suite 33 passed.
- VSIX isolated module loading and tokenizer/WASM verification passed. Both changed client templates match the packaged bytes. Inno Setup and PowerShell validation passed; EXE ProductVersion is 2.4.1. Existing RTF/Office VSIX packages were reverified and reused unchanged; a redundant RTF rebuild was stopped by unavailable build dependencies in the restricted environment.
- No fresh-machine installation, macOS release or authenticated live-accounting check is claimed. Service deployment and release publication are verified separately after push.
- Evidence: `output/release-2.4.1-vsix.log`, `-references.log`, `-dpapi.log`, `-windows.log`, `-skill-store.log`, `-package.log`, and `-installer.log`.

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `editorlm-2.4.1.vsix` | 19883017 | `f65f37ff0b120221add9cccac8c2756d328288c46f9adbbcce2356cbb2e03553` |
| `EditorLM-Setup-2.4.1.exe` | 31592485 | `5df546cf81e3104f24267c50fd156a7a57e2edeaf8039c0b2166cd9a8bb54092` |

#### 2.4.1 publication and deployment evidence

- Release commit: `b337c9f585102c737604c3b5ae977058071a1aa8`, pushed to `origin/main` and published as [v2.4.1](https://github.com/MarkmanGilad/EditorLM/releases/tag/v2.4.1) (prerelease), with the VSIX and Windows EXE. GitHub reports uploaded digests matching both artifact hashes above.
- [Skill service CI](https://github.com/MarkmanGilad/EditorLM/actions/runs/35474570778) and [Accounts and billing CI](https://github.com/MarkmanGilad/EditorLM/actions/runs/35474570776) passed. The separate GitHub deployment controller stayed disabled; Render native Auto-Deploy performed the deployment.
- Render deployment `dep-danh6dnf3r2c73e2ehj0` was verified **Deploy succeeded | Live** for that exact commit. Public `/healthz` returned `status: ok`, `skillCatalogRevision: 147`, `datasetVersion: 1.0.0`; an anonymous protected skill request returned HTTP 401.
- No authenticated production smoke session was run in this release task; protected response bodies and live entitlement behavior are not claimed verified. No account, secret, deployment setting or capability package was changed.


## 2.4.3 local package — panel survives source-registry rejection

- The active VS Code window log showed EditorLM 2.4.2 failing inside `EditorLmPanelProvider.render` when a schema-1 source registry was rejected. Default-profile CLI extension inventory was not evidence of the version loaded in that window.
- Source discovery/registration errors now leave the panel visible with localized guidance, account/help controls and no fabricated registration counts. A later successful refresh restores the counters. No registry conversion, reset or user-source modification was added.
- Reserved-source-folder notices are saved only when a new folder is acknowledged; unchanged panel renders no longer write a file that triggers their own refresh.
- TypeScript compilation and 35 targeted panel interaction, live-data and registry-state tests passed. Regression coverage includes both interface languages, inventory and registry failures, stable repeated rendering, recovery, and one-time notice writes. Schema-1 rejection and unchanged registry/backup checks still pass.
- Packaged locally as 2.4.3 for installation through VSIX in the affected VS Code profile. This client fix does not make the old registry format supported; migrations remain out of scope. Installed-window visual verification has not been performed.

- VSIX isolated module/tokenizer checks and Windows installer compilation passed; packaged panel code matches the compiled tested files.
- `editorlm-2.4.3.vsix`: SHA-256 `6197b5b30cb477bbab278f838660e6b4739d418246fd64597f6281b7459fcf38`.
- `EditorLM-Setup-2.4.3.exe`: SHA-256 `aa11c8c6d87cb9da98b49b4586781d7943083c0b648442ef8c51063880d6308a`.

## Unreleased working-tree verification — scan and review safety, MCP envelope

- Repair plans 01–03 are implemented and locally verified: PDF inventory v3 / `pdf:5`, contained ImageMask scan classification, pre-write route rejection and preserved native-text provenance. The generic response-envelope change passes dual-host server tests and the approved synthetic delivery experiment through Codex CLI 0.151.0 exec: two complete single-body results match the raw MCP envelopes exactly in model-bound rollout output blocks.
- Full `npm test`: 854 passed, zero failed, four environment-dependent skips (858 total). Windows DPAPI tests required execution outside the restricted sandbox; service tests used the existing `.test-runtime` Python. No dependencies were installed. A later focused run of 19 tests also passed after additional geometry coverage and size diagnostics.
- Actual local Tesseract OCR on isolated copies of both Osmo PDFs: 111/185 pages, 11/14 OCR-review pages, zero appearance obligations; rejected route changes retained all protected artifacts. Read-only historical checks covered all 25 flagged pages. Osmo 13 was not modified.
- Guidance source versions: catalog 150, source-processing 1.0.109, tool guide 1.0.89. No package version increment, build of installers, installation or cloud deployment occurred. These changes are not included in the already-packaged 2.4.3 binaries above.
- Tool-policy follow-up: catalog 154, Tool Policy and Topic Index 1.1.3 and six topic bodies (follow-up 05a restorations included) are implemented locally; package source is 2.4.4. Service health/smoke and client/MCP tests cover the optional topic contract. No installer or cloud deployment was produced.
- Detailed evidence, measured layers and reproduction harnesses: [Implementation 01–03 verification](../Archive/Implementation/Implementation_01_03_Verification.md). Plan 04 is also implemented locally: compact numbered source text, version-required line metadata and the shared 9,500-token guard. Focused source/MCP/registration tests and the managed-skill store test pass; this is not a packaged release. Plans 05 and later remain separate work.
- Review follow-up: empty, hash-verified and undecided vision preparation may return to OCR without a native baseline or canonical page text; protected pages still reject the whole request. 28 focused Python tests and both real-worker tests passed; summary and record diagnostics both retain page numbers. The later combined worktree run had one unrelated Tool Guide JSON-order failure, and concurrent source-text changes subsequently blocked compilation; the original green result above is not a claim about that later state. See the verification report for the boundary. No release was produced by this follow-up.


## 2.5.1 publication — 22 September 2026

PR #7 merged as `932fe3b7bacc1efce83448262e75e2fb69e3bf3e`; both main CI workflows passed. The existing Render after-CI path deployed catalog 159 and dataset 1.0.1, observed at 2026-09-21 22:56:27 UTC. Five signed capability releases 2.2.0 were then published with the verified immutable publication SQL. No migration, reset or second deployment controller was used.

The authenticated installer publisher verified every expected signed catalog payload, current production health, and the actual VSIX/EXE before promoting the 2.5.1 pair to `release/` at 22:57:21 UTC. SHA-256: VSIX `2358663ced8774996cab2bd21abf34653561788476e00c8e2831689b3cfbb64b`; EXE `35f199c84ffdbf5f5bf072c4ced33946719f751d5c47756ccae524c282c81e0e`. Superseded root installers and the 2.5.0 candidates were removed; signed capability directories, caches, viewers and historical recovery snapshots were preserved.

Local tests, packaged-host acceptance, native behavior checks and exact scope limits are in [06 verification](../Archive/Corrections/06_Implementation_Verification.md). The user will install this replacement. Full authenticated installed-client core/reference/regulatory navigation acceptance and the requested fresh Astra/Terra/Sol comparison remain open; publication does not claim those results.

Catalog 160 follow-up: approved passage-anchor guidance and selected citation metadata ranges are implemented and locally verified (14 focused Node tests, including Python service and publisher suites). This server-only update leaves the published 2.5.1 installer pair unchanged. Deployment verification is pending; see the 06 verification record.

Catalog 160 publication verified at 2026-09-21T23:34:29.723191+00:00: commit `68e8a9103aeb510a55e36427c7602e395ae6af47` is on main and the release branch; [service CI](https://github.com/MarkmanGilad/EditorLM/actions/runs/35667944157) passed. The documented production `/healthz` endpoint returns `status: ok`, catalog 160 and dataset 1.0.1. An earlier probe incorrectly used `/health` and received 404; it was not an outage. Both published 2.5.1 installer hashes were rechecked and remain unchanged. This confirms public health/deployment, not the still-open authenticated installed-client guidance/navigation smoke or native behavior under the new citation wording.

## 2.5.3 lean source summaries — 22 September 2026

Catalog 162 / Workflow 1.0.26 implement approved plan 07. Summary creation no longer resolves original links; current summaries are reused, and the shared source-reference guidance resolves missing user-facing links in compact mode. Passage-start/end discretion remains. Source-summary refresh does not update existing work documents. MCP descriptions align summary reading and endpoint selection; tool behavior and validation remain unchanged. No migration change or Osmo evaluation is included.

Local tests, native short-document acceptance, complete response budgets and publication status: [07 verification](../Archive/Corrections/07_Implementation_Verification.md). The published Windows pair reuses the existing signed capabilities and viewers. Catalog 162 and Workflow 1.0.26 passed authenticated exact-content checks; service/accounts CI passed. The final two native writing trials used endpoints only, with zero canonical rereads and preserved findings.

- `editorlm-2.5.3.vsix`: 19,895,852 bytes; SHA-256 `2cfb5252bfe8e007ef6a761b65377439590aa71d85965646d2a6ccdf87e79a02`.
- `EditorLM-Setup-2.5.3.exe`: 31,604,751 bytes; SHA-256 `f1ee78759c7a221bb686142822db6a4f776788f156a0e48e0499a5bbbcd495ea`.


## 2.5.4 macOS preparation — 22 September 2026

At the owner's request, local macOS base-package work resumed. This is a tested candidate, not a production macOS release.

- Opt-in `build-capability-packages.cjs --include-macos` adds Apple silicon and Intel to core/Codex/Claude Code declarations, retaining Windows x64. Medical and OCR stay Windows-only. Default package builds remain Windows-only. The complete candidate set is 2.3.1 with minimum client 2.5.4, including the Windows medical/OCR siblings whose exact core dependency must have the same client floor.
- Installer consent now matches schema 3: local tools and EditorLM token costs only, with empty host approvals. Host selection and host-specific consent use the existing shared Setup UI. The gateway verifies all catalog signatures before filtering by OS/architecture; incompatible optional packages are not offered on Mac. Private Node provisioning already existed and was retained.
- TypeScript compilation passed. Full Node gate: 875 tests, initially 864 passed / 7 failed / 4 skipped. Three DPAPI failures passed outside the sandbox (11-test suite). The other four passed in a 33-test rerun with existing Python service dependencies and tokenizer cache available outside the sandbox. One outdated MCP wording assertion was aligned with the already-delivered description; product MCP behavior was unchanged. Combined result: 871 passed, no unresolved failures, four optional installed-renderer/live-accounting skips. The service's 122 Python tests passed in the rerun.
- After the client-floor correction, 53 focused capability/setup/consent tests passed. The final three Mac tests also passed with the real Python server resolver: old Windows clients keep the previous compatible core/dependent set, current Windows clients select the new coherent set, and both Mac targets can resolve core plus either or both providers. Six isolated setup transactions completed with test-key-signed envelopes; host installers and native MCP checks were mocked. The actual Bash consent writer produced consent accepted by the client without approving a host.
- Five 2.3.1 envelopes were signed locally with the existing protected production key and verified against embedded trust; all declared asset bytes passed verification. The real service resolver also accepted the actual new signed set for Windows and the three base packages for both Mac architectures while preserving 2.5.3-client selection of the old 2.2.0 Windows set. The preliminary local 2.3.0 candidate was rejected for insufficient dependent-package client floors and archived under `output/macos-rejected-capabilities-2.3.0`; it was never published.
- Signed candidates and an unexecuted immutable publication SQL handoff are in `release/candidates/capabilities-2.3.1-macos/`. Nothing was copied to the production service, pushed, deployed or written to the production database. Existing immutable service releases and the promoted Windows installer pair were preserved. No Windows EXE was built for this Mac candidate.
- VSIX isolated module loading and tokenizer/WASM execution passed. The ZIP's integrity, unique members, normalized command text, version, executable permission, three VSIX byte identities and private runtime inputs passed; packaged gateway code matches the compiled source. Git Bash syntax passed. No dependency installation or external download was needed.
- Native Mac installation, host registration/MCP behavior, download/runtime compatibility, Apple signing/notarization, OCR and native Word remain unverified or unimplemented. Production publication needs separate approval; these files must not be described as a supported Mac release.

| Candidate | Bytes | SHA-256 |
| --- | ---: | --- |
| `release/candidates/editorlm-2.5.4.vsix` | 19895964 | `d616df725c8b576a17e9b90abb5b29ab3380e30a43ca5c09af75ca3f88489de7` |
| `release/candidates/EditorLM-Setup-2.5.4-macOS.zip` | 31722417 | `89bfad92a92d3586cf1aeee6eb2e746e5c59c0cf6d8549453eb4b6e03adae40b` |

Local evidence: `output/macos-2.5.4-tests.log`, `output/macos-2.5.4-dpapi.log`, `output/macos-2.5.4-rerun-unrestricted.log`, `output/macos-2.5.4-focused.log`, `output/macos-2.5.4-package-verification.json`, and `output/macos-capabilities-2.3.1-verification.json`.


### 2.5.4 capability publication — 22 September 2026

The owner separately approved publication after local preparation. This entry supersedes the earlier unpublished status, without claiming native Mac acceptance. [PR #8](https://github.com/MarkmanGilad/EditorLM/pull/8) merged as `4d84fcb4d38807271829054765768594c311d5e8`. Both PR workflows and both main workflows passed ([service](https://github.com/MarkmanGilad/EditorLM/actions/runs/35736602217), [accounts](https://github.com/MarkmanGilad/EditorLM/actions/runs/35736602399)). CI required adding the retained 2.3.1 assets to the offline inventory and refreshing its reviewed fingerprint; no baseline, activation or reset SQL was run against production.

Render's existing after-CI auto-deploy made that exact commit Live as `dep-dap8j03rjlhs73fdkeq0`. Only then was the verified immutable publication SQL applied. All five 2.3.1 rows are published, and the old 2.2.0 hashes remain unchanged. At `2026-09-22T13:59:38.253Z`, the installed test client's authenticated catalog returned all 20 retained releases; every declaration matched its locally verified signature, including the five new releases. The real server resolver, run locally on those authenticated declarations, selected 2.2.0 for Windows client 2.5.3, 2.3.1 for Windows client 2.5.4, and core plus both providers 2.3.1 for both Mac architectures. Medical/OCR remained unavailable on Mac. This is catalog/resolver verification, not native Mac execution. `/healthz` returned `ok`, catalog 162, dataset 1.0.1. Evidence: `output/macos-publication-live-verification.json`.

The installer remains `release/candidates/EditorLM-Setup-2.5.4-macOS.zip` with the hash above; the promoted Windows pair remains 2.5.3. The version difference reflects successive builds in one product sequence, not separate platform version schemes. Next: native Mac installation and host/MCP acceptance.

## 2.5.5 Windows installation usability candidate — 22 September 2026

The Windows wizard stays above the early VS Code profile window during automatic installation. The supervisor publishes a typed waiting flag: the wizard yields for VS Code/Trust interaction and returns above VS Code if automatic work resumes. Opening the log releases the topmost state, and completion/failure/exception cleanup always restores normal ordering. No repeated foreground activation is used. Gmail and Microsoft 365 Mail links are available on both sent-email surfaces in English and Hebrew; they open fixed HTTPS provider URLs with no account data or token in the URL.

- Full Node gate: 876 tests; initial sandbox run 835 passed, 37 failed and four skipped. Access restrictions on existing Python dependencies and Windows DPAPI caused most failures. The unrestricted rerun of affected files passed 235 of 238 tests with one optional skip; its two failures were an obsolete installer-copy assertion and a missing service module path. The assertion was updated to the approved copy, the process-local Python path was corrected, and all three final selected tests passed. Combined coverage: 872 passed, four optional skipped, no unresolved failures. No packages were installed.
- VSIX isolated extension/module and tokenizer/WASM validation passed. Packaged welcome, sidebar and shared sign-in JavaScript are byte-identical to the compiled sources. Windows PowerShell parsing/ASCII validation and native Inno Setup compilation passed. EXE product version is 2.5.5.
- A fresh read-only Sandbox snapshot was prepared from the exact candidate EXE. Native window ordering, Trust handoff and return, webmail navigation, account sign-in and selected-agent installation still require the user's clean-machine test. This change does not establish or fix the cause of the earlier Codex Marketplace installation failure.
- These are local test candidates in `release/candidates/`, not promoted production installers. No production publication, server changes, host installation or Sandbox launch was performed for this packaging request. The previously promoted installer pair and the independently tested Mac candidate are retained.

| Candidate | Bytes | SHA-256 |
| --- | ---: | --- |
| `release/candidates/editorlm-2.5.5.vsix` | 19896510 | `e9a48b8a1b27054f05cba2752eabcca2dd1cb682f4b3b1a327a3bb0dd5c746d3` |
| `release/candidates/EditorLM-Setup-2.5.5.exe` | 31605477 | `a4cd79f21197a7cc2d88b261d3200047169190b9780300ec9deaf86f4c01842a` |

Local evidence: `output/windows-2.5.5-tests.log`, `output/windows-2.5.5-rerun.log`, `output/windows-2.5.5-final-checks.log`, `output/windows-2.5.5-vsix.log`, `output/windows-2.5.5-installer.log`, and `output/windows-2.5.5-package-verification.json`.

## 2.5.6 Windows installation diagnostics candidate — 22 September 2026

The existing installed client recorded a generic failure during Codex setup. The user reported success after Retry on two computers and first-attempt success in a subsequent new folder. Local transaction metadata confirmed the successful retry. These observations suggest an initial machine-setup issue but do not establish its cause; the original exception had already been discarded.

Setup now records the failing Codex step (extension installation, local runtime files, Node/SQLite discovery, project state, tool registration, saved-configuration verification or VS Code state). Local transaction journals retain the last five failures through successful retry, with allowlisted error/system codes, syscall and product code coordinates. Raw exception text, paths and credentials are omitted. Failure evidence is saved before rollback when storage permits; diagnostic-write failure cannot prevent rollback. Recoverable extension-install errors retain their safe underlying system cause. Installation details lead with the actual failed step and do not present old failures as current after success. Retry and rollback policy is unchanged; no automatic retry is added for an unproven cause.

Verification: TypeScript compile and all 136 relevant installation, capability, registration, runtime and UI regression tests passed. Fault-injection tests exercised first-attempt failure followed by successful retry, Codex extension/runtime/Node/registration/verification/state failures, privacy filtering, and failure display/clearing. This verifies the diagnostic correction, not reproduction or repair of the original machine failure. Evidence: `output/windows-2.5.6-tests.log`. Clean-machine first-run acceptance remains open.

VSIX isolated extension-module loading and tokenizer/WASM execution passed; the native Inno Setup build and EXE version check passed. A fresh Sandbox configuration was prepared from the exact candidate at `.test-runtime/sandbox-runs/19e0a423dd2e4832846eca2701b60162/EditorLM-Clean-Test.wsb`. No host installation, Sandbox launch or production publication was performed. Superseded Windows candidate installer pairs were removed; the published pair, Mac test candidate and independently versioned capability packages were retained.

| Candidate | Bytes | SHA-256 |
| --- | ---: | --- |
| `release/candidates/editorlm-2.5.6.vsix` | 19898869 | `0e149faa2e2d178d1354df7e03f2fd0cb169e0e1ac2debb8658976c13a09f721` |
| `release/candidates/EditorLM-Setup-2.5.6.exe` | 31608609 | `d4531a47d47196b796acc89b35f945d4caed9b18ff1fda1a3da9c9c1bb15351c` |

Packaging evidence: `output/windows-2.5.6-vsix.log`, `output/windows-2.5.6-vsix-check.log`, and `output/windows-2.5.6-installer.log`.

## 2.5.6 macOS companion package — 22 September 2026

Per the user's standing instruction, every packaging run must now produce Windows and macOS at one version. `package:release` invokes both builders; `AGENTS.md` and the packaging chapters record the requirement. The existing verified 2.5.6 VSIX and Windows EXE were retained without rebuilding or changing their bytes. The macOS companion embeds that exact VSIX, so it includes the same visible failed-step diagnostics and locally retained failure history.

The macOS archive, shell LF normalization/executable permissions, substituted version and Bash syntax were verified. Its embedded VSIX is byte-identical to the Windows input; the bundled diagnostics, registration, setup UI integration and transaction manager modules match the verified compiled sources. Nine targeted Mac capability/consent and shared diagnostic/UI tests passed (including simulated Apple Silicon and Intel setup); this is not execution on a Mac. Apple signing/notarization, clean-Mac acceptance and publication of Mac-compatible capabilities remain open. No server publication or host installation was performed.

| Candidate | Bytes | SHA-256 |
| --- | ---: | --- |
| `release/candidates/EditorLM-Setup-2.5.6-macOS.zip` | 31725196 | `485e47512a119b5de05a2d3b82e5c3d54b21c4d2caeb4690d4828df3d2e7137b` |

Evidence: `output/macos-2.5.6-package.log`, `output/macos-2.5.6-tests.log`, and `output/macos-2.5.6-verification.json`. Superseded Mac candidate ZIPs and the no-longer-needed 2.5.4 VSIX were removed after verification; published installers and independently versioned capability packages were preserved.


## 2.5.6 private installer downloads — 22 September 2026

The owner requested automatic installer-only uploads to `MarkmanGilad/EditorLM-Downloads` and clarified that only the owner currently downloads. Repository visibility was verified as PRIVATE and was not changed. The existing 2.5.6 EXE, macOS ZIP and VSIX were reused byte-for-byte (hashes above); no new installer was built. The authenticated catalog and deployed catalog 162/dataset 1.0.1 passed the publication gate, including Mac-compatible signed capabilities 2.3.1. Their earlier publication is already recorded above; Mac capability publication is no longer an open gap.

[Private 2.5.6 beta release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.5.6) contains exactly the three installers. GitHub reports each as uploaded with its expected size and SHA-256. A repeated upload returned unchanged and replaced nothing. An initial upload left all assets safely in a draft because GitHub's tag endpoint cannot locate an unpublished draft tag; the client now falls back to authenticated release enumeration, and the retry verified the existing assets before publication.

TypeScript compilation and five publisher tests passed: live/catalog failures, paired-platform requirement, altered/injected input, interrupted-upload recovery, remote hash mismatch, draft discovery, API errors and idempotent retry. Actual VSIX isolation/tokenizer checks, EXE version and Mac archive/shared-VSIX checks passed. No project content or credentials were exported. Native Mac and clean Windows first-run acceptance remain open; the release is explicitly a beta test build. The source changes connect `publish:installers` to automatic upload and add `upload:installers` for receipt-bound recovery.


## 2.5.7 Trust handoff and durable installer diagnostics — 22 September 2026

Windows and macOS candidates were packaged together. The shared extension waits for native workspace Trust before issuing its installer activation receipt and presents a blue approval panel. Windows requests VS Code foreground while waiting, then returns the installer to the foreground after the receipt. macOS requests VS Code activation and uses the same Trust panel. Approval is never granted automatically.

The Windows worker flushes its transcript on failure; the monitor independently records stages, process exit code and captured stdout/stderr. The log button falls back to that monitor log. Missing logs no longer imply that installation never started. The reported Pandoc failure has no recovered underlying exception, so its root cause remains unconfirmed.

Verification: TypeScript compilation, 34 focused installer/setup tests, seven installer workflow tests, and three Mac capability tests passed. VSIX isolation/tokenizer validation, native Inno compilation, ZIP integrity, embedded VSIX byte identity, shared compiled Trust code, executable permissions, LF and Bash syntax passed. Two Mac tests initially failed with ENOSPC: drive C had only 606208 bytes free. Removing only superseded 2.5.6 candidate installers allowed all three tests to pass. Published installers and capability packages were preserved. Native Windows foreground/log-button acceptance and native Mac execution remain pending. No host installation or publication was performed.

| Candidate | Bytes | SHA-256 |
| --- | ---: | --- |
| editorlm-2.5.7.vsix | 19900644 | 9d60c33d84f8bbc1d580ce428ded138c65a586db32b076f1638ca35cdcacd4aa |
| EditorLM-Setup-2.5.7.exe | 31611355 | dbf73869843afccc8f618b27543eb85e5b36a9afb1ef05a690bdf7ca798884e7 |
| EditorLM-Setup-2.5.7-macOS.zip | 31726674 | 7972cb0a6b43b120cde2a7e35ff225582cb026879199c9918c58e77360006747 |

Candidates are under `release/candidates/`. Build evidence is under ignored `output/windows-2.5.7-*.log` and `output/macos-2.5.7-package.log`.


## 2.5.8 first-install startup and prominent Trust guidance — 23 September 2026

Windows/Mac test candidates delay profile creation until after runtime installation and skip Microsoft onboarding. Windows bootstraps minimized, new profile defaults hide the secondary sidebar without disabling AI, and first-install activation closes Chat only before a supported host is installed. Light-blue Trust notices use large type. Window discovery retries during activation; foreground requests stop on reported success. No Trust bypass is added.

TypeScript compilation, 13 targeted installer/Trust/profile tests and seven installer workflow checks passed. Native Inno build, isolated VSIX/tokenizer verification, archive integrity, shared VSIX/compiled code identity, LF/executable permissions and Bash syntax passed. A separate Windows UI trial with a fresh data directory and installed host extensions verified that the hidden-default sidebar allows Codex to open; an empty-extension profile trial showed that skip-welcome alone still exposes Chat. These are bounded UI checks, not full clean-machine installation acceptance. Minimized bootstrap, wizard foreground handoff and the new notices still require end-to-end Sandbox acceptance. Python's reported silent-install delay has not been diagnosed. Mac native execution remains untested. No publication or actual host installation was performed. Logs: `output/windows-2.5.8-*.log`.

| Candidate | Bytes | SHA-256 |
| --- | ---: | --- |
| editorlm-2.5.8.vsix | 19900992 | 8c9d86bddce4c217a822ebc8604f3a53d81d66b428445c1a9bb955017289fe08 |
| EditorLM-Setup-2.5.8.exe | 31620281 | 783333cb38e6d893e7d44696b8c756debf13a784d33f1028341495477ad22cc7 |
| EditorLM-Setup-2.5.8-macOS.zip | 31727127 | ea4392f80f3428fd4be0ffe0127f8cb10619ac8615a540d8e07e3a94be281f2c |


## 2.5.10 truthful progress and Trust-before-registration — 23 September 2026

The Windows monitor tracks unique Python bundle/MSI logs and LibreOffice's activity log, including same-size timestamp changes. Known Python component names are displayed. Downloads stream the same response that supplies Content-Length, show bytes/total and a real percentage only when known, and reject incomplete known-length responses. Quiet installation no longer produces the alarming inactivity message. Delayed registration/capability startup awaits installer activation, preventing its timer from covering pending native Trust guidance. The browser-association failure in Sandbox was explicitly deferred by the user.

Compilation, 13 focused progress/profile/Trust tests and seven installer contract checks passed. Tests cover response-sized streaming and stale-target truncation with a local fixture, unknown totals, unrelated-log exclusion, sibling MSI activity, and delayed registration before/after approval. VSIX isolation/tokenizer checks, native Inno compilation, ZIP integrity, shared VSIX/compiled extension identity, Bash syntax and executable/LF checks passed. No real external download or full native installation was rerun for this version. macOS embeds the same Trust-order fix; the new detailed progress UI is Windows-specific. Native clean-machine acceptance remains pending. The user's separate 2.5.8 Sandbox terminated with 0x80370106; no cause was established. Matched 2.5.9 intermediate candidates were superseded before delivery when the Trust race was added. Published installers and independent capability assets are preserved. No publication performed.

Evidence: `output/windows-2.5.10-tests.log`, `output/windows-2.5.10-workflow-tests.log`, `output/windows-2.5.10-vsix.log`, `output/windows-2.5.10-installer.log`.

| Candidate | Bytes | SHA-256 |
| --- | ---: | --- |
| editorlm-2.5.10.vsix | 19901051 | 2719218d2eedcf70d902d4d76d716e586bef1e8b76d4858bb25a0898c569cce5 |
| EditorLM-Setup-2.5.10.exe | 31613338 | 57873c173b0c686db8d2ef82e0d489ca8f183f37b60eec2893f03f629b04e02d |
| EditorLM-Setup-2.5.10-macOS.zip | 31727138 | 7495c56fb3e806b6c1ca0bc9692d749dba3a5eff5c1d9d0953dc11ed163e39c9 |


### 2026-09-23: 2.5.11 installer progress candidate

Restored missing Python `/log` and activity-path wiring; the existing compact display reports the observed component and successful component count during installation, without estimated installation percentages. Eight progress/renderer checks passed, along with TypeScript compilation, isolated VSIX verification and Windows compilation. Paired Windows/macOS candidates share the verified VSIX; clean Windows and native Mac acceptance remain pending.


### 2026-09-23: 2.5.12 Trust window visibility

Sandbox 2.5.10 showed the installer covering the Trust instructions despite releasing topmost state. The Windows wizard now minimizes when the explicit waiting signal begins, continues restoring/focusing the identified VS Code window, and restores itself after the matching approval receipt ends the wait (or worker termination for error reporting). Ten progress/Trust tests passed. Native Sandbox acceptance of foreground behavior remains pending.
Paired 2.5.12 EXE/macOS ZIP built successfully with the same verified VSIX; macOS archive verification passed, native Mac execution not tested.


### 2026-09-23: Sandbox crash isolation trial

Repeated guest termination remained unexplained by the recent System/Application/Hyper-V events inspected on the host. The clean-test launcher now defaults to VGpu Disable, with an explicit Enable override retained, to isolate graphics acceleration as a possible cause. A fresh 2.5.12 snapshot configuration was validated and launched; WindowsSandboxServer/RemoteSession and vmmemWindowsSandbox were observed running. Full installation stability is not yet verified. Host accounts and server records were not changed.


### 2026-09-23: 2.5.13 installation progress candidate

Windows now numbers all 13 installation/verification phases (runtime repair has five); macOS labels its 12 phases. Windows samples files and bytes currently present in the configured destination every five seconds for VS Code, Python bootstrap/venv/packages, OCR, Node, Pandoc extraction, LibreOffice and extension installation. Counts include pre-existing files and are labeled Files present, never installation percent or newly installed files. Download totals retain response-byte measurements. Reparse points are skipped. Fifteen progress/Trust/profile/renderer checks and compilation passed; paired EXE/macOS ZIP and shared VSIX checks passed. Actual fresh-install counter behavior and native Mac acceptance remain pending.


### 2026-09-23: 2.5.14 tool-contract correction candidate

Implemented corrections 08/08A: MCP schema validation, capped read budgets, precise approval/version errors, agent-initiated OCR corrections and byte-preserved superseding history, completion preconditions, and concise purpose-first tool discovery. Cloud catalog unchanged. `npm run package:release` built the matched VSIX/EXE/macOS ZIP. The Node gate passed 865 tests with zero failures and four conditional skips; migration/legacy/upgrade tests were filtered per repository instructions. The service suite passed 122 Python tests; three new OCR publication/retention tests also passed. A transient Windows cleanup lock required bounded retries in one test. Isolated VSIX loading/tokenizer execution and Mac archive integrity/shared-VSIX identity passed. Windows EXE compilation passed; native installation, final Codex/Claude delivery and compaction recovery are not yet verified. Candidates remain under `release/candidates/`; the published installer set is retained pending live acceptance.

| Candidate | Bytes | SHA-256 |
| --- | ---: | --- |
| editorlm-2.5.14.vsix | 19907859 | f23c62b7229c3f393a0de912a1bc5418a8913f5d46aabd5ba5fbfec91ae0678f |
| EditorLM-Setup-2.5.14-macOS.zip | 31734279 | 00e4b2e210452ae037cb9447db1feb05cd9a976c0bc672dcd9fc732eb8c5261e |
| EditorLM-Setup-2.5.14.exe | 31677662 | 3b7c5d7dcae17179935f8393c7eee8da09b3cfa7b9250521530785dc863d59d6 |

### 2026-09-23: production deployment of the 2.5.14 source revision

Render deployment `dep-dapprpo473hc73brl59g` is live at commit `95c615fbf7a9eeb266c7cbf5c55b7da88435de0a`. Both GitHub CI workflows passed, but no automatic Render deployment had occurred; manual deployment completed the missing publication step. Live health reports catalog 163/dataset 1.0.1. The authenticated installed-app bridge returned all five signed 2.3.1 capability declarations exactly matching repository assets; anonymous skill access returned 401. Evidence: `.test-runtime/08-deployment-check.cjs` and `.test-runtime/08-deployment-check.json` (ignored). This verifies health and authenticated capability delivery, not a complete core/reference content smoke run. Windows extension 2.5.14 is installed and Codex registration now targets its 2.5.14 MCP runtime. Fresh-session tool visibility, exact-router behaviour, compaction recovery and native Mac acceptance remain pending; installers have not been promoted.

### 2026-09-23: 2.5.15 review follow-up and evaluation build

The follow-up labels agent-initiated unresolved/history rows with their current decision hash, lists allowed fields on unknown-field errors, and explains identifier constraints in plain language. The reported off-queue dead end did not reproduce against 2.5.14: the new real-MCP/Python regression confirms unresolved visibility, count increments and resolution after correction. Matching Windows/macOS candidates were built with one VSIX; 868 Node tests passed, zero failed and four conditional tests were skipped under the existing no-migrations filter. The focused suite passed 49 tests. Isolated VSIX loading passed; native Mac acceptance remains separate. Build evidence: `.test-runtime/08-2515-package.log`; hashes: `.test-runtime/08-2515-artifacts.json`. Installer promotion/deployment and a fresh comparable Osmo run are the next release checks; no evaluation result is claimed here.

Release follow-through: commit `ca530ec1189505cc400c033b6304a41d22d4c9e3` is live in Render deployment `dep-dapq9mbtqb8s73ddqs80`. Health catalog 163/dataset 1.0.1, authenticated equality of all five signed 2.3.1 declarations, and anonymous skill rejection (401) passed; receipt `.test-runtime/08-2515-deployment-check.json`. The user explicitly approved both installer upload and OpenAI processing of the medical-source experiment after automatic action review requested clarification. The matched installer set is published at https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.5.15; the repository remains private. All three receipt-bound hashes were verified. The Osmo comparison ran 10:12:41–10:59:31 UTC. Superseded local 2.5.6, 2.5.13 and 2.5.14 installer sets were removed after promotion; capability packages were preserved.

Completed Osmo evaluation: 15 Astra/low sessions, 13 current summaries, unchanged originals and no pending/unresolved OCR. Failed calls fell 124/936 to 7/920; total tokens rose 4.39%. All 78 checked guidance deliveries were complete, but 13 data/catalog outputs clipped. Two standalone verification files from baseline are absent. Codex exited 0; wrapper configuration-invariance postcheck failed (global config hash changed, writer unknown). See [08B](../Archive/Corrections/08B_Osmo_Comparison.md) for final measurements, recovery evidence and limitations.

### 2026-09-23: 2.5.16 agent-setup fixes from the Hyper-V clean-install pilot (source; packaging pending)

Implements [installer repair plan §4.6](../Installation/00_Windows_Installer_Repair_Plan.md) after the 2.5.15 Hyper-V pilot. A saved setup chosen before the project folder opened now resumes once Trust, account and consent are ready, instead of failing once at startup; readiness listeners exist before the first check, and an event during a check triggers another check. Setup precondition errors carry codes and are translated once, so the real cause replaces the generic installation message. Agent installation waits (bounded) for VS Code to register the new extension before checking it, removing the false "reload VS Code" step. While a transaction runs, the setup page offers **Continue in background** with an explanation instead of an ambiguous Close; closing a running page starts a background follower that runs the automatic local check, completes the agent hand-off and notifies completion or the need for attention. After at least one agent is verified, `chat.disableAIFeatures: true` is applied once in the EditorLM-owned profile only, and only over a value EditorLM itself wrote (ownership is recorded on write and lost on any other change) (hiding only the Chat tab; natively verified to keep Codex and Claude Code) and the ready agents' panels open (`chatgpt.openSidebar`, `claude-vscode.sidebar.open`). The Windows installer no longer writes `chat.disableAIFeatures` (its profile helper `configure-editorlm-profile.py` was removed); the extension writes `false` at first activation and records ownership only when it wrote the value, so a user's pre-existing explicit value is never claimed. The automatic local setup check runs once per operation, shared by the setup page and the background follower.

A review before release found a lost-readiness-event race, a background path that did not complete setup, and a possible override of a user's explicit value; all three were corrected with behavioral tests. A second review found a duplicate automatic check when the page closed during verification and an existing explicit value still marked as EditorLM-owned; both were corrected with tests that connect activation, ownership, user edits and agent setup, and the page with the follower. Verification so far: TypeScript compilation and 85 focused tests (two Windows-only tests skipped) across setup, capability, Copilot-default, installer-profile/Trust and diagnostics files passed (Linux Node 22, Python 3). Full `npm test`, Windows/macOS packaging, hashes and the native Hyper-V repeat from `Pre-EditorLM` are not yet run.

Release review follow-up: first activation now preserves both explicit boolean values, including `true` when the old startup marker is absent. The activation/ownership/completion regression covers both values. Full Windows testing exposed three stale source-shape assertions in `projectWorkflow.test.ts`; these now recognize error-handled setup entry points, the configuration listener following home-view registration, and welcome delegation through `editorlm.manageCapabilities`. The authenticated installed-app catalog check passed. Packaging and the clean Hyper-V repeat remain in progress. The VM state was preserved as `Before-2.5.16-verification` before restoring `Pre-EditorLM`.

Windows release gate: 913 tests passed, zero failed, four conditional skips. The user explicitly waived the assisted Hyper-V run, chose to perform it personally and requested publication. Native clean-install acceptance of 2.5.16 and native Mac acceptance are not claimed.

Publication completed: `npm run package:release` built the Windows EXE and macOS ZIP using the same 2.5.16 VSIX; isolated extension loading, tokenizer/WASM, EXE version and Mac archive identity checks passed. `npm run publish:installers` verified live catalog 163/dataset 1.0.1 and authenticated signed declarations, then uploaded and verified all three receipt-bound assets at https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.5.16 (private repository). Evidence: `.test-runtime/release-2.5.16.log`, `.test-runtime/publish-2.5.16.log`, `release/verified-2.5.16.json`. No hosted-service code changed. The EXE was copied to `C:\EditorLM-Test-Input\EditorLM-Setup-2.5.16.exe` in the clean Hyper-V guest for the owner’s manual test.

### 2026-09-23: 2.5.17 optional source summaries

Catalog 164 / Workflow 1.0.27 and client 2.5.17 implement explicit summary selection. Render deployment `dep-daq353ff3r2c73d77mf0` serves release `f65aa0dd559b961c6b77fab90092faedcbd5ab97`. The paired installer set is published privately; source, live-content, archive and native Windows activation evidence, historical comparisons and the retained Osmo omission are recorded in [10B](../Archive/Corrections/10B_Implementation_Verification.md). The client floor prevents older clients from loading the new contract. Correction 11 remains separate.

### 2026-09-23: pre-existing source registration repair (source only)

Project initialization now scans supported pre-existing sources. Startup registration precedes optional medical-source publication. Extraction and OCR recover a missing selected-source registration before queue submission and report registration/identity failures explicitly. Two new behavioral tests cover pre-existing PDFs, repeat-scan preservation, and targeted recovery; TypeScript and 138 focused regression tests passed. No VSIX or installers were rebuilt for this change. An owner-approved existing-project repair used the normal registration function; both PDF originals and all prior source records were unchanged, and the running extension confirmed both records as registered and awaiting extraction. No source processing was started by the repair.

The owner subsequently requested the same automatic behavior as newly added documents: registry publication now wakes the normal trusted-project conversion/OCR and embedding-maintenance path. Existing standing embedding scope remains required; summaries are not selected implicitly. The paired 2.5.18 release is built in an isolated checkout to exclude unrelated in-progress installer changes. Native Hyper-V and Mac acceptance remain separate.

Catalog 165 / Workflow 1.0.28 / Source Processing 1.0.114 adds the owner-approved canonical-text-first rule for every source format: wait for that source’s conversion/OCR, continue other ready sources in parallel, and open originals only for required verification or missing/unclear information after consulting canonical text. Completed unchanged reviews are not repeated. Both shared workflow and Source Processing carry the same rule; canonical-body contract tests reflect this amendment.

2.5.18 package gate completed: 903 Node tests passed, zero failed and four conditional skips; migration-named tests were excluded under repository policy. The final canonical-text-first amendment passed 122 Python service tests and 12 Node guidance/publisher contract tests (including 15 isolated publisher scenarios). Windows EXE and macOS ZIP use the same verified VSIX. Build evidence: `.test-runtime/release-2.5.18.log`, `.test-runtime/release-2.5.18-packaging.log`, `.test-runtime/catalog165-validation.log`, `.test-runtime/catalog165-contract-tests.log`. Initial isolated-checkout failures were line-ending/fixture differences; exact source bytes restored the fixtures, and a temporary fixture junction was removed before VSCE packaging. Native platform acceptance is not claimed.

Publication completed: both GitHub workflows passed for `e41fea1eabd893830acd163a77270124bbe01110`. The live service now serves catalog 165; authenticated Workflow 1.0.28 and Source Processing 1.0.114 match the local service-rendered bodies exactly, and anonymous skill access returns 401. `npm run publish:installers` verified the paired artifacts and live signed catalog, then uploaded the receipt-bound Windows EXE, macOS ZIP and VSIX to the private [2.5.18 release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.5.18). Evidence: `.test-runtime/catalog165-live-receipt.json`, `.test-runtime/publish-2.5.18.log`, `release/verified-2.5.18.json`. Native Hyper-V and Mac acceptance remain unperformed.

### 2026-09-24: 2.5.19 retrieval precision and continuation

Correction 12 is implemented and published: page-bounded target 1,500/max 1,800-character chunks, overlap 200, full result text, default 12 requested results and offset continuation through 50 ranked candidates under the 9,500-token complete-response cap. Tool discovery states the numeric contract; search no longer re-chunks sources. Fingerprint comparison marks stale indexed text, and chunker maintenance refreshes derived vectors while retaining the previous searchable publication. No legacy schema migration was added or run.

The full suite passed 917 tests, zero failures and four conditional skips. All 761 frozen passages and 92 retrieval evaluations matched expected text/rankings; the installed Windows extension and real packaged MCP stdio paging passed. Authenticated live embedding accepted 16 inputs / 24,000 characters, charging 3,826 measured tokens. The gateway's shared 16-input contract was deployed. Both installers use the same verified 2.5.19 VSIX. Publication verified live catalog 165 and signed capabilities and uploaded all three receipt-bound artifacts to the private [2.5.19 release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.5.19). Source commit: `0dd96667bb99c52e7272b30c45e7764a3e1f7332`. See [implementation verification](../Archive/Corrections/12_Implementation_Verification.md) for hashes and evidence. Native macOS execution and a fresh Windows installer run remain unperformed.


### 2026-09-24: 2.5.20 Word diagnostics, local error log, editor direction and installer progress

Published the owner-requested combined pending changes: explicit DOT-to-DOTX Save As guidance (no automatic template conversion), authored Word diagnostics, reusable `.editorlm/.logs/errors.log` initially connected to `ManagedToolService.run`, Markdown editor 3.3.6 caret-direction fix, estimated Windows installer progress and the Hyper-V test helpers. The logger retains captured exceptions/tracebacks/output locally with IDs and preserves original errors when logging fails; capture limits and not-yet-connected paths are documented in chapter 6. No schema/user migration was added or executed.

`npm run package:release` passed 922 Node tests, zero failures and four conditional skips; the migration-named integration file was excluded under repository policy. Early isolated-checkout failures exposed fixture line-ending/mirror differences, two renderer assertions needing the new log reference and a Windows concurrent-lock race. Exact source fixture bytes and the mirror were restored; assertions and serialized local log writing were corrected before the successful full rerun. The packaged editor passed Edge Hebrew/English/mixed-direction, native keys, link and save checks. An isolated native VS Code host activated the packaged 2.5.20 extension and editor 3.3.6, opened the custom editor, and exercised actual DOT rejection and traceback logging without modifying the synthetic original.

The Windows EXE and macOS ZIP use the same verified VSIX. `npm run publish:installers -- --project <open project>` verified live catalog 165, dataset 1.0.1, signed capabilities and artifact identity, then uploaded the three hash-verified assets to the private [2.5.20 release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.5.20). Evidence: `release/verified-2.5.20.json` and `.test-runtime/release-2.5.20/.test-runtime/` (`package-release-verified.log`, `editor-3.3.6.log`, `native-acceptance.log`, `native-2.5.20/proof.json`, `publish-2.5.20.log`). No hosted-service update was required. Native macOS execution, a fresh Windows installer/Hyper-V run and native Word conversion remain unperformed; the owner's existing installation was not replaced.

### 2026-09-24: 2.5.21 Word template editing and save reliability (published)

The owner authorized one combined release: optional tag-free DOTX/DOCX working-copy preparation, agent-directed editing with protected originals, typed SaveAs2 parameters, RTF editor 3.3.7 ordered/mixed/nested-list save preservation, and retrying/idempotent Claude MCP registration with shared local error logging. Finalize 1.0.31 / catalog 166 requires client 2.5.21 for the new prepare_template argument. The approved DOCX reference and tool-description contract are synchronized.

The service suite passed 122 tests. After correcting five stale client-floor/description expectations, the paired release pipeline passed 923 Node tests, zero failures and four conditional skips. Windows EXE and macOS ZIP share the verified 2.5.21 VSIX. Packaged browser/list/direction/link checks and native VS Code activation passed, including untagged template preparation, unchanged source template and local traceback logging. Native Word SaveAs2/reopen checks passed before packaging. Authenticated live verification matched catalog 166, Finalize 1.0.31 and the complete DOCX reference; anonymous access returned 401. The publish command uploaded the verified three-artifact set to the private [2.5.21 release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.5.21). Evidence is under `.test-runtime/release-2.5.21/`: `release/verified-2.5.21.json` and `.test-runtime/package-release-verified.log`, `native-acceptance-verified.log`, `live-receipt.json`, `publish-2.5.21.log`. This does not certify a fresh Windows installation or native macOS execution; the owner's existing installation was not replaced by these checks.


2.5.21 publication completed: 923 Node tests passed, zero failed and four conditional skips; the migration-named integration test was excluded under repository policy. The packaged RTF 3.3.7 editor passed real Edge edit/save/reload, numbering/nesting, direction and link checks. A native isolated VS Code host activated the exact packaged extensions, opened the custom editor, prepared a tag-free DOCX copy, and verified DOT diagnostics and local traceback logging. The synthetic original was unchanged. Native Word save/reopen checks are recorded in chapter 8; native macOS execution and a clean Windows installer run remain unperformed.

Both GitHub workflows passed for source commit `9879a142474ce46e3ee841194325dcce1cb33ced`; Render deployment 6637606289 is successful and serves catalog 166. The authenticated dedicated-project check matched Finalize 1.0.31 and its DOCX reference exactly, with minimum client 2.5.21 and anonymous access rejected (401). The matched Windows EXE, macOS ZIP and VSIX were promoted from the verified isolated snapshot and uploaded to the private [2.5.21 release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.5.21). Concurrent unrelated development edits were excluded. Evidence: `release/verified-2.5.21.json` and `.test-runtime/release-2.5.21/.test-runtime/` (`package-release-verified.log`, `editor-3.3.7.log`, `editor-save-3.3.7.log`, `native-acceptance-verified.log`, `native-2.5.21-verified/proof.json`, `live-receipt.json`, `publish-2.5.21.log`). The user's installed extensions were not replaced. The full installer updates both EditorLM and the separate Markdown editor; installing only the main VSIX does not update that editor.

### 2026-09-24: 2.5.22 optional document planning (published)

The owner approved publishing optional planning and committing all pending code/documentation changes. Catalog 167 / Workflow 1.0.29 and four revised cores require an explicit planning request or approval before creating or revising a plan. Draft and medical arguments recommend planning but proceed without a plan when it is not approved or is declined. Plan-creation approval and content approval are separate. The project map and both book editions describe the same rule. The owner-approved documentation archive reorganization is included, with tests following the moved fixtures.

The service suite passed 122 tests; the paired release pipeline passed 923 Node tests, zero failures and four conditional skips. The migration-named integration file was excluded under repository policy. Isolated native Windows activation passed, including the packaged optional-planning project map. Both GitHub workflows passed for merge cbef88dfd63525f3e4e4167ca01c9ed52d6a0acf (PR #10); Render deployment 6638681115 succeeded. Authenticated live checks matched all four changed cores and Workflow exactly against catalog 167; anonymous access returned 401. The matched Windows EXE, macOS ZIP and VSIX were promoted and uploaded with verified hashes to the private [2.5.22 release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.5.22). Evidence: release/verified-2.5.22.json and .test-runtime/release-2.5.22/.test-runtime/ (package-release-verified.log, service-validation.log, native-acceptance.log, native-2.5.22-verified/proof.json, live-receipt.json, publish-2.5.22.log). Initial isolated-checkout failures were fixture line-ending and mirror differences, corrected before the successful full rerun. No native macOS or clean Windows installer acceptance is claimed; the user installation was not replaced.

### 2026-09-24: Hebrew work filenames (local 2.5.23 candidate)

Artifact language now owns work-document names through `src/core/workDocumentPaths.ts`, independently of conversation language. Fresh Hebrew projects receive configured subject, medical, gap, unreadable-page, plan, verification, packet-contents and delivery paths in Hebrew. The managed Project Map uses the same paths and encoded links. Managed guidance resolves named roles from settings; the medical reference checker recognizes the localized evidence document. Managed finalization accepts the configured delivery suffix and explicitly derives the Word output name without retaining that suffix. Format extensions and provenance contracts are unchanged. No migration or automatic file renaming was added.

TypeScript compilation passed. Initial integration coverage passed 126 tests; after connecting delivery suffixes, 29 delivery/reference/MCP/naming checks passed with one optional native-Word rendering skip. All 122 service tests passed; service fixtures require the coordinated 2.5.23 floor, and the archived bootstrap fixture was restored to its Git-canonical LF bytes for its existing exact-byte comparison. Further focused checks cover configured Hebrew links, artifact/conversation independence, medical progress validation, unchanged delivery metadata rejection and actual HTML output with Hebrew filenames. Exact guidance changes are retained in `test/fixtures/hebrewWorkFilenamesGuidance.json`; archived approved guidance content is unchanged. Catalog 168 and affected core/reference versions are prepared with a 2.5.23 client requirement. This is local implementation only: no VSIX/installer build, service deployment, user installation or publication is claimed.


### 2026-09-24: macOS runtime bootstrap repair (source verified)

The owner's native 2.5.22 installation stopped first at Python HTTPS certificate verification and, after manually initializing certificates, at Pandoc archive lookup. The macOS installer now initializes `SSL_CERT_FILE` from the private Python environment's pip-bundled CA store when no explicit CA file is supplied, validates the CA store and retains HTTPS verification. This is scoped to the installer process and its children; it does not change system trust. Pandoc lookup resolves the unique `bin/pandoc` beneath the hash-verified extracted archive instead of assuming a version-only root directory; missing, ambiguous or non-executable candidates still fail closed. The SHA-256 and executable-version gates remain intact.

Validation: TypeScript compilation, Git Bash syntax validation and all 31 installer tests passed. The new runtime tests execute the production Python lookup against version-only, arm64, x86_64 and flat fixtures with spaces in paths, reject missing/directory-only and ambiguous candidates, and validate a real pip CA bundle while rejecting a missing CA file. These are local regression checks, not native macOS acceptance. No new installer was packaged or published by this repair; the existing local 2.5.23 candidate includes other uncommitted coordinated service/client work and remains separate from the published 2.5.22 installer. A paired release and native Mac retry are still required before claiming the reported installation is resolved on the owner's Mac.


### 2026-09-24: native macOS setup source preparation

Added the AppKit progress wrapper, per-operation graphical administrator requests, console-user PKG launch script and native universal app/PKG builder with explicit signing/notarization switches. The bootstrap bundle includes all native build inputs and its verifier checks their presence. Corrected its worker's RTF filename to the same 3.3.7 artifact already selected by the paired builders. TypeScript compilation and all 31 installer tests passed; six native-builder fixture tests passed, including unsafe ZIP paths/symlinks, version mismatch, exact shared VSIX, both compile targets, unsigned restrictions, rejected notarization and explicit acceptance/stapling. Shell syntax checks passed. Apple tools were mocked in these tests; Swift/AppKit compilation, UI, actual Apple signing/notarization and native installation remain unverified. No new release artifacts were built, installed, signed or published. The separate PKG candidate is not yet an input to the production promotion path; see the native installer preparation document.


## Agent-host registry candidate 2.5.24 — 2026-09-24

Plan 03 implementation and automated verification are complete: 950 tests, 946 passed, 0 failed, 4 skipped. Paired Windows/macOS candidate packaging and macOS archive/shared-VSIX checks passed. No native macOS verification or publication occurred. Hyper-V acceptance remains pending for all three host selections; the preserved dedicated VM was restored and the candidate delivered. See [verification record](../Copilot/03_Agent_Host_Registry_Verification_HE.md) for hashes, baseline comparisons and outstanding acceptance. This is not a completed/released stage.

### Local 2.5.25 candidate — explicit evidence document pages (2026-09-25)

Schema 5 replaces 4 for sectioned evidence packets; shared and noncontiguous page membership retains precise navigation without per-topic duplication. Full tests: 947 passed, 4 conditional skips; 11 rendering-focused checks passed. One Sol medium acceptance from the extracted VSIX produced 154 pages; all 26 navigation pages were visually reviewed independently. Windows/macOS candidates were packaged together, not published; native Mac and clean installation were not retested. See [completed plan and verification](../Archive/Evidence_Packet_Noncontiguous_Document_Pages_Plan_HE.md).

## Copilot 2.5.27 — historical candidate status

At the 2.5.27 checkpoint, Copilot plan 04 was under implementation and unreleased. Subsequent service verification and publication supersede that snapshot; native/Hyper-V acceptance is still incomplete. See the current release record below.

[Implementation status and evidence](../Copilot/04_Copilot_Implementation_Verification_HE.md).

### Native Chat visibility policy — 28 September 2026

The owner retired all automatic hiding of the native Chat surface after a project reload hid Copilot despite Copilot being selected. Current source removes `workbench.action.closeAuxiliaryBar`, removes the post-agent-setup write of `chat.disableAIFeatures: true`, and removes the Windows/macOS new-profile default `workbench.secondarySideBar.defaultVisibility: hidden`. Agent completion still opens every ready selected panel. First activation may set `chat.disableAIFeatures: false` only in the independently identified EditorLM profile and only when no explicit user value exists; explicit user or policy values remain protected. This change is packaged and published in 2.6.6; native clean-install verification remains open. No legacy-profile migration is included.

### Published 2.6.6 — temporary Copilot Chat RTL support

`NabiKAZ.vscode-copilot-rtl` is now a declared EditorLM extension-pack and Windows/macOS installer dependency, with installer inventory verification. It is temporary and must be removed as soon as GitHub Copilot provides native RTL chat rendering; its Disable command and reload are required before uninstalling it. The release gate passed 974 tests with no failures and four conditional skips. `package:release` built matching Windows, macOS and VSIX candidates; the VSIX was installed in the EditorLM profile and `editorlm.editorlm@2.6.6` plus `nabikaz.vscode-copilot-rtl@2.3.0` were verified. A new 2.6.6 bridge was observed in the initialized `אוסמו 17` test project. The matched set was published to the private downloads repository as prerelease v2.6.6 (receipt timestamp 2026-09-27T23:54:52.306Z).

### 2026-09-28: release and acceptance alignment

2.6.5 delivered the maintained Email Reader 0.2.7, Codex Audio dependency repair and skill-delivery changes (source commit `4a305487`, publication record `b50df471`). 2.6.6 adds the Chat visibility/RTL changes above. A fresh compile and 124 focused tests passed; 168 compiled JavaScript/manifest entries match the published VSIX exactly. Isolated VSIX loading and macOS archive verification passed. All three local artifact sizes/hashes match the publication receipt and GitHub asset digests; the downloads repository remains private. No installer was rebuilt or overwritten during this documentation/source alignment.

The [current acceptance matrix and ordered completion plan](../Copilot/Current_Status_and_Acceptance_HE.md) separates completed synthetic delivery/compaction checks, the completed 2.5.30 Copilot Osmo run, and the unfinished 2.6.2 three-host comparison. Native Windows clean installation, native macOS, latest-host lifecycle and the full comparison are not certified. Desktop experiment logs are not accessible from the current ASUS environment. Historical statements of unpublished candidates above must not be read as the current publication status.


### Published 2.6.7 — PDF evidence navigation

Includes the concurrent-session PDF fixes and bundled Markdown editor 3.3.8: identity-bound citations reach the shared validator, open pinned tabs in the active group, and preserve the cited page after explicit changed-version confirmation. The repeated release gate passed 963 tests with four conditional skips; migration files/names are excluded under repository policy. The initial gate had one transient concurrent-render failure, retained in the release log; its focused rerun and the full repeated gate passed. Editor browser regressions and six macOS installer tests passed. Native Windows activation of the packaged VSIX verified two pinned PDF citation tabs, one editor group and preservation of the starting document. This does not certify PDF pixel rendering or native Mac installation. Authenticated promotion published the matched Windows/macOS/VSIX set to private prerelease v2.6.7. Receipt: `release/verified-2.6.7.json`. Existing Osmo experiments retain 2.6.2; permission-flow acceptance remains open.

### Published 2.6.8 — hidden Codex project settings

The project clean view now hides `.codex/` alongside the other host and EditorLM support directories. New project settings include the exclusion, and startup applies it to initialized existing projects without changing the user's unrelated `files.exclude` entries. The source, regression test and both book editions were updated. The full release gate passed 963 tests with four conditional skips; an earlier attempt using the system Python stopped on three missing-`tiktoken` environment failures, then the unchanged suite passed in the existing verified release environment. The shared VSIX passed isolated module and tokenizer/WASM checks, and the macOS archive passed integrity, executable-mode and shared-VSIX identity checks; native macOS execution remains untested. Authenticated promotion verified live catalog 172 and dataset 1.0.1, then published the matched Windows/macOS/VSIX set to the private [v2.6.8 release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.8). The VSIX was installed and verified as `editorlm.editorlm@2.6.8` in the local EditorLM profile. Receipt: `release/verified-2.6.8.json`. Superseded 2.6.7 installer binaries and duplicate candidate copies were removed locally; historical receipts remain.

### Published 2.6.10 — source descriptions and request-led writing

Corrections 13–14 remove internal source summaries and Project Subject, retain mandatory source descriptions, combine the planning offer with any readiness warning, and preserve every clinical document in medical classification. The unchanged matched installer candidates passed the recorded full gate (951 passed, one optional skip, no failures); publication additionally passed 23 focused capability/installer tests, signature and asset checks, and Windows plus both Mac architecture resolution.

The initial publication gate correctly rejected the historical signed core declaration. Six immutable 2.3.3 capability packages now match the bundled skills and require client 2.6.10; historical signed bytes remain unchanged. PR #12 passed both workflows, merged as `52f48c24143dcd707f9077cd61dfbfb2cc9f7a98`, and Render automatically deployed that exact commit to Live after main CI passed. The database publication added only six release rows; it did not change account entitlements or schemas. The retained release inventory was updated without changing the historical baseline release set.

Authenticated promotion from an isolated Windows development host verified catalog 177, dataset 1.0.1 and the complete signed 2.3.3 declarations. VSIX isolated loading/tokenizer checks, Windows EXE version, macOS integrity/executable modes/shared VSIX and all GitHub asset hashes passed. The matched set is published in the private [v2.6.10 release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.10). Receipt: `release/verified-2.6.10.json`, verified at 2026-09-29T15:08:54.846Z.

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `editorlm-2.6.10.vsix` | 19,936,577 | `9644ca0e2b02fa9fea95bcd99426243ef4fd972ff4eb25900756b9af63147aa9` |
| `EditorLM-Setup-2.6.10.exe` | 32,482,172 | `b5368c0cf8b25db49c6ec6e22cef0edb40707b291e8d5c0130692c351c37635c` |
| `EditorLM-Setup-2.6.10-macOS.zip` | 32,549,630 | `6d4f755d56681075972c116c066fc898091d83b856c1ce2b726f63aa205a2344` |

Superseded 2.6.8 local installer binaries were removed after publication; historical receipts and capability packages remain. Native clean Windows installation, native macOS execution, and installation of this VSIX into the owner’s working profile were not performed in this release turn.

### 2.6.11 — installation failure visibility and lock cleanup (2026-09-29)

A fresh project setup failed during Claude guidance registration when Windows returned `EBUSY` while unlinking the closed registration lock. The setup rolled back before connecting the other selected assistants. Shared lock cleanup now retries bounded transient sharing violations while retaining live-owner protection and surfacing persistent errors. Setup failures display an assertive, prominent red banner in Hebrew or English, red error details and failed-assistant rows; the banner clears when the operation resumes or completes. Verification and other setup errors also receive the red treatment. The existing saved-operation observer restores the failure display when Settings reopens.

The 2.6.11 release gate passed 953 tests with zero failures and one optional deployed-accounting skip, with local Word and evidence-PDF rendering enabled. Both language layouts were rendered and visually inspected in installed Edge. Logs and screenshots are retained locally under `.test-runtime/release-2611-*`. The actual packaged extension activated in an isolated Windows VS Code host and completed Claude guidance registration after two injected `EBUSY` failures, removing the lock successfully. The first native harness omitted the required Office extension; rerunning with the existing dependency passed. The first Windows packaging attempt hit an output sharing violation; its retry passed without source changes. Native clean-machine and macOS execution remain untested.

The matched Windows EXE/macOS ZIP/VSIX set was authenticated against catalog 177 and dataset 1.0.1, passed isolated VSIX and shared-archive checks, and was published to the private [v2.6.11 release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.11). Receipt: `release/verified-2.6.11.json` at `2026-09-29T16:58:34.737Z`; remote hashes were verified. The VSIX was installed and listed as `editorlm.editorlm@2.6.11` in the EditorLM profile. The already-open user window still requires reload and a setup retry; repair of that failed project is not claimed.

The development `AGENTS.md` now records the owner's reminder: eligible pushes to `main` use the existing after-CI automatic service deployment; do not trigger a duplicate manual deployment. Installer promotion/upload remains separate. This release changes no managed service or signed capability package.

### 2.6.12 — interrupted Claude registration cleanup (2026-09-29)

Retrying the failed setup exposed a second defect: a tracked Claude cleanup intent could exist before any MCP registration was written, but cleanup returned `not-owned` for both an absent entry and an existing unowned entry. Recovery consequently stopped with `claude_mcp_not_owned`. Cleanup now validates the current configuration and succeeds without changing it when the EditorLM entry is absent. Existing unowned entries, modified owned entries, malformed files, invalid receipts and active locks remain protected. Cleanup is also repeatable after MCP removal but before the inventory commit. No ownership receipts or approval records are fabricated.

The full release gate passed 955 tests, zero failures and one optional deployed-accounting skip, with local Word/evidence-PDF rendering enabled. Twenty focused registration tests passed. The packaged 2.6.12 extension activated in an isolated Windows VS Code host; an interrupted guidance registration with a dead lock and no MCP file recovered, a fresh registration succeeded, and repeated cleanup succeeded. Logs/proof remain under `.test-runtime/release-2612-*`. Both Windows and macOS candidates were built from the same VSIX; native clean-machine Windows and macOS execution were not tested.

The VSIX was installed into the EditorLM profile and the user's existing project window was reloaded. A real retry passed the previous recovery failure and entered applying, then stopped with `capability_consent_required`: the local schema-3 consent record contains no host acknowledgements (last modified before this release work). Consent was not reset, restored or bypassed by this fix. The setup remains incomplete, and the saved approval digest currently skips the confirmation that would request missing host acknowledgements again; this is an open follow-up, not a successful end-to-end installation claim.

The matched installer set passed authenticated promotion against catalog 177/dataset 1.0.1, isolated VSIX/tokenizer loading, Windows EXE and macOS shared-VSIX/archive checks, and was uploaded with remote hash verification to the private [v2.6.12 release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.12). Receipt: `release/verified-2.6.12.json`, verified at `2026-09-29T17:25:49.239Z`. This release changes no service code or signed capability package. Superseded local installer cleanup remains outstanding after the earlier automatic permission rejection; no bypass was attempted.

### 2.6.13 — renew missing host acknowledgements on retry (2026-09-29)

The open retry issue from 2.6.12 is fixed: before reusing a saved plan approval, the manager now asks the trusted integration whether fresh confirmation is required. The integration checks current acknowledgements for only the providers in the resolved plan. Missing acknowledgements route through the existing trusted confirmation UI; an old approval digest never recreates missing consent. Valid current acknowledgements still reuse the existing approval. The per-host install guard remains in place, and no consent file was modified or approval granted by the repair work.

The full release gate passed 956 tests, zero failures and one optional deployed-accounting skip, with local Word/evidence-PDF rendering enabled. Thirty-two focused manager/setup interaction tests passed. The new regression exercises initial failure, unchanged-plan retry with current acknowledgements, a restarted manager with missing acknowledgements, no installation while the decision is pending, acceptance and cancellation. This is current-operation recovery, not migration of project or consent records.

The packaged extension activated in isolated Windows VS Code and passed both the interrupted-Claude recovery scenario and the fresh-confirmation/no-apply-before-decision check. Version 2.6.13 was installed into the EditorLM profile, the actual project window was reloaded, and Try again reached the native consent dialog for the previously selected Claude Code, Codex and GitHub Copilot providers. The operation is `awaiting_confirmation` with no current error. The dialog was left open for the user; end-to-end setup is not yet complete. Native clean-machine Windows and macOS execution remain untested; macOS archive integrity and shared VSIX identity passed.

The matched Windows/macOS/VSIX set passed authenticated promotion against catalog 177/dataset 1.0.1 and remote hash verification, and was published in the private [v2.6.13 release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.13). Receipt: `release/verified-2.6.13.json`, verified at `2026-09-29T17:33:31.655Z`. Local test logs/proof are under `.test-runtime/release-2613-*`. No manual service deployment, service-code change or consent-record mutation was performed. The previously blocked superseded-installer cleanup remains outstanding.

### Released 2.6.14 — Automatic embedding and concise workflow

Commit `4a4cb165` passed both CI workflows and deployed automatically to catalog 179 / Workflow 1.0.38. Local full tests passed 956 with four optional environment skips; the package build repeated the same result. Authenticated delivery verified the Workflow, all twelve skill bodies and eight unique references against Git. The [implementation report](../Corrections/15_Implementation_Verification_HE.md) records the final parameter-description fix, per-file word limits and evidence.

The matched Windows/macOS/VSIX set is [published privately as v2.6.14](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.14), with receipt `release/verified-2.6.14.json` at `2026-09-30T07:45:51.832Z`. VSIX activation, tokenizer/WASM, Windows EXE version, Mac archive integrity and shared VSIX identity passed; remote asset digests match. Native Mac execution and paid agent-behavior acceptance are not claimed. Existing signed capability packages remain unchanged; core envelopes come from the updated client. Requested deletion of superseded local installers remains blocked by automatic approval review, including a single explicit-file attempt after promotion.

### Local existing-project upgrade — 2026-09-30 (not released)

Plan 17 is implemented locally: explicit in-place upgrade, compatibility admission gates, staged shell/registry/index adapters, targeted backups including deletions, and verified restoration after interruption. Derived system-source identity remains unchanged. Unassignable manual corrections/reviews hold only their source; search excludes it without vector deletion. All 18 historical Osmo projects were tested as isolated copies: 11 upgraded, four were unsupported, one lacked a registry, one was uninitialized, and one was current. Original-project file fingerprints were unchanged; no installer or service was published.

The [verification report](../Corrections/17_Implementation_Verification_HE.md) records the dedicated preservation/recovery suite, the full regression result, and native Windows VS Code extension-host activation, SQLite WAL backup and crash/restore evidence. Startup now reveals the upgrade panel and a notification with an Upgrade Project action. On 2026-10-01, the registered upgrade command completed against the live service on an isolated Osmo 13 copy after aligning the existing signed package set to 2.3.3. Visual checks confirmed the upgrade notice/button before the operation and normal project status after reload. Original files, 25 OCR decisions and 182 paid vector inputs were preserved. Normal post-upgrade embedding incurred 541,500 tokens; see the report. Physical button-click acceptance, native macOS verification and new installer publication are not claimed.

### Candidate 2.6.15 — 2026-10-01

The matched Windows EXE, macOS ZIP and VSIX were built with `npm run package:release`. Its full gate passed 1,001 tests, zero failures and four existing skips. VSIX isolated activation/tokenizer and macOS archive/shared-VSIX verification passed. A native Windows VS Code development host loaded the exact extracted candidate VSIX at version 2.6.15 on a separate upgraded Osmo 13 copy. The UI showed an initialized account/project and three registered sources. All 120 stored vectors, index generation and 47 historical job batches remained unchanged after activation; no new embedding batch was created. This is packaged-extension acceptance, not a clean EXE first-run or native Mac installation check.

Installer promotion initially stopped because the live service reported catalog 179 instead of the repository's 180. Render still showed deployed commit `4a4cb165`; no newer deployment was present. The service compatibility documentation and release version are pushed through the configured automatic deployment path; publication must wait for a fresh successful gate. Existing 2.6.14 installers remain published until then. Private evidence: `.test-runtime/release-2.6.15/` and the matching build/publish logs.
### Released 2.6.15 — Existing-project upgrade and retained embeddings

Commit `35c9038c` passed both CI workflows and the configured automatic deployment delivered catalog 180 / Workflow 1.0.39. The fresh authenticated promotion gate then passed, including signed capability catalog equality, EXE version, VSIX module/tokenizer checks and macOS archive/shared-VSIX verification. The matched set is [published privately as v2.6.15](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.15); receipt `release/verified-2.6.15.json` was recorded at `2026-09-30T23:15:18.401Z`. Remote sizes and SHA-256 digests match the verified local artifacts.

The earlier candidate blocker is resolved. Native Windows activation of the exact packaged extension preserved all 120 old Osmo 13 vectors and all 47 historical job batches through the final check, with no new embedding batch. Plan 16 and Plan 17 are included in this client. No new embeddings were purchased for this release acceptance. Clean EXE first-run and native macOS execution remain unverified; no manual service deployment was triggered. Superseded EXE/macOS ZIP/VSIX files were removed from `release/` and `release/candidates/`; GitHub release v2.6.14 was deleted after v2.6.15 was verified. Historical verification receipts, Git tags and independently versioned capability packages were retained.

### 2.6.16 — local Copilot RTL installer candidate (2026-10-01)

The owner retained NabiKAZ's Copilot-only RTL solution and deferred Claude RTL. The original extension used the wrong workbench checksum key, leaving a deliberate HTML injection inconsistent with VS Code's integrity metadata. The maintained editorlm.copilot-rtl 2.3.1 keeps upstream rendering unchanged, verifies every existing checksum, and updates only the known HTML patch's expected checksum. It rejects unrelated damage, retains all integrity entries and supports exact restoration with rollback. Both installers prepare while VS Code is closed, before creating/opening the profile, and install the bundled extension instead of the Marketplace copy. This is an intentional local customization, not native Microsoft RTL support. Manual changes or reapplication after a VS Code update require full exit/reopen; a window reload cannot refresh the main process's cached product metadata.

Verification: npm run package:release completed, with 1,008 tests passed, four existing optional skips and no failures. Six native-Mac packaging fixture tests passed. A separate copy of Windows VS Code 1.140.0 loaded the exact bundled RTL extension from an isolated user-data/extensions directory: all ten integrity entries matched, no corrupt notification or Unsupported title appeared, the RTL script loaded, and synthetic Hebrew/English/code paragraphs rendered rtl/ltr/ltr. The window screenshot was inspected. The main VSIX version, EXE product version, Mac archive integrity/shared VSIX, exact RTL VSIX, complete corresponding source and licenses, and equality with the native-tested extension were checked.

Artifacts are under release/candidates/; the independently versioned RTL package is under release/copilot-rtl/. Private verification output is under .test-runtime/copilot-rtl-2.6.16/ and output/copilot-rtl-release-2.6.16-final.log. Full EXE first-run on a clean machine, signed macOS behavior and native macOS execution remain unverified. No live user VS Code installation was changed, no Claude RTL extension was added, and no service deployment or installer publication was performed. The published 2.6.15 installer set is retained.


### 2.6.17 — local assistant-setup repair candidate (2026-10-01)

A stock Windows VS Code 1.140.0 copy reproduced `github.copilot-chat` being disabled in a fresh named profile without EditorLM or the RTL extension installed. This is an initial native Chat setup state, not evidence of a user disabling Copilot. The client now classifies it as pending provider setup, attempts the remaining selected assistants, and runs real local readiness checks for committed hosts even when the overall setup is partial. Ready host rows and panels remain available; the pending Copilot row opens native Chat setup explicitly. Cancellation preserves pending state; retry installs only pending providers. The overall installation is not marked complete while any provider remains pending, and integrity/ownership failures still use rollback.

Both installers also prepare the exact known Print 1.6.0 bundle to skip unregistered settings destinations. Its upstream settings copier read the current `print.alternateBrowser` namespace as an old setting and attempted to write the nonexistent `print.browser.useAlternate`. The correction checks identity and SHA-256, preserves the original, writes atomically, and leaves other versions untouched. Native VS Code can return an inspection object containing only `key` for an unregistered setting; the guard therefore checks the registered default, not merely the inspection object's existence. No Print package is redistributed by this change.

Verification: the 52-test focused setup run passed, including three-host install ordering, independent host checks, restart, retry, cancellation, native-command fallback and partial progress UI. Six macOS packaging fixture tests passed. Isolated native VS Code loaded the corrected Print without extension-host errors, showed distinct ready/pending rows, and opened the official Copilot sign-in dialog via the new helper; cancellation was also checked. Native UI host readiness rows were synthetic, with actual transaction/readiness behavior covered by the service tests. No assistant sign-in, paid model request or authenticated end-to-end installation was performed. Clean-machine EXE first-run and native macOS execution remain unverified.

`npm run package:release` completed with 1,014 tests passed, zero failures and four existing optional skips. Windows EXE product version, VSIX integrity/module equality, macOS archive integrity, shared VSIX identity and exact Print helper payload passed. The matched 2.6.17 EXE/macOS ZIP/VSIX set is in `release/candidates/`; superseded local 2.6.16 candidate binaries were removed. Private evidence: `.test-runtime/copilot-profile-disabled-20261001/pristine-result.json`, `.test-runtime/setup-fix-2.6.17/`, and `output/setup-fix-package-2.6.17-final.log`. The published 2.6.15 set is retained; no service deployment or installer publication is part of this repair.

### 2.6.18 — single setup review and existing-project handoff (2026-10-01)

The approved plan and native Trust preflight were committed first (`47c579e`). New-project folder handoff now prepares the existing resolved confirmation once without replaying choices or accepting automatically. Back/reload retain choices until approval; expired, foreign-account, wrong-folder and unavailable selections do not auto-start. Existing unapproved operations resume the same transaction. The existing-folder follow-up clears onboarding choices, preserves the selected project's settings and shows one notice; the existing upgrade/recovery gate takes precedence and no setup draft survives it. Ordinary opening and explicit Settings retain their existing paths. No project migration implementation was added.

Windows no longer writes or launches `WELCOME.md`. Its nonce-bound activation protocol checks the expected version, shared storage root and independently configured EditorLM profile id; `globalStorageUri` alone is shared across profiles and is insufficient. State reflects actual native Trust. Generic title-based foreground selection was removed; the wizard stays accessible for manual switching. macOS retains its existing file launch and schema-1 handshake. Project Trust and explicit installation consent remain required.

The earlier Hyper-V preflight used the unchanged 2.6.17 Trust module on VS Code 1.139.0 and verified only the native empty-window gate and persistence. Full new-installer acceptance through registration, selected assistant installation and local MCP checks under both empty-window Trust settings remains pending, as does native macOS acceptance. The prepared clean VM is a test handoff, not evidence of a completed installation. Installer publication was not requested or performed; the published 2.6.15 set remains protected until candidate promotion.

Verification: the final full test run passed 1,028 tests, with zero failures and four existing optional skips (1,032 total). Focused behavior checks covered duplicate ready events, obsolete confirmation tokens, account changes, cancellation, same-operation recovery, existing-folder handoff cleanup and upgrade precedence, exact empty-window launch arguments, and rejection of another version/profile's activation receipt. Installed VS Code source confirmed that extension global file storage is shared; the profile marker is validated separately through the existing profile-ownership helper. Evidence: `.test-runtime/plan18-package-2.6.18.log`, `plan18-existing.log` and `plan18-profile.log` in the same private runtime directory.

Packaging completed with `npm run package:release`: Windows EXE product version 2.6.18, VSIX CRC/manifest and changed-module equality, macOS ZIP CRC and executable launcher permissions, unchanged macOS launcher payload apart from its version, and byte-identical shared VSIX all passed. The matched set is in `release/candidates/`; superseded 2.6.17 candidate installers were deleted, while published 2.6.15 and capability packages remain. Hashes are recorded privately in `.test-runtime/plan18-release-verification.json`. `EditorLM-Clean` was restored to `Pre-EditorLM`, started, and received `C:/EditorLM-Test-Input/EditorLM-Setup-2.6.18.exe`; the console was opened for the owner's fresh installation and registration. This is a copied installer, not an installed/accepted client.

### 2.6.19 — Print lookup in a fresh named profile (2026-10-01)

The owner’s clean Hyper-V install of 2.6.18 stopped in supporting-extension preparation: Print installed successfully in the EditorLM profile but `--locate-extension` returned no directory. Installed VS Code 1.140.0 source shows that `locateExtension` calls `getInstalled()` without a profile resource, unlike profile-aware installation/listing. A native isolated CLI reproduction confirmed that the named profile lists `pdconsec.vscode-print@1.6.0` while locate exits zero with empty output when the default profile is empty. This failure precedes EditorLM activation and is unrelated to workspace Trust.

Both installers now resolve Print from the selected profile’s extension inventory. The shared helper honors an explicitly shared default extensions inventory and relative locations under portable/custom extension roots, verifies the registered version against the extension manifest, and refuses missing/ambiguous registrations or unsafe locations. Existing identity/SHA-256 checks, original-file backup and idempotent Print preparation remain intact. It never falls back to another installed version.

Verification before packaging: four focused tests passed; the exact native reproduction was repaired and a second run returned already-prepared. The extracted Windows installer function executed successfully under Windows PowerShell 5.1 against that isolated profile; the full script parsed and the macOS launcher passed Bash syntax validation. Private evidence: `.test-runtime/print-profile-repro.json`, `print-profile-fixed.json`, and `print-profile-powershell.ps1`. Native macOS execution and the full clean Windows installation remain pending.

`npm run package:release` completed: 1,030 tests passed, zero failed, four optional skips (1,034 total); all six native-macOS packaging fixture tests also passed. Windows EXE ProductVersion is 2.6.19. VSIX CRC/manifest, equality of all 175 bundled compiled modules, isolated extension loading, macOS ZIP CRC/executable permissions, exact shared VSIX and Print-helper payloads, and launcher/source equality all passed. The paired candidate set is in `release/candidates/`; superseded 2.6.18 candidates were removed, while published 2.6.15 and independently versioned capabilities remain. The running `EditorLM-Clean` VM received `C:/EditorLM-Test-Input/EditorLM-Setup-2.6.19.exe` without another reset. Build evidence and artifact hashes: `.test-runtime/print-location-2.6.19-package.log` and `print-location-2.6.19-verification.json`. Full native install acceptance and promotion/publication remain pending.

### 2.6.20 — Prepare Print before first activation (2026-10-01)

At the owner's request, the Hyper-V test uninstalled VS Code, Python, Tesseract and LibreOffice, preserved the guest Windows login/browser/projects, and moved EditorLM runtimes, editor profiles and download caches into private evidence storage. No checkpoint reset or Windows restart was used. A full 2.6.19 wizard run reinstalled the components and reached EditorLM sign-in, but the first extension-host log showed `print.browser.useAlternate` was written before the post-install patch ran. This is a distinct first-activation race, not the profile lookup failure repaired in 2.6.19.

Both installers now download Print through a CLI-only isolated data/extensions directory, prepare the exact known bundle there, and install a temporary locally prepared VSIX into the active profile. The original downloaded archive supplies all unchanged entries; only the known JavaScript and its original backup differ. The staging directory is deleted after installation; no Print archive is distributed in EditorLM. Profile registration and installed-byte checks remain in place. The Windows wizard status label now wraps within the available area above the progress bar so long LibreOffice/install messages remain readable.

The 2.6.20 build passed 1,031 tests with four optional skips; shared VSIX, 175 compiled modules, macOS payload/ZIP checks and six packaging fixtures passed. Its clean Hyper-V run stopped before Print: the LibreOffice mirror disconnected after a partial download, exposing missing retry/resume handling. Dismissing the old failure dialog also exposed an incorrect success completion page and exit code zero. The candidate was not promoted. Private build evidence is under `.test-runtime/print-first-activation-2.6.20-*`; VM evidence is under `%LOCALAPPDATA%/EditorLM/HyperV/ux-clean-2.6.20-20261001-172816/`.

### 2.6.21 — Interrupted downloads and truthful installer completion (2026-10-01)

Windows downloads now use at most three attempts, with 60-second response/read timeouts. Safe continuation requires the same strong ETag, `If-Range` and a consistent partial response; a full response replaces the partial file. The existing final signature/hash checks remain mandatory. Exhaustion produces a concise retry instruction. The wizard failure flag controls both its finished page and process exit code; a failed worker no longer triggers a second runtime-error dialog or false success. The progress label has more room for wrapping. Installer cleanup also closes editor groups emptied by its welcome-tab removal, leaving user tabs and the setup panel intact.

The local HTTP regression exercises a dropped connection followed by byte-exact resumption, a changed/full response requiring replacement, and exhaustion after exactly three attempts. Existing local-stream/progress checks also pass. A native fixture compiled from the same wizard code displayed the failure completion page without the duplicate runtime-error dialog and exited 1 for a worker failure of 23. No software was installed by that fixture. The guest software was cleaned again while preserving the Windows session for the final real-installer run. The paired 2.6.21 build passed 1,032 tests, zero failures and four optional skips (1,036 total). Archive checks verified all 175 included compiled modules, executable macOS launcher, exact helper payloads and identical shared VSIX. In the final Hyper-V run, LibreOffice disconnected again; the installer automatically retried and completed the pinned 374,906,880-byte download, then proceeded to installation. The long instruction wrapped visibly without clipping. The full software-clean Windows run reached sign-in and exited 0. All six installed extension manifests were valid, and the first extension-host log confirmed Print activation without errors. The visible sign-in page still had an empty editor split, motivating the next correction. The retained Windows session remained active from 15:15; the existing account was preserved. This was a software-clean test with targeted cache cleanup, not an OS reset. The unattended harness ran elevated, so standard-user UAC was not evaluated. New sign-in, subsequent agent setup and native macOS execution were not performed; installer publication has not occurred.

### 2.6.22 — Readable fresh-profile sign-in (2026-10-01)

The final visual check found that Print's walkthrough can leave an editor group that was already empty before welcome-tab cleanup. Cleanup now closes all empty groups only inside the validated empty installer window; it keeps nonempty tabs and the EditorLM panel. The final native Windows wizard ran as the existing interactive user without elevation, with fresh VS Code data/extensions and prerequisites retained from the complete software-clean 2.6.21 installation. It reached a readable full-width sign-in panel without the empty split, activation errors, corrupt-installation warnings or invalid-extension warnings, and exited 0. The Windows session and browser remained open; the existing used account was preserved and sign-in was left to the owner. No project shell was initialized in the development repository.

The paired build passed 1,032 tests, zero failures and four optional skips. Archive checks passed for the shared VSIX, all 175 included compiled modules, helper payloads, ZIP integrity and executable macOS launcher. The final 2.6.22 EXE/ZIP/VSIX are in `release/candidates/`; superseded local 2.6.19–2.6.21 candidate installers were deleted after acceptance. The published 2.6.15 set and independently versioned capability packages remain intact. Native macOS execution, fresh agent sign-in/setup and installer publication remain unverified/not performed. The full prerequisite installation was tested elevated in 2.6.21, so ordinary UAC prompts for a machine without prerequisites remain outside this run. Private results: `.test-runtime/ux-2.6.22-native-result.json`, `.test-runtime/print-location-2.6.22-verification.json`, and the earlier software-clean evidence under `%LOCALAPPDATA%/EditorLM/HyperV/ux-clean-2.6.21-20261001-174645/`.

### 2.6.23 — Existing-extension reuse and visible folder Trust (2026-10-01)

The owner's desktop 2.6.22 run failed after two minutes while force-reinstalling Print 1.6.0. Its VS Code CLI log (`20261001T212639/cli.log`) explicitly required restarting VS Code before reinstalling Print. The installed copy was the known original bundle, already registered in the EditorLM profile. This explains why a fresh Hyper-V profile passed while the desktop failed. The installer now prepares that registered matching version in place. Other local VSIX installs also reuse only a matching profile/version with all payload files equal to the packaged archive; changed/missing files still require installation. Windows explicitly captures CLI diagnostics.

The Trust request came from an active-account project in Restricted Mode. Its welcome page now has a prominent English/Hebrew notice explaining why Continue setup is disabled and an action opening native Folder Trust. Settings also explains the prerequisite. Native trust approval remains mandatory, refreshes the welcome state and retains the existing setup-resume behavior.

Verification: 1,038 passed tests, zero failures and four optional skips (1,042 total), plus six macOS packaging fixtures and shell syntax checks. Desktop execution of the actual reuse functions prepared Print once and then reused it; RTL, Email Reader, RTF and Office payloads matched and their install functions completed without launching reinstall processes. Browser rendering at a 570-by-750 viewport was visually inspected in English/Hebrew; the notice and disabled action fit, and clicking the Trust action emitted `manage-trust`. Native command routing, blocked setup and re-render after grant were behavior-tested. The matched Windows/macOS/VSIX 2.6.23 set passed archive checks, including 175 compiled modules and the new shared verifier. Private evidence: `.test-runtime/reinstall-trust-2.6.23-package.log`, `.test-runtime/desktop-print-reuse.log`, `.test-runtime/print-location-2.6.23-verification.json`, `output/playwright/trust-{en,he}.png`. Full 2.6.23 wizard rerun and native macOS execution remain pending; 2.6.22 is retained as the previously tested candidate and the published 2.6.15 set is unchanged. No installer publication occurred.

### 2.6.24 — RTL native Hebrew notifications (2026-10-01)

The bundled `editorlm.copilot-rtl` 2.3.2 renderer now applies RTL direction and right alignment to Hebrew notification text and custom-dialog messages, including an English product name at the start. Hebrew action labels keep the native buttons and callbacks. English and empty reused rows lose the RTL marker. Text/link mutations are batched per animation frame; Copilot direction settings do not disable native notice alignment. No Claude or Codex extension files are modified. Script-byte changes now trigger installer close/reopen even when workbench HTML and integrity metadata already match, so an existing window cannot silently retain the old renderer.

Visual and interaction verification used Edge with the production RTL script and the installed VS Code 1.140 workbench stylesheet. The pictured Claude guidance, a mixed EditorLM/Trust notice, Hebrew dialog title/detail, link/button callbacks, nested text updates, English row reuse, and unaffected unrelated text passed, including with Copilot direction set to `ltr`. The patch/installer targeted suite passed all 12 tests; six macOS packaging fixtures passed. Full paired-build results are recorded below. This browser fixture does not replace a native full-installer or macOS run; those remain pending. Evidence: `output/playwright/notification-rtl/result.png` and `.test-runtime/notification-rtl-2.6.24-package.log`. Published installers remain 2.6.15; no installer promotion was performed.

Paired release build passed 1,039 tests, zero failures and four optional skips (1,043 total). Windows EXE creation, shared VSIX identity, all 175 compiled modules, RTL 2.3.2 source bytes, ZIP integrity and macOS launcher permissions passed. The superseded unpromoted 2.6.23 candidate set was removed; 2.6.22 remains the last fully exercised native candidate and published 2.6.15 is retained. Artifact hashes are recorded privately in `.test-runtime/notification-rtl-2.6.24-verification.json`.

### 2.6.25 — Accurate installer wait instructions and measured text (2026-10-01)

The common waiting flag previously displayed Trust guidance and a fixed EditorLM-window caption during the earlier VS Code close wait. The close instruction was also published before checking whether Code was running. Explicit wait reasons now travel from the worker through the supervisor. A close request requires an actual window belonging to the targeted installation; background-only processes receive ordinary progress text, and no matching process returns without prompting. Trust remains dependent on the bound EditorLM activation state. The blue notice uses the corresponding instruction, measures wrapped text and fits oversized fonts to the available page space while retaining the log action. macOS requests Cmd+Q only while its targeted Code process exists.

A native Inno preview compiled from the real wizard code, with a synthetic worker that neither installs software nor saves consent, verified close/Trust/running/completion transitions. The initial 22-point fixture exposed an off-page log button via a test-only runtime assertion; the corrected run fitted the notice to 19 points, with the log button ending at 292 of 309 page units. Default 14-point notices also displayed fully. This is native presentation verification, not a full installation run. Private evidence is under `.test-runtime/waiting-screen-fixture/` and `waiting-notice-2.6.25-*` logs.

Final verification: the full suite passed 1,040 tests, zero failures and four optional skips (1,044 total). Earlier broad/recovery runs encountered intermittent Windows file-access errors in the unrelated automatic format-conversion test; the isolated rerun and final full run passed without changing conversion code. All installer-specific cases passed, including no Code process, another Code installation, background-only processes and window-to-background transitions. The resumed native preview completed close/Trust/running/finished transitions without the test-only layout assertion or clipped text. Six macOS packaging fixtures and shell syntax passed. The matched EXE/macOS ZIP/VSIX set, its 175 compiled modules and shared RTL payload were verified; hashes are in `.test-runtime/waiting-notice-2.6.25-verification.json`. Superseded unpromoted 2.6.24 artifacts were removed; 2.6.22 remains the last fully observed clean-installer candidate and published 2.6.15 is retained. Full installation of this candidate and native macOS execution remain pending; no installer promotion was performed.


### 2.6.26 — Print reuse across VS Code profiles (2026-10-01)

The owner's 2.6.25 desktop log identified a different repeat-install case: Print 1.6.0 was registered in the default profile while the newly recreated EditorLM profile had no extensions inventory. After downloading a temporary prepared VSIX, the installer tried to replace the shared Print directory. VS Code exhausted its rename retries after about two minutes with EPERM. Same-profile reuse in 2.6.23 could not cover that case.

Both installers now inspect existing Print registrations before staging a download. They prefer the selected profile, otherwise validate and prepare an existing stable registered copy, then use the native gallery CLI with its exact version and no force flag to attach it to EditorLM. The selected profile is verified afterwards. No profile inventory is edited directly. An already registered copy skips both staging and installation. Invalid registrations or unknown 1.6.0 code fail explicitly; a genuinely fresh installation retains the prepared-VSIX path. Other bundled-extension progress messages now distinguish verified reuse from actual installation.

Verification: all 1,043 tests passed, zero failed and four optional checks skipped (1,047 total); the focused Print suite passed all ten cases, including the macOS shell's reuse and error branches. Six macOS packaging fixtures and shell syntax passed. The actual desktop profile was repaired with VS Code's native CLI in about one second, preserving the Print code hash. The actual installer functions were then exercised with an isolated native VS Code profile and copied shared Print payload: the first run attached once, the second skipped installation, neither invoked staging, and both the code hash and modification time stayed unchanged. Evidence: `.test-runtime/print-cross-profile-live.log` and `.test-runtime/print-reuse-2.6.26-package.log`. Native macOS execution and a full 2.6.26 wizard run remain unverified; no installer publication was performed.


The matched 2.6.26 EXE/macOS ZIP/VSIX build completed. Archive verification checked the exact shared VSIX, all 175 compiled modules, shared helper bytes and macOS executable mode. Hashes are in `.test-runtime/print-reuse-2.6.26-verification.json`. The superseded unpromoted 2.6.25 installer set was removed; 2.6.22 remains the prior full-wizard reference and the published 2.6.15 set is preserved.

### 2.6.27 — Complete setup for an existing settings-only folder (2026-10-01)

The reported folder contained only current-format `PROJECT_SETTINGS.md` under `.editorlm`, alongside a root instruction file. Startup had treated `AGENTS.md` as initialization and created settings before managed-asset refresh failed. Setup subsequently rejected the missing capability state before loading the catalog, leaving no agents or completion action. Read-only inspection confirmed this structure; the user's folder was not modified. The owner's 2.6.26 supervisor log separately confirms successful native installation and activation, and the owner reports setup in a new folder works.

The fix prevents instruction-only folders from creating partial settings and offers a persistent localized **Complete setup** notice for the narrowly identified current-format settings-only case. Welcome and settings retain the warning; the button exposes choices with saved languages before the ordinary review and explicit approval. Transaction-bound settings snapshots, retained original settings and existing rollback protect cancellation, concurrent changes and retries. Other recorded or legacy states are not reset or migrated.

Focused verification passed 44 tests covering setup interaction, transaction behavior and draft handoff. The actual generated Hebrew pages were checked in Edge: the completion action revealed preserved Hebrew/French choices without installing; Review emitted the expected selection, and the welcome action requested setup. A 420-pixel welcome view retained RTL layout with no horizontal overflow. Private images are under `output/playwright/partial-setup/`. These are browser-rendered webview checks; a full 2.6.27 native installation and native macOS execution remain unverified.

Final verification: 1,046 tests passed, zero failed and four optional checks skipped (1,050 total). The first broad run exposed five outdated test-harness assumptions; the fixtures were updated for the project-map guard and partial-setup dependency, and the complete rerun passed. Six macOS packaging fixtures and shell syntax passed. `npm run package:release` produced the matched Windows EXE/macOS ZIP/VSIX candidate set; archive checks verified the shared VSIX, all 176 compiled modules and helper payloads. Evidence: `.test-runtime/partial-setup-2.6.27-package-final.log` and `.test-runtime/partial-setup-2.6.27-verification.json`. Superseded 2.6.22 installers were removed; 2.6.26 is retained as the latest observed full Windows installation, alongside the published 2.6.15 set. The 2.6.27 candidate remains unpublished pending native acceptance.

### 2.6.28 — Complete approved automatic and visual source processing (2026-10-01)

The owner-approved `Complete approved source processing` rule replaces `Wait for conversion`. It explicitly requires waiting for automatic processing and completing approved visual processing before returning control, while preserving the prohibition on bypassing queued/running conversion or OCR through original-file reads and the instruction to continue supported work on other sources. Draft and Embedding refer to the new rule name; the general approved-work rule is unchanged. The historical proposed workflow remains intact, with the approved amendment recorded separately in the existing guidance validation fixtures. Workflow 1.0.40, Draft 1.0.33, Embedding 1.0.24 and catalog 181 are prepared locally. Pre-existing medical activation-description edits remain outside this release commit.

Verification: `npm run package:release` completed using installed build tools and offline npm. All 1,046 tests passed, zero failed and four optional checks skipped (1,050 total); six macOS packaging fixture tests also passed. The matched Windows EXE/macOS ZIP/VSIX 2.6.28 set passed archive checks, exact shared-VSIX comparison and byte comparison of all 176 distributable compiled modules. Evidence: `.test-runtime/source-processing-2.6.28-package.log` and `.test-runtime/source-processing-2.6.28-verification.json`. The unpromoted 2.6.27 trio was removed; published 2.6.15 and the last observed full Windows installation candidate 2.6.26 are retained.

No fresh native Windows/macOS installation or live-agent continuation was tested. Managed workflow bodies remain server-side; repackaging does not activate the amended rule. Service deployment and installer promotion were not performed.


### 2.6.29 — Leave model selection to the user and agent host (2026-10-02)

Project initialization no longer creates `.codex/config.toml` with a fixed model and reasoning level. Existing user-authored settings are preserved during initialization and workflow reset. The production audit found no equivalent model defaults for Claude Code or Copilot; the development guide now explicitly prohibits defaults for every agent host. Existing initialization and preservation tests were updated, and the removed Codex branch's literal exception was deleted. No existing user project was repaired or migrated; Osmo 19 and 20 were excluded at the owner's request.

Verification: 1,046 tests passed, zero failed and four optional checks skipped (1,050 total); all six macOS packaging fixtures passed. The matched Windows EXE/macOS ZIP/VSIX set passed archive verification, exact shared-VSIX comparison and byte comparison of all 176 compiled modules; the packaged initializer contains no model defaults. Evidence: `.test-runtime/no-model-defaults-2.6.29-package.log` and `.test-runtime/no-model-defaults-2.6.29-verification.json`. No fresh native Windows/macOS installation or live-agent model-switch/continuation check was performed. Publication and live service status are recorded below. The earlier 2.6.28 commit supplies the approved processing continuation rule in catalog 181; publishing the client alone does not deploy that server-side rule.


Publication: at the owner's explicit direction to publish now and leave live experimentation to them, `npm run upload:installers` published the matched 2.6.29 set in the private Downloads repository. `release/verified-2.6.29.json` records build/archive/hash verification and explicitly marks authenticated-catalog and native checks as unperformed; it does not assert the normal live-promotion gate passed. GitHub asset sizes and SHA-256 digests match all three local files. Installers are directly under `release/`; superseded 2.6.15, 2.6.26 and 2.6.28 installers, the superseded Copilot RTL 2.3.1 VSIX and duplicate 2.6.29 candidates were deleted. Required current component packages and historical verification records remain. Both CI workflows passed for `478d3fab`; the GitHub deployment controller remains intentionally disabled, with native Render auto-deployment responsible for publishing the managed service.


Managed-service completion: native Render deployment `dep-davcp50jo6nc738eq02g` of `0a90a68b1e77901fe786eb4306027f00a4bbcc46` succeeded (GitHub deployment 6795317018, 2026-10-01 21:12:22 UTC). A subsequent `/healthz` read returned `ok`, catalog 181 and dataset 1.0.1. The approved automatic/visual processing rule is now deployed. No manual deployment, deployment-setting change or user-project repair was performed. Authenticated content delivery and live-agent behavior remain owner acceptance checks. Local `release/` contains only the current 2.6.29 installer trio; independently versioned component packages and verification records remain.

### 2.6.30 — Word review without duplicate viewing sessions (2026-10-02)

The Osmo 17 run issued eight explicit Word viewing requests during render-only repair/review, plus one editor file-open request. Each viewer created another Word application. The recorded viewing timeout killed the PowerShell worker but left Word alive. The original Heading1 failure occurred before viewing, and template preparation did not open Word. A dedicated reproduction with the checkpoint code created two extra Word processes from two requests; the second timed out. The eight original windows cannot individually be reconstructed from the recorded logs.

Preparation and render-only now default to no viewing across MCP, the bridge/service and the Python CLI. Failed structural/template validation never opens an intermediate even when viewing was requested. Explicit viewing serializes requests and activates the exact existing document through native Word windows, without depending on delayed ROT registration; a busy matching document returns a reason instead of opening another copy. New viewers become visible only after opening succeeds. Creation, rendering and viewing record the one unambiguous new Word PID and creation time; failure/timeout cleanup targets only that owned identity, waits for exit, and preserves pre-existing instances and successful viewer handoffs. Viewing failures preserve the saved deliverable and original diagnostic.

Generated style references now resolve to existing same-type template styles by name, including localized heading IDs and Word's NormalWeb body style. Header/footer style IDs are normalized without changing their directionality/content. Strict template comparison remains: a native simple-conversion test resolved its style errors and passed structure/directionality, but Word's header/footer/section changes were still rejected. This release does not claim that all native conversions preserve arbitrary templates; the existing editable-template route remains available. No user-project managed tools or originals were modified.

Native Windows checks passed: eight explicit opens kept one test document in one Word process; eight real Word PDF exports and PDFium renders opened no viewer and left no extra process; an injected automation timeout and a failed open removed their owned processes; a blocked existing document produced no duplicate. The baseline Word process was preserved throughout. Evidence: `.test-runtime/word-lifecycle-live/*-report.json`. All 1,047 automated tests passed, zero failed and four optional checks skipped (1,051 total); five lifecycle/style Python regression checks are included. Six macOS packaging fixtures passed. Initial full-suite failures were the two approved-guidance snapshots, updated using the bounded Word-viewing amendment fixture; the complete rerun passed. Native Mac execution and a clean Windows installer run remain unverified.

Finalize 1.0.36 and catalog 182 carry the one-final-opening rule. The pre-update checkpoint includes the owner's existing medical-classification activation-description change, versioned as 1.1.43 for publication. Build/archive verification and publication are recorded below when complete.


Build/archive verification: `npm run package:release` produced the matched Windows EXE/macOS ZIP/VSIX 2.6.30 set. Isolated VSIX loading/tokenizer execution, macOS archive integrity/executable mode/exact shared VSIX, all 176 distributable compiled modules, both live-tested Word Python tools and Windows EXE product version passed. Evidence and artifact SHA-256 hashes: `.test-runtime/word-lifecycle-2.6.30-verification.json`; full build log: `.test-runtime/word-lifecycle-2.6.30-package-final.log`. No installer promotion is claimed at this checkpoint; published 2.6.29 remains retained until promotion.


Publication: both CI workflows passed for `bf56dbbdb93eaf19cb6cdd1784b6a4984fc7325c`. Native Render auto-deployment succeeded (GitHub deployment 6797104086); health returned `ok`, catalog 182 and dataset 1.0.1. `npm run publish:installers -- --project <open Osmo project>` passed fresh service health and authenticated signed-catalog checks, artifact verification and remote size/SHA-256 checks, then published the matched 2.6.30 set in the private Downloads repository. The fresh proof is `release/verified-2.6.30.json`; publication log and full record are under `.test-runtime/word-lifecycle-2.6.30-*`. After promotion, the three 2.6.29 installers and duplicate 2.6.30 candidate files were deleted. Only the 2.6.30 installer trio remains directly under `release/`; required independently versioned component packages and historical verification records were preserved. No manual/duplicate service deployment, user-project upgrade or native Mac installation was performed.

### 2.6.31 — Retry Windows upgrade-journal replacement (2026-10-02)

The owner's Thesis upgrade failed with EPERM while renaming a staged migration journal over journal.json. Migration writes now reuse the durable atomic replacement helper, including bounded Windows retries for EPERM, EACCES and EBUSY. The live file is never truncated or removed as a fallback. Binary transaction content is preserved, and temporary files are cleaned after failure. A transient lock may originate from a reader or scanner; Dropbox involvement is unproven.

TypeScript compilation and the paired-build test suite passed: 1,048 passed, zero failed, four optional skips (1,052 total). The regression checks successful retry, preservation after retry exhaustion and temporary-file cleanup. The original Thesis project was not restored or upgraded by this release work. Release and native verification results follow after packaging.
Paired EXE/macOS ZIP/VSIX 2.6.31 built successfully. The packaged extension passed native Windows file-lock checks: a short-lived open handle was retried; an explicitly held lock exhausted retries while preserving the current journal and cleaning staging; writing succeeded after release. Native VS Code CLI installation into the existing EditorLM profile succeeded. macOS archive integrity, executable mode and shared VSIX identity passed; native Mac execution and a full Windows installer run were not performed. Private evidence: `.test-runtime/journal-lock-live.log` and `journal-lock-2.6.31-package.log`.

Publication: fresh authenticated catalog/service checks and matched artifact verification passed. The private Downloads repository now publishes the paired 2.6.31 installers at https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.31. Receipt: release/verified-2.6.31.json. Superseded installers and duplicate candidates were removed after promotion; independently versioned capability packages and historical receipts were retained.

### 2.6.32 — Version-bound Codex queue workaround (2026-10-02)

The temporary Windows workaround applies only to openai.chatgpt 26.930.21537 and the two verified bundle hashes. It returns a serializable send-lock release response and reconciles accepted messages before attempting another send lock. Other versions and unknown builds are skipped; retirement after a verified upstream fix is recorded in Future Plans.

The paired release build passed 1,056 tests, zero failures and four optional skips. An initial source-registry temporary-directory cleanup failure passed individually and in the complete rerun. Exact original Codex bundle checks passed fresh/repeated application, partial prior patch, safe preflight, competing-window lock and future-version exclusion. Native Windows VS Code installation into the EditorLM profile succeeded. VSIX isolated loading/tokenizer and macOS archive integrity, executable mode and shared VSIX identity passed. Native Mac execution and a full Windows EXE installation were not performed. CI passed for 3567b31ac1d8c05baba250456ae538cdd8fd11b6.

Fresh service health and authenticated catalog checks passed; the matched installer set was published in the private Downloads repository at https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.32. Receipt: release/verified-2.6.32.json. Superseded local 2.6.31 installers and duplicate candidates were removed after promotion; capability packages and historical receipts were retained. Private logs: .test-runtime/release-2.6.32-retry.log and publish-2.6.32.log.

### 2.6.33 — Generic Hebrew pleading template and Copilot input correction (2026-10-02)

The signed medical.il-disability 2.3.4 package includes normal Hebrew and court-pleading DOTX templates under .editorlm/law/templates/. The owner approved copying the Kolodny template and replacing personal/office details with placeholders; identifying author/company metadata was also removed. The original was preserved. Native Word opened and rendered the generic template; its single page was visually inspected. ZIP integrity, personal-detail scan, package signatures and exact packaged template bytes passed. The Finalize reference/catalog advanced to 1.0.37/183.

Copilot RTL 2.3.3 removes CSS changes to Monaco input direction/alignment and transitions, which moved rendered Hebrew independently of the caret. Rendered output and Hebrew notices retain RTL presentation. The installed Windows script matches the verified source and requires reopening VS Code. Interactive caret/selection acceptance after reopening remains a user check.

The paired build passed 1,056 tests, zero failures and four optional skips. Approved guidance fixtures and historical medical fixtures were updated after initial failures; the release inventory verifier recognizes medical 2.3.4 without changing historical reset SQL. The affected 58 tests and 11 baseline checks passed. VSIX isolated loading/tokenizer, Windows EXE version, six macOS packaging fixtures and archive integrity/executable/shared-VSIX identity passed. Both EditorLM and RTL VSIX installation into the existing EditorLM profile succeeded. Native macOS execution and a full Windows EXE install were not performed.

CI passed for 87d984fcac8d843a032d827394a8410f1723566f (accounts) and 1064b898ad398ecbb63d39d7a35c832515079ae9 (service). Native Render deployment 6805978393 succeeded; live health returned catalog 183/dataset 1.0.1. Medical 2.3.4 was published through verified signed SQL and its exact stored payload hash checked. The official publish:installers flow passed fresh authenticated catalog/artifact checks and uploaded the matched private 2.6.33 set: https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.33. Receipt: release/verified-2.6.33.json. Superseded local 2.6.32 installers and duplicate candidates were removed after promotion; independently versioned components and historical receipts were preserved. Private logs: .test-runtime/release-2.6.33-retry.log and publish-2.6.33.log.

At the owner's request, the Kolodny root debug.log and EDITORLM_MAINTENANCE.md were moved intact to .test-runtime/kolodny-maintenance-2026-10-02 in the development repository; hashes were preserved. They are private operator records and are excluded from distribution.

### Billing production schema foundation — 2026-10-03 (Israel time)

The owner identified the 2.6.33 presentation environment and reported working login, semantic search and the intended managed action before the update. The rehearsed forward-only `billing-plans-001` update was applied after verifying a fresh encrypted backup, the live baseline and the exact rehearsed SQL. Completion was recorded at 2026-10-02 22:17:17 UTC. All 54 existing tables/sequences retained their data, excluding only the added configuration fields from comparison; the old account RPC and ACL were unchanged. The resulting structure matches the restored rehearsal. Legacy access remains enabled, website trial mode is off and no plans are assigned. Read-only checks confirmed account RPC access, skill eligibility, capability transport and 28 release rows for the presentation account; both health endpoints returned HTTP 200.

A native post-update 2.6.33 check remains pending before the next service rollout. No service deployment, main push, website activation or installer publication occurred in this schema segment. Free-trial release gates remain open. Detailed evidence and presentation identifiers are private; see Billing document 03 for the deployment record.

### Billing service rollout with legacy access retained — 2026-10-03

The owner confirmed the native 2.6.33 post-schema rehearsal passed. PR 13 merged as `839e43243731fe540d720a12a438af0217701c21` after both CI jobs passed on `beb8bf2c05d249de9ad663831550ba0f6332be03`; executable contents were checked equal. Render account-service deployment `dep-db02vr3ncjis73898ogg` is Live at the tested commit. Eight HTTP probes passed, covering health, source-matching CSS, legacy/new input validation, foreign-Origin rejection, anonymous admin rejection and intentionally unavailable website sign-in. They do not prove a successful live login.

Embedding gateway version 15 is ACTIVE with JWT verification retained, bundle SHA-256 `46ce47f1b8ee6b908bf70fa2972a063afa7c0b6025ab4d71193be7105530fedb`; anonymous calls return 401. Both service health endpoints return 200. Legacy fallback remains enabled, web trial mode is off and there are no plan assignments. The owner subsequently confirmed the presentation project works on 2.6.33 after the service rollout. A live denied-entitlement check, legal publication, CAPTCHA/email setup, maintenance and 2.6.34 installer acceptance remain open. No installer was published or presentation client updated. See Billing document 05 for scope and evidence.

## 2.6.35 optional macOS LibreOffice and approval helper — 3 October 2026

At the owner's approval, Mac setup can continue without LibreOffice, either by
explicit choice or after a failed attempt. The final native window reports the
PDF limitation and directs the user to retry setup. Download integrity and app
signature checks still precede copying; the pinned 26.8.0 URLs use the official
archive host. Other dependency/activation failures remain fatal. Successful
retry clears the persistent warning. The ZIP includes a one-command approval
helper using the existing Developer ID pair and notarytool Keychain profile;
it builds, signs, explicitly submits to Apple, staples, validates and assesses
Gatekeeper without receiving passwords or publishing the installer.

Verification: the offline paired release build passed 1,066 tests, zero failures
and four optional skips. Eight native packaging/helper fixtures passed, including
actual Bash execution for skip, download failure, hash/signature failure,
administrator denial, successful installation and existing-renderer recovery.
Shell syntax, archive integrity/executable mode/shared VSIX, exact native helper
and Swift payload, and all 178 packaged compiled modules passed. Private logs
and SHA-256 hashes: `.test-runtime/macos-optional-2.6.35-package.log` and
`.test-runtime/macos-optional-2.6.35-verification.json`.

The owner supplied successful native 2.6.33 signing, Apple Accepted,
stapling/validation and Gatekeeper output on M5/Tahoe 26.5, followed by a
LibreOffice connection failure during installation. That is partial prior-version
evidence. Changed 2.6.35 native Swift/UI/installation, clean-install completion
and Intel acceptance remain unverified. The matched Windows/Mac/VSIX candidate
is local only; no installer promotion/upload, service deployment or user-project
upgrade was performed. The published 2.6.33 set is retained.

Owner-requested transfer: the verified 2.6.35 matched trio was uploaded to the
private Downloads repository as draft `mac-test-2.6.35`, titled
“EditorLM 2.6.35 - Mac installation test”. GitHub asset sizes and SHA-256 values
match the local verification record for all three files. This owner-accessible
draft is for Mac transfer/testing only: no release promotion, service deployment,
visibility change or Billing/native installation acceptance was performed.
Private remote evidence: `.test-runtime/macos-candidate-2.6.35-remote.json`.

## 2.6.36 Mac permission guidance and bounded local bridge sockets — 3 October 2026

Approved Mac fixes: setup probes app-directory write permission before RTL
preparation. EPERM/EACCES opens System Settings and explains App Management
in Hebrew or English, offering Retry or Close setup; cancellation retains an
actionable native final window. Other errors remain fatal. No permission is
automatically granted and no checksum/signature protection is disabled.

The Mac screenshot showed installer activation failing on a 117-byte local
socket path, despite opening the sign-in page. Unix bridges now use unique
private 0700 directories under /tmp, check the resolved UTF-8 path byte limit,
and clean sockets/directories on shutdown or failed startup. Windows named
pipes, registry descriptors and authentication remain unchanged.

Nine native packaging/helper fixtures passed, including actual Bash permission
retry/cancel, unrelated write errors and Hebrew guidance. The focused bridge,
registry and Mac-runtime suite passed eight checks with its native Unix connection
check skipped on Windows. Full final release testing passed 1,072 tests, zero
failures and five skips. The first broad run had a transient Windows access
failure in unchanged automatic conversion and an obsolete Mac ASCII-only
assertion; conversion passed alone, the Mac assertion was updated to permit
UTF-8 guidance, and the full rerun passed. Shared VSIX, native payload bytes,
macOS archive/executable mode and all 179 packaged compiled modules passed.
Private logs/hashes: `.test-runtime/macos-permission-2.6.36-*`.

The matched 2.6.36 trio was uploaded as owner-accessible draft `mac-test-2.6.36`
in the private Downloads repository. Remote sizes and SHA-256 match all three
local candidates. No installer promotion, service deployment, visibility change
or project upgrade was performed. The published 2.6.33 set is retained.

Owner evidence for 2.6.35 confirms signing/notarization/stapling/Gatekeeper,
LibreOffice skip and progress after enabling App Management. It does not confirm
completed activation: the later screenshot shows the failed local socket. The
owner subsequently reopened two VS Code icons without warnings; their paths
remain to be identified before attributing the old integrity warning to caching.
Changed 2.6.36 native UI, permission retry, successful activation/local connection
and clean Mac/Intel acceptance remain open. Billing registration acceptance is
separate and is not claimed.

## 2.6.36 paired installer publication — 3 October 2026

At the owner's explicit request, the complete existing workspace changes were committed on `codex/billing` in `689c466`: the Word corrections draft and its index entry, Hyper-V test controls, account-reset response parsing, and billing acceptance status. The changed PowerShell scripts passed parser checks; no destructive VM or account-reset operation was executed for this verification. Five existing installer-publication regression tests passed.

`npm run publish:installers -- --project <open presentation project>` completed successfully. Its fresh authenticated live catalog check confirmed catalog revision 183, dataset 1.0.1 and all six expected signed capability releases. VSIX isolated loading/tokenizer, Windows product version, and macOS archive integrity/executable/shared-VSIX checks passed. Receipt: `release/verified-2.6.36.json`, verified at 2026-10-03T10:42:48.557Z. Remote size and SHA-256 checks confirmed the exact Windows EXE, macOS ZIP and VSIX trio. The private Downloads prerelease is published, not a draft: https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.36 . Repository visibility was checked and remains private.

The superseded local 2.6.33 installer trio was removed only after successful publication; capability packages and historical verification receipts were preserved. No product rebuild, source push to main, or service deployment was needed for this publication. Native clean Windows/Mac acceptance, new-user trial registration, the requested administrator access correction and authorized test-account deletion remain outstanding; publication does not claim these checks or changes complete.
## Codex 26.930 family queue compatibility — 3 October 2026 (not yet packaged)

The owner explicitly approved all 26.930 sub-versions and will follow the OpenAI upstream fix. The runtime now checks the Windows 26.930 family instead of an exact-version or whole-bundle hash allowlist. It discovers the current webview asset by its queue anchor and validates unique anchors plus required queue-method structure before modifying either file. Other families, mismatched vendor manifests, incompatible code and ambiguous assets remain untouched. An extension-registration event arriving during an active check now triggers a subsequent check; the regression failed before this change and passed afterward.

Compilation and 30 targeted queue, agent-setup and installer-selection checks passed. Isolated copies of actual 26.930.21537 and 26.930.31730 vendor bundles passed preflight refusal, complete application, JavaScript parsing, idempotence and reinstall recovery; their patched hashes matched the independently computed expected results. Eleven probes of the extracted 26.930.31730 queue coordinator reproduced accepted-message stalls before the fix and checked recovery, preservation of unconfirmed messages, follower restrictions and a distinct receipt identifier. Two release-handler cases verified JSON acknowledgement and unchanged sent/unsent arguments. Private evidence: `.test-runtime/codex-family-regression.log`, `.test-runtime/queue-build-copy-results.json`, `.test-runtime/queue-31730-results.json`.

No installed Codex bundle was modified. This is source-level verification, not a live Hyper-V conversation acceptance result. The published EditorLM 2.6.36 installers still contain the previous exact-version workaround. The next matched Windows/macOS release must include this change; publication remains deferred until the parallel administrator dashboard is ready.

## Administrator dashboard and paired 2.6.37 publication — 3 October 2026

Dashboard source was committed separately (`30b44dfe`) from the Codex 26.930 family workaround (`c14bcb9c`). PR 21 merged as `4da3a3a72a9a89aaefd48d648da6083a1f2e30bd` after green CI 37120871904. Local checks passed: 152 account-service tests; 29 focused TypeScript checks; 1,083 full extension tests, five skips, no failures; 142 PostgreSQL groups, 22 reset groups and 26 real Auth groups. Claude's reported cloud failures did not recur locally; their cause was not proven by a before/after cloud comparison.

A fresh encrypted production export at 11:48 UTC was restored in an isolated database. Administrator access 014 and read-only dashboard 015 passed rollback/replay, MFA/member boundaries and four-account balance parity. Both function-only updates committed at 11:56:53 UTC through the supported Supabase Management API query command after confirming the postgres session identity. In-transaction guards preserved records, sequences, the legacy account RPC and expected structure. A post-commit array ordering assertion was resolved by canonical sorting and readback; the production transaction was not repeated. The temporary restored cluster was stopped and its plaintext data removed; encrypted backup and private receipts remain.

Render account deployment `dep-db0erts9v7es73b4i5s0` is Live at the merged commit. Automatic account deployment was already Off; only one manual deploy was triggered, with no embedding-gateway change. Live browser acceptance verified the MFA boundary, the four-account dashboard, three non-admin counter population, a 2,000,000-token balance matching the existing account-plan page, and permanent administrator display without a trial deadline. The owner confirmed the dashboard works. A production non-admin browser 403 remains unverified; local HTTP/SQL and restored-production-copy refusal passed. Final visual inspection identified a Hebrew-only metric alignment issue; its focused stylesheet correction is tracked with this release record.

The paired Windows EXE, macOS ZIP and VSIX 2.6.37 passed fresh authenticated catalog verification (revision 183, dataset 1.0.1, six signed capabilities), isolated VSIX loading, Windows version and Mac archive/shared-VSIX checks. Published private prerelease: https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.37 . Receipt `release/verified-2.6.37.json` at 12:00:08.917 UTC; remote sizes and SHA-256 match. Superseded local 2.6.36 installers were removed after publication; capability packages and old receipts remain. This release includes the one-hour setup activation and all-26.930 queue workaround. The owner confirmed the Hyper-V app works, without identifying an upgrade to 2.6.37. Native Mac, new-installer completion, live queue and desktop admin-button acceptance remain separate checks.

The enabled trial-maintenance schedule executed successfully in run 37116382901 (10:25:39–10:25:53 UTC), with healthy status and zero pending/failure counters. Actual expiration work and failure-notification delivery were not exercised.



### Windows optional LibreOffice candidate 2.6.38 — 2026-10-03

Windows full setup and runtime repair now continue after LibreOffice download, integrity/signature, elevation or MSI failure. Rejected bytes are never executed. The reason remains in the installation log; a local warning records the PDF-export limitation and retry direction and remains on the wizard's finished page. A successful retry or reuse clears it. LibreOffice packages are not bundled; that decision is deferred by the owner until downloads are available.

The matched Windows EXE, unsigned macOS ZIP and shared VSIX were built locally as 2.6.38 candidates. The release suite passed 1,084 tests with five skips. An earlier full run hit a transient XLSX file-access failure; the isolated test and repeated full gate passed. Inno compilation, VSIX validation and macOS archive/shared-VSIX identity passed. Native Hyper-V installation, native Mac execution and publication remain pending. Evidence: .test-runtime/package-2.6.38.log and .test-runtime/package-windows-2.6.38.log. Published 2.6.37 remains retained.


### Bundled third-party installer candidates 2.6.39 — 2026-10-03

At the owner's request, LibreOffice was downloaded for Windows x64 and macOS Intel/Apple Silicon, and Pandoc for the same three targets; Print's original Marketplace VSIX was downloaded too. Stalled official-host transfers were replaced by completed init7 mirror downloads and all LibreOffice files matched the already pinned SHA-256 values. The Windows MSI has a valid The Document Foundation signature. Print 1.6.0 was confirmed as the latest Marketplace version; original license/attribution and source pointers are included. Mac signatures still require native execution. Download sizes/hashes: .test-runtime/third-party-downloads-2.6.39.json.

The full release gate passed 1,084 tests with five skips; nine native-packaging fixture tests passed. Production Windows Pandoc extracted and executed in an isolated fixture with download forbidden and retained the original archive. The actual Print VSIX prepared without a Marketplace cache and retained source bytes/license. Bundled MSI scenarios reject corrupt bytes without executing or downloading them; Mac scenarios cover bundled reuse and hash rejection. Inno compilation, shared VSIX validation and macOS archive/embedded-package checks passed. Local candidates: Windows EXE 432,170,092 bytes; macOS ZIP 712,553,078 bytes; shared VSIX 19,998,374 bytes. Both platform packages contain the same VSIX. Native Hyper-V installation and native Mac installation/signing remain unverified. The owner explicitly asked not to publish; no upload, promotion or deployment was performed. Previously published 2.6.37 remains retained. Evidence: .test-runtime/package-2.6.39.log, .test-runtime/package-windows-2.6.39.log and .test-runtime/check-bundled-print.py.
## Public landing page and canonical website domain — 3 October 2026

PR 24 published the English landing page and shared account-site branding as `3b7fad94011a0e6bdd561bb71e424b3f07aaf018` after green CI 37127294404. PR 25 added the owner-approved apex domain and app-homepage redirect as `f333dfeee7a3534c0d6f9d6fce43b22d1a0d0e70` after green CI 37127821452. Render account deploy `dep-db0glb49v7es73bbvl6g` reached Live. Auto-deploy was Off; the exact tested main commits were deployed manually. No database or embedding-gateway change was needed.

The owner approved the displayed additional $0.25/month domain charge. Cloudflare DNS-only apex/www records target the existing account service; Render issued certificates. At 14:03:51 UTC, 13 live HTTP checks passed: apex landing, assets and legal pages; app root 308 to apex; www 301 to apex; apex account/sign-in 307 to the app origin; downloads to the now-owner-public Downloads repository; health; and anonymous account/admin refusal. Apex/www checks used an address independently confirmed by Cloudflare and Google DNS, retaining full TLS hostname verification, because the local resolver still returned its previous negative answer. Ordinary local-browser access awaits DNS propagation; it is not claimed verified. Private receipt: `.test-runtime/landing-live-checks/results.json`.

All 155 account-service tests passed, and the CI gate covered compile, account/database/reset/Auth and runtime contracts. Desktop landing preview was inspected; mobile-width DOM overflow checks passed, but mobile screenshot capture was unavailable. The owner's follow-up removes standalone trial-registration calls to action: the primary button is "Download EditorLM for free", and the copy explains registration from the app after installation. Existing-user sign-in remains available. Website changes do not require a new installer.

## Landing page: agent choice and illustrated document workflows — 3 October 2026

The owner requested a concise marketing page that presents Codex, Claude Code and GitHub Copilot as choices, with Gemini identified as a model available through Copilot. Codex-only descriptions were replaced throughout the landing page. Four original inline SVG illustrations show documents/chapters/versions, merging and splitting, side-by-side reading, and manual or AI-assisted editing. Short headlines and colored agent badges replace long explanatory paragraphs. Download-first trial onboarding and existing sign-in/account links remain intact.

Validation: all 155 existing account-service tests passed after the final HTML/CSS edits. Browser DOM checks confirmed all four illustrations and agent labels at desktop and 390px iframe widths; document and card scroll widths matched their client widths. Screenshot capture timed out, so pixel-level visual acceptance is not claimed. No external images, scripts, authentication, database, or installer changes were introduced.

### Owner-requested direct native Mac installer download — 2026-10-03

The owner supplied the signed 2.6.39 PKG and requested a direct public website download. Its SHA-256 matches the signing receipt: `4ec1bacf966952236a74b1162701d95e011d67c1f4a4a1070cbaffe32805e773`; size 697,011,735 bytes. The receipt reports signed/notarized true and nativeInstallationTested false. The shared VSIX digest matches the 2.6.39 candidate. This supplemental native artifact is published separately at `native-macos-2.6.39`, without promoting or replacing the verified matched installer set. Windows retains published 2.6.37. Platform-specific website buttons redirect directly to the EXE/PKG files; configuration rejects release-list links and incompatible file types. Website deployment uses the existing main/CI path. Native installation acceptance remains unverified.


### Short group registration codes — 2026-10-03

The owner approved six-character group codes using `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (31 symbols; 887,503,681 combinations). New codes use cryptographic randomness; short-code input accepts lowercase. Previously issued long codes keep their original case-sensitive hash and remain usable. Only hashes reach business tables. The existing unique `code_hash` constraint prevents collisions; a confirmed constraint collision generates a fresh code and review, while uncertain outcomes preserve the original code/action for retry. No schema changes or data rewrite were performed.

Group-code preview, activation and transfer share persistent counters: 10 checks per verified account per 15 minutes and 300 checks globally per hour. Malformed and unsuccessful checks consume the budget, including concurrent requests and new browser sessions; ordinary login without a group code remains available. The website reports HTTP 429 with a retry delay. CAPTCHA, email verification, expiry, revocation and redemption limits remain in force.

Local verification: account-service unit/route suite and Python compilation. Deployment and live new-group registration are still pending; this entry does not claim production acceptance.


Live deployment acceptance: PR 29 merged as `0eba3d5c07c0ae1e7ecbeb32091fe40b2a0b91dc` after both CI jobs passed (run `37150271206`, including real PostgreSQL/Auth acceptance). Render Auto-Deploy was confirmed Off, so one explicit deployment of that exact commit was performed: `dep-db0m2qvavr4c738b89lg`, Live, duration 52.2 seconds, initiated on 2026-10-03 at 23:11:23 Asia/Jerusalem. No duplicate deployment or hosting configuration change was made. Five live HTTP checks passed: health, sign-in redirect, updated group input, stylesheet and anonymous-account refusal. The authenticated administrator group-creation preview returned successfully and was cancelled without confirming or creating a group. Its hidden code was redacted by browser tooling, so the live generated value was not independently inspected; generation and normalization are covered by the verified automated tests. No production group redemption, token grant, plan transfer or user-data change was performed. Private receipts and a deployment screenshot are under `.test-runtime/`.


### Account plan-change entry — 2026-10-03

Approved by the owner: an existing signed-in user opens **Change plan** from My Account, enters a group code, reviews current/proposed plan access and approves the transfer. The code-entry page and confirmation reuse the account website's shared layout, stylesheet and transfer/consent view. Current scope is group codes only; paid-plan selection remains future work. The existing transfer contract preserves trial dates and credit, adds no token grant and requires an active transferable trial. Administrator access is separate from trial plans.

The signed-in flow stores an independent encrypted `website_plan_change` review, requires same-origin POST and CSRF, filters offers to the submitted group, and cannot activate a new trial or consume a signup approval. Group checks retain the shared persistent rate limits. An uncertain transfer freezes its original action, terms and code for retry; definite rejection permits a fresh code/review. A concurrent code replacement cannot attach an earlier offer to the newer review. No schema or data rewrite is included.

Verification: 172 account-service tests passed, including authenticated entry without email, explicit consent, no new grant, invalid/inapplicable codes, signup isolation, stale review, concurrency and retry handling. Python compilation and diff checks passed. The code-entry, consent/review and success views were rendered locally and their screenshots visually inspected; they reuse the established account style.


Live acceptance: PR 30 merged as `d274fe49d0e544847086faaaaf2a085a805e1eb1` after CI run `37151593742` passed both required jobs, including real PostgreSQL/Auth checks. With the previously verified Auto-Deploy Off, one exact-commit deployment was performed: `dep-db0mcqu0tbcc738fs77g`, Live, 47.5 seconds, initiated 2026-10-03 at 23:32:43 Asia/Jerusalem. The authenticated code-entry page opened successfully and its live screenshot was inspected. Health and stylesheet returned 200; anonymous entry/review routes returned 401. No production code redemption, consent acceptance, plan transfer or grant was performed; transfer behavior is verified by automated tests. No installer or hosting-setting change. Private screenshots remain under `.test-runtime/`.


### Plan-change storage correction — 2026-10-04

A live code submission exposed that `website_plan_change` was not accepted by the existing `records_purpose_check`; in-memory tests had not enforced that constraint. Plan-change reviews now use the already allowed `website_trial` purpose with a separately hashed `plan-change:` session key. Signup reviews keep their original key. Encryption, expiry, account binding and immutable retries are unchanged. No schema alteration, migration or stored-record rewrite is required. The new regression test enforces the deployed purpose allowlist through review and transfer and verifies key isolation. All 173 account-service tests, Python compilation and diff checks passed locally; deployment acceptance pending.


Live correction acceptance: PR 31 merged as `c9d1f79886e0f9b5d3fca17d549dc686b3028512`; CI run `37153781528` passed both jobs including real PostgreSQL. One deployment of that exact commit succeeded: `dep-db0mu0vavr4c738empm0`, 45.7 seconds, initiated 2026-10-04 00:09:23 Asia/Jerusalem. Authenticated live submission of a synthetic code reached `/account/change-plan/review` and rendered the expected inapplicable-plan notice, proving the previously failing persisted review write now succeeds. No confirmation, transfer or grant was performed. The owner administrator has no active transferable trial; eligible-user transfer remains covered by automated tests. Private screenshot: `.test-runtime/plan-change-storage-live.png`.

Publication acceptance: PR 27 merged as `512ee953b834c69669d1a7323335fb2115a4b8e7` after green CI 37129448922. Render deploy `dep-db0h2mqd0e5s73bk1prg` reached Live at 14:30:44 UTC. Thirteen live checks passed at 14:31:19 UTC through ordinary DNS and verified HTTPS, including the illustrated content, account-domain redirects, downloads, legal pages and anonymous account/admin refusal. Browser DOM confirmed the three agent choices, Gemini note, four illustrations and download buttons on the live apex page. The earlier local DNS propagation limitation is resolved. Private receipt: `.test-runtime/landing-choice-live-checks/results.json`. Local landing files were synchronized to the deployed commit without changing concurrent installer work.


### 2.6.39 owner-requested draft upload — 2026-10-03

At the owner's explicit request, the matched 2.6.39 Windows EXE, macOS ZIP and shared VSIX candidates were uploaded to the owner-only draft `mac-test-2.6.39`: https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/untagged-8e59d2a26b8d0e5d4ecc. All three remote sizes and GitHub SHA-256 digests match the local artifacts. The repository currently reports PUBLIC visibility; this operation did not change visibility and the draft remains unpublished. Native Mac installation/signing and release promotion remain pending. The macOS archive includes `native/approve-macos-installer.py` for signing, notarization and stapling with the existing Keychain profile. Source/package changes were already committed in `79766a7a`; unrelated in-progress account-reset changes are excluded from this upload-record commit.


### Direct platform download buttons — 2026-10-03

The landing page now selects distinct Windows and macOS download redirects, pointing directly to the published 2.6.37 EXE and ZIP assets instead of the GitHub Releases page. Platform-specific HTTPS installer URL overrides support a future signed macOS PKG; release-list URLs and incompatible suffixes are rejected. Unsupported platforms return 400. The Mac button explicitly says ZIP because a signed native PKG has not been published. Twelve account-web tests passed with the existing dependency runtime. Source changes do not update the live website until the configured main/CI deployment completes. The 2.6.39 draft is not promoted by this change.


### Signed 2.6.39 native PKG upload and website handoff — 2026-10-03

The owner-provided PKG appeared locally after Dropbox retrieval; it was hidden from device synchronization. Local and remote SHA-256 equal `4ec1bacf966952236a74b1162701d95e011d67c1f4a4a1070cbaffe32805e773`, size 697,011,735 bytes. Its supplied receipt reports signed/notarized true, matching shared VSIX 2.6.39, and nativeInstallationTested false. At the owner's request the supplemental PKG was published at https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/native-macos-2.6.39 . Anonymous direct asset access returns the GitHub binary-asset redirect. The matched installer promotion flow and Windows 2.6.37 remain unchanged. Twelve website tests passed; focused PR 28 merged to main as `1a7404028f46e31fe33ef9119edb1e9d55d3e1c5`. CI and configured automatic website deployment were pending at this handoff; live success is not yet claimed.


Native download live acceptance: main CI `37149102845` passed. Render Auto-Deploy was observed Off and no deployment was queued; one specific-commit deployment of the passing main commit was performed without changing the existing deployment configuration or triggering a duplicate. Live HTTPS checks now pass: landing contains separate platform buttons, Mac redirects to the signed 2.6.39 PKG, Windows redirects to the published 2.6.37 EXE, and health returns 200. Following the Mac website link anonymously returns binary content with `Content-Disposition` naming `EditorLM-Setup-2.6.39.pkg`; no GitHub release-page selection is required. Receipt: `.test-runtime/native-download-live.json`. Installation on a native Mac remains a separate unverified acceptance check.


### Word correction plan 19: resolve and report instead of failing — 2026-10-04 (not yet packaged)

Implemented locally from the owner-approved [plan 19](../Corrections/19_Word_Corrections_Plan_HE.md); the owner asked not to publish it here. Word conversion no longer fails on resolvable conditions. Styles map to existing template styles or are added to the generated document only; template header/footer parts and the final section are restored after conversion; occupied relationship IDs are renumbered; inner sections are removed; incompatible lists keep a document-only definition; existing outputs get a free numbered name; DOT templates are converted privately through Word; DOCX templates are accepted; Word import failures fall back to Pandoc; and documents that still fail checks are delivered unverified with full results. Every action is reported in `resolutions`. The managed Hebrew templates gain Strong, Emphasis and headings 5–6 and no longer contain the local-path footer. Finalize 1.0.38 and catalog 184 replace the "ask when a style is missing" rule with reporting.

Verification: the full Node suite ran 1,090 tests, with 1,084 passed and 5 skipped. The one failure, the queue-timeout test in `sourceRegistry.test.ts`, is unrelated and passed three isolated reruns. Word Python suites passed: resolution 6, creation 5, validation 9 and lifecycle 8. Native Windows Word converted a synthetic Hebrew file covering headings 1–6, bold, italic, code, quote, nested lists, table and links, and a local copy of the Osmo 17 cost report (10 pages). The Pandoc route converted the same synthetic file. All checks passed, and the rendered pages were inspected, showing no footer, a header page number, 12 pt bold headings 5–6 without underline, and LTR code. No Word process remained. The optional `EDITORLM_TEST_WORD_RENDER` test stops in its fixture setup with "Managed capabilities require a coordinated upgrade" before conversion; that is an existing fixture issue. Open for release: a new signed medical.il-disability version carrying the updated `Hebrew-Template.dotx`, and the package version. Wide tables imported through Word remain narrow and borderless (out of scope).


## Group-code failure limits and bounded administrator alert — 4 October 2026

The owner approved implementation on the separate `codex/group-code-protection` branch: 10 failed codes per account/15 minutes, 30 per account/24 hours, 30 per trusted source address/hour, a global administrator dashboard/log alert at 300/hour, and an emergency block at 3,000/hour. Successful checks and valid-review reloads are free; already exhausted buckets block validation. No schema changes, new runtime grants, legacy-data rewrite, email-alert integration or change to six-character generation is included. Short input accepts whitespace/dashes/case normalization while issued long hashes remain unchanged. Outages and non-code eligibility conflicts do not consume failure counts; retry messages reflect the longest exhausted window and explain shared addresses and emergency blocking.

Verification: TypeScript compilation passed; all 185 account-service tests passed; all 26 local real Supabase Auth/PostgreSQL contract checks passed, including the new restricted-role PostgreSQL concurrency acceptance (10 recorded rejections and 14 blocked requests across 24 parallel guesses, with successful checks spending zero). MFA-protected alert access, daily/network/global windows, mapped IPv4/IPv6 identity, bounded threshold logs, normalization, and source-header trust are covered. Only synthetic users were used, with no external mail. Private logs: `.test-runtime/group-code-protection/group-tests-verified.log`, `real-group-tests-final.log`, and `compile.log`. Production deployment remains separate from this branch verification.


## Combined release 2.6.41 review corrections — 4 October 2026

Completed publication: the official `npm run publish:installers -- --project <open-project>` flow verified the live authenticated catalog (revision 184, dataset 1.0.1), all six signed 2.3.5 releases and the matched 2.6.41 VSIX/Windows EXE/macOS ZIP. The existing installed extension performed signature verification without exporting credentials or modifying the user project. The paired set is public at `https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.41`; GitHub reported all three assets uploaded, with SHA-256 digests identical to the local verification receipt `release/verified-2.6.41.json`. VSIX isolated module/tokenizer execution and Mac archive/shared-VSIX/executable-mode checks passed.

PR #37 merged at `5184acc4a904dbb3f3c1207f71c778e47f82e72f`; both main CI workflows passed, and Render automatically deployed that exact managed-service commit. The follow-up passed 20 focused baseline/publication tests and 23 capability-service tests. Supabase visibly reported all six 2.3.5 releases published. The account service's public Windows-download override was updated only after the release existed, using Save and deploy; the live site returns a no-store 302 directly to `v2.6.41/EditorLM-Setup-2.6.41.exe`, whose asset HEAD returned 200 and 432,216,947 bytes. Mac download remains a direct link to the previously Apple-approved 2.6.39 PKG. No claim of native Windows/macOS 2.6.41 installation acceptance or Apple approval of a 2.6.41 PKG is made. The new Mac ZIP and approval wrapper were copied and hash-checked locally in the owner's Dropbox `EditorLM-2.6.41-to-sign` folder; cloud/Mac synchronization and execution require owner confirmation. The signed PKG website update follows successful Apple approval and native acceptance. Superseded draft PRs #33/#34 were closed after verifying their commits are ancestors of merged main; PR #35 was merged through the combined release. Concurrent edits in the original development checkout were preserved.

Publication follow-up: PR #36 merged at `e14ffe9f6353dc47372b19448c19d5f997e3bf0a`; both main CI workflows passed. Render's existing after-CI trigger deployed managed catalog 184 automatically. The account service's existing automatic trigger is off, so its exact checked commit was deployed once through the dashboard and reached Live. The protected GitHub deployment-controller job is unconfigured/skipped; no duplicate managed deployment or configuration change was made.

The final installer publication gate identified the retained French OCR 2.3.3 package's exact dependency on core 2.3.3, conflicting with the new default core 2.3.5. A separately signed OCR 2.3.5 release preserves its Windows platform boundary and verified trained data/license bytes while depending on core 2.3.5. Historical releases and baseline publication SQL remain unchanged. A regression resolves all actual latest signed Windows packages together, including optional OCR, before publication; the baseline retained inventory now also verifies OCR 2.3.5. Installer binaries and VSIX bytes are unchanged by this service-publication follow-up.

The release combines the approved Word conversion fixes with the Mac Copilot declarations, automatic LibreOffice setup, combined sign-in, view-only Chat hiding and the independently approved group-code guard. An expired/invalid desktop connection is discarded while website sign-in and activated trials survive; valid changed-target connection proof still fails before exchange. Confirmation and trial-connection suffixes follow their locale. Copilot view layout is synchronized once per saved host selection instead of reopening sidebars/agent panels on every launch. The plan-change form localizes labels/errors and explains eligibility before code entry; the existing trial-transfer consent, dates and zero-new-credit contract is preserved. The Mac README no longer describes the removed LibreOffice skip prompt.

Signed capability releases 2.3.5 include core and all three providers on Windows, Apple Silicon and Intel Mac; the medical release remains Windows-only. All 21 platform/host graph combinations resolve against the actual verified envelopes. Retained 2.3.5 packages are signature/asset-verified by the inventory assembler without adding them to historical reset SQL or changing its 1.4.0 publication contract.

Verification: full extension regression 1,094 tests, 1,089 passed, five existing optional skips, zero failures; 192 combined account-service tests; 26 real local Auth/PostgreSQL acceptance checks; nine native Mac builder fixtures. Initial checkout/mirror line-ending differences were corrected before the successful regression. Packaging caught a root test-directory junction; the exact path is excluded, with secret scanning retained. The Mac verifier compares the same canonical LF script bytes that its builder emits, while retaining exact asset/VSIX checks. Logs are under `.test-runtime/release-2.6.41/`. Native Mac installation/UI acceptance, Apple approval of the new PKG, live catalog promotion and website publication remain separate gates; no claim that the candidate is already published.


### 2.6.42 consolidation — 2026-10-04 (published)

The actual 2.6.41 VSIX and Mac archive confirm that Mac Copilot and Word corrections are already delivered. The remaining functional delta is Copilot prompt-input RTL 2.3.7, plus the owner-only test-account reset operator tool; the reporting/download-count proposal is retained without implementation. A clean branch preserves the released account/security corrections rather than copying stale development edits. The consolidated full gate passed 1,095 tests, zero failures and five conditional skips; 19 focused tests passed. Paired packaging, Office browser acceptance and live signed-catalog promotion passed; the complete matched set is [published](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.42). Native Mac acceptance and Apple approval remain separate. [Audit and current verification](../Copilot/Release_2.6.42_Verification_HE.md).

### Signed macOS 2.6.43 website publication — 2026-10-04

The owner reported that the corrected signing/upload script completed and the signed installer ran successfully on their Mac, then explicitly requested website publication. The uploaded verification receipt reports signing and notarization, with PKG SHA-256 a10e97830d283b7c79767da83cb194e0e4362a44c9d3dc28b2f5e5fd1d120888 and shared VSIX SHA-256 38067601efed424a5eb505968f5b235d1a37c9ade4ea694e4a01cae938bbe6a6; both match GitHub asset metadata. Native installation acceptance is owner-reported; the generated receipt still records nativeInstallationTested false and was preserved.

Updated only the account service's EDITORLM_DOWNLOAD_MACOS_URL through its existing environment override to the v2.6.43 PKG. Render configuration deployment dep-db1bk5e0tbcc73ae8a70 reached Live using the existing deployed commit e14ffe9. An initial save retained the old URL and its deployment dep-db1bjsm0tbcc73ae78g0 was canceled before the corrected save. No source deployment or visibility change was performed. At 20:42 UTC the public Mac download returned a no-store 302 to EditorLM-Setup-2.6.43.pkg; the asset returned HTTP 200 with 697,034,628 bytes. The landing page returned HTTP 200. The Windows website target remains 2.6.42; the matched 2.6.43 EXE/ZIP/VSIX release had already been published separately.


### Getting Started Explorer guidance — 2.6.44 candidate, 2026-10-05

The owner's requested first-action card appears above the other Getting Started guidance, with the Explorer icon, Windows/Linux and Mac shortcuts, and a button opening the native Explorer only on an explicit click. English/Hebrew layout and button messages passed browser acceptance at 900 px and Hebrew at 390 px; the native command dispatch and four existing welcome-focus tests passed. The page is shipped in the local extension, not fetched as managed-service content.

The paired package:release gate passed 1,100 Node tests: 1,095 passed, five existing skips, zero failures. Viewer packaging checks passed using the already installed Chrome Headless Shell because local Edge did not launch; the adapter remains private under .test-runtime. An existing broad test was updated to allow only the requested explicit Explorer action, and one ignored Supabase test-mirror file was aligned for line endings without changing source SQL. Windows Inno compilation and EXE version checks passed; macOS archive integrity, executable modes and exact shared VSIX identity passed. Compared with 2.6.43, functional VSIX differences are limited to the two changed UI/dispatch modules and version metadata; other changed bytes are line endings, and two previous build-only helper files are absent. The current installer and signing/upload-script fixes are retained unchanged.

Candidates are in release/candidates/. Native Windows/Mac installation, Apple signing/notarization, live promotion and publication of 2.6.44 remain pending. Published 2.6.43 artifacts are retained. Build log, visual checks and artifact hashes: .test-runtime/release-2.6.44/.


### 2.6.44 installer publication for Mac signing — 2026-10-05

The owner approved uploading the built pair to GitHub for Mac signing. The standard publish:installers flow passed fresh authenticated verification through the open EditorLM project, catalog 184 and dataset 1.0.1, along with VSIX module/tokenizer execution, EXE version and Mac archive/shared-VSIX validation. The matched EXE, macOS ZIP and VSIX are published at https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.44; all remote sizes and SHA-256 values match release/verified-2.6.44.json. The corrected executable signing launcher ZIP was added and its remote hash and size verified. No repository visibility or website download target was changed. Superseded local 2.6.43 EXE/ZIP/VSIX files were removed from release after successful publication; remote historical assets remain available. Apple signing/notarization and native 2.6.44 installation acceptance remain pending with the owner.


### Windows 2.6.44 website download — 2026-10-05

At the owner's explicit approval, changed only EDITORLM_DOWNLOAD_WINDOWS_URL to the already verified v2.6.44 EXE. Render configuration deployment dep-db1cmlou01pc73dre1k0 reached Live on the existing e14ffe9 commit. Public GET /download?platform=windows returned a no-store 302 to EditorLM-Setup-2.6.44.exe; the destination returned HTTP 200 and 432,119,770 bytes. The Mac website link remains the signed 2.6.43 PKG pending new signing and native acceptance. No source deployment, new build, installer mutation or visibility change was performed.


### Windows payload mismatch hotfix and signed Mac publication — 2026-10-05

A clean Windows installation log supplied by the owner exposes a packaging failure in 2.6.44: Install-EditorLM.ps1 requires Copilot RTL 2.3.8, while EditorLM.iss still embeds the retained 2.3.7 archive. Earlier compilation, EXE version checks and service publication checks did not detect this missing runtime payload. The Inno source now includes 2.3.8; setup checks its presence before preparing VS Code. A build-time gate compares every literal bundled VSIX path used by setup, plus the main versioned VSIX, with actual Inno extraction destinations and existing archive files. Regression fixtures reproduce the stale-file failure and reject wrong extraction directories and missing archives. The fix does not change application behavior or the Mac installation script.

The owner separately completed Mac signing and authorized website publication of 2.6.44. Its uploaded receipt reports signed and notarized; PKG SHA-256 90dd1ee358e76d099af1911098ac0a61f53f523a335aec41ff35eec9ce279a1c and shared VSIX SHA-256 6ae749af66111db5bab922fd6c5085066d6b2aaf6d4d9cf9ef0b522c6bdfb4d7 match the GitHub assets and matched release. The receipt still marks nativeInstallationTested false. Render configuration deployment dep-db1crorncjis73c6u370 reached Live on the existing e14ffe9 commit. Public GET /download?platform=macos returned a no-store 302 to the signed 2.6.44 PKG; the destination returned HTTP 200 and 697,018,560 bytes. The Windows-specific missing RTL package cannot trigger in the Mac installer because that script does not install this extension.


Hotfix 2.6.45 validation: the nine focused installer tests passed initially. Two complete 1,105-test runs each recorded 1,099 passes, five conditional skips and one transient native OCR failure: first an OCR route-worker timeout, then an EPERM registry rename followed by an automatic-OCR timeout. Each failing test passed in the other complete run. A final sequential run of both entire affected OCR suites plus the installer suites passed all 21 tests without skips or code changes. No test was disabled or its timeout relaxed. After these reruns, packaging resumed at the VSCE step and retained VSIX verification and both platform builders; this is not a claim that a single uninterrupted package:release command passed. Logs are under .test-runtime/release-2.6.45/. Native clean-Windows installation remains to be confirmed by the owner.


The paired 2.6.45 EXE/macOS ZIP/VSIX set passed artifact checks and the authenticated live catalog gate and was published through publish:installers at https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.45. VSIX comparison with 2.6.44 shows only extension/package.json and extension.vsixmanifest differ; no application code changed. The Inno compile log explicitly includes Copilot RTL 2.3.8. Render configuration deployment dep-db1d3ek9v7es73f0ivs0 reached Live, and the public Windows download redirects to the 2.6.45 EXE (432,029,675 bytes). The Mac site continues serving the owner-signed 2.6.44 PKG. Archive/build verification is complete; native clean-install acceptance is separate.


### Copilot activation on macOS — 2.6.46 hotfix, 2026-10-05

After Mac 2.6.44 publication the owner reported that selecting Copilot still could not activate it. The actual installHost callback in capabilityIntegration.ts retained a Windows-only rejection introduced by c58e2c47 on 2026-09-27. The earlier Mac-enablement commit 82ab8fd6 updated host selection, capability targets, MCP registration and image settings but did not update that callback. Git history and the published 2.6.45 VSIX confirm the guard; this was an incomplete earlier fix, not a code change introduced by the Explorer guidance or the Windows payload correction. Successful application installation alone does not establish that new Copilot activation succeeded.

The callback now uses the same hostAvailableOnPlatform policy as selection and native registration. Consent, explicit user/policy-disabled Chat settings and missing extension registration still block activation normally; the signed-app-safe Mac RTL patch restriction remains. A new integration regression loads the actual compiled capabilityIntegration module, captures the callback passed to CapabilityService and executes it under both platform identities, reaching native MCP registration. It failed only the Mac success case before the fix and passed after it. The 21 focused activation, defaults, native MCP, image transport, selection and signed-capability setup tests passed. Native macOS end-to-end acceptance remains owner-operated.


The 2.6.46 complete suite ran 1,110 tests: 1,104 passed, five conditional skips, one failure in the pre-existing Python concurrent-render output test (unsafe_render_path). Its unchanged full renderer suite then passed all six Node tests, including all 33 Python cases, in isolation. No test was removed or relaxed; artifact packaging resumed after that rerun. This is not a claim of one uninterrupted successful package:release run. Logs: .test-runtime/release-2.6.46/. The owner is testing Windows 2.6.45; its website target remains unchanged because this correction affects Mac activation only.


The paired 2.6.46 candidates passed VSIX execution, EXE version, Mac archive/shared-VSIX validation and fresh authenticated catalog verification. The first publication attempt correctly stopped when the existing project bridge had closed; reopening the same EditorLM project restored the bridge, and publish:installers published the matched set at https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.46. The corrected signing launcher ZIP was added after publication and its remote hash matches the retained verified helper. Remote installer hashes and sizes match release/verified-2.6.46.json. Comparing packaged VSIX bytes against 2.6.45 shows exactly one executable-code line changed (the platform guard) plus version metadata. Windows behavior is unchanged; Windows 2.6.45 remains on the website for owner acceptance. The Mac site remains signed 2.6.44 until the owner signs/notarizes and accepts 2.6.46. No new native Mac execution is claimed. Superseded local root-level 2.6.45 package copies were removed after successful publication; remote 2.6.45 remains available and the website link is unchanged.


### Signed macOS 2.6.46 website publication — 2026-10-05

The owner reported completing Mac signing and explicitly requested website publication. The uploaded receipt reports signed and notarized; PKG SHA-256 49a77e06f1211cc8500528e762a18a98e958d890c15cf620620d4eed6477d065 and shared VSIX SHA-256 de0d86c0febc3f7b19710c053628471001a502367acbb836014d2bb39634fdfe match GitHub asset digests and the verified release. The receipt still records nativeInstallationTested false; publication does not claim a new native installation check.

Updated EDITORLM_DOWNLOAD_MACOS_URL to the signed 2.6.46 PKG. Render environment deployment dep-db1j0kegekts73e2ntrg reached Live on the existing e14ffe9 commit. At 05:07 UTC the public Mac download returned a no-store 302 to the 2.6.46 PKG; the destination returned HTTP 200 and 697,020,399 bytes. The Windows website target was checked and remains 2.6.45. No installer rebuild, source deployment or repository visibility change was performed.

### Existing Windows VS Code RTL backup handling — 2026-10-05, source fix only

The owner's 2.6.45 installation stopped because the upstream Copilot RTL 2.3.0 patch had removed the workbench HTML checksum from VS Code 1.139.1 product.json. The original same-build product and HTML backups remained intact: all ten original checksums matched, the product differed only by the missing HTML entry, and the HTML differed only by the exact recognized RTL block. The shipped helper rejected the missing entry before considering those backups. A pending VS Code update was observed but was not needed to establish this failure. The owner subsequently reported successful installation after updating VS Code, and previously reported a successful clean Sandbox installation.

The helper now accepts this exact same-build backup case, verifies the backup HTML digest and complete product equivalence except for the missing entry, and retains all other file integrity checks. Missing, mismatched, malformed or modified backups and unrelated file damage still fail without modifying the installation. A new regression reproduced the original error before the fix. All 32 focused RTL/installer tests passed afterward, including the CLI check/prepare/recheck exit-code sequence; full TypeScript compilation passed in an isolated source snapshot. Existing local missing files and Git multi-pack lookup failures required local source recovery for that snapshot; no network retrieval was used. No installed VS Code files were modified by this investigation. No new VSIX or Windows/macOS installer pair was built or published; packaging and native acceptance of the changed helper remain pending.

### Website email-code activation — 2026-10-06

Owner-approved email-code commits through c206e972 were merged and pushed with seven earlier local main commits. Review reran 242 server tests and six OAuth/legacy multi-window simulations successfully; CI 37465348909 passed. Automatic account deployment was approved and configured as After CI Checks Pass. Configuration commit 360795e9 initially failed the old deployment test; 4b68522a updated that expectation, passed five focused tests and CI 37466858478.

Both Supabase mail templates now retain the link and show an eight-digit code, with bold English/Hebrew instructions to open the link only on the initiating computer/browser and otherwise enter the code in the original sign-in screen. Templates were saved and re-read. The account service flag EDITORLM_SIGNIN_EMAIL_CODE=enabled was saved and rebuilt; Render reported 4b68522a Live (dep-db2f1vh7lnhs73enlr40). Subsequent health returned 200, sign-in 303, and code/resend POSTs lacking Origin/CSRF returned 403; early probes during cutover returned 404. No production OTP was sent or redeemed in this check. Delivered-mail and native Windows/macOS multi-window acceptance remain open. No installer/VSIX was rebuilt. Pre-existing working changes were preserved.

### Desktop sign-in handoff clarification — 2026-10-06
The owner confirmed email-code sign-in succeeds when both native Open prompts are approved promptly. Commit e28d1dec changes both link and code completion to a dedicated browser handoff page with the requested close-tab/continue-in-VS-Code instruction, automatic native launch and a retry link. The one-use PKCE-bound proof travels in a URL fragment and is removed from browser history before launch; the desktop redemption window is now up to five minutes, capped by the existing flow expiry. All 246 server tests and five browser-script cases passed. Pushed through the approved CI-gated automatic deployment path; live native acceptance is pending.

### Grouped email code — 2026-10-06
Owner requested eight digits shown as two four-digit groups (1234-5678). Commit a8c7617f adds automatic input grouping and accepts both the grouped and contiguous forms; the provider still receives exactly eight digits, including leading zeros. Malformed grouping is rejected. All 248 server tests and six input-script cases pass. The Supabase email expression uses standard Go html/template slice with an eight-character guard; local rendering verified 1234-5678, 0012-3456 and the fallback for shorter tokens. Commit 3c3bf263 updates the real Auth integration test for the dedicated desktop handoff page. Production template updates wait for the compatible server deployment.

Live verification: CI 37475174955 passed; Render automatically deployed 9a8c42e3 (dep-db2fvjmgekts73a12hhg). Public handoff and grouping script return 200. Both production Supabase email templates were saved with the guarded four-plus-four display; delivered-email/native acceptance of grouping remains for the owner. No app reinstall or installer update.


### Paired 2.6.47 release — 2026-10-06

The owner authorized packaging and publication of all current changes, not only the PDF repair, and Windows website promotion for owner installation acceptance. Version 2.6.47 includes bounded PDF inventory/shared rendering-OCR cores, nonblocking continuation and retained reviews; reserved `.mcp.json` source discovery; actionable medical-package repair errors; and the verified same-build RTL backup recovery. The latter had remained in an isolated local working copy; its exact focused diff was restored to the main source before packaging and all 14 dedicated regressions passed. Current server-side sign-in changes were already deployed: account service `9a8c42e3`, managed service `5184acc4`; both deployed service directories match the current repository. No additional server source deployment was necessary.

`npm run package:release` passed 1,134 tests with zero failures and five optional skips (1,139 total), plus ten native-Mac builder fixtures. The first attempt stopped because Edge could not launch for the packaged Office viewer test. The harness now accepts an explicit test-browser path; the retry used the already installed Chrome Headless Shell and passed real packaged rendering/navigation checks. VSIX isolated activation/tokenizer, EXE ProductVersion, macOS ZIP integrity/executable permissions/shared-VSIX checks passed. All 179 packaged JavaScript modules and 30 managed Python tools match current source bytes; the Mac archive includes the current RTL helper. Native clean Windows installation and Apple signing/notarization/native Mac execution remain owner checks.

The matched EXE/macOS ZIP/VSIX set was promoted through `publish:installers` after fresh authenticated catalog 184/dataset 1.0.1 verification, then uploaded and hash/size-verified at https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.47. The unchanged executable signing launcher ZIP was uploaded separately and matches the maintained script. Repository visibility was preserved as found. Private evidence: `.test-runtime/release-2.6.47-package-retry.log`, `release-2.6.47-artifact-verification.json`, `release-2.6.47-publish.log`; promotion receipt: `release/verified-2.6.47.json`. Windows website promotion applied through configuration deployment dep-db2kkf2j9qps73ekgecg on 0d5ac9ed. Public GET /download?platform=windows returns a no-store 302 to the 2.6.47 EXE; the signed Mac website target remains 2.6.46.


### Signed macOS 2.6.47 website promotion — 2026-10-06

The owner completed Mac signing and authorized website promotion. The uploaded verification receipt reports signed/notarized true and nativeInstallationTested false. Its package SHA-256 d0220cd9bf4a2ec5e6287f6641c753bc7d2bab74cc547b53c58a07393c3cd751 matches GitHub asset metadata; its shared VSIX SHA-256 matches the paired 2.6.47 release. The PKG is publicly downloadable (HTTP 200, 697,037,203 bytes). Only EDITORLM_DOWNLOAD_MACOS_URL was changed. Render configuration deployment dep-db2lbsui0phs73910p00 reached Live on existing commit 0d5ac9ed. At 20:12 UTC both public download routes returned no-store 302 responses to their respective 2.6.47 installers. Evidence: `.test-runtime/release-2.6.47-mac-signed-check.json`. Native clean-Mac installation remains unverified.

### Embedding rate-limit recovery — implemented, not packaged — 2026-10-06

Four failed source batches in the owner's test project were matched by request ID to gateway reservation-stage rate_limit_exceeded logs; a later owner-requested retry succeeded. Desktop automatic maintenance now records this specific rejection as pending, releases operation ownership and schedules a project cooldown (65 seconds, exponential backoff capped at five minutes). Queued publication/account events cannot bypass it. Retry rechecks current consent and source identity, retains paid vectors and unchanged rejected request IDs, and is cancelled on disposal. Other failures retain bounded diagnostic codes and do not receive timed retries. Server limits and source processing are unchanged; no project migration or live reprocessing was performed. TypeScript compilation and all 84 relevant embedding service, gateway, tokenizer and index tests passed, including four new recovery regressions. These source changes are not in the published 2.6.47 installers and require a subsequent paired desktop release.


### Documents-only cloud picker and preinstalled agents — 2026-10-07

The pinned native VS Code browser folder picker now starts in /srv/editorlm/user/Documents, hides the parent entry at that root, rejects another workspace authority, and returns typed upward/outside paths to Documents. Ordinary file/save dialogs and desktop homes retain their behavior. EditorLM's folder-selection helper separately checks both the selected path and resolved ancestors against the managed Documents root, including symlink escapes. This is folder-selection confinement, not an operating-system filesystem sandbox.

Read-only live inventory confirmed Codex 26.5908.31748, Claude Code 2.1.292 and built-in GitHub Copilot Chat 0.68.0 were already installed. Managed cloud setup now waits for registered agents/dependencies without executing extension-download commands; desktop installation still requires its existing consent. Cloud cards say Already installed and setup confirmations use Apply setup. Profile preparation refuses an image missing one of the three agents. No model or reasoning default was changed.

Verification: 57 focused folder/registration/setup tests passed, plus the folder-open contract check. The exact live browser bundle passed disposable-copy syntax, receipt-integrity, reversible-injection and repeat-application checks. Live Chrome displayed only test/test2 under Documents, with no parent/profile directories; entering /srv/editorlm/user/ returned to Documents with a validation message. Live setup cards identified all three agents as preinstalled.

The first browser-asset patch inherited operator umask 077 and created root-owned mode-0600 public JS/HTML files, causing the editor root to return 404 despite healthy services. Intended mode 0644 was restored after verifying file hashes; the editor root returned HTTP 200 and Chrome reopened successfully. Both patch writers now explicitly preserve public readability, including idempotent repair, with a restrictive-umask regression test. The final permission-safe overlay is dd246fd77462150f42c7ba7ceac58e9da280c43b7a947ae5b9b7b48de6bfde6a. Existing editor services stayed running during these updates. Documents trust remains a user action; only test and test2 were in the observed trust list. No new VSIX, desktop installer, gallery image or new workspace was published.

Follow-up to retained Linux catalog publication: main commit b4d56d29 makes the installer verification choose the latest signed Windows release within its own platform while validating every retained signature. Accounts and billing CI 37569016579 completed successfully. No database reset or migration was executed.

Live Linux follow-up (2026-10-07): all four native folder-picker/umask regression tests passed on the deployed VM runtime; the non-root workspace user could read both browser assets. The final permission-safe overlay was applied to both existing VMs without restarting editor services. Chrome verification recovered the editor and left the native Workspace Trust manager open for the user to add Documents. The empty duplicate Chrome error tab was closed.


### Permanent personal setup and one native Documents approval — 2026-10-07

Managed cloud users now retain account-bound languages, selected providers and optional capability IDs in profile-local user defaults with no project path or expiry. Current valid pending choices or the active configured project's valid settings can establish those defaults; other project folders are not scanned or rewritten. Field edits in an open cloud folder also save personal choices. Returning-user welcome and guide surfaces offer Open a folder alongside Change settings. Cloud folder handoff preserves the current VS Code profile rather than forcing the desktop EditorLM profile. Only a deliberately targeted draft resumes setup; an untargeted saved choice does not force the wizard to open.

User-approved settings can prepare later new folders automatically only while the account, complete selection, native trust, usage/host consent and exact signed capability release versions still match. Changed selections or versions require approval. Existing valid project settings are retained; no schema/record migration, default agent model or reasoning level is introduced. Fifty-nine focused setup/guide/registration/folder tests passed, plus eight native picker/trust tests.

The pinned native startup Trust handler now automatically offers one explicit approval for the personal Documents URI. Acceptance uses VS Code's native setUrisTrust; later child folders inherit that stored trust. Decline/cancel writes no trust, and mismatched canonical paths/authorities fall back to the original native behavior. Live Chrome displayed Trust Documents and continue for the Gmail user's environment. Human acceptance and subsequent-folder live verification are pending. No global trust setting was disabled.

Email-code autofocus, fourth-digit hyphen formatting, paste/edit handling and single Enter submission were published separately on main in bf153946. Four real-script DOM behavior checks and all 284 account-service Python checks passed; CI 37572604577 succeeded. The live /assets/email-code.js response included autofocus, requestSubmit and formatting after four digits. No real OTP was submitted or email sent during verification.

Read-only recovery checks found no saved cloud preference metadata in either known account and no existing personal/pending setup key in the Gmail user's editor profiles. The user's preferred languages/providers were requested for accurate restoration rather than guessed. The first combined overlay cc88507e3a48d5acb44891ceefcc51504d3d1eb845b1a962d682a201a4f0d69c was verified on both VMs without restarting editor services. A final guide/render-guard refinement is being applied as overlay 945500421377f8ad4df08b2cb17dbaaf2358f72f72af7e90ae7e3b1386d30b72. No new VSIX, installer or gallery image was published.


### Scoped Azure automation preparation — 2026-10-07

Azure read-only verification confirms the operator now has Role Based Access Control Administrator on rg-editorlm-cloud-pilot. The control VM managed identity remains c0798e04-129b-4e9c-b5b7-76ba9aacc635. Prepared automation-role.py renders a resource-group-only workspace provisioner role, without IAM, public-IP, firewall, secret-store or document-disk deletion permissions. azure-dns-hook.py uses managed identity for the workspace-zone ACME TXT record only, with conditional ETag updates, bounded retries, preservation of other TXT values and cleanup of only its own challenge. install-certificate-automation.sh validates a real ACME staging renewal before persisting hooks, retains the prior renewal configuration and reloads nginx after renewal. Existing dig, Certbot, nginx and Coder runtimes were confirmed on the control VM; no package was installed. Six DNS/role safety checks, four workspace isolation/storage checks and shell syntax verification passed.

Activation is pending explicit owner consent: automatic approval review rejected assigning DNS Zone Contributor to the control identity on workspaces.editorlm.com because continuation of development did not explicitly approve that recipient, permission and zone. A bundled permission request also covers the exact proposed workspace role at resource-group scope. Neither role was assigned, no new paid resource was created, and live automatic renewal/provisioning is not claimed.


### Managed-identity certificate renewal activation — 2026-10-07

Following explicit owner approval, assigned DNS Zone Contributor to control identity c0798e04-129b-4e9c-b5b7-76ba9aacc635 only on the workspaces.editorlm.com zone. The deployed hook uses that identity, not a stored provider credential. A real Certbot staging renewal succeeded for the existing wildcard certificate; authoritative DNS propagation was verified and cleanup removed its own ACME TXT record. A subsequent read-only VM check confirmed both persisted auth/cleanup hooks, the managed nginx reload hook, enabled/active certbot.timer, and active nginx/Coder services. The production wildcard certificate remains valid through 2027-01-05; staging did not replace it. The zone no longer contained the temporary ACME record.

Workspace provisioning remains blocked by Azure role-definition creation, not by owner consent. The operator's Role Based Access Control Administrator allows roleAssignments/write/delete and read but lacks roleDefinitions/write. Azure rejected creating the exact approved EditorLM Workspace Provisioner role; it was neither created nor assigned. Prepared a credential-free JSON role definition and an explicit-subscription administrator command in ignored operator artifacts. Once an administrator creates it, the operator can assign it at the approved resource-group scope. No broader built-in role, self-elevation, new user VM, document change, gallery update or installer release was performed. A parallel VM status command was rejected by automatic review; the active certificate operation completed normally and verification ran afterward. Automatic creation of new user environments is not yet delivered.


### Stable cloud Codex update, preserved preferences and release monitoring — 2026-10-07

The owner approved downloading and updating cloud Codex, requested ongoing agent-release monitoring and explicitly required preservation of agent registrations and previous corrections. The newest stable official Marketplace Linux/x64 extension 26.1002.51308 was downloaded with SHA-256 4877330e3314b0f8d1467fd29113d1758e5f40656b31ade07f612156d7036ade (366,932,990 bytes), matching the vendor metadata. Its embedded CLI reports 0.162.0-alpha.2. The prior cloud 26.5908.31748/CLI 0.154.0 catalog lacked Sol 6.1; the observed signed-in account was correctly gilad@markman.co.il.

The approved release is pinned in infrastructure/azure/codex-cloud-release.json. The installer verifies the archive, publisher, version and paths; atomically updates only the managed Codex extension installation entries, retains the previous root assets, and restores registry bytes/symlinks if the login patch fails. It hashes protected account, settings and MCP configuration files before and after installation without exporting their contents. The login adapter verifies exact upstream hashes for both old and new versions; device-code-only sign-in remains in place. Claude's native manual-link correction is unchanged. Image and overlay provisioning include the approved updater and release descriptor; no host model or reasoning choice is written.

A settings-load failure could discard already loaded local language choices before rendering its error screen. The settings renderer now retains personal choices before requesting a catalog and receives current local defaults before the catalog request can fail. The new failure regression preserves Hebrew, selected hosts and original settings/capability bytes. Live normal loading showed Hebrew in all three language fields before and after reload; the exact cause of the owner's earlier transient English display was not independently reproduced.

Verification: TypeScript compilation and 47 focused setup/language/approval tests passed; 10 exact-bundle agent-login tests passed; all 22 cloud Python tests passed, including three installation preservation/rollback cases. Packaged Bash syntax and Python compilation passed. An additional existing settingsChanges test still expects all-host removal to be rejected, conflicting with the approved no-agent selection; it was not changed or counted as a passing gate. Existing setupReview mocks were updated for the already-present environment and personal-preference dependencies.

Both existing cloud VMs completed the installation with protectedStateUnchanged=true, retained the Claude fix and reported active editor/agent services. New Codex login asset SHA-256 is c3e1b782cdee2a474d77ec59ab247203668dc2eda630caeff0a38f9b4dde7ed2. After Chrome reload, GPT-6.1 Sol appeared in the introduction and model picker, the saved chat history remained, and Hebrew plus all three agent selections remained in Settings. The current GPT-5.6 Sol choice was retained; no model request was sent. This verifies availability in the picker, not a Sol 6.1 inference run. No EditorLM VSIX, paired desktop installer or gallery image was produced.

The daily 09:00 Asia/Jerusalem heartbeat monitors official Codex, Claude Code and Copilot releases and reports meaningful changes without automatically applying future updates. Automation id is editorlm. Persistence of the current approved update in controller bootstrap assets was safely deferred: an independent acceptance workspace remains pending and the update guard refused to restart provisioning. The existing VMs and development-source builders are updated. The heartbeat includes a narrowly scoped, already-approved follow-up to run the verified retain-cloud-codex-and-language-update.sh only after its provisioning guard permits it; it must not bypass the guard or modify the acceptance workspace. Controller asset promotion is not claimed complete.

### Controlled embedding recovery and retained diagnostics — 2026-10-07

The owner approved the source fix following a cloud source left failed with no saved request. Automatic and explicit embedding now retain bounded diagnostic codes, local failure stage, original/recovery request UUIDs when checkpointed, and safe gateway stage/HTTP status in the existing domain note. Raw exceptions, document text, tokens, paths and provider bodies are excluded. Preparation failures no longer claim that a request exists. The gateway returns its safe stage and provider HTTP status; the native adapter preserves them. No schema or record conversion was added.

Recognized transport timeouts, temporary service/provider failures and local busy errors receive at most three automatic retries per failure sequence, after 30/60/120 seconds. The attempt count remains in the source note across maintenance restart; account/publication events cannot bypass an active source cooldown. Rate-limit recovery retains its account-wide 65-second backoff. Permanent or ambiguous failures stay failed for explicit retry through the existing quote/execution route. Exact pending request IDs, funded recovery and paid vector reuse are retained. Retry rechecks source revision, account/consent and shared ownership, continues healthy sources and stops timers on shutdown or when work becomes ineligible. OCR/visual/HTML review obligations, source files, agent accounts, registrations and model choices are unchanged.

Verification: npm run compile passed; all 141 relevant Node tests passed in the final complete run, including nine new service recovery cases, gateway privacy and native adapter checks, and existing OCR/HTML coverage and consent tests. All 26 offline Deno gateway handler tests passed, including safe diagnostic responses and existing reservation/settlement fencing. Tests use local synthetic projects and mocked provider calls. No live project was reprocessed, no account/provider settings were changed, and no cloud deployment, VSIX or paired desktop release was produced. The cause of the earlier cloud failure cannot be reconstructed from its lost diagnostics; live recovery and deployment remain separate work.

### Native cloud project-folder management — 2026-10-07

The owner reported that deleting or renaming the open test project was inaccessible and confirmed the scope is a project folder, not its cloud VM. Development source adds EditorLM: Manage Project Folders to the cloud command palette and native Explorer title toolbar. It opens /srv/editorlm/user/Documents directly through vscode.openFolder, preserving the current profile, after existing folder validation. It does not initialize Documents, run setup, alter agent registrations/accounts, or rename/delete a folder. The user performs Rename/Delete through native Explorer and its confirmations. Non-cloud hosts do not expose the action.

The Explorer starting root and folder picker are limited to Documents. This is UI containment, not a filesystem sandbox: existing terminals, agent processes, file dialogs and readable symlink targets still follow the server user's existing permissions. The feature creates no additional filesystem privileges. TypeScript compilation and all 20 existing folder validation, cloud picker/trust, profile and file-visibility checks passed. No project deletion/rename, cloud deployment, VSIX or paired installer was performed; live UI acceptance is pending. One read-only browser check of the parent-folder URL returned Coder's generic app-not-found/access page in the connected profile; it is not evidence that Documents cannot be opened by the authenticated native command.

Separately, the owner asked whether new registrations remain blocked after the eight-account closure. Read-only live checks found website registration_open=true and new_email_creation_allowed=true, and Supabase Auth disable_signup=false with email enabled. The unknown-email predicate was evaluated in a read-only database transaction; no account or email was created/sent and no settings changed. These registration gates currently allow new users. Current registered-account counts and when the gates changed were not verified; the historic closure is not claimed intact.

### Cloud project management deployment — 2026-10-07

The owner approved deployment of the native project-folder management command. Both existing workspaces now include the command and its metadata through a focused, manifest-verified adapter; all unrelated extension metadata is preserved. Each update reported protectedStateUnchanged=true for existing credentials, MCP/configuration, saved settings and selected project metadata; editor and agent services stayed active without service restart. The final patched activation SHA-256 is f4a7fdad1f70cad4371c6cdbfb407733810d64635748eb39919de26dd5033034. Future-workspace overlay/assets and receipt/controller hash were updated behind idle-provisioning and exact-module-hash guards; controller/Nginx/Coder remained active. Final overlay SHA-256 is 2b7b4dd1a4bca29ce8afa892b35302c5be62213c19c3b09a9ac41e7112504edf (396910 bytes).

Live UI acceptance confirmed F1 -> EditorLM: Manage Project Folders is available and opens Documents. Right-clicking test exposes Rename... and Delete Permanently; neither action was executed. The native cloud delete is irreversible, not a recycle-bin move. Screenshot: ignored .test-runtime/cloud-project-folders-20261007/project-management-menu.jpg. The declared view/title toolbar contribution was not visibly confirmed in this pinned interface; the verified user route is the command palette.

Management activation now registers the command/context first and returns at the exact managed Documents root before account/agent/setup/processing hooks. This prevents a library directory from being treated as a new project, while preserving all existing Documents contents. During the initial UI check, the old setup surface appeared; subsequent inspection found an EditorLM shell and sources/work/user Skills in Documents. Their creation/approval path was not established, and no cleanup or rollback of valid user data was performed. The final management-only guard preserves those artifacts and skips setup and agent registration. User-facing warnings must not claim that this UI boundary is a filesystem sandbox.

TypeScript compilation and the complete 42-test focused gate passed, covering native command execution (including desktop UI-kind reporting), early management-only activation, normal setup/handoff, saved choices, profile reuse, containment, trust, unchanged file visibility, deployment idempotence and rollback. Intermediate unknown-shape/hash guards refused before writes; missing compiled-hook insertion was caught and replaced by the tested complete activation prefix. No project was deleted/renamed, no signup policy changed, and no VSIX, paired desktop installer or new image was produced. The earlier source-only embedding recovery fix was not included in this focused deployment.
