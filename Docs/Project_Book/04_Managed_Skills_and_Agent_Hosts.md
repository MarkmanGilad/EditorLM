# 4. Managed Skills and Agent Hosts

Plan-15 update, deployed at `7e2c399` on 2026-09-14: catalog 62; workflow 1.0.16, tool guide 1.0.22, Draft 1.0.11, Plan 1.0.13 and Review 1.0.16. Readiness checks use existing tools; outline scope and deferred-action guidance are concise. Minimum client remains 2.1.11; envelopes and shared references are unchanged. Historical reviewed snapshots below retain their dates.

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

Skills convert EditorLM's product rules into task-specific agent behavior. They tell the agent how to define a project, process sources, create summaries, embed, inspect evidence, write, verify, and deliver without moving those decisions into the narrow EditorLM panel.

EditorLM does not implement its own skill interpreter. It uses each host's native skill discovery. Local envelopes advertise when a skill applies; the complete body is loaded from the authenticated managed service through MCP.

## Agent-host integration

The user can select Codex, Claude Code, or both. Each host receives its own independent integration:

- Codex: root `AGENTS.md`, `.agents/skills/...`, and a shared user-level MCP registration that points to a project-bound retained runtime.
- Claude Code: root `CLAUDE.md`, `.claude/skills/...`, and project-local `.mcp.json` ownership.

Host selection is stored in `.editorlm/state/capabilities.json`. Provider packages are signed capabilities (`provider.codex`, `provider.claude-code`). Setup verifies the extension, retained Node runtime, MCP registration, tool discovery, and project state. Removing one host preserves the other.

EditorLM never reads the host's account token, changes its model selection, or implements its chat/sidebar. It can open the native extension details page and ensure the existing Codex sidebar remains available.

## Three layers of guidance

### 1. Project router

`resources/project-shell/AGENTS.md` becomes `AGENTS.md` or `CLAUDE.md`. It contains only boot instructions: load the protected project workflow and tool guide, read the project map, protect managed files, and end with one clear next action.

### 2. Protected workflow and tool guide

`gateway/skill-service/workflow/WORKFLOW.md` defines the shared workflow, approval/continuation rules, source protection, and skill routing. `gateway/skill-service/tool-guide/TOOL_GUIDE.md` defines current MCP use, approvals, exact source-processing constraints, and delivery/tool contracts.

The agent loads both at session start through `get_project_workflow` and `get_project_tool_guide`. They are returned in full, with capability-specific sections filtered by current project authorization.

### 3. Task skill

The native envelope's front matter identifies when the skill applies. Its first action calls `get_skill(name)`. The server assembles the exact `SKILL.md` plus declared references and returns one complete body. The agent follows it for that action.

## Managed delivery and protection model

The source tree contains complete skill bodies for server deployment, but initialized projects contain only small activation envelopes. `gateway/skill-service/manifest.json` is the catalog authority. At the reviewed state it declares catalog revision 57, workflow 1.0.15, tool guide 1.0.21, and fifteen managed skills.

The managed service:

- validates the request, bearer token, client version, UUID, entitlement, and capability version;
- restricts skill names to the manifest;
- reads files only inside the skill tree;
- includes declared references exactly once;
- bounds body size;
- adds version, hash, expiry, and request identity;
- filters optional-capability sections for the project workflow/tool guide.

This is copying resistance and centralized update control, not perfect secrecy. An authorized user controlling the client can inspect content delivered to a model.

## Managed skill catalog

### Core skills

| Managed skill | Role and current behavior |
| --- | --- |
| `editorlm-corpus` | Inspects or refreshes source-to-artifact navigation. It enforces registry-owned corpus state and the summary-policy contract. |
| `editorlm-project-subject` | Defines/refines the compact Project Subject. It supports a description-led path and a narrow document-led path; it drafts immediately when direction is sufficient. |
| `editorlm-source-processing` | Scopes approved processing; selects convertible or visual routes; produces current canonical text, locations, description, and policy-required combined summary; updates registry state; automatically hands off to embedding. |
| `editorlm-handwriting-transcription` | Shared specialist procedure for faithful transcription of handwriting, uncertainty notation, completeness, and page-by-page review. It is included by processing, resolution, and review where needed. |
| `editorlm-resolve-unclear-sources` | Presents unresolved pages/documents, creates the user completion artifact, records qualified user-supplied text, and returns to source completion. |
| `editorlm-embedding` | Quotes, embeds, and checks completed exact source paths; explains local index readiness and semantic retrieval. It uses standing installation consent. |
| `editorlm-evidence-review` | Identifies supported, missing, conflicting, uncertain, and not-yet-processed evidence. It distinguishes a real gap from an unprocessed source and asks before external research. |
| `editorlm-plan` | Creates or revises a document-specific `work/<document-id>.PLAN.md` only when planning is requested. |
| `editorlm-draft` | Creates or revises source-grounded work, with original evidence as authority and internal summaries/retrieval as navigation aids. |
| `editorlm-review` | Reviews and verifies a draft against registered originals, including claims, references, completeness, wording, and qualified uncertainty. |
| `editorlm-finalize` | Produces and validates DOCX, HTML, PDF, or presentation deliverables; applies template and Hebrew/RTL rules; requires structural and visual QA. |
| `editorlm-research` | Answers questions from the local corpus and, only with approval, researches external sources; creates a file only when requested. |
| `editorlm-evidence-packet` | Builds and verifies a PDF from a user-approved exact list of original evidence pages. |

### Optional medical capability skills

| Managed skill | Role and current behavior |
| --- | --- |
| `editorlm-medical-evidence-classification` | Organizes approved evidence by impairment in `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`; tracks exact scope and coverage; uses the protected schedule as navigation, never as an automatic determination. |
| `editorlm-medical-committee-argument` | Prepares or revises source-grounded advocacy for Israeli medical committees or insurance assessments. It requires current processing/embedding/classification for the approved scope but does not create an impairment summary unless separately requested. |

These two skills require the enabled `medical.il-disability` capability and exact authorized package version.

## References included with skills

| File | Purpose |
| --- | --- |
| `draft/references/source-references.md` | Common source citation, line/page link, version, and qualification rules for planning, drafting, research, review, finalization, and medical writing. |
| `source-processing/references/convertible-sources.md` | Deterministic route for direct/Office/HTML/spreadsheet/selectable-PDF conversion and location validation. |
| `source-processing/references/visual-sources.md` | OCR and agent-vision route, review queue, visual-version checks, completion, summary, and embedding continuation. |
| `source-processing/references/corpus-map.md` | Registry update contract, summary policy/waiver, combined-summary completion/resume, description, and corpus mapping. |
| `evidence-packet/references/selection-schema.md` | Approved evidence-selection JSON schema and page/source constraints. |
| `evidence-review/references/legal-and-disability.md` | Extra rules for legal/disability evidence-gap review. |
| `finalize/references/docx-templates.md` | Starter/template selection and Word/DOCX template behavior. |
| `finalize/references/hebrew-docx.md` | Hebrew and mixed-direction DOCX generation, validation, rendering, and fallback. |
| `finalize/references/hebrew-html.md` | Safe semantic HTML/RTL rules used by drafting and finalization. |
| `medical-evidence-classification/references/impairment-schedule.md` | How to query, interpret, cite, and qualify the protected schedule. |

## User skills

User-authored skill sources live in the visible `user Skills/<name>/SKILL.md` tree. `src/project/userSkills.ts` validates names and front matter, creates separate owned discovery stubs under `.agents/skills/` and `.claude/skills/`, and records receipts so synchronization removes only unchanged generated files.

Invalid or incomplete user skills are preserved but not exposed to the host. Foreign native skills and user edits are never deleted. A relevant user procedure takes precedence over overlapping defaults only when it remains consistent with source protection, truthful verification, and external-action approval rules.

## Development-team skills

The repository root `skills/` directory is for developing EditorLM itself; these are not copied into user projects:

| File | Purpose |
| --- | --- |
| `skills/grill-me/SKILL.md` | Clarifies an underspecified feature one question at a time before planning/coding. |
| `skills/plan-review/SKILL.md` | Reviews a plan for scope, dependencies, risks, tests, and implementation readiness without changing code. |
| `skills/stage-review/SKILL.md` | Reviews an implemented stage against requirements, diffs, tests, and records. |
| `skills/tdd-stage/SKILL.md` | Implements an approved behavior change through red-green-refactor. |
| `skills/ubiquitous-language/SKILL.md` | Establishes shared domain terminology. |
| `skills/*/agents/openai.yaml` | Native metadata for discovering the corresponding development skill. |

## Capability relationship

`editorlm.core` owns the core managed envelopes and workflow. Optional packages may add skills and assets. The medical package contributes its two skills plus retained law source behavior; OCR-language packages contribute Tesseract data, not writing guidance; provider packages install/enable the host integration.

`src/project/projectAssets.ts` compares signed capability declarations with the bundled core envelope set, detects collisions, writes each host's files atomically, retires only receipt-owned unchanged envelopes, and rejects missing or inconsistent manifests.

## Files and implementation

### Server catalog and bodies

| File or directory | What it does and how |
| --- | --- |
| `gateway/skill-service/manifest.json` | Maps workflow/tool-guide/skill files to versions, minimum client versions, owning capabilities, and included references. |
| `gateway/skill-service/skill_store.py` | Loads and validates manifest entries, exact bodies, references, platform sections, capability sections, hashes, and size limits. |
| `gateway/skill-service/app.py` | Authenticated HTTP routes for `get_skill`, workflow, tool guide, schedule, and capability endpoints. |
| `gateway/skill-service/skills/**` | Complete managed skill and reference Markdown served to authorized clients. |
| `gateway/skill-service/workflow/WORKFLOW.md` | Shared behavior and approval/continuation policy. |
| `gateway/skill-service/tool-guide/TOOL_GUIDE.md` | Tool-level operating contract. |
| `gateway/skill-service/release_skill.py` | Validates a wording-only change, bumps affected versions/catalog, and coordinates a safe Git release update. |
| `gateway/skill-service/test_skill_store.py` | Verifies complete delivery, references, manifest coherence, filtering, bounds, and skill-specific invariants. |
| `gateway/skill-service/test_managed_context.py` | Verifies optional capability sections in workflow/tool-guide payloads. |

### Project-side assets and synchronization

| File | What it does and how |
| --- | --- |
| `resources/project-shell/AGENTS.md` | Minimal startup router copied for selected hosts. |
| `resources/project-shell/PROJECT_MAP.md` | Navigation template rendered for layout version and enabled capabilities. |
| `resources/project-shell/skills/stubs/*/SKILL.md` | One small native envelope for each core managed skill. |
| `src/project/projectAssets.ts` | Installs/refreshes routers, envelopes, project map, managed tools, and capability sections with ownership checks. |
| `src/project/userSkills.ts` | Synchronizes visible user skills into host-native discovery locations without owning their source. |
| `src/capabilities/projectState.ts` | Validates and persists selected hosts and enabled capability releases. |
| `src/gateway/skillGatewayClient.ts` | Sends the bounded skill name and validates freshness, hash, identity, and response shape. |
| `src/gateway/projectWorkflowGatewayClient.ts` | Fetches the project workflow with current capability context. |
| `src/gateway/projectToolGuideGatewayClient.ts` | Fetches the platform-specific tool guide with current capability context. |
| `src/integrations/editorLmBridge.ts` | Authorizes managed reads and records successful host readiness after a real skill load. |
| `src/mcp/server.ts` | Exposes `get_skill`, `get_project_workflow`, and `get_project_tool_guide` to the agent. |

## Maintenance guidance

- Change complete managed bodies in `gateway/skill-service/`, not project envelopes.
- Keep envelopes concise and limited to discovery plus `get_skill` activation.
- Update the manifest version for every changed body/reference and the catalog revision for publication.
- Preserve exact minimum-client compatibility; a server wording update must not require capabilities missing from distributed clients.
- Run skill-store, server-asset, publisher, and managed-service tests before publication.
- Do not edit generated envelopes inside a user project to fix a product defect; update the product and refresh through a release.
- Keep approval rules in the shared workflow or canonical reference rather than duplicating them across many skills.
