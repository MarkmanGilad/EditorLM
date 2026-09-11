# 9. Future Planning and Known Gaps

## Contents

- [How to read this chapter](#how-to-read-this-chapter)
- [Release and acceptance work](#release-and-acceptance-work)
- [Source processing and retrieval](#source-processing-and-retrieval)
- [Agents, delegation, and model policy](#agents-delegation-and-model-policy)
- [Platform and packaging](#platform-and-packaging)
- [Accounts, payments, and operations](#accounts-payments-and-operations)
- [Viewer dependencies](#viewer-dependencies)
- [Architectural decisions requiring evidence](#architectural-decisions-requiring-evidence)
- [Items deliberately outside the product](#items-deliberately-outside-the-product)
- [Planning source map](#planning-source-map)

## How to read this chapter

Everything here is incomplete, deferred, conditional, or an acceptance gate. It must not be described as current product behavior merely because a plan or partial implementation file exists.

The repository's historical stage numbers are permanent document identifiers, not the order in which work must occur. New work should use user-facing product terms rather than stage numbers in UI or managed guidance.

## Release and acceptance work

The automated codebase is broad, but a number of native and human checks remain standing release gates:

- full installed Windows setup/update/uninstall across new/existing profiles, Codex-only, Claude-only, both hosts, Restricted Mode, English/Hebrew UI, account handoff, and controlled failures;
- representative long-document source processing above 30,000 tokens and difficult PDF/DOCX/PPTX/HTML/CSV/spreadsheet variants;
- full mixed-language OCR corpus with rotation, columns, poor scans, interruption/resume, agent visual review, measured accuracy, time, and cost;
- retrieval evaluation on human-labelled multilingual/legal/academic sources;
- rendered DOCX/PPTX and template/starter/example workflows;
- original-page fidelity tests for evidence PDFs with scans, annotations, forms, layers, rotation, and signatures;
- full authenticated hosted account behavior, admin/MFA, grant, alert, closure, and provider-usage comparison;
- public-service security/performance beyond the owner pilot.

The opening version statements in `Release_Readiness.md` are stale, but its standing evaluation list remains relevant. Any completed gate should be recorded against the actual release and removed or updated there.

## Source processing and retrieval

### Evaluation-driven changes

- Tune current chunk size/overlap/result count only after representative recall measurements.
- Decide whether exact local cosine ranking needs a native acceleration layer only after corpus-size/latency evidence; do not add a SQLite vector extension by assumption.
- Validate unusual source variants and improve fallback behavior based on reproducible failures.
- Decide move/rename detection by content hash; today a renamed source is treated as new.
- Define broader cancellation/resume behavior beyond existing batch and tool checkpoints.

### Directed missing-document retrieval

`Docs/Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md` proposes obtaining missing evidence through a user's authenticated browser/session. This is not implemented. It requires a capability/authorization spike and must preserve the rule that external retrieval is user-approved, source material is registered/processed before becoming evidence, and EditorLM does not become a general browser automation or hosted corpus service.

### Parallel processing

The current managed Source Processing wording allows background OCR to overlap for separate approved sources and leaves scheduling/delegation to the agent. EditorLM itself does not implement an agent scheduler, quota manager, or source-splitting algorithm.

The detailed whole-document subagent proposal under `Docs/Document_plan/implementation/13_Subagents_and_Parallel_Processing.md` remains planning/experiment work. Any future implementation must preserve one source owner through reading/review/summary, exact source/version handoff, primary-agent merge and registry publication, medical classification coverage, and available host concurrency. Section-summary artifacts are not part of the current design.

## Agents, delegation, and model policy

EditorLM currently installs/enables hosts and delivers skills; it does not choose models. The proposed model-routing policy in `Docs/Document_plan/implementation/14_Model_Routing.md` is not implemented. It would need to operate only for tasks the agent actually delegates, respect host/model availability and user settings, and never change the primary model or contact another provider without authority.

The Osmo 7–10 and Astra/Terra/Sol reports are experiments about quality, time, token use, caching, serial/parallel behavior, and medical classification. They are evidence for later decisions, not runtime configuration.

## Platform and packaging

### macOS parity

Packaging exists, but support is deferred until there is native test hardware and the following are complete:

- redistributable, pinned Tesseract 5 packages for Apple silicon and Intel (or an explicit architecture decision);
- private-runtime dependency verification and end-to-end Hebrew scan processing;
- Word AppleScript automation with pre-explained permission and clean fallback;
- clean-machine single-window installer acceptance;
- signing and notarization.

### Windows distribution

The current beta installer is unsigned. Code signing, SmartScreen reputation, formal public download/store distribution, and broad support operations are future release work.

### Standalone application

A branded Code - OSS distribution is a possible later product. It is not scheduled and must not duplicate functions already supplied by VS Code or agent extensions.

## Accounts, payments, and operations

### Remaining free-beta work

- complete installed-client signup/grant/account/admin/closure acceptance;
- verify real incident e-mail and service failure behavior at pilot scale;
- formalize supported-client compatibility for future server changes;
- review backup/restore and operator credential rotation in production practice.

### Payments and company accounts

Checkout, subscriptions, token packs, refunds, taxes/invoices, paid retention, and company accounts are explicitly deferred. The planned direction reuses the existing ledger and account boundary. It must not add a second balance system or put payment-provider availability in the embedding hot path.

Before implementation, commercial terms, products/prices, lifecycle/refund scenarios, tax invoice ownership, idempotent webhook/business keys, reconciliation, company pool/allocation rules, membership roles, and closure behavior must be approved.

### Operations at scale

Deferred operational capabilities include dashboards, durable notification outbox/retries, digest, heartbeat/uptime/scheduler monitoring, rate/error telemetry, daily account aggregates, repeat-grant prevention, stronger admin step-up/limits/role management, and automated retention cleanup/freshness alerts.

The current manual controls and direct embedding incident alert remain authoritative until such work is implemented.

## Viewer dependencies

EditorLM maintains copies/forks because upstream behavior did not satisfy exact-page PDF navigation and Hebrew Markdown save/link requirements.

- Replace the bundled PDF viewer only after an upstream marketplace release containing the exact-page fix is installed and tested against Unicode paths, multiple links/pages, and separate tabs.
- Return to the official RTF Markdown editor only after the published release—not merely a merged issue—passes Hebrew/mixed direction, links/anchors, custom PDF URIs, Ctrl+S, dirty state, failure/retry, fresh install, and update tests.
- Keep the Office viewer version synchronized with installer dependencies and verify it without Google-font or duplicate MCP behavior.

## Architectural decisions requiring evidence

| Decision | Evidence needed |
| --- | --- |
| Chunking and retrieval defaults | Labelled representative corpus, recall/usefulness/latency results |
| Native vector acceleration | Corpus-scale query and incremental-update measurements |
| Long-source thresholds/range size | Reproducible long-document agent tests and quality/continuity checks |
| Rename/move recognition | Collision, duplicate, Git/move, and false-positive evaluation |
| Alternative/local embedding provider | Cost, privacy, regional, quality, dimension/migration evidence |
| Default model recommendations | Repeatable quality/time/cost tests across supported hosts |
| Custom export/citation integrations | Demonstrated gap in existing document/presentation/reference tools |

## Items deliberately outside the product

The following should remain out of scope unless product direction changes explicitly:

- a second chat, agent runtime, task planner, file explorer, or document editor;
- hosted user corpus or hosted vector store;
- model credentials for Codex/Claude;
- general web scraping or browser automation;
- a custom Git/version database;
- a universal source parser when existing agent/document tools provide the capability;
- automatic legal/disability determinations;
- silent web research, downloads, package installation, or environment changes.

## Planning source map

| Document | Status/use |
| --- | --- |
| `Docs/Future_Plans/Open_Technical_Decisions.md` | Canonical evaluation-driven and provider/platform options. |
| `Docs/Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md` | Unimplemented third-party missing-document retrieval proposal. |
| `Docs/Future_Plans/Accounts_Operations_At_Scale.md` | Deferred monitoring/admin/retention operations. |
| `Docs/Accounts_and_Billing/Future_Plans.md` | Free-beta acceptance, paid Track B, company accounts. |
| `Docs/Implementation/23_macOS_Feature_Parity.md` | Deferred macOS implementation and acceptance scope. |
| `Docs/Operations/Release_Readiness.md` | Standing human/native release evaluations; some version snapshot text is stale. |
| `Docs/Document_plan/implementation/11_Parallel_OCR.md` | Implemented guidance relaxation for overlapping OCR; not an EditorLM scheduler. |
| `Docs/Document_plan/implementation/13_Subagents_and_Parallel_Processing.md` | Proposed whole-source delegation contract. |
| `Docs/Document_plan/implementation/14_Model_Routing.md` | Proposed delegated-task model policy. |
| `Docs/Document_plan/implementation/13_Codex_Feasibility_Report.md` | Experimental evidence and remaining delegation constraints. |
| `Docs/Document_plan/Astra_*`, `Osmo*` | Experimental time/token/cost/quality evidence. |
| `Docs/Archive/*` | Historical/superseded plans and reviews; never current implementation authority. |
