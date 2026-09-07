# EditorLM Repository Context

## Source-review release 2.0.24

- [Release 2.0.24](Operations/Release_2.0.24.md): focused OCR review recovery, handwriting guidance, verification and installer evidence.
- [Handwriting Transcription](../gateway/skill-service/skills/handwriting-transcription/SKILL.md): standalone English source-reading skill, included whole by Source Processing, Review and Resolve Unclear Sources; user completion documents remain in the general resolution workflow.

## Markdown editor release 2.0.25

- [Release 2.0.25](Operations/Release_2.0.25.md): maintained RTF editor distribution, default associations, installer integration and verification.
- [RTF Editor Pilot](Operations/RTF_Editor_Pilot.md): link recovery and Hebrew editor regression history.

## Copilot and assistant visibility release 2.0.26

- [Release 2.0.26](Operations/Release_2.0.26.md): existing-profile Copilot migration, assistant-management links and the audit of previously omitted changes.

## Markdown save controls 2.0.27

- [Release 2.0.27](Operations/Release_2.0.27.md): explicit Save button, Hebrew shortcut handling and VS Code dirty-state synchronization.

## Purpose

This is the navigation index for EditorLM's documentation. Every Markdown document under `Docs/` is listed here with its role and current state. Read the linked document before making a related decision, and update this index in the same change that adds, moves, renames, or retires a document.

Reorganized on 2026-09-04. Stage numbers are permanent identifiers: a stage keeps its number wherever its file lives, so a gap in `Docs/Implementation/` means the file moved, not that the stage vanished.

Current pre-release user-skill location: root-level `user Skills/`, created empty.
The normal Explorer view hides `.editorlm`, `.agents`, and `.claude` entirely.
`sources/excluded/` is user-visible but outside processing/indexing. The static
Getting Started guide opens after setup and is available through the panel's Help icon.
See [Project Lifecycle](Product/Project_Lifecycle.md) for the visible project layout.

## How the folders are organized

| Folder | Holds | Rule |
| --- | --- | --- |
| `Docs/Product/` | The enduring product definition | Changes rarely; not a status record. |
| `Docs/Architecture/` | How the system is designed and built | Describes the system as it is, not a plan. |
| `Docs/Implementation/` | Delivered stages, the active plan, and the next-track pointer | Only delivered work lives here, except Stage 21's active plan and Stage 22's pointer to Accounts and Billing. |
| `Docs/Operations/` | Installing, deploying, and releasing | Standing procedures and gates, never "finished". |
| `Docs/Accounts_and_Billing/` | Active account/billing implementation and coordinated release | Own roadmap, stage register and execution evidence. |
| `Docs/Future_Plans/` | Specified but not planned now | Nothing here may be treated as committed work. |
| `Docs/Archive/` | Delivered-then-superseded plans and dated audits | Read-only history. Never implement from a document in this folder. |

## Sequencing

Current position: Stages 1–10, 13, 18, 19 and 20 are delivered. [Stage 21 — Capability Packages and Agent Selection](Implementation/21_Capability_Packages_and_Agent_Selection.md) was packaged as Windows test candidate 1.4.3, not an Accounts release. The approved fresh database replacement includes its capability schema and transport authorization; the hosted cutover is verified and must not be repeated. Account, Edge and managed services are deployed, and the owner-approved first signup/2M-grant activation is recorded; checkout and optional caps stay off. Hosted authenticated checks and new Windows client acceptance remain pending. [Stage 22 — Accounts and Billing](Implementation/22_Accounts_and_Billing.md) is active under the owner's coordinated-release decision and points to the [Accounts and Billing](Accounts_and_Billing/01_Overview.md) track. New implementation work outside that track takes the next free stage number in `Docs/Implementation/`.

The owner started the Accounts and Billing implementation on 2026-09-05. The current deliverable is a free Windows beta: 2M embedding tokens per eligible verified signup, manual owner replenishment, no daily/weekly spend cap, and separate user-paid Codex/Claude subscriptions. Payment implementation and company billing are future Track B work. Worker-only accounting, exact token counting and local persistence are tested locally. The separate `gateway/account-service/` implements email PKCE, browser-bound handoffs, independent sessions, account/history/credit-request pages, protected admin/MFA and confirmed closure. Desktop account states, credential-bound stale balances and usage details (including unknown and uncharged usage) are tested locally. Real local Auth, SMTP, HTTP, PostgREST and PostgreSQL tests verify permissions, usage history, manual grants, closure and operator Auth cleanup. Isolated backup/restore and the disabled-by-default managed-service deployment/rollback controller also pass local tests. Initial hosted signup/grant activation is complete. Owner-requested major release **2.0.0** has verified local VSIX/EXE files; older local releases were deleted at the owner's request. Production backup arrangements, authenticated hosted checks, real email delivery and native Windows acceptance remain. A0H's original skill-row gap is repaired. [Execution evidence](Accounts_and_Billing/04_Execution_Evidence.md) distinguishes local tests from release/deployment gates.

## Product

| Document | Purpose |
| --- | --- |
| [README](../README.md) | Short public-facing introduction packaged with the extension. |
| [EditorLM Project Summary](Product/EditorLM_Project_Summary.md) | The enduring product vision, core differentiation, workflow, and principles. |
| [MVP Scope](Product/MVP_Scope.md) | Target user, minimum outcome, and the boundaries of the first release. |
| [Project Lifecycle](Product/Project_Lifecycle.md) | Project states and the transitions a user's project moves through. |
| [Glossary](Product/Glossary.md) | Shared vocabulary. Use these terms in documents, UI text, and managed skills. |
| [Planning Outline](Product/Planning_Outline.md) | The enduring product direction and the ordered planning decisions behind it. Its implementation-status section is superseded by the completion register. |

## Architecture

| Document | Purpose |
| --- | --- |
| [Architecture](Architecture/Architecture.md) | The system's components and the boundary between EditorLM, the agent host, and VS Code. |
| [Codebase Architecture Guide](Architecture/Codebase_Architecture_Guide.md) | Developer guide to the repository: extension lifecycle, local project flow, source modules, and the gateway. |
| [Corpus Navigation and Knowledge Architecture](Architecture/Corpus_Navigation_and_Knowledge_Architecture.md) | The cross-stage specification for corpus navigation: the knowledge hierarchy, source-to-artifact links, and required reading order. Stages 5, 6, 8, and 10 implement it. |
| [Source Processing Design](Architecture/Source_Processing_Design.md) | How approved sources are converted, summarized, and recorded. |
| [Semantic Retrieval Design](Architecture/Semantic_Retrieval_Design.md) | Local embedding and retrieval, and the boundary between EditorLM and the agent. |
| [Project Map File Design](Architecture/Project_Context_File_Design.md) | The layout and contents of the generated project map. |

## Implementation

[Implementation Stages and Completion Register](Implementation/00_Overview.md) is the authoritative status record. It lists every delivered stage, everything still open on each, and where each missing number went.

| Stage | State |
| --- | --- |
| [1 — Project Setup](Implementation/01_Project_Setup.md) | Delivered in 0.2.9. |
| [2 — Project Subject](Implementation/02_Project_Subject.md) | Delivered. |
| [3 — Add Sources](Implementation/03_Add_Sources.md) | Delivered. |
| [4 — Source Registration and Status](Implementation/04_Source_Discovery_and_Status.md) | Delivered. |
| [5 — Processing Readable Text Sources](Implementation/05_Basic_Source_Processing.md) | Delivered. |
| [6 — Format Processing and Source Locations](Implementation/06_Format_Processing_and_Source_Locations.md) | Delivered. |
| [7 — Account and Embedding Gateway](Implementation/07_EditorLM_Account_and_Gateway.md) | Delivered; gateway deployed and live-verified. |
| [8 — Embeddings and Semantic Retrieval](Implementation/08_Embeddings_and_Semantic_Retrieval.md) | Delivered. |
| [9 — Planning, Drafting, Verification, and Delivery](Implementation/09_Planning_Drafting_Verification_and_Delivery.md) | Delivered. |
| [10 — OCR and Agent-Reviewed Text](Implementation/10_OCR_and_Agent_Reviewed_Text.md) | Delivered in 0.2.8 on Windows; macOS OCR is committed in Stage 23. |
| [13 — Server Skills and Protected Hosted Assets](Implementation/13_Server_Skills_and_Protected_Hosted_Assets.md) | Delivered in 1.3.2 and deployed. |
| [18 — Word HTML Finalization](Implementation/18_Word_HTML_Finalization.md) | Delivered and in regular use on Windows; the macOS Word path is committed in Stage 23. |
| [19 — Server Impairment Schedule and On-Demand Law Text](Implementation/19_Server_Impairment_Schedule_and_On_Demand_Law_Text.md) | Delivered in 1.3.1 and deployed. |
| [20 — Managed Local Operations through MCP](Implementation/20_MCP_Managed_Local_Operations.md) | Delivered. |
| [21 — Capability Packages and Agent Selection](Implementation/21_Capability_Packages_and_Agent_Selection.md) | **Windows test candidate 1.4.3 packaged; installed-host acceptance pending.** Includes chronological simulations, simplified setup and next-action handoffs in all 14 managed skills. Its database requirements are included in the verified fresh Accounts replacement; service/client rollout is coordinated with Stage 22. Mac is deferred. |
| [Implementation Log](Implementation/ImplementationLog.md) | Implemented work, deferrals and verification results, including unreleased Stage 21 foundations on 2026-09-04. Releases 1.3.1–1.3.21 remain unlogged. |
| [24 — Local Project Token Usage](Implementation/24_Local_Project_Token_Usage.md) | Verified 2.0.20 adds history prioritization, persistent project identity and conservative history attribution to account-page usage. No prices or live installation. |

## Operations

| Document | Purpose |
| --- | --- |
| [Release Readiness](Operations/Release_Readiness.md) | 2.0.5 owner-test fixes for setup progress/cancellation, legacy registration compatibility, shared English-default UI and native same-window folder selection; deployment evidence and remaining native acceptance gates. |
| [2.0.0 Windows beta release notes](Operations/Release_2.0.0.md) | Short tester handoff: changes, free tokens, installation/email steps, unsigned status, privacy and support; live acceptance remains explicit. |
| [2.0.1 registration update](Operations/Release_2.0.1.md) | Inline email form, fresh signup after the approved owner test reset, unsigned installer and remaining acceptance checks. |
| [Stage 12 — Evaluation, Privacy, and Packaging](Operations/12_Evaluation_Privacy_and_Packaging.md) | The detailed evaluation procedures behind the release gate. |
| [Windows Installer](Operations/Windows_Installer.md) | Windows setup, native same-window folder chooser, English-default shared UI, sidebar-only logout, legacy ownership migration, guarded owner-only beta reset, cleanup/retry, offline publication and protected signing-key backup/recovery. |
| [macOS Installer](Operations/macOS_Installer.md) | The unsigned macOS beta bundle and its activation flow. |
| [Managed Service Deployment](Operations/Managed_Service_Deployment.md) | Exact-release smoke and opt-in Render deployment/rollback workflow; direct auto-deployment is disabled in the Blueprint. Protected CI activation, reconciliation of the historical compute plan and hosted acceptance remain gates. |

## Accounts and Billing

Active track, with one coordinated Windows release including Stage 21.

| Document | Purpose |
| --- | --- |
| [Accounts, Self-Signup, and Billing Plan](Accounts_and_Billing/00_Accounts_Signup_and_Billing_Plan.md) | Authoritative policy: free self-signup, credits, retention, and billing decisions. |
| [Roadmap and Stage Register](Accounts_and_Billing/01_Overview.md) | Execution order, dependencies, verification, and rollout for this track. |
| [Track A — Free Signup and Credit Management](Accounts_and_Billing/02_Free_Signup_and_Credits.md) | Free signup, the credit ledger, account and admin access, operational readiness. |
| [Track B — Payments](Accounts_and_Billing/03_Payments.md) | Future paid checkout, subscriptions and company accounts (one payer, several separate users); explicitly deferred by the owner beyond the free beta. |
| [Accounts and Billing Execution Evidence](Accounts_and_Billing/04_Execution_Evidence.md) | Current review findings, writer/authority inventory, implementation evidence and full-goal completion gates. |
| [Manual Account Retention](Accounts_and_Billing/05_Manual_Retention.md) | Operator-only dry-run/purge, legal holds, audit versus durable receipts, expired web/MFA cleanup and passed isolated backup/restore rehearsal; hosted retention and backup arrangement remain pending. |
| [Beta Operating Controls](Accounts_and_Billing/06_Beta_Operations.md) | No daily/weekly caps, manual replenishment, alerts, Resend and private credential setup. All services are deployed. Tested first-use activation resolves the administrator setup dependency and is now owner-approved/executed; verified owner signup, admin assignment and hosted acceptance remain. |
| [Supabase deployment entry point](../gateway/supabase/README.md) | Current fresh-baseline rollout, Edge-only key/alert inventory and isolated Accounts tests; replaces obsolete instructions to replay migrations or restore the old callback. |
| [Managed-service entry point](../gateway/skill-service/README.md) | Capability/runtime contracts and links to coordinated deployment evidence; does not replay standalone entitlement/capability migrations. |
| [Fresh Accounts Database Deployment](Accounts_and_Billing/07_Fresh_Database_Deployment.md) | Verified eight-module handoff and hosted replacement, plus exact account-web OAuth/redirect settings; service rollout and activation remain separately gated. |
| [Stage 14 — Production Deployment and Operations](Accounts_and_Billing/14_Production_Deployment_and_Operations.md) | Distribution, signing, notarization, update channel, monitoring, incident response, and support ownership, moved here from the implementation stages. |

## Future Plans

Specified but not planned. Nothing here is committed work.

| Document | Purpose |
| --- | --- |
| [Stage 11 — Directed Document Retrieval for Evidence Gaps](Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md) | Retrieving a specific named missing document from an approved site through the user's own authenticated browser session. |

## Archive

Delivered-then-superseded plans and dated audits. Read-only history; never implement from these.

| Document | Superseded by |
| --- | --- |
| [Stage 1A — Project File Visibility Toggle](Archive/01A_Project_File_Visibility_Toggle.md) | Stage 21, which removes the selector. |
| [Stage 15 — Remaining Implementation and Release Work](Archive/15_Remaining_Implementation_and_Release_Work.md) | The completion register and Release Readiness. |
| [Stage 16 — Impairment Schedule Navigation](Archive/16_Impairment_Schedule_Navigation.md) | Stage 19's server lookup. |
| [Stage 17 — Managed Skill Assets](Archive/17_Managed_Skill_Assets.md) | Stage 13's authenticated server delivery. |
| [Managed Asset Relocation Plan](Archive/Managed_Asset_Relocation_Plan.md) | Stage 13. |
| [OCR Accuracy Upgrade Plan](Archive/OCR_Accuracy_Upgrade_Plan.md) | Implemented in 1.1.3; current behaviour is in Stage 10. |
| [Managed Skills and MCP Migration Audit, 2026-09-03](Archive/Managed_Skills_MCP_Migration_Audit_2026-09-03.md) | A dated audit; findings are resolved or carried in the completion register. |
| [Code and Guidance Review](Archive/Code_and_Guidance_Review.md) | A dated review snapshot after 1.2.1. |
| [Stage 21 Capability Packages review history, 2026-09-04](Archive/21_Capability_Packages_review_history_2026-09-04.md) | [Stage 21's concise current contract and status](Implementation/21_Capability_Packages_and_Agent_Selection.md). |

## Maintaining this index

- Adding a document means adding a row here in the same change.
- Moving a document between folders is a status change; say so in the document's own status line as well.
- A document that no longer describes something true belongs in `Docs/Archive/` with a banner naming its successor, not in place with a stale status line.
