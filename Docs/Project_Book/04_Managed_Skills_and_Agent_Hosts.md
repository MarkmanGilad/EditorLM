# 4. Managed Skills and Agent Hosts

## Contents

- [Purpose](#purpose)
- [Agent-host integration](#agent-host-integration)
- [Three layers of guidance](#three-layers-of-guidance)
- [Managed delivery and protection model](#managed-delivery-and-protection-model)
- [Managed skill catalog](#managed-skill-catalog)
- [References included with skills](#references-included-with-skills)
- [User skills](#user-skills)
- [Development-team skills](#development-team-skills)
- [Capability relationship](#capability-relationship)
- [Files and implementation](#files-and-implementation)
- [Maintenance guidance](#maintenance-guidance)

## Purpose

Managed skills convert EditorLM's product rules into task-specific agent behaviour. They tell the agent host (Codex or Claude Code) how to define a Project Subject, run Source Processing, resolve unclear pages, embed and search, review evidence gaps, plan, draft, review and verify, finalize, build evidence packets, acquire repository files and, with the medical capability, classify medical evidence and prepare committee arguments. None of these decisions live in the EditorLM panel; the panel shows account and registration state only ([Chapter 5](05_VS_Code_Extension.md)).

EditorLM implements no skill interpreter of its own. Each host discovers skills natively from small local envelopes; the complete body is loaded at use time from the managed service (skills.editorlm.com) through the MCP tools `get_skill`, `get_project_workflow` and `get_project_tool_guide` ([Chapter 6](06_MCP_and_Local_Tools.md#mcp-tool-catalog)). The managed tools those bodies refer to are described in Chapter 6; the user-facing sequence they implement is in [Chapter 2](02_User_Workflow.md).

## Agent-host integration

The user selects Codex, Claude Code, or both during setup. The selection is stored in `.editorlm/state/capabilities.json` (`schemaVersion 1`, `hosts` with at most two distinct entries from `codex` / `claude-code`, `enabled` releases keyed by package id; `src/capabilities/projectState.ts`). Each host is a signed provider capability package (`provider.codex`, `provider.claude-code`) and receives an independent integration:

| Host | Router | Skill envelopes | MCP registration |
| --- | --- | --- | --- |
| Codex | `AGENTS.md` at the project root | `.agents/skills/editorlm-<skill>/SKILL.md` | User-level Codex configuration section `[mcp_servers.editorlm]` (`src/integrations/codexMcpConfig.ts`, `codexMcpRegistration.ts`, `codexMcpOwnership.ts`): `command` = retained private Node, `args` = `[server.js, "--bridge-registry", <registry>]`, `startup_timeout_sec = 30`, and one `[mcp_servers.editorlm.tools.<name>]` entry with `approval_mode = "approve"` for every tool in `editorLmMcpTools`. The MCP process finds the project from its working directory (`findProjectRoot` walks up to `.editorlm/PROJECT_MAP.md`). |
| Claude Code | `CLAUDE.md` at the project root | `.claude/skills/editorlm-<skill>/SKILL.md` | Project-local `.mcp.json` entry owned by EditorLM (`src/integrations/claudeMcpConfig.ts`, `claudeMcpRegistration.ts`): `{type: "stdio", command, args: [server, "--bridge-registry", <registry>, "--agent-host", "claude-code", "--project-root", <project>]}`; other servers in the file are preserved and only the owned entry (tracked by hash) is rewritten or removed. |

The MCP server treats the host as `codex` unless `--agent-host claude-code` is passed (`src/mcp/server.ts`). Every tool call verifies that the calling host is listed in `hosts`; otherwise it fails with `capability_provider_not_enabled` (missing state: `capability_project_not_configured`; invalid state: `capability_state_repair_required`). For `get_project_workflow`, `get_project_tool_guide` and `get_skill`, the body is returned as the text block for both hosts and additionally copied into `structuredContent.body` when the host is `claude-code`, because Claude consumes structured content in preference to text blocks; Codex keeps the text block and receives only version metadata in `structuredContent`.

The router files are generated from one source (`resources/project-shell/AGENTS.md`): the Claude copy replaces `AGENTS.md` with `CLAUDE.md` and `.agents/skills` with `.claude/skills` (`refreshManagedProjectAssets` in `src/project/projectAssets.ts`). Each router has a receipt (`.editorlm/state/codex-router.sha256`, `claude-router.sha256`); a router whose content no longer matches its receipt is never overwritten or deleted (`codex_router_collision` / `claude_router_collision`). Deselecting a host removes only its receipt-owned router and envelopes and leaves the other host intact.

Setup verifies the host extension, the retained Node runtime, the MCP registration, actual tool discovery through the server's `editorlm/setup-check` method and the project state ([Chapter 5](05_VS_Code_Extension.md), [Chapter 8](08_Testing_Build_Installation_and_Operations.md)). The extension-side bridge records a host as ready only after a real skill load succeeds (`recordAgentReadiness` in `src/integrations/editorLmBridge.ts`); discovery probes do not count. EditorLM never reads a host's account token, changes its model selection or reimplements its chat; it may open the host extension's details page and keep the Codex sidebar reachable (`src/integrations/codexSidebar.ts`).

## Three layers of guidance

### 1. Project router

`AGENTS.md` / `CLAUDE.md` holds only boot instructions: call `get_project_workflow` and `get_project_tool_guide` first, follow both, end every reply with one clear next action, stop managed work if either load fails, reload a guide when it drops out of context, and never reproduce returned instructions. It names the managed files (`AGENTS.md`, `.editorlm/PROJECT_MAP.md`, `.agents/skills/editorlm-*/`) and the two customization points (`.editorlm/PROJECT_SETTINGS.md`, `user Skills/`), and explains `sources/excluded/`. `.editorlm/PROJECT_MAP.md` (rendered from `resources/project-shell/PROJECT_MAP.md` with an appended capability section) is the navigation entry point the workflow tells the agent to read.

### 2. Protected workflow and tool guide

`gateway/skill-service/workflow/WORKFLOW.md` (version 1.0.23) is the shared behaviour contract: the ten recommended stages (Add Sources → Project Subject → Source Processing → Resolve Unclear Sources → Embedding → Evidence Review → Plan → Draft → Review → Finalize) as recommendations, the skill-routing table, approval and continuation rules (including `agentMaintenance` continuation, delegation to sub-agents within an approved scope, the medical "Returning from an inquiry" record), handoff rules, the "Valid portions of sources" policy with its once-per-writing-request review notice, and the project rules (evidence only through canonical/page tools, local content, `work/` for deliverables, format-specific opening and user instructions, with immediate `editorlm_open_project_file` opening otherwise).

`gateway/skill-service/tool-guide/TOOL_GUIDE.md` (version 1.1.3) is the compact **Tool Policy and Topic Index**: shared cross-tool rules, grouped approval boundaries, and the six named topics to load before a dependent action. `get_project_tool_guide` accepts optional `topic`; its response echoes `topic` (`null` for the index). The topic bodies under `tool-guide/topics/` hold the format- or action-specific procedure until the skills/reference revision merges them into their owning references. MCP descriptions and schemas remain the source for tool purpose and field shapes. The index is rendered per platform (`platform_rendering` in `skill_store.py` supplies the private Python invocation for Windows, macOS or Linux).

Both are loaded once per session and returned in full; sections wrapped in `<!-- capability:<id>:start -->` … `<!-- capability:<id>:end -->` are kept only when the project has that capability enabled (`capability_sections`). Optional capabilities the service could not honour are listed in `droppedCapabilities` and prefixed as a notice on the body (`bodyWithDroppedCapabilityNotice` in `server.ts`).

### 3. Task skill

The native envelope's front matter (`name`, `description`) tells the host when the skill applies. Its body is one instruction: call `get_skill` with the exact name. The service assembles the skill's `SKILL.md`, all of its own `references/*.md` and the manifest's `includedReferences` into one body, each reference appended once under an `## Included instructional reference: <path>` heading, wrapped in the `PROTECTION.md` non-disclosure text. The agent follows that body for the current action and returns to the calling skill when done.

## Managed delivery and protection model

The repository holds the complete bodies under `gateway/skill-service/`; initialized projects hold only envelopes. `gateway/skill-service/manifest.json` is the catalog authority: `skillCatalogRevision "154"`, `projectWorkflow` (1.0.23, minimum client 2.3.1), `projectToolGuide` (1.1.3, minimum client 2.4.4, with six versioned topics), a global `minimumClientVersion "2.1.11"` and, per skill, `capability`, `directory`, `version`, optional `includedReferences` and `minimumClientVersion`.

Service side (`app.py`, `skill_store.py`):

- Routes: `POST /v1/skills/get`, `POST /v1/project-workflow/get`, `POST /v1/project-tools/get`, `POST /v1/impairment-schedule/lookup`, plus unauthenticated `GET /healthz` and the capability routes ([Chapter 7](07_Hosted_Services_Auth_and_Data.md)).
- Every managed request needs the bearer token, `X-EditorLM-Client-Version` and `X-Client-Request-Id`; base entitlement is checked by RPC. A skill owned by a non-core capability additionally requires `X-EditorLM-Capability-Version` with the exact installed release and a release-authorization check.
- Skill names are restricted to the manifest (`NAME_PATTERN`); files are read only inside `gateway/skill-service/skills/`; included references must resolve inside that tree and end in `.md`; an assembled body above `MAX_BODY_CHARACTERS = 131,072` fails with `skill_body_too_large`.
- A client below the body's `minimumClientVersion` receives `409 client_update_required`.
- Responses carry `name`, `version`, `minimumClientVersion`, `sha256` of the body, `expiresAt` (15 minutes ahead), `requestId`, and `Cache-Control: no-store, private`.

Client side (`src/gateway/skillGatewayClient.ts`, `projectWorkflowGatewayClient.ts`, `projectToolGuideGatewayClient.ts`, `transportPolicy.ts`, `managedContentCompatibility.ts`):

- The service URL must be exactly `https://skills.editorlm.com` with no path, query, credentials or fragment (`trustedServiceUrl`, error `editorlm_service_origin_invalid`); redirects are errors; requests carry a timeout and an abortable managed-read deadline.
- Skill names must match `^editorlm-[a-z0-9]+(?:-[a-z0-9]+)*$`; the response shape, version formats and a 64-hex digest are validated; the SHA-256 is recomputed over the body and must match.
- The client refuses a body whose `minimumClientVersion` exceeds its own version and a body whose `expiresAt` is more than five minutes in the past or more than 24 hours ahead (`requireFreshManagedBody`, `managed_content_expired`). Bodies are fetched anew on every call and never cached by the extension.
- Known-body floors: `managedContentMinimumVersions` lists the minimum workflow (1.0.18), guide (1.0.74) and per-skill versions this client's tool surface requires; an older body fails with `managed_service_update_required`. Unknown skill names (future capabilities) are not floored.
- Bodies are reached only through the extension bridge; the MCP process holds no credentials.

The model is copying resistance and centralized update control, not secrecy: an authorized user controlling the client can inspect what the model receives. `PROTECTION.md` states the non-disclosure terms the agent must follow.

## Managed skill catalog

All sixteen manifest entries are listed. Capability is `editorlm.core` unless stated. "Includes" lists the skill's own `references/` folder (always assembled) plus manifest `includedReferences`. Minimum client version is 2.3.1 unless stated.

### Core skills

| Managed skill (`get_skill` name) | Version | Includes | Purpose and when it is invoked |
| --- | --- | --- | --- |
| `editorlm-project-subject` | 1.0.8 (min 2.1.11) | — | Defines or refines `work/PROJECT_SUBJECT.md` (one paragraph, 3–5 sentences, ≤120 words) after sources are registered; writes immediately when the direction is clear, then activates Source Processing to propose the scope, including relevant optional disability regulations. Invoked when the user states what the project should cover or starts a new source-based project. |
| `editorlm-source-processing` | 1.0.109 | own: `convertible-sources.md`, `corpus-map.md`, `docx-sources.md`, `notebook-sources.md`, `pptx-sources.md`, `visual-sources.md`, `xlsx-sources.md`; plus `handwriting-transcription/SKILL.md`, `draft/references/source-references.md` | Scopes and records approval, reuses the automatic extraction, chooses the convertible or visual route per format, resolves coverage gaps and mandatory reviews, writes the combined `GENERAL_SUMMARY.md` under the registered summary policy, updates the source record and hands off to embedding. Owns the "Maintained sources" continuation (`agentMaintenance`), the optional disability-regulations flow and the medical index during summarization. Invoked for process/extract/OCR/summarize requests. |
| `editorlm-corpus` | 1.0.19 | `source-processing/references/corpus-map.md` | Reads `CORPUS_MAP.md`, reports descriptions, summary paths, contexts, completion, approvals and summary policy through `editorlm_update_source_record`; retries the map with `editorlm_update_corpus_map`. Loaded by other skills before using completion records. |
| `editorlm-resolve-unclear-sources` | 1.0.26 | `handwriting-transcription/SKILL.md` | Lists unresolved pages and visual items (`item_type: "all"`, `status: "unresolved"`), creates and opens `work/UNREADABLE_PAGES.md` with recovered text, `[TO COMPLETE: …]` gaps and identity-bound page links, merges user completions as `corrected` with `text_origin: "user_supplied_unverified"`, and publishes through `editorlm_complete_source_review`. Invoked when processing leaves unreadable or incomplete content. |
| `editorlm-handwriting-transcription` | 1.0.7 (min 2.0.29) | — | Faithful transcription of handwritten pages from the original or OCR snapshot with inline markers (`[word?]`, `[UNREAD: …]`, `[MISSING FROM SCAN: …]`, `[ILLEGIBLE DELETED TEXT]`), no translation and no invented confidence. Included in the source-processing, resolve-unclear-sources and review bodies; also loadable directly. |
| `editorlm-embedding` | 1.0.16 | — | Records the selected embedding scope as a continuing approval, lets local maintenance execute and refresh it, runs one-time scopes through `editorlm_quote_embedding` → `editorlm_embed_sources` (with `source_scopes` for locations), and uses `semantic_search_sources` as navigation while reporting `partialSources` and `excludedSources`. Invoked for embed / readiness / search requests and by Source Processing after completion. |
| `editorlm-evidence-review` | 1.0.20 | own: `legal-and-disability.md`; plus `draft/references/source-references.md` | Identifies supported, missing and uncertain evidence before planning or writing; distinguishes an unprocessed registered source from a real gap; creates `work/EVIDENCE_GAPS.md` only on request; applies the medical "Returning from an inquiry" record. |
| `editorlm-plan` | 1.0.19 | `draft/references/source-references.md` | Creates or revises `work/<document-id>.PLAN.md` only when planning is requested, with per-section source scope and processing status. |
| `editorlm-draft` | 1.0.18 | own: `source-references.md`; plus `finalize/references/hebrew-html.md` | Writes or revises source-grounded Markdown under `work/` with the per-request review notice, one section at a time unless all-at-once work is requested, and the citation contract (`[sources/path#L…]` in `editorlm-source-ref` comments beside identity-bound page links). |
| `editorlm-review` | 1.0.24 | `handwriting-transcription/SKILL.md`, `draft/references/source-references.md` | Combined review and verification of a draft against original evidence; classifies claims (verified / verified with qualification / unsupported / not verifiable); creates `work/<document-id>.VERIFICATION.md` only for a requested full review; returns source gaps to Resolve Unclear Sources. |
| `editorlm-finalize` | 1.0.24 | own: `docx-templates.md`, `hebrew-docx.md`, `hebrew-html.md`; plus `draft/references/source-references.md` | Produces or validates DOCX (`editorlm_finalize_word`), HTML/PDF (`editorlm_finalize_document`) or other generator output under `work/`, with template/RTL rules, structural validation, cross-document link checks and visual QA of `review.pages[]`. |
| `editorlm-research` | 1.0.16 | `draft/references/source-references.md` | Answers questions from processed sources; creates `work/<NAME>.md` only when requested; external search/download only with approval, candidates under `work/retrieved/<site>/`, approved originals under `sources/retrieved/<site>/`. |
| `editorlm-evidence-packet` | 1.0.8 (min 2.2.5) | own: `selection-schema.md` | Builds a verified PDF packet from an approved exact page list via a schema-4 selection JSON under `.editorlm/tmp/` and `editorlm_build_evidence_pdf`; reports technical verification separately from visual review. |
| `editorlm-github-projects` | 1.0.1 (min 2.2.9) | — | Inspects public repositories and acquires approved files with commit-pinned provenance under `sources/retrieved/github.com/<owner>-<repo>/`, recorded through `editorlm_update_source_record.fields.acquisition`; hands files to Source Processing. Its envelope is bundled but activated only when the signed core capability declares it (`deferredCore` in `projectAssets.ts`). |

### Optional medical capability skills (`medical.il-disability`)

| Managed skill | Version | Includes | Purpose and when it is invoked |
| --- | --- | --- | --- |
| `editorlm-medical-evidence-classification` | 1.1.29 | own: `impairment-schedule.md`; plus `draft/references/source-references.md` | Organizes approved medical evidence by impairment in `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md` with an explicit `Approved scope` list, using `search_impairment_schedule` (structured view; never patient identifiers or narrative) as navigation, never as a determination. Invoked for classification requests and by Source Processing during an approved medical task. |
| `editorlm-medical-committee-argument` | 1.1.24 | `draft/references/source-references.md` | Prepares or revises source-grounded advocacy for Israeli medical committees or insurance assessments from checked passages and the current index; requires current processing, summaries (or valid waivers), embedding and classification coverage for the approved paths; never creates an impairment summary without a separate request. |

Both require the capability enabled for the project and the exact authorized package version; their envelopes are generated from the signed capability declaration rather than from the bundled stubs, and their rows in the workflow and tool guide are delivered only with the capability.

`gateway/skill-service/skills/hebrew-docx-generation/` is an empty directory and not a manifest entry; Hebrew DOCX guidance lives in `finalize/references/hebrew-docx.md`.

## References included with skills

| File | Purpose | Assembled into |
| --- | --- | --- |
| `draft/references/source-references.md` | Working references and delivery: retrieval-route freedom, `[sources/path#L12-L25]` citations, `<!-- editorlm-source-ref -->` and `<!-- editorlm-source-versions -->` blocks, identity-bound `open-pdf` links, label rules, PPTX/notebook file links. | draft, plan, review, finalize, research, evidence-review, source-processing, both medical skills |
| `source-processing/references/convertible-sources.md` | Direct-text, Office, HTML, spreadsheet and selectable-PDF route; coverage-gap fallback with `editorlm_submit_source_coverage`. | source-processing |
| `source-processing/references/visual-sources.md` | OCR / agent-vision route, review queue, page decisions, linked-image coverage route, completion and embedding continuation. | source-processing |
| `source-processing/references/corpus-map.md` | Registry update contract, summary policy and waivers, combined-summary completion and resume, description and navigation rules. | source-processing, corpus |
| `source-processing/references/docx-sources.md` | DOCX inventory, Writer derivative and embedded-image mappings, headers/footers, fields and revisions. | source-processing |
| `source-processing/references/xlsx-sources.md` | XLSX inventory, Calc derivative mapping, XLS interpretation checks. | source-processing |
| `source-processing/references/pptx-sources.md` | PPTX extraction, Impress limited-fidelity rendering, slide provenance. | source-processing |
| `source-processing/references/notebook-sources.md` | Notebook extraction limits, unsupported outputs, Colab acquisition. | source-processing |
| `evidence-packet/references/selection-schema.md` | Schema 4 (sectioned, document-aware) and schema 3 selection JSON, page/source constraints. | evidence-packet |
| `evidence-review/references/legal-and-disability.md` | Additional rules for legal and disability evidence-gap review. | evidence-review |
| `finalize/references/docx-templates.md` | Template choice (`.editorlm/templates/defaults/`, `sources/templates/`), delivery link resolution, Word anchor checks. | finalize |
| `finalize/references/hebrew-docx.md` | Hebrew and mixed-direction DOCX generation, validation, rendering and fallback. | finalize |
| `finalize/references/hebrew-html.md` | Semantic HTML/RTL rules for Hebrew Markdown and HTML/PDF delivery. | finalize, draft |
| `medical-evidence-classification/references/impairment-schedule.md` | Querying, interpreting, citing and qualifying the protected schedule; semantic fallback over embedded regulations. | medical-evidence-classification |
| `handwriting-transcription/SKILL.md` (a skill body used as a reference) | Transcription and uncertainty contract. | source-processing, resolve-unclear-sources, review |

## User skills

User-authored skills live in the visible root folder `user Skills/<skill-name>/SKILL.md` (`userSkillRootRelative` in `src/project/userSkills.ts`; the folder is created by `src/project/projectInitializer.ts`). `syncUserSkillEnvelopes` runs on every asset refresh and:

- accepts a directory only when its name matches `^[a-z][a-z0-9-]{0,63}$`, does not start with `editorlm-`, and its `SKILL.md` front matter has a `name` equal to the directory name and a non-empty `description` (an empty folder is silently skipped; other failures are reported in `ignored`);
- writes, for each selected host, a separate discovery stub at `.agents/skills/<name>/SKILL.md` and/or `.claude/skills/<name>/SKILL.md` containing the copied front matter and the instruction to read and follow the user-owned source file, resolving relative references against its directory and never modifying it;
- records the stubs in `.editorlm/state/user-skill-stubs.json` (`schemaVersion 1`, source and stub hashes); on later runs it replaces only stubs whose content still matches the receipt, leaves a user-modified stub in place (retained in the receipt) and reports a foreign native skill at the same path as a conflict instead of overwriting it;
- never copies, edits or deletes the user's source files.

Precedence: `WORKFLOW.md` states that a relevant procedure under `user Skills/` takes precedence over overlapping managed defaults as long as it does not conflict with source protection, truthful verification or external-action approval rules. User skills are preserved across updates and resets because EditorLM owns only the generated stubs.

`.editorlm/skills/user/` is not a location the code creates, reads or synchronizes; the repository `CLAUDE.md` still mentions it, but user skills are only discovered from `user Skills/`.

### Managed stubs (envelopes)

`resources/project-shell/skills/stubs/<skill>/SKILL.md` holds fifteen bundled envelopes (corpus, draft, embedding, evidence-packet, evidence-review, finalize, github-projects, medical-committee-argument, medical-evidence-classification, plan, project-subject, research, resolve-unclear-sources, review, source-processing). `replaceManagedSkillsWithEnvelopes` in `src/project/projectAssets.ts`:

- takes the non-medical bundled stubs, checks them against the signed `editorlm.core` declaration in `capabilities.json` (`capability_skill_declaration_mismatch` if the sets differ, except the deferred `editorlm-github-projects`), and writes each declared one to `.agents/skills/editorlm-<skill>/SKILL.md` and/or `.claude/skills/editorlm-<skill>/SKILL.md` for the selected hosts;
- generates envelopes for the skills declared by every other enabled capability (the two medical skills) from the declaration's `name` and `description`; a name that collides with a bundled envelope fails with `capability_skill_collision`;
- refuses to overwrite an envelope path whose current content is neither the expected content nor the receipt-recorded managed content (collision error), retires only receipt-owned unchanged envelopes that are no longer declared, and fails with `managed_skill_manifest_missing` when an `editorlm-*` skill folder exists without a receipt;
- records the result in `.editorlm/state/managed-skill-stubs.json` (`schemaVersion 2`, `envelopeFormatVersion "2"`, per-envelope name, host, package id, release version, path and hash);
- removes the retired location `.editorlm/skills/defaults/` (which is also excluded from Explorer visibility in `src/project/projectFileVisibility.ts`).

The stub descriptions are what the host uses to decide when a skill applies; they mirror the service bodies' front matter and must be kept in sync by hand.

## Development-team skills

Two sets of native skills exist in the repository for developing EditorLM itself; neither is copied into user projects by product code:

| Location | Purpose |
| --- | --- |
| `skills/grill-me/SKILL.md` | Clarifies an underspecified feature one question at a time before planning or coding. |
| `skills/plan-review/SKILL.md` | Reviews a plan for scope, dependencies, risks, tests and implementation readiness without changing code. |
| `skills/stage-review/SKILL.md` | Reviews an implemented change against requirements, diffs, tests and records. |
| `skills/tdd-stage/SKILL.md` | Implements an approved behaviour change through red–green–refactor. |
| `skills/ubiquitous-language/SKILL.md` | Establishes shared domain terminology. |
| `skills/*/agents/openai.yaml` | Native Codex metadata for the corresponding development skill. |
| `.agents/skills/editorlm-*/SKILL.md` (13 tracked envelopes: draft, embedding, evidence-packet, evidence-review, finalize, medical-committee-argument, medical-evidence-classification, plan, project-subject, research, resolve-unclear-sources, review, source-processing) | Checked-in copies of managed envelopes so that Codex sessions opened on the repository itself can activate managed skills. They are maintained by hand and lag the shipped stubs (no corpus, github-projects or handwriting envelope; the embedding description predates scoped embedding). The repository `AGENTS.md` / `CLAUDE.md` route development sessions to them. |

## Capability relationship

`editorlm.core` owns the core envelopes, the workflow, the tool guide and the managed tools. Optional packages add skills and assets: `medical.il-disability` contributes the two medical skills, the retained law source (`.editorlm/law/impairment-schedule/DisabilityStatue.html`) and access to `search_impairment_schedule`; OCR-language packages contribute Tesseract data only; `provider.codex` / `provider.claude-code` install and enable the host integration ([Chapter 7](07_Hosted_Services_Auth_and_Data.md)).

`src/project/projectAssets.ts` compares signed capability declarations with the bundled envelope set, detects collisions, writes each host's files atomically, retires only receipt-owned unchanged envelopes, and rejects missing or inconsistent manifests. `refreshManagedProjectMap` appends the enabled capability list to `.editorlm/PROJECT_MAP.md` between `<!-- editorlm-capabilities:start/end -->` markers. `refreshManagedTools` copies the managed Python tools ([Chapter 6](06_MCP_and_Local_Tools.md#managed-python-tools)) and deletes the retired `extract-html.py` and `build_hebrew_docx.py` only when their content hash matches a known shipped version.

## Files and implementation

### Server catalog and bodies

| File or directory | What it does |
| --- | --- |
| `gateway/skill-service/manifest.json` | Catalog revision, workflow/tool-guide versions, per-skill capability, directory, version, included references and minimum client versions. |
| `gateway/skill-service/skill_store.py` | Loads and validates manifest entries, assembles bodies with references, applies capability sections and platform rendering, enforces the size bound and computes hashes. |
| `gateway/skill-service/PROTECTION.md` | Non-disclosure text prepended and appended to every body. |
| `gateway/skill-service/app.py` | Authenticated routes for skills, workflow, tool guide, impairment-schedule lookup and capabilities; header validation; expiry stamping. |
| `gateway/skill-service/skills/**` | Complete skill bodies and references. |
| `gateway/skill-service/workflow/WORKFLOW.md` | Shared behaviour and approval/continuation policy. |
| `gateway/skill-service/tool-guide/TOOL_GUIDE.md`, `tool-guide/topics/` | Tool Policy and Topic Index plus versioned per-action topic guides. |
| `gateway/skill-service/release_skill.py` | Bumps changed skill versions, the workflow version and the catalog revision; reloads every skill to validate the manifest. |
| `gateway/skill-service/test_skill_store.py`, `test_managed_context.py`, `test_release_skill.py` | Delivery, reference, manifest, capability-section and release-script checks. |
| `scripts/publish-server-skills.ps1`, `scripts/validate-skill-service.ps1` | Guarded publication from `main` and service validation. |

### Project-side assets and synchronization

| File | What it does |
| --- | --- |
| `resources/project-shell/AGENTS.md` | Router source for both hosts. |
| `resources/project-shell/PROJECT_MAP.md` | Navigation template rendered per layout version and capabilities. |
| `resources/project-shell/skills/stubs/*/SKILL.md` | Bundled envelopes. |
| `src/project/projectAssets.ts` | Routers, envelopes, project map, managed tools and receipts. |
| `src/project/userSkills.ts` | User-skill validation and host stub synchronization. |
| `src/project/projectFileVisibility.ts` | Explorer visibility rules for hidden managed trees. |
| `src/capabilities/projectState.ts` | Validates and persists selected hosts and enabled releases. |
| `src/gateway/skillGatewayClient.ts`, `projectWorkflowGatewayClient.ts`, `projectToolGuideGatewayClient.ts` | Managed-service reads with shape, digest, version and freshness validation. |
| `src/gateway/transportPolicy.ts`, `managedContentCompatibility.ts`, `managedServiceTransport.ts`, `managedReadDeadline.ts` | Trusted origin, freshness window, known-body floors, transport deadlines. |
| `src/integrations/editorLmBridge.ts` | Authorizes managed reads from the MCP process and records host readiness after a real skill load. |
| `src/integrations/codexMcpConfig.ts`, `codexMcpRegistration.ts`, `codexMcpOwnership.ts`, `claudeMcpConfig.ts`, `claudeMcpRegistration.ts`, `claudeSetup.ts` | Host MCP registration and ownership. |
| `src/mcp/server.ts` | Exposes `get_skill`, `get_project_workflow` and `get_project_tool_guide`; host-specific `structuredContent`. |

## Maintenance guidance

Changing a managed skill, reference or the workflow:

1. Edit the complete body under `gateway/skill-service/skills/` or `workflow/WORKFLOW.md`, never a project envelope. Keep approval rules in the workflow or the canonical reference rather than duplicating them across skills; keep thresholds and schemas single-owner (for example OCR reasons in `ocr-source.py`, citation format in `source-references.md`).
2. If the envelope description should change, edit `resources/project-shell/skills/stubs/<skill>/SKILL.md` too and, for development sessions, the tracked `.agents/skills/editorlm-<skill>/SKILL.md`.
3. Run `python gateway/skill-service/release_skill.py --bump-changed`: it accepts only skill Markdown, `WORKFLOW.md` and `manifest.json` changes, bumps the patch version of each changed skill and of the workflow, increments `skillCatalogRevision`, and reloads every skill through `SkillStore` (restoring the manifest on failure).
4. Validate with `scripts/validate-skill-service.ps1` (or `python -m unittest discover -p "test_*.py"` and `py_compile` inside `gateway/skill-service/`).
5. Publish with `scripts/publish-server-skills.ps1 -Message "<short message>"`: it requires `main` tracking `origin/main` with identical commits, a clean index and matching fetch/push URLs, runs steps 3–4, stages only the service Markdown and manifest, and pushes.

Changing the tool guide: `TOOL_GUIDE.md` is outside `release_skill.py`'s scope; bump `projectToolGuide.version` in `manifest.json` by hand together with the guide and publish through the normal development flow.

Changing the tool surface: when a body starts to depend on new or changed MCP behaviour, raise that body's `minimumClientVersion` in the manifest and the matching floor in `src/gateway/managedContentCompatibility.ts`, then release the client ([Chapter 8](08_Testing_Build_Installation_and_Operations.md)). The global manifest minimum (2.1.11) and per-skill minimums are what the service enforces with `client_update_required`.

Adding a skill: create `gateway/skill-service/skills/<dir>/SKILL.md`, add the manifest entry (capability, directory, version, includes, minimum client), add a bundled stub for a core skill (and include it in the signed core declaration) or declare it in the capability release for an optional skill, add the workflow routing row, and extend `test_skill_store.py`.

Do not repair a defective envelope or tool inside a user project; update the product and refresh assets through a release.
