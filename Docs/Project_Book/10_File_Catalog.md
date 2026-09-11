# 10. File Catalog

## Contents

- [Catalog scope](#catalog-scope)
- [Top-level and configuration files](#top-level-and-configuration-files)
- [Implementation source](#implementation-source)
- [Repository activation envelopes](#repository-activation-envelopes)
- [Exact ledgers for grouped file families](#exact-ledgers-for-grouped-file-families)
- [Test catalog](#test-catalog)
- [Documentation catalog](#documentation-catalog)
- [Resources and assets](#resources-and-assets)
- [Generated, local, and non-source directories](#generated-local-and-non-source-directories)
- [Known repository hygiene items](#known-repository-hygiene-items)

## Catalog scope

This chapter completes the component-level file maps in Chapters 4–8. Together they cover all EditorLM-authored implementation, managed assets, scripts, tests, configuration, and documentation reviewed in the repository.

Large byte-for-byte third-party snapshots are catalogued at their ownership boundary rather than pretending that each font, localization, CMap, generated tokenizer wrapper, or binary model is an EditorLM module. Generated and machine-local directories are likewise identified but are not current source.

The completion audit compared the current physical working tree against tracked files plus non-ignored untracked files. After excluding this book itself and the explicitly grouped `vendor/`, PDF.js, tokenizer-runtime, and binary-media trees, all **638** remaining files were named directly or covered by an exact, unambiguous file-family entry in this book. The large grouped trees still have their ownership, modification boundary, file count, and integration mechanism recorded below.

## Top-level and configuration files

| File | Role |
| --- | --- |
| `README.md` | Short public extension introduction. |
| `AGENTS.md` | Repository development rules and current EditorLM product/workflow invariants for Codex. |
| `CLAUDE.md` | Equivalent repository guidance for Claude Code. |
| `package.json` | Extension identity/version 2.2.4, VS Code contributions, dependencies, configuration, and build/test/package commands. |
| `package-lock.json` | Exact npm dependency lock for current package. |
| `tsconfig.json` | Strict ES2022/Node16 TypeScript build of `src/` and `test/`; excludes conflict copies. |
| `python-requirements-dev.txt` | Pinned development/test Python packages. |
| `.gitignore` | Excludes dependencies, build/release/test state, local project state, and conflict copies. |
| `.gitattributes` | Line-ending/byte-preservation rules for scripts and signed assets. |
| `.vscodeignore` | VSIX inclusion/exclusion boundary; excludes source/docs/tests/local state and includes required runtime assets. |
| `render.yaml` | Managed-service Render Blueprint with health path and auto-deploy disabled; historical plan value must not downgrade live service. |
| `render-accounts.yaml` | Separate account-service Render Blueprint and required environment names, auto-deploy disabled. |
| `.vscode/launch.json` | Extension-host debugging configuration. |
| `.vscode/tasks.json` | Repository build/test/package/operator task shortcuts. |
| `.vscode/settings.json` | Development workspace settings. |
| `.github/workflows/accounts-billing.yml` | Cross-platform CI for account, database, Edge, capability, embedding, and client contracts. |
| `.github/workflows/skill-service.yml` | Managed content/service CI and gated deploy/rollback controller. |

`package (Gilad Markman's conflicted copy 2026-09-10).json` and the matching conflicted lock file are Dropbox conflict copies, excluded from build and packaging. `debug.log` is ignored local output.

## Implementation source

The full per-file description of all 118 files under `src/` is in [Chapter 5](05_VS_Code_Extension.md#source-file-map). The apparent extra source file is the excluded Dropbox conflict copy in `src/project/`; active compilation uses the canonical `projectAssets.ts`.

The full per-file descriptions for the following implementation groups are in:

- managed skill bodies/envelopes: [Chapter 4](04_Managed_Skills_and_Agent_Hosts.md#files-and-implementation);
- MCP and 12 installed Python tool files: [Chapter 6](06_MCP_and_Local_Tools.md#files-and-implementation);
- 29 account-service files, 87 managed-service files, and 32 Supabase files: [Chapter 7](07_Hosted_Services_Auth_and_Data.md#service-file-map);
- 12 installer files and 55 operational/build scripts: [Chapter 8](08_Testing_Build_Installation_and_Operations.md#installer-file-map).

## Repository activation envelopes

The development repository contains thirteen tracked Codex activation envelopes under `.agents/skills/`. Each has native YAML front matter describing when it applies and one operational instruction: load the complete authenticated body through `get_skill`. They are product examples/current managed envelopes, but the repository `AGENTS.md` expressly prohibits activating them while developing EditorLM itself.

| File | Loaded workflow |
| --- | --- |
| `.agents/skills/editorlm-draft/SKILL.md` | Drafting and revision. |
| `.agents/skills/editorlm-embedding/SKILL.md` | Embedding and retrieval readiness. |
| `.agents/skills/editorlm-evidence-packet/SKILL.md` | Evidence-packet assembly. |
| `.agents/skills/editorlm-evidence-review/SKILL.md` | Evidence-gap review. |
| `.agents/skills/editorlm-finalize/SKILL.md` | Deliverable conversion and validation. |
| `.agents/skills/editorlm-medical-committee-argument/SKILL.md` | Medical committee/insurance advocacy. |
| `.agents/skills/editorlm-medical-evidence-classification/SKILL.md` | Evidence organization by impairment. |
| `.agents/skills/editorlm-plan/SKILL.md` | Document-specific planning. |
| `.agents/skills/editorlm-project-subject/SKILL.md` | Compact project definition. |
| `.agents/skills/editorlm-research/SKILL.md` | Corpus-grounded research. |
| `.agents/skills/editorlm-resolve-unclear-sources/SKILL.md` | User-assisted resolution of unreadable material. |
| `.agents/skills/editorlm-review/SKILL.md` | Draft review and evidence verification. |
| `.agents/skills/editorlm-source-processing/SKILL.md` | Approved source conversion, review, summary, and continuation. |

The server catalog additionally owns `editorlm-corpus` and the included `editorlm-handwriting-transcription` procedure. They are described in Chapter 4; the absence of matching root envelopes does not remove them from the authenticated managed catalog.

## Exact ledgers for grouped file families

The component chapters use directory globs where several files share one implementation contract. This section names those files individually so the catalog remains auditable.

### Account runtime selector

| File | Role and implementation |
| --- | --- |
| `gateway/account-service/.python-version` | Requests Python 3.12 from deployment/runtime managers; application dependency pins remain in `requirements.txt`. |

### Managed impairment-schedule dataset

| File | Role and implementation |
| --- | --- |
| `gateway/skill-service/law/editorlm_manifest.json` | Declares dataset scope, source version/hash, file relationships, minimum client, currency qualification, and permitted use. |
| `gateway/skill-service/law/chapter_description.json` | Maps schedule chapters to short navigation descriptions. |
| `gateway/skill-service/law/statute_no_disability.json` | Stores the hierarchy used for deterministic navigation without presenting a disability determination. |
| `gateway/skill-service/law/statute_dict.json` | Stores full retrievable provision text keyed by stable identifiers. |
| `gateway/skill-service/law/para_ids.json` | Defines stable provision identifiers used by search/retrieval responses. |
| `gateway/skill-service/law/source_locators.json` | Maps structured provisions back to the retained original HTML source. |

### Historical Supabase migrations

These files preserve the chronological development path. Fresh deployments use `gateway/supabase/baseline/001_accounts.sql` through `008_direct_alerts.sql`; operators must not replay this migration sequence over that installed baseline.

| File | Change originally introduced |
| --- | --- |
| `gateway/supabase/migrations/202608180001_editorlm_gateway.sql` | Initial account/embedding gateway schema and RPC foundation. |
| `gateway/supabase/migrations/202608180002_editorlm_beta_accounts.sql` | Beta account and credit model. |
| `gateway/supabase/migrations/202608210001_editorlm_gateway_hardening.sql` | Authority, validation, and accounting hardening. |
| `gateway/supabase/migrations/202608220001_editorlm_embedding_recovery.sql` | Recovery state for uncertain provider outcomes. |
| `gateway/supabase/migrations/202608220002_editorlm_embedding_policy.sql` | Embedding policy and operational controls. |
| `gateway/supabase/migrations/202608220003_editorlm_beta_allowance.sql` | Free-beta allowance behavior. |
| `gateway/supabase/migrations/202609030001_editorlm_skill_entitlement.sql` | Managed-skill entitlement model. |
| `gateway/supabase/migrations/202609030002_editorlm_free_grant_allowance.sql` | Free-grant accounting integration. |
| `gateway/supabase/migrations/202609040001_editorlm_capabilities.sql` | Capability catalog, releases, entitlements, and authorization. |
| `gateway/supabase/migrations/202609040002_capability_transport_authorization.sql` | Restricted capability-asset transport authorization. |

### Managed-service test modules represented by wildcards in Chapter 7

| File | Principal verification |
| --- | --- |
| `gateway/skill-service/test_capability_resolution.py` | Dependency ordering, compatible releases, signed envelopes, and resolution rejection paths. |
| `gateway/skill-service/test_capability_routes.py` | Authenticated catalog/authorization/resolution/asset HTTP behavior and safe errors. |
| `gateway/skill-service/test_capability_store.py` | Catalog schema, platform/locale/category filtering, and immutable release metadata. |
| `gateway/skill-service/test_schedule_app.py` | Protected schedule HTTP authorization, bounded inputs, result modes, and response shape. |
| `gateway/skill-service/test_schedule_store.py` | Dataset validation, hierarchy search, provision retrieval, locators, and source correspondence. |
| `gateway/skill-service/test_deployment_guard.py` | Deployment eligibility, exact-commit state transitions, failure handling, and rollback policy. |
| `gateway/skill-service/test_deployment_main.py` | End-to-end controller orchestration and gated production behavior. |
| `gateway/skill-service/test_deployment_render.py` | Restricted Render client requests, deployment polling, timeout, and error handling. |
| `gateway/skill-service/test_deployment_smoke.py` | Short-lived smoke identity lifecycle and non-disclosure. |
| `gateway/skill-service/test_deployment_snapshot.py` | Clean exact-Git snapshot creation and unexpected-content rejection. |

### Signed capability release contents

| Exact files | Role and implementation |
| --- | --- |
| `gateway/skill-service/capability-releases/editorlm.core/{1.4.0,2.1.0}/envelope.json` | Immutable signed core-package declarations consumed by resolution and client verification. |
| `gateway/skill-service/capability-releases/provider.codex/{1.4.0,2.1.0}/envelope.json` | Immutable signed Codex provider-package declarations. |
| `gateway/skill-service/capability-releases/provider.claude-code/{1.4.0,2.1.0}/envelope.json` | Immutable signed Claude Code provider-package declarations. |
| `gateway/skill-service/capability-releases/medical.il-disability/{1.4.0,2.1.0}/envelope.json` | Immutable signed medical-package declarations and asset hashes. |
| `gateway/skill-service/capability-releases/medical.il-disability/{1.4.0,2.1.0}/DisabilityStatue.html` | Versioned retained original law source installed by the package. |
| `gateway/skill-service/capability-releases/medical.il-disability/{1.4.0,2.1.0}/SOURCE_VERSION` | Human-readable source version accompanying each retained law asset. |
| `gateway/skill-service/capability-releases/medical.il-disability/{1.4.0,2.1.0}/sourceExtractor.js` | Package-owned deterministic extraction adapter for the retained source. |
| `gateway/skill-service/capability-releases/ocr.fra/{1.4.0,2.1.0}/envelope.json` | Signed French OCR package declarations. |
| `gateway/skill-service/capability-releases/ocr.fra/{1.4.0,2.1.0}/fra.traineddata` | Upstream French Tesseract model bytes verified by the envelope hash. |
| `gateway/skill-service/capability-releases/ocr.fra/{1.4.0,2.1.0}/tessdata-LICENSE` | Upstream license for the packaged OCR data. |

### Maintained RTF integration

| File | Role and implementation |
| --- | --- |
| `resources/rtf-editor/upstream.json` | Pins upstream repository/commit, maintained source directory, distribution identity/version, patch, and exclusions. |
| `resources/rtf-editor/rtf-3.3.1-editorlm.patch` | Baseline EditorLM patch series against the recorded upstream. |
| `resources/rtf-editor/upstream-links-save.patch` | Isolates link-navigation and save-related changes for upstream review. |
| `resources/rtf-editor/upstream-save-lifecycle.patch` | Isolates save-lifecycle behavior for upstream review. |
| `resources/rtf-editor/LICENSE.txt` | Preserves the upstream license with the redistributed maintained extension. |

### Default templates and generated Edge runtime

| File | Role and implementation |
| --- | --- |
| `resources/templates/defaults/Hebrew-Template.docx` | Pandoc reference DOCX used when Word automation is unavailable. |
| `resources/templates/defaults/Hebrew-Template.dotx` | Word template used by the normal Hebrew/RTL finalization path. |
| `gateway/supabase/functions/embedding-gateway/generated/LICENSE` | Carries the tokenizer dependency license beside the generated Edge runtime. |

### Shared non-code test fixtures

| File | Role and implementation |
| --- | --- |
| `test/evidenceSelectionCases.json` | Valid/invalid evidence-selection cases shared with the Python packet implementation. |
| `test/fixtures/source-paths.json` | Cross-language path-normalization and reserved-source cases used to keep TypeScript and Python behavior identical. |

## Test catalog

### Account, gateway, and service client tests

| Test file | Principal coverage |
| --- | --- |
| `accountBaseline.test.ts` | Reproducible baseline, module/release inventory, overwrite/tamper refusal. |
| `accountBrowserLink.test.ts` | One-time My Account browser proof, expiry/profile isolation, token non-disclosure, and safe number confirmation. |
| `accountColdStart.test.ts` | Cold hosted account readiness, routing, cancellation, and no background wake. |
| `accountDisplay.test.ts` | Snapshot contract, balance isolation, stale display, missing-account guidance. |
| `accountPage.test.ts` | Localized account page actions, busy state, close/refresh UI. |
| `accountRefreshContention.test.ts` | Session replacement, refresh ownership, contention, chronological sign-in/out. |
| `accountRefreshTransport.test.ts` | Header/body timeout for refresh responses. |
| `accountSetup.test.ts` | Restricted role/key setup, SCRAM, TLS URL, private CLI behavior. |
| `allowanceWarnings.test.ts` | 75% and exhausted warning thresholds. |
| `desktopCallback.test.ts` | Exact VS Code callback and PKCE/window routing. |
| `desktopHandoffPage.test.ts` | Browser return page behavior. |
| `embeddingGatewayClient.test.ts` | Chunk-only gateway calls, output/error validation, refresh retry, unknown usage. |
| `embeddingGatewayContract.test.ts` | Fixed model, request limits, forbidden metadata, recovery UUID. |
| `gatewayDatabaseIntegration.test.ts` | Production authority refuses end-user reservation RPC. |
| `gatewayDeployment.test.ts` | Baseline/Edge/account-host release checks and required external suites. |
| `gatewaySecurity.test.ts` | Pinned origins, redirects, deadlines, body bounds, safe errors. |
| `managedServiceOutage.test.ts` | Managed read deadline, cancellation, error identity, billing-safe outage behavior. |
| `publicError.test.ts` | Curated public diagnostics and exception redaction. |
| `skillGatewayClient.test.ts` | Named skill request/refresh/size/hash/shape and data minimization. |
| `projectWorkflowGatewayClient.test.ts` | Project workflow request and response contract. |
| `projectToolGuideGatewayClient.test.ts` | Platform guide request and response contract. |
| `impairmentScheduleGatewayClient.test.ts` | Bounded schedule inputs, source-view ID, patient-field rejection, refresh. |

### Capability and host integration tests

| Test file | Principal coverage |
| --- | --- |
| `capabilities.test.ts` | Package build/staging/publication/signature separation and OCR license. |
| `capabilityDownloads.test.ts` | Resolution signature, byte verification, no overwrite/traversal. |
| `capabilityManager.test.ts` | Journals, locks, resume, partial commits, idempotency, error preservation. |
| `capabilityRepair.test.ts` | Owned-asset rollback/repair/backups and redirected-path refusal. |
| `capabilityService.test.ts` | Full chronological setup, host failure/retry/deselection, independent packages. |
| `capabilitySetupInteraction.test.ts` | Setup/settings UI actions, selection state, native extension links, localization. |
| `settingsChanges.test.ts` | Safe component replacement/removal, cancellation, core/last-host constraints. |
| `setupConnectionRegression.test.ts` | Discovery versus real agent readiness and retained failures. |
| `setupDraft.test.ts` | Account-bound expiring pre-project choices and folder handoff. |
| `claudeMcpConfig.test.ts` | Claude merge/adopt/ownership/lock/remove and unrelated config preservation. |
| `claudeSetup.test.ts` | Claude trust/consent/extension/runtime prerequisites and retained runtime. |
| `codexMcpOwnership.test.ts` | Codex TOML ownership, legacy migration, backups, foreign-policy refusal. |
| `codexMigrationIntegration.test.ts` | Real legacy-to-shared-registry integration. |
| `mcpStage8.test.ts` | MCP allowlist, enable/disable, runtime SQLite/transitive assets, pruning. |
| `mcpBridgeRegistry.test.ts` | Multi-window routing, medical discovery, stale bridge, no unsafe repeat. |
| `modularProject.test.ts` | Host-specific envelopes, optional retirement, settings/OCR/capability UI. |
| `registrationInventory.test.ts` | Cross-version inventory, locks, uninstall identity, readiness, Claude ownership. |
| `projectAgentExtension.test.ts` | Only known agent extension navigation and no implicit installation. |

### Source, retrieval, and document-tool tests

| Test file | Principal coverage |
| --- | --- |
| `embeddingExactCount.test.ts` | Edge/desktop tokenizer parity, multilingual exact count, token splitting/provenance. |
| `embeddingIndex.test.ts` | Chunk/page spans, vector serialization/ranking, SQLite schema and privacy. |
| `embeddingService.test.ts` | Quote binding, reuse, batch/recovery/accounting, query cache, stale sources. |
| `sourceRegistry.test.ts` | Registry completion, summaries, policies, paths, hashes, corpus, scale, concurrency. |
| `sourceText.test.ts` | Line/location mapping, bounded search/continuation, stale/correction/long lines. |
| `summaryWaiver.test.ts` | Required/waived atomic policy, managed/user decisions, retired summaries, parity. |
| `registryLock.test.ts` | Node/Python shared lock, owner recovery, contention, error truthfulness. |
| `referenceChecker.test.ts` | Line/page/version/link/anchor/delivery checks and code exclusion. |
| `regulationsProcessing.test.ts` | Managed regulation registration/conversion without retained-source mutation. |
| `medicalSource.test.ts` | Safe retained regulation publication/registration and capability trust. |
| `medicalEvidence.test.ts` | Project map names but does not create/edit visible medical index. |
| `impairmentSource.test.ts` | Local anchored law extraction, digest failure, JSON/HTML correspondence. |
| `evidenceSelection.test.ts` | Shared schema 3/4 validation and safe diagnostics. |
| `evidencePdfTool.test.ts` | Exact approved pages, source hashes, atomic pair/recovery, links and installed runtime. |
| `test/evidence_pdf_test.py` | Python selection, rendering, assembly, link/bookmark/signature verification. |
| `renderedSourcePage.test.ts` | Managed launch, argument isolation, image geometry/hash/MCP results. |
| `test/rendered_source_page_test.py` | Python page/crop/contact-sheet/cache/bounds/version behavior. |
| `hebrewDocxTool.test.ts` | Template style, bidi runs, numbering, and invalid numbering refusal. |
| `wordOpenMode.test.ts` | Word open destination defaults/validation. |
| `wordRender.test.ts` | Word PDF export/render result and failure truthfulness. |
| `projectWorkflow.test.ts` | Large end-to-end managed project assets/tools/finalization/OCR/processing workflow suite. |
| `serverSkillAssets.test.ts` | Managed guidance invariants, no full bodies in project, manifest/service validation. |

### Project, UI, installer, and usage tests

| Test file | Principal coverage |
| --- | --- |
| `cleanInstallSandbox.test.ts` | Isolated read-only snapshots, no host reset/mount, guest keyboard/language. |
| `copilotDefault.test.ts` | Dedicated profile only, one-time migration, no host/sidebar mutation. |
| `gettingStarted.test.ts` | Localized Help lifecycle and setup completion behavior. |
| `installerAgentSelection.test.ts` | Base dependencies before optional host selection. |
| `installerCopilot.test.ts` | New-profile assistant settings only. |
| `installerOffice.test.ts` | Required maintained Office version on Windows/macOS packaging. |
| `installerProfile.test.ts` | JSONC/profile preservation, dependency migration, shared build input. |
| `installerProgress.test.ts` | Real observed progress, quiet/user waits, error propagation. |
| `installerRenderer.test.ts` | Pinned MSI, verification, UAC/failure/restart behavior. |
| `installerTabCleanup.test.ts` | Closes only installer-owned tabs. |
| `interfaceLocale.test.ts` | Window/project language isolation and complete English/Hebrew surfaces. |
| `panelInteraction.test.ts` | Account actions, stale operations, disclosure state, language changes. |
| `panelLiveData.test.ts` | Patch-not-replace live data, counters, expiry, collisions, no path leaks. |
| `pdfPageNavigation.test.ts` | Unicode path, exact page, separate tabs, viewer readiness, traversal rejection. |
| `projectFileVisibility.test.ts` | Owned hide/show/read-only patterns and no workflow controls. |
| `projectLayout.test.ts` | TypeScript/Python path parity, canonical registry keys, reserved subtrees. |
| `setupFolder.test.ts` | Safe empty local folder boundary. |
| `signInForm.test.ts` | Input validation, double submission, draft/focus, retry, stale response. |
| `signOut.test.ts` | Serialized account switch/sign-out, safe failure and view handling. |
| `usageConsent.test.ts` | Platform application-data path and two acknowledgements. |
| `projectIdentity.test.ts` | Stable identity across reopen/move/backup and path-reuse isolation. |
| `projectUsage.test.ts` | Codex/Claude/embedding parsing, attribution, persistence, privacy, unknown fields. |
| `usageHistory.test.ts` | Large-history probe budgets and fair cross-agent/project discovery. |
| `userSkills.test.ts` | User-skill stubs, preservation, retirement, receipt damage. |
| `webviewSecurity.test.ts` | Fresh nonce CSP and authorized inline code only. |
| `welcomeFocus.test.ts` | Welcome gates, initialized sign-in, focus/draft preservation. |
| `ownerReset.test.ts` | Preview-only default, pinned owner identity, rollback and non-test refusal. |
| `protectedSigningKey.test.ts` | DPAPI signing key round trip and no overwrite. |
| `signingBackup.test.ts` | Hidden password and portable encrypted backup tamper/wrong-password checks. |
| `embeddingKeySetup.test.ts` | Independent HMAC keys, exact settings, private CLI, DPAPI/tamper checks. |
| `supabaseMirror.test.ts` | Exact pinned Supabase source mirror used by release tests. |
| `projectFixture.ts`, `renderFixtures.ts` | Shared test-only project and renderer fixture helpers; no production code. |

## Documentation catalog

### Product and architecture (current intent/state)

| File | Role |
| --- | --- |
| `Docs/Product/EditorLM_Project_Summary.md` | Enduring product concept and NotebookLM distinction. |
| `Product/MVP_Scope.md` | Target user, minimum outcome, in/out scope. |
| `Product/Project_Lifecycle.md` | User/project states, setup, workflow, layout, responsibilities. |
| `Product/Glossary.md` | Preferred product terms and terms to avoid. |
| `Product/Planning_Outline.md` | Approved direction and deferred decisions; includes dated status. |
| `Architecture/Architecture.md` | Component/data boundary and deliberate non-components. |
| `Architecture/Codebase_Architecture_Guide.md` | Useful developer map but version snapshot 2.0.23; superseded by current code/book where different. |
| `Architecture/Project_Context_File_Design.md` | Project map/router/layout design. |
| `Architecture/Semantic_Retrieval_Design.md` | Local index/provider boundary and retrieval decisions. |
| `Docs/Repository_Context.md` | Mandatory documentation index; opening current-position snapshot is older than 2.2.4. |

### Implementation records

`Docs/Implementation/00_Overview.md` is the historic completion register. Files `01_Project_Setup.md`, `02_Project_Subject.md`, `03_Add_Sources.md`, `04_Source_Discovery_and_Status.md`, `05_Basic_Source_Processing.md`, `06_Format_Processing_and_Source_Locations.md`, `07_EditorLM_Account_and_Gateway.md`, `08_Embeddings_and_Semantic_Retrieval.md`, `09_Planning_Drafting_Verification_and_Delivery.md`, `10_OCR_and_Agent_Reviewed_Text.md`, `13_Server_Skills_and_Protected_Hosted_Assets.md`, `18_Word_HTML_Finalization.md`, `19_Server_Impairment_Schedule_and_On_Demand_Law_Text.md`, `20_MCP_Managed_Local_Operations.md`, `21_Capability_Packages_and_Agent_Selection.md`, `22_Accounts_and_Billing.md`, and `24_Local_Project_Token_Usage.md` explain delivered component requirements and evidence at their respective dates. `23_macOS_Feature_Parity.md` is explicitly deferred. `ImplementationLog.md` is chronological history, not current status authority. `Medical_Evidence_Changes_Summary_2026-09-10.md` is a pointer to the relocated implementation document.

### Account and operations documents

| File group | Role |
| --- | --- |
| `Accounts_and_Billing/00_Accounts_Signup_and_Billing_Plan.md` | Current policy/contracts for accounts, ledger, auth, admin, retention. |
| `01_Overview.md`, `02_Free_Signup_and_Credits.md` | Deployed model and code map; some deployment version rows are older snapshots. |
| `04_Execution_Evidence.md` | Hosted/client verification record. |
| `05_Manual_Retention.md`, `06_Beta_Operations.md`, `07_Fresh_Database_Deployment.md` | Operator runbooks and installed baseline receipts. |
| `14_Production_Deployment_and_Operations.md` | Deployed service boundary and deployment rules. |
| `Accounts_and_Billing/Future_Plans.md` | Remaining acceptance, payments, company accounts. |
| `Operations/12_Evaluation_Privacy_and_Packaging.md` | Standing evaluation and privacy/package checks. |
| `Operations/Windows_Installer.md` | Canonical Windows installer/runbook. |
| `Operations/macOS_Installer.md` | Built bundle and deferred native validation. |
| `Operations/Managed_Service_Deployment.md` | Manual/gated service deployment, skill publication, rollback. |
| `Operations/Release_Readiness.md` | Standing release gates; opening version snapshot is stale. |
| `Operations/Windows_Beta_Handoff.md` | Tester-facing Windows beta notes. |
| `Operations/RTF_Editor_Pilot.md` | Maintained editor changes, distribution, upstream return criteria. |
| `Operations/Release_2.0.24.md` through `Release_2.0.28.md` | Historical 2.0.x source-review/editor/sidebar/save releases. |
| `Operations/Release_2.1.0.md`, `2.1.1.md`, `2.1.2.md`, `2.1.3.md`, `2.1.4.md`, `2.1.6.md`, `2.1.8.md`, `2.1.9.md`, `2.1.10.md`, `2.1.11.md` | Historical 2.1.x candidates/releases, verification, artifacts, deployment state. |
| `Operations/Release_2.2.0.md` through `Release_2.2.4.md` | Latest release sequence; 2.2.4 is the current package/deployment record. |

For exact inventory, the release-series rows above include `Docs/Operations/Release_2.0.25.md`, `Docs/Operations/Release_2.0.26.md`, `Docs/Operations/Release_2.0.27.md`, `Docs/Operations/Release_2.1.1.md`, `Docs/Operations/Release_2.1.2.md`, `Docs/Operations/Release_2.1.3.md`, `Docs/Operations/Release_2.1.4.md`, `Docs/Operations/Release_2.1.6.md`, `Docs/Operations/Release_2.1.8.md`, `Docs/Operations/Release_2.1.9.md`, `Docs/Operations/Release_2.1.10.md`, `Docs/Operations/Release_2.1.11.md`, `Docs/Operations/Release_2.2.1.md`, `Docs/Operations/Release_2.2.2.md`, and `Docs/Operations/Release_2.2.3.md`. Each is a version-specific build, verification, artifact, deployment, and/or acceptance record; none overrides the matching newer 2.2.4 state.

### Document-system design, implementation, and experiments

| File | Role/status |
| --- | --- |
| `Document_plan/README.md` | Index for redesign documents and their mixed implemented/planned status. |
| `Corpus_Navigation_and_Knowledge_Architecture.md` | Artifact hierarchy and agent navigation reference. |
| `Source_Processing_Design.md` | Source scopes, pipeline, format behavior, artifacts, incremental rules. |
| `Source_Based_Artifacts_List.md` | Inventory of user/source-derived artifacts. |
| `Summary_Waiver_Policy.md` | Implemented law/regulation waiver contract. |
| `Skills_Consolidation_Audit.md` | Completed wording deduplication audit. |
| `Evidence_Packet_Implementation_Verification.md` | Implemented packet contract and automated/managed acceptance. |
| `Evidence_Packet_Rendering_Trial.md` | Renderer/link/performance trial evidence. |
| `Trial_Project_Script_Audit.md` | Trial-script review that motivated permanent managed tools. |
| `Parallel_Visual_Review.md` | Historical performance proposal; not current section-summary design. |
| `Astra_Long_Text_Cache_Trial.md`, `Astra_Text_Only_Trial.md` | Model/cache/time/token/cost experiments. |
| `Osmo7_Codex_Timing_and_Cost_Baseline.md`, `Osmo9_Terra_Comparison.md`, `Osmo10_Sol_High_Comparison.md`, `Osmo7_10_Consolidated_Comparison.md` | Comparative model/agent workflow experiments, not runtime policy. |
| `Document_plan/implementation/00_Corpus_and_Source_Summaries_Update.md` | User/artifact overview that seeded the current workflow; section 15 remains proposals. |
| `01_Registry_and_Corpus.md` | Implemented registry/corpus changes. |
| `02_Text_and_Locations.md` | Implemented canonical text/location/user completion changes. |
| `03_Source_Summaries.md` | Implemented combined summary/context contract. |
| `04_Writing_and_Verification.md` | Implemented writing/reference/delivery contract. |
| `05_Medical_Organization.md` | Implemented medical index/coverage/reference behavior. |
| `06_Visual_Reading_Aids.md` | Implemented page rendering/contact sheets/handwriting decisions. |
| `07_Evidence_Packets.md` | Implemented schema/navigation/verification design with acceptance gates. |
| `08_Medical_Evidence_Integration.md` | Integration, package, and user-acceptance record. |
| `09_Workflow_Approval_Boundaries.md` | Implemented processing-to-writing approval rules. |
| `10_Summary_Waiver_Policy.md` | Implemented policy/code/test stage. |
| `11_Parallel_OCR.md` | Implemented narrow guidance change; no scheduler. |
| `12_Managed_Skill_Guidance_Cleanup.md` | Implemented managed wording consolidation. |
| `13_Codex_Feasibility_Report.md` | Delegation experiments/evidence and remaining issues. |
| `13_Subagents_and_Parallel_Processing.md` | Proposed whole-source subagent design. |
| `14_Model_Routing.md` | Proposed delegated-task model policy. |
| `implementation/README.md` | Stage/status/dependency index. |

### Future and archive

`Docs/Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md`, `Accounts_Operations_At_Scale.md`, `Open_Technical_Decisions.md`, and the reference DOCX `AI_Tools_Data_Security_Plan.docx` are future inputs, not implemented behavior.

Every file under `Docs/Archive/` is history: `01A_Project_File_Visibility_Toggle.md`, `15_Remaining_Implementation_and_Release_Work.md`, `16_Impairment_Schedule_Navigation.md`, `17_Managed_Skill_Assets.md`, `21_Capability_Packages_dry_run_and_corrections_2026-09-05.md`, `21_Capability_Packages_review_history_2026-09-04.md`, `Accounts_and_Billing_Execution_Evidence_2026-09-05_06.md`, `Accounts_Track_B_Payments_Plan.md`, `Code_and_Guidance_Review.md`, `Managed_Asset_Relocation_Plan.md`, `Managed_Skills_MCP_Migration_Audit_2026-09-03.md`, `OCR_Accuracy_Upgrade_Plan.md`, `Release_History_2.0.x_2026-09-05_06.md`, `Release_Notes_2.0.0.md`, and `Release_Notes_2.0.1.md`. They explain superseded designs, reviews, and release chronology and must not override current code.

## Resources and assets

| Path | Contents and ownership |
| --- | --- |
| `resources/project-shell/` (28 files) | EditorLM-authored project map/router, 14 core skill envelopes, and 12 managed Python tools; described in Chapters 4 and 6. |
| `resources/Law/DisabilityStatue.html`, `SOURCE_VERSION` | Retained original law source and version for local exact-provision extraction; protected structured interpretation is not here. |
| `resources/capability-trust.json` | Trusted release-signing public key set bundled with client. |
| `resources/templates/defaults/Hebrew-Template.docx`, `resources/templates/defaults/Hebrew-Template.dotx` | Managed binary default templates copied into project state. |
| `resources/rtf-editor/` (5 files) | Upstream license/identity plus EditorLM patch series for link, RTL, and save lifecycle. |
| `resources/pdf-viewer/` (377 files) | EditorLM wrapper (`assets/main.mjs`, `main.css`, metadata/license) plus upstream Apache-2.0 PDF.js build, viewer, 168 binary CMaps, 111 locale FTL files, fonts, and maps. Only wrapper/integration changes are EditorLM code; upstream files are preserved dependencies. |
| `resources/runtime-dependencies/tiktoken/` (58 files) | Pinned upstream tokenizer JS/CJS/types/encoder JSON/WASM/license used by desktop and Edge generation; do not hand-edit generated/upstream files. |
| `gateway/skill-service/capability-releases/` (20 files) | Immutable signed release envelopes and declared assets for core, Codex, Claude, medical, and French OCR versions. Binary traineddata is upstream model data with license. |
| `media/editorlm.svg` | Extension Activity Bar icon. |
| `media/*.PNG` (4 files) | Development/product screenshots retained as binary visual references. |

## Generated, local, and non-source directories

| Path | Meaning |
| --- | --- |
| `node_modules/` | Installed npm dependencies. Recreate from lock file. |
| `out/` | Compiled TypeScript/tests. Recreate with `npm run compile`. |
| `release/` | Built VSIX/EXE/ZIP and independent packages; release evidence, not editable source. |
| `output/`, `.playwright-cli/` | Local UI/browser review output. |
| `.test-runtime/`, `.test-postgres/`, `.test-supabase/` | Local disposable/pinned test environments and data. |
| `vendor/` | Checked/built third-party extension inputs; governed by wrapper build scripts and upstream licenses. |
| `.editorlm/` in this development repository | Local ignored tool/project metadata; it is not an initialized user-project corpus. |
| `.agents/skills/` in this development repository | Thirteen tracked activation envelopes catalogued above. Repository rules prohibit activating them for source-code, test, planning, or documentation work here. |
| `supabase/.temp/cli-latest`, `supabase/.temp/linked-project.json`, `gateway/supabase/.temp/` | Supabase CLI version/link/cache metadata. These are operational machine state, not application source or database authority. |
| `.git/` | Git object/index/history; not application code. |

## Known repository hygiene items

- The working tree reviewed for this book already contained many modified/untracked planning, managed-skill, test, and release files; the book does not overwrite or resolve them.
- Dropbox conflict copies exist at the root and in `src/project/`; they are excluded but should be removed through an intentional cleanup after confirming they contain no unique work.
- `Docs/_to_delete/` contains four zero-byte lock/temp artifacts—`git-index-2.lock`, `git-index.lock`, `index.lock.1788897434`, and `rename-test.tmp`—not documentation.
- `Claude outputs/` contains experimental copies (`medical.SKILL.md`, `source-processing.SKILL.md`, `parallel-summarization.md`, an Osmo report, and `Claude outputs/claude-privacy-settings.json`). They are not current managed-service assets and are untracked at the review point.
- Several current indexes/overviews retain older version/deployment snapshots. This book identifies the conflicts; maintainers should later reconcile those source documents rather than using their stale opening status.
