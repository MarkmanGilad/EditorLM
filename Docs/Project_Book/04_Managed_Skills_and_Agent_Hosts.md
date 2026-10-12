# 4. Managed Skills and Agent Hosts

Codex, Claude Code and GitHub Copilot are implemented agent integrations. Cloud preinstalls all three and leaves selection empty until the user chooses. Desktop and Linux capability support, shared asset ownership and authenticated skill delivery are current behavior; archived Copilot plans are historical evidence. Remaining native lifecycle and representative quality acceptance is tracked in Chapter 9, not as an unimplemented Copilot feature.

## Contents

- [Purpose](#purpose)
- [Agent-host integration](#agent-host-integration)
- [Three layers of guidance](#three-layers-of-guidance)
- [Managed delivery and protection model](#managed-delivery-and-protection-model)
- [Managed skill catalog](#managed-skill-catalog)
- [Explicit references](#explicit-references)
- [User skills](#user-skills)
- [Managed stubs](#managed-stubs-envelopes)
- [Development-team skills](#development-team-skills)
- [Capability relationship](#capability-relationship)
- [Files and implementation](#files-and-implementation)
- [Maintenance guidance](#maintenance-guidance)

## Purpose

Managed skills provide task-specific guidance through native Codex and Claude Code discovery. EditorLM adds no skill interpreter, chat, planner or editor. The panel owns account/setup/registration state; the agent chooses the workflow from canonical project artifacts and managed guidance.

This chapter describes the implemented 06A/06B contract. Final version floors, packaging and deployed acceptance are tracked in [the implementation register](../Archive/Corrections/06_Implementation_Verification.md); this description is not a claim that the replacement has already shipped. Exact versions remain authoritative in `gateway/skill-service/manifest.json` and `src/gateway/managedContentCompatibility.ts`.

## Agent-host integration

The user selects Codex, Claude Code, or both during setup. The selection is stored in `.editorlm/state/capabilities.json` (`schemaVersion 1`, `hosts` with at most two distinct entries from `codex` / `claude-code`, `enabled` releases keyed by package id; `src/capabilities/projectState.ts`). Each host is a signed provider capability package (`provider.codex`, `provider.claude-code`) and receives an independent integration:

| Host | Router | Skill envelopes | MCP registration |
| --- | --- | --- | --- |
| Codex | `AGENTS.md` at the project root | `.agents/skills/editorlm-<skill>/SKILL.md` | User-level Codex configuration section `[mcp_servers.editorlm]` (`src/integrations/codexMcpConfig.ts`, `codexMcpRegistration.ts`, `codexMcpOwnership.ts`): `command` = retained private Node, `args` = `[server.js, "--bridge-registry", <registry>]`, `startup_timeout_sec = 30`, and one `[mcp_servers.editorlm.tools.<name>]` entry with `approval_mode = "approve"` for every tool in `editorLmMcpTools`. The MCP process finds the project from its working directory (`findProjectRoot` walks up to `.editorlm/PROJECT_MAP.md`). |
| Claude Code | `CLAUDE.md` at the project root | `.claude/skills/editorlm-<skill>/SKILL.md` | Project-local `.mcp.json` entry owned by EditorLM (`src/integrations/claudeMcpConfig.ts`, `claudeMcpRegistration.ts`): `{type: "stdio", command, args: [server, "--bridge-registry", <registry>, "--agent-host", "claude-code", "--project-root", <project>]}`; other servers in the file are preserved and only the owned entry (tracked by hash) is rewritten or removed. |

The MCP server treats the host as `codex` unless `--agent-host claude-code` is passed (`src/mcp/server.ts`). Every tool call verifies that the calling host is listed in `hosts`; otherwise it fails with `capability_provider_not_enabled` (missing state: `capability_project_not_configured`; invalid state: `capability_state_repair_required`). For `get_project_workflow` and `get_skill`, the body is returned as the text block for both hosts and additionally copied into `structuredContent.body` when the host is `claude-code`, because Claude consumes structured content in preference to text blocks; Codex keeps the text block and receives only version metadata in `structuredContent`.

The router files are generated from one source (`resources/project-shell/AGENTS.md`): the Claude copy replaces `AGENTS.md` with `CLAUDE.md` and `.agents/skills` with `.claude/skills` (`refreshManagedProjectAssets` in `src/project/projectAssets.ts`). Each router has a receipt (`.editorlm/state/codex-router.sha256`, `claude-router.sha256`); a router whose content no longer matches its receipt is never overwritten or deleted (`codex_router_collision` / `claude_router_collision`). Deselecting a host removes only its receipt-owned router and envelopes and leaves the other host intact.

Setup verifies the host extension, the retained Node runtime, the MCP registration, actual tool discovery through the server's `editorlm/setup-check` method and the project state ([Chapter 5](05_VS_Code_Extension.md), [Chapter 8](08_Testing_Build_Installation_and_Operations.md)). The extension-side bridge records a host as ready only after a real skill load succeeds (`recordAgentReadiness` in `src/integrations/editorLmBridge.ts`); discovery probes do not count. EditorLM never reads a host's account token, changes its model selection or reimplements its chat; it may open the host extension's details page and keep the Codex sidebar reachable (`src/integrations/codexSidebar.ts`).

For `get_skill_reference`, Codex receives each complete reference body once in text, with reference metadata in `structuredContent`; Claude Code also receives the bodies in `structuredContent.references`. This technical duplication is excluded from the single-body content budget but measured separately in transport acceptance.

## Three layers of guidance

### 1. Project router

`AGENTS.md` / `CLAUDE.md` comes from `resources/project-shell/AGENTS.md`. Its short bootstrap requests `get_project_workflow`; tool descriptions and schemas already come from MCP discovery. Missing guidance alone does not block approved work: the agent continues with available tools and judgment while preserving originals, authorization boundaries and truthful verification. It reports a material limitation and asks only for a concrete decision or missing permission.

### 2. Shared workflow and tool contracts

`workflow/WORKFLOW.md` owns startup, approvals, continuation, source protection, questions answered in chat, corrections and handoffs. Source Processing completes automatic conversion and records a concise source description. The recommended sequence includes Evidence Assessment and Document Review. Always briefly offer planning before drafting unless already offered or decided for the document. Create or revise a plan only after an explicit request or approval of planning. Without approval, or when the user declines or requests immediate writing, continue the requested document without a plan or substitute outline. Permission to create a plan is separate from approval of its contents. This also applies to medical arguments.

The Tool Guide and its topic routes/assets are retired. MCP descriptions and schemas own tool purpose, input shapes, response meanings, limits and recovery. Skills own the decisions requiring agent judgment. A review request alone does not authorize rewriting; multiple corrections proceed one at a time unless the user authorizes applying them together.

### 3. Task core and explicitly loaded references

The native envelope calls `get_skill` with the exact managed name. The result is the complete raw UTF-8 `SKILL.md`, including front matter and original whitespace: no added heading, protection wrapper, explanatory text or automatically appended reference. Each core declares its references and load conditions. The agent requests only required references via `get_skill_reference` and follows each complete returned body. A shared reference may require another shared reference under the same loaded declaring core; it is not a separate skill and does not establish another binding.

## Managed delivery and protection model

The authenticated service retains complete bodies. Projects contain discovery envelopes only. The manifest has 12 cores, nine explicitly identified references and the workflow. Each core declares `references` as an ID-to-condition mapping, or `[]`. The top-level reference catalog specifies each ID's file and required capability. Every reference must be declared by a consumer, every declared file must exist, and unlisted reference files fail release/startup validation. There are no renamed-skill compatibility aliases or project migrations.

`POST /v1/skills/get` serves one core. `POST /v1/skills/references/get` serves explicitly requested complete references. Public MCP arguments for references are the core `name` and ordered `reference_ids` (plus the normal optional workspace selector); agents supply no version or opaque binding token. The MCP process privately retains a successful core's version by workspace and core. Loading another core leaves existing bindings intact. A fresh process requires loading the core again. Missing or stale binding returns a recovery instruction to reload it, then retry the reference request.

The extension supplies the version and current enabled capability releases to the service. Requests check both the selected core's authorization and each requested reference's authorization, including a medical reference declared by a core capability skill. Missing content or instructions do not bypass a service authorization denial. Bearer credentials remain in the extension; the MCP child has none.

The service validates every requested ID before returning content, preserves request order and returns a prefix of whole references that fits the 9,500-token single-body response budget. It stops at the first non-fitting reference and returns that ID and the remaining IDs in `remaining_reference_ids`; it never truncates, skips ahead or silently omits them. Each unit is prevalidated to fit alone using `o200k_base`, with reserved response overhead. SHA-256 hashes and token costs are cached at startup/release/health validation, not recomputed for each reference request. Client-side digest validation remains required.

Workflow delivery still uses its separate protected-body contract, host/capability context and dropped-capability reporting. The raw-core rule applies to cores and reference bodies. `PROTECTION.md` remains part of workflow delivery, not a wrapper added to every core.

Gateway clients enforce the exact HTTPS origin `https://skills.editorlm.com`, reject redirects, validate shape, order, hashes, request ID, version, client floor and expiry, and use bounded managed-read deadlines. An expired access token gets one refresh attempt. Bodies below the client's known version floor fail with `managed_service_update_required`; clients below the service's floor fail with `client_update_required`. Bodies are fetched anew on explicit calls. The model is centralized release control and copying resistance, not secrecy from an authorized user controlling the client.

## Managed skill catalog

There are 12 core capability skills and two medical capability skills. References below are declared options with action-specific conditions, not automatic attachments. Versions and full load conditions are in the manifest.

| Managed name | Capability | Declared reference IDs | Purpose |
| --- | --- | --- | --- |
| `editorlm-corpus` | `editorlm.core` | `shared.source-references` | Navigates the automatically generated map, its status legend and canonical source records; owns citation guidance for answers in chat. |
| `editorlm-document-review` | `editorlm.core` | `handwriting.transcription`, `shared.source-references` | Reviews document quality and source support within the requested scope; a review alone does not authorize rewriting. |
| `editorlm-draft` | `editorlm.core` | `shared.hebrew`, `shared.source-references` | Offers planning; creates a plan only with explicit planning approval. Writes cited Markdown and continues approved creation without section-by-section pauses. |
| `editorlm-embedding` | `editorlm.core` | — | Checks automatic whole-corpus embedding, resolves blockers and uses local semantic retrieval under installation consent. |
| `editorlm-evidence-assessment` | `editorlm.core` | `evidence.medical-gaps`, `shared.source-references` | Finds material open gaps; creates EVIDENCE_GAPS.md only when needed, updates the existing file and removes verified resolved gaps. |
| `editorlm-evidence-packet` | `editorlm.core` | `shared.source-references` | Creates an approved original-page packet with document-aware main and local contents; the complete technical input belongs to the MCP schema. |
| `editorlm-finalize` | `editorlm.core` | `finalize.docx-templates`, `shared.hebrew`, `shared.source-references` | Produces or verifies the requested document format with structural validation and truthful visual-QA status. |
| `editorlm-medical-committee-argument` | `medical.il-disability` | `medical.regulation-matching`, `shared.source-references` | On request, prepares a plan and waits for explicit user approval before building the argument from source evidence and relevant current medical summary/classification when available; follows the selected organization and evidence-use rules. |
| `editorlm-medical-evidence-classification` | `medical.il-disability` | `medical.topic-summary`, `medical.regulation-matching`, `shared.source-references` | Creates MEDICAL_EVIDENCE.md in the user-selected grouping, and MEDICAL_SUMMARY.md when selected. Topic summary adds verified regulation analysis and dependencies without inferring diagnoses, percentages or entitlement. |
| `editorlm-plan` | `editorlm.core` | `shared.source-references` | Creates the requested or pre-draft document plan, with source scope and evidence needs. |
| `editorlm-source-acquisition` | `editorlm.core` | — | Acquires approved documents from HTTP(S) sites, including GitHub and Colab, preserving originals and immutable provenance. |
| `editorlm-source-processing` | `editorlm.core` | `source.resolve-unclear`, `handwriting.transcription` | Completes missing text, mandatory reviews and coverage left after automatic local conversion, within the approved scope. |

Research is retired: the workflow handles source questions in chat, Corpus declares their citation reference, and Source Acquisition handles approved internet documents. Handwriting Transcription and Resolve Unclear Sources are references, not independently loadable cores. The old Evidence Review, Review and GitHub Projects names are replaced without aliases.

## Explicit references

Paths below are relative to `gateway/skill-service/`. Five shared files and three single-owner files are the entire reference set; every consumer is recorded in the core catalog above.

| Reference ID | File | Required capability |
| --- | --- | --- |
| `source.resolve-unclear` | `shared-references/resolve-unclear-sources.md` | `editorlm.core` |
| `handwriting.transcription` | `shared-references/handwriting-transcription.md` | `editorlm.core` |
| `evidence.medical-gaps` | `skills/evidence-assessment/references/medical-evidence-gaps.md` | `medical.il-disability` |
| `medical.topic-summary` | `skills/medical-evidence-classification/references/topic-summary.md` | `medical.il-disability` |
| `medical.regulation-matching` | `shared-references/medical-regulation-matching.md` | `medical.il-disability` |
| `finalize.docx-templates` | `skills/finalize/references/docx-templates.md` | `editorlm.core` |
| `finalize.pdf-layout` | `skills/finalize/references/pdf-layout.md` | `editorlm.core` |
| `shared.hebrew` | `shared-references/hebrew-html.md` | `editorlm.core` |
| `shared.source-references` | `shared-references/source-references.md` | `editorlm.core` |

The six retired format references, standalone selection-schema reference and separate impairment-schedule reference are not delivered. DOCX rules are consolidated in `finalize.docx-templates`; regulation matching belongs to shared `medical.regulation-matching`; tool input details belong to MCP contracts. Missing guidance never authorizes inventing findings or claiming unavailable verification.

`shared.source-references` owns original-link lookup for all consumers. Reuse a current link or request only the needed lines/ranges with the saved full version and `detail: "links"` (up to 20 ranges). Prefer separate start/end line numbers, e.g. `line_ranges: [123, 145]`, over a full passage range; additional lines or ranges remain available when needed for the chosen citations. Current-version lookup returns no line text; never reread text solely to obtain a link. A changed version requires rereading current text before deriving the citation again. Declaring skills load the reference directly; Corpus provides the route when no declaring consumer is active. Medical Committee Argument may load it for a missing link under the same source-reference rules.

## User skills

User-authored skills live in the visible root folder `user Skills/<skill-name>/SKILL.md` (`userSkillRootRelative` in `src/project/userSkills.ts`; the folder is created by `src/project/projectInitializer.ts`). `syncUserSkillEnvelopes` runs on every asset refresh and:

- accepts a directory only when its name matches `^[a-z][a-z0-9-]{0,63}$`, does not start with `editorlm-`, and its `SKILL.md` front matter has a `name` equal to the directory name and a non-empty `description` (an empty folder is silently skipped; other failures are reported in `ignored`);
- writes, for each selected host, a separate discovery stub at `.agents/skills/<name>/SKILL.md` and/or `.claude/skills/<name>/SKILL.md` containing the copied front matter and the instruction to read and follow the user-owned source file, resolving relative references against its directory and never modifying it;
- records the stubs in `.editorlm/state/user-skill-stubs.json` (`schemaVersion 1`, source and stub hashes); on later runs it replaces only stubs whose content still matches the receipt, leaves a user-modified stub in place (retained in the receipt) and reports a foreign native skill at the same path as a conflict instead of overwriting it;
- never copies, edits or deletes the user's source files.

Precedence: `WORKFLOW.md` states that a relevant procedure under `user Skills/` takes precedence over overlapping managed defaults as long as it does not conflict with source protection, truthful verification or external-action approval rules. User skills are preserved across updates and resets because EditorLM owns only the generated stubs.

`.editorlm/skills/user/` is not a location the code creates, reads or synchronizes; the repository `CLAUDE.md` still mentions it, but user skills are only discovered from `user Skills/`.

### Managed stubs (envelopes)

`resources/project-shell/skills/stubs/` contains 12 short envelopes. `replaceManagedSkillsWithEnvelopes` checks non-medical stubs against the signed core declaration, with Source Acquisition activated only when declared (`deferredCore`). The two medical envelopes are generated from the enabled signed medical declaration; declared descriptions must cover the same scope as the service bodies.

Each selected host gets its own native skill folder. Receipts in `.editorlm/state/managed-skill-stubs.json` use schema 2 and envelope format 3 and bind name, host, capability, release, path and hash. Refresh preserves modified/foreign content, rejects collisions and missing receipts, and retires only unchanged receipt-owned envelopes. This is normal managed-asset ownership, not a legacy-project migration. User skills remain untouched.

## Development-team skills

Repository development skills under `skills/` include `grill-me`, `plan-review`, `stage-review`, `tdd-stage` and `ubiquitous-language`, with their native metadata. They are not installed into user projects. Historical checked-in `.agents/skills/editorlm-*` copies are not the shipped catalog and must not be activated for development-repository work. Managed workflow testing takes place only in dedicated initialized synthetic projects under explicit test authorization.

## Capability relationship

`editorlm.core` owns core skill declarations, the shared workflow and managed local tools. `medical.il-disability` owns the two medical skills, the two medical references, access to the impairment-schedule service and the retained original law HTML. The medical source is automatically published/registered locally; structured law data remains server-side. Provider packages select the host integration; OCR language packages provide language data.

`refreshManagedProjectMap` appends enabled capabilities to the map. Core and medical declaration changes require newly signed package releases; immutable existing releases are preserved. A shared-reference content change increments every declaring consumer's skill version and the catalog revision. A single-owner reference change increments its consumer. Compatibility floors must accompany behavior requiring a new tool contract.

## Files and implementation

| File or directory | Responsibility |
| --- | --- |
| `gateway/skill-service/manifest.json`, `skill_store.py` | Closed catalog, raw bodies, startup token/hash cache, reference binding and whole-unit packing. |
| `gateway/skill-service/skills/`, `shared-references/`, `workflow/` | Complete managed content. |
| `gateway/skill-service/app.py` | Authenticated core/reference/workflow/schedule routes and dual reference authorization. |
| `gateway/skill-service/release_skill.py` | Version propagation, catalog bump and content validation. |
| `src/gateway/skillGatewayClient.ts`, `projectWorkflowGatewayClient.ts` | Service requests and validated responses. |
| `src/gateway/managedContentCompatibility.ts`, `transportPolicy.ts`, `managedReadDeadline.ts` | Known floors, trusted origin, freshness and bounded reads. |
| `src/integrations/editorLmBridge.ts`, `src/mcp/server.ts` | Authorization, process-local per-core bindings, public tools and host-specific delivery. |
| `src/project/projectAssets.ts`, `userSkills.ts` | Managed receipts, native envelopes and preserved user-skill discovery. |
| `scripts/publish-server-skills.ps1`, `scripts/validate-skill-service.ps1` | Guarded wording publication and validation. |
| `test/mcpGuidance.test.ts`, `gateway/skill-service/test_skill_references.py` | Actual-content both-host transport, reference authorization, version binding and packing tests. |

## Maintenance guidance

1. Edit the owning complete body or declared reference in the service, never a user's managed envelope. Keep technical tool contracts in MCP descriptions/schemas and shared continuation policy in Workflow.
2. Synchronize changed discovery descriptions in bundled stubs and signed capability declarations. Do not edit development-repository managed envelopes as a substitute for shipped assets.
3. For a wording-only release, run `release_skill.py --bump-changed`, validate the service and use the guarded publisher. The publisher includes `shared-references/`; its integration tests check every affected consumer bump. Runtime/tool changes require the coordinated release path in chapter 8, not the wording-only shortcut.
4. Raise relevant service minimum client versions and client known-body floors together. Validate all units with the same tokenizer and measure actual both-host responses; separately record Claude's technical duplication and the MCP definition catalog.
5. Test installation ownership, authorization, reference recovery and native-agent behavior. Package and deploy only after the joint acceptance gates; verify the authenticated deployed service against the exact release.

Never patch managed tools or skills inside a normal user project to change product behavior. Update the product and deliver managed assets through the release process.

## GitHub Copilot integration

Codex and Copilot share AGENTS.md and .agents/skills. Managed assets are grouped by physical destination so removing either host retains the other host’s assets. A notice-only router remains for unselected hosts; user-owned routers are preserved.

[Implementation status and evidence](../Archive/Copilot/04_Copilot_Implementation_Verification_HE.md).

### HTML/PDF layout guidance

Finalize loads `finalize.pdf-layout` for HTML/PDF creation or validation. This authenticated reference contains the print CSS baseline and Markdown-to-styled-HTML-to-browser-PDF route, RTL tables, unbroken numeric tokens, local assets, hidden intermediates and page-by-page visual checks. The existing `editorlm-finalize` stub still loads the complete core through `get_skill`; `get_skill_reference` supplies the complete version-bound reference, including CSS. No full skill or CSS asset is copied into the application stub. Existing DOCX/PPTX routes and user skills remain unchanged. The managed finalizer remains available for structural validation; the guidance avoids its legacy HTML-through-LibreOffice PDF creation route when custom print styling would be lost.
