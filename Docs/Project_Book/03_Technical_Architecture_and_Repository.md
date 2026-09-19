# 3. Technical Architecture and Repository Structure

## Contents

- [Runtime topology](#runtime-topology)
- [Trust and data boundaries](#trust-and-data-boundaries)
- [Repository structure](#repository-structure)
- [Generated user-project structure](#generated-user-project-structure)
- [Source lifecycle and local data contracts](#source-lifecycle-and-local-data-contracts)
- [Embedding and retrieval architecture](#embedding-and-retrieval-architecture)
- [Capability architecture](#capability-architecture)
- [Concurrency, locking and recovery](#concurrency-locking-and-recovery)
- [Platform support](#platform-support)
- [Architectural invariants](#architectural-invariants)
- [Architecture implementation map](#architecture-implementation-map)

## Runtime topology

```text
User
  -> VS Code
      -> EditorLM extension host (TypeScript/Node, src/extension.ts)
          -> local project files, registry, index and managed Python tools (.editorlm/tools/)
          -> automatic source queue (registration -> extraction/OCR -> canonical publication)
          -> local named-pipe bridge (per window, random secret)
          -> EditorLM account / managed-service / embedding-gateway HTTPS clients
      -> agent host: Codex (openai.chatgpt) and/or Claude Code
          -> retained private Node MCP runtime (stdio, src/mcp/server.ts, node:sqlite)
              -> named-pipe bridge to the matching EditorLM window
                  -> source, review, embedding, search and delivery services in the extension host

Hosted boundaries (chapter 7)
  account website            https://app.editorlm.com        (Render, FastAPI)
  managed service            https://skills.editorlm.com     (Render, FastAPI: skills, workflow, tool guide,
                                                              capability catalog/assets, impairment schedule)
  Supabase Auth + PostgreSQL + embedding Edge Function -> OpenAI text-embedding-3-large
```

`src/extension.ts` is the desktop entry point. It owns UI registration, account state, capability setup, project initialization and refresh, source watching and reconciliation, the automatic extraction queue, embedding maintenance, PDF navigation, usage collection and the authenticated bridge.

`src/mcp/server.ts` is a separate stdio process launched by the agent host from a retained private Node runtime that includes `node:sqlite`. It exposes the EditorLM MCP tools (24 `editorlm_*` tools plus `get_skill`, `get_project_workflow`, `get_project_tool_guide`, `semantic_search_sources` and, with the medical capability, `search_impairment_schedule`; see [Chapter 6](06_MCP_and_Local_Tools.md#mcp-tool-catalog)). It never holds hosted credentials. Every call is routed through a per-window bridge descriptor and secret to the live VS Code window that owns the same workspace; the window performs the operation and returns a bounded result.

Three local actors therefore share one project: the extension host (state authority and local automation), the managed Python tools it spawns (`.editorlm/tools/*.py`, run with the private Python runtime), and the agent (reasoning, review, summaries, writing) acting only through MCP tools and ordinary file operations. Nothing runs in the background on behalf of the agent: the local queue extracts and OCRs; completions, summaries and writing happen inside an agent conversation.

## Trust and data boundaries

### Local project boundary

The active workspace is the authority for originals, canonical text, location maps, summaries, work products and the vector index. Path normalization (`src/shared/projectPaths.ts`, `src/core/projectLayout.ts`, `resources/project-shell/tools/project_layout.py`) rejects traversal, absolute-path substitution, reserved source material (`sources/starter`, `sources/examples`, `sources/templates`, `sources/excluded`), source spelling collisions (two physical names normalizing to one NFC path), hard-link aliasing in protected paths and cross-workspace calls. Source paths are compared in NFC; physical NFD names remain accessible.

### Extension-host boundary

The extension holds the EditorLM session in VS Code SecretStorage and is the only desktop process that talks to hosted services. The MCP process authenticates to it with a random bridge secret and must match the registered workspace and the selected host. Mutating tool calls require a trusted VS Code workspace; granting trust wakes pending local work. Managed Python tools receive an ownership token (`EDITORLM_SOURCE_OPERATION`) and refuse to publish without it.

### Hosted boundary

Three HTTPS origins are pinned in `src/gateway/transportPolicy.ts` (machine-scoped settings, no staging endpoint):

- the Supabase project for Auth/PostgREST and the `embedding-gateway` Edge Function;
- `https://skills.editorlm.com` for managed workflow, skill bodies, the tool guide, capability catalog/authorization/assets and the impairment-schedule lookup;
- `https://app.editorlm.com` for browser account flows.

Clients refuse redirects, bound response size and time, validate response freshness and request identity, and expose only allowlisted public errors (`src/shared/publicError.ts`).

### What crosses each boundary

| Data | Stays local | Leaves the machine |
| --- | --- | --- |
| Source files, canonical text, location maps, summaries, corpus map, plans, drafts, deliverables | yes | never |
| Vectors, chunk provenance, quotes, query cache | `.editorlm/index.sqlite` | never |
| Chunk text for embedding; query text for semantic search | copy kept in the index | to the embedding gateway only, ≤8 chunks / 24,000 UTF-16 code units per request, never with paths, filenames, summaries or conversations |
| Impairment-schedule lookups | — | query text / provision id only, never patient text |
| EditorLM session, account e-mail, token balance | SecretStorage / `.editorlm/state/account-snapshot.json` | account and managed service |
| Per-project usage ledger and identity | `.editorlm/usage.sqlite`, `.editorlm/project-identity.json` | never |
| Provider keys | never present locally | server-side only |

## Repository structure

The repository root holds `package.json` (version 2.3.1), `tsconfig.json`, `.vscodeignore`, `render.yaml` and `render-accounts.yaml` (Render blueprints for the two hosted services), `python-requirements-dev.txt`, the repository's own `AGENTS.md`/`CLAUDE.md` development guides and `README.md`.

| Path | Responsibility |
| --- | --- |
| `src/` | The VS Code extension and everything that runs locally: `extension.ts` (composition root), `capabilities/` (signed capability packages, transactional install, owned assets, medical source), `core/` (project layout, settings, languages, usage consent, allowance warnings, client version), `embedding/` (chunker, index store, embedding service, scoped chunks, maintenance, identity, query usage), `gateway/` (pinned HTTPS clients for account, embedding, skills, workflow, tool guide, capabilities, schedule), `impairmentSchedule/` (local law-provision extractor), `integrations/` (bridge, MCP runtime and host registration, PDF viewer/navigation, OCR readiness, installer activation, uninstall), `mcp/` (stdio server and bridge client), `project/` (initializer, managed assets, file visibility, user skills, structure migration, setup folder), `shared/` (registry state and operations contracts, location map, coverage, formats, locks, atomic writes, workspace identity), `sources/` (registration, reconciliation, identity, queue, readiness, publication, reviews, text, references, evidence links, summary policy), `tools/` (managed-tool service, rendering, evidence selection, review requests), `ui/` (panel, welcome, sign-in, account page, capability setup, getting started), `usage/` (per-project usage ledger and worker) |
| `resources/project-shell/` | Managed assets copied into initialized projects: `AGENTS.md` (host-neutral router template), `PROJECT_MAP.md` (project map template), `skills/stubs/<name>/SKILL.md` (15 native skill envelopes), `tools/*.py` (the 25 managed Python tools) |
| `resources/pdf-viewer/` | EditorLM PDF custom editor (`editorlm.pdfView`) with bundled PDF.js upstream assets (`assets/`, `UPSTREAM.md`, `LICENSE.txt`) |
| `resources/rtf-editor/` | Patches and upstream pin for the maintained RTF Markdown editor (`rtf-3.3.1-editorlm.patch`, save/link patches, `upstream.json`) |
| `resources/runtime-dependencies/tiktoken/` | Pinned `cl100k_base` tokenizer runtime used offline for exact token counts |
| `resources/templates/defaults/` | Managed DOCX templates (`Hebrew-Template.docx`, `Hebrew-Template.dotx`) |
| `resources/Law/` | Retained original impairment-schedule HTML (`DisabilityStatue.html`) and `SOURCE_VERSION`; structured schedule data stays server-side |
| `resources/capability-trust.json` | Trusted public keys for capability-release signature verification |
| `gateway/skill-service/` | Hosted managed service: `app.py`, `skill_store.py`, `schedule_store.py`, `capability_*.py`, `deployment_*.py`, `manifest.json` (catalog revision 146), `skills/<name>/SKILL.md` with `references/`, `workflow/WORKFLOW.md`, `tool-guide/TOOL_GUIDE.md`, `law/*.json` (structured schedule), `capability-releases/<id>/<version>/` (signed envelopes and assets for `editorlm.core`, `provider.codex`, `provider.claude-code`, `medical.il-disability`, `ocr.fra`), tests, `Dockerfile` |
| `gateway/account-service/` | Hosted account website: passwordless sign-in completion, My Account, admin/MFA, credit requests, browser and desktop handoff, closure; `serve.py`, `web_app.py`, `*_routes.py`, tests |
| `gateway/supabase/` | Consolidated PostgreSQL baseline (`baseline/001…008`), historical `migrations/`, the `embedding-gateway` Edge Function (`functions/embedding-gateway/`, with the generated shared tokenizer under `generated/`), `config.toml`, database tests |
| `test/` | TypeScript integration/unit tests (`*.test.ts`), Python tool tests (`*_test.py`), probes, host-acceptance harnesses (`plan14_host_*`), fixtures |
| `scripts/` | Build, verification, release, signing, capability publication, account-database, key setup, smoke, clean-install sandbox and operator utilities (`.cjs`, `.ps1`, `.py`, `.sql`, `.cmd`) |
| `installer/` | Windows Inno Setup script (`EditorLM.iss`), PowerShell installer and progress UI, private Node/Python runtime installers and manifests (`node-runtime-manifest.json`, `ocr-runtime-manifest.json`, `python-requirements-runtime.txt`), profile configuration, `macos/` bundle sources |
| `skills/` | Development-team workflow skills for maintaining this repository (`grill-me`, `plan-review`, `stage-review`, `tdd-stage`, `ubiquitous-language`); not the user-project managed skill catalog |
| `.agents/skills/editorlm-*/` | Native skill envelopes present in the repository's own workspace so the development agent can use the product skills |
| `.github/workflows/` | `accounts-billing.yml` and `skill-service.yml` CI/deployment workflows |
| `.vscode/` | Launch, task and workspace settings for extension development |
| `vendor/` | Third-party extension sources and build inputs used by packaging (`office-viewer-source`, `office-viewer-build`, `rtf-markdown-editor`); not EditorLM domain code |
| `Docs/` | This book (`Project_Book/`), `Future_Plans/`, `Archive/`, the temporary `Document_plan/Automatic_Parsing/` and `Rearange tools/14_*` plans, and `Repository_Context.md` (index) |
| `media/`, `Claude outputs/`, `supabase/.temp/` | Marketing images, ad hoc experiment outputs and Supabase CLI link state; not source of truth |
| `out/`, `release/`, `output/`, `.test-*`, `node_modules/`, `.playwright-cli/` | Generated build, VSIX/installer, review artifacts, local dependencies and test environments; not source of truth |

## Generated user-project structure

Initialization (`src/project/projectInitializer.ts`) writes layout version 2; `src/core/projectWorkflow.ts` `defaultProjectFolders` lists the created folders. New projects only receive layout 2; routine startup never migrates an older layout and there is no backward-compatibility mechanism for old project structures (the explicit `editorlm.simplifyProjectStructure` command previews and performs the one supported legacy move set, `src/project/projectStructureMigration.ts`).

```text
<project>/
├── AGENTS.md                        Codex router (when Codex is selected); managed, receipt-owned, read-only protected
├── CLAUDE.md                        Claude Code router (when selected); same host-neutral template
├── .mcp.json                        Claude Code project-scoped MCP registration (when selected)
├── .gitignore                       preserved; EditorLM appends ".editorlm/" when missing
├── .vscode/settings.json            files.exclude, files.readonlyInclude, editor associations (md, pdf, html, docx, xlsx, pptx)
├── sources/                         original evidence, never modified; any depth is evidence except the four direct subtrees:
│   ├── starter/                     protected starting documents — not evidence (copy to work/ first)
│   ├── examples/                    result examples — structure, tone and layout only, never claims
│   ├── templates/                   user formatting templates — formatting only
│   ├── excluded/                    deliberately outside the corpus; no registry, canonical or index records
│   └── regulations/DisabilityStatue.html   optional approved copy of the managed law (medical capability)
├── work/                            every editable or generated user-facing artifact
│   ├── PROJECT_SUBJECT.md
│   ├── <document-id>.md, <document-id>.PLAN.md, <document-id>.VERIFICATION.md, <document-id>.delivery.md,
│   │   <document-id>.docx / .pdf / .html / .pptx
│   ├── EVIDENCE_GAPS.md             only when requested
│   ├── UNREADABLE_PAGES.md          created by Resolve Unclear Sources
│   ├── MEDICAL_REFERENCES_BY_IMPAIRMENT.md   visible medical evidence index (medical capability, first approved use)
│   └── IMPAIRMENT_SUMMARY.md (+ .delivery.md)   only on explicit request
├── user Skills/                     visible root folder for user-authored skills (<name>/SKILL.md); preserved on update and reset
├── .agents/skills/                  Codex native discovery: editorlm-<name>/SKILL.md envelopes + <name>/SKILL.md user-skill stubs
├── .claude/skills/                  Claude Code native discovery: the same envelopes and stubs
└── .editorlm/                       hidden managed working area (agent-facing, not user-facing)
    ├── PROJECT_MAP.md               agent navigation entry point (managed; replaced on every refresh)
    ├── PROJECT_SETTINGS.md          conversation/artifact languages, OCR languages, layout version (schema 2 front matter)
    ├── WORK_LOG.md                  concise handoff/audit record; never authoritative for status
    ├── project-identity.json        durable per-project identity for usage attribution (survives path reuse)
    ├── index.sqlite                 semantic index (schema 8): sources, chunks, vectors, vector inputs, quotes, batches, caches
    ├── usage.sqlite                 local per-project agent/embedding token-usage ledger
    ├── query-usage.jsonl            metadata-only record of semantic queries
    ├── knowledge/
    │   ├── corpus/CORPUS_MAP.md     generated from the registry after every saved change
    │   ├── documents/<slug>--<12hex>/GENERAL_SUMMARY.md        combined summary (one per source that requires one)
    │   ├── documents/<slug>--<12hex>/contexts/<context-id>.md  later-context summaries
    │   └── evidence/                evidence-packet manifests
    ├── processed/<slug>--<12hex>/   parsed-text.txt, location-map.json, ocr/ (pages, raw, manifest, review-queue, corrections),
    │   ├── identity-<uuid>/         rebound metadata snapshots written when a source is relocated
    │   └── coverage-<sha20>/        coverage records for direct-text sources without a converted map
    ├── state/                       source-registry.json (+ .bak, .lock/), processing-log.jsonl, capabilities.json,
    │                                capability-transactions/<operation-id>.json, asset-receipts.json, asset-backups/,
    │                                managed-skill-stubs.json, user-skill-stubs.json, codex-router.sha256, claude-router.sha256,
    │                                account-snapshot.json, project-notices.json, project-structure-migration.json
    ├── law/impairment-schedule/     retained original law HTML + SOURCE_VERSION (medical package asset; read-only)
    ├── templates/defaults/          managed DOCX templates (Hebrew-Template.docx/.dotx)
    ├── tools/                       the 25 managed Python tools (product code; never edited in a project)
    ├── ocr-review-locks/<sha256>/   per-source review locks shared by ocr-source.py and the tool service
    ├── migrations/AGENTS.legacy.md  archived pre-existing router (written once during upgrade)
    └── tmp/                         render/<sha12>/ (leased, size-capped page-image cache), evidence-publish/ (packet transactions),
                                     word-review/ and document-review/ (delivery review images), evidence selection files, derivatives
```

Conventions and protections:

- **Artifact ids.** `extract-source.py` derives `<slug>--<12hex>`: the filename stem lower-cased with non-alphanumeric runs collapsed to `-`, then the first 12 hex characters of the SHA-256 of the source-relative path. `src/sources/sourceRegistry.ts` derives the summary directory the same way and pins it in `summaryDirectory` so a renamed source keeps its summary folder. Ids are never invented by the agent.
- **Explorer hiding and read-only protection** (`src/project/projectFileVisibility.ts`). `files.exclude` hides `.editorlm`, `.agents`, `.claude`, `.vscode`, `.gitignore`, `.mcp.json`, the routers and the managed envelopes; `files.readonlyInclude` protects the routers, `PROJECT_MAP.md`, managed envelopes, `.editorlm/tools`, `.editorlm/templates/defaults` and `.editorlm/law`. This is an accidental-edit safeguard, not a security boundary; it never covers user skills, sources, knowledge artifacts, settings or work products. The panel's visibility selector toggles the exclusion set (`clean` / `show-editorlm`).
- **Routers.** `AGENTS.md` and `CLAUDE.md` are rendered from the single template `resources/project-shell/AGENTS.md` (the Claude copy substitutes `CLAUDE.md` and `.claude/skills`). The router requires `get_project_workflow` and `get_project_tool_guide` first, ends every reply with one next action, names the managed files and points customization to `.editorlm/PROJECT_SETTINGS.md` and `user Skills/`. A SHA-256 receipt in `.editorlm/state/<host>-router.sha256` marks ownership; a user-modified router stops the managed refresh with `<host>_router_collision`, and a pre-existing foreign `AGENTS.md` is archived once to `.editorlm/migrations/AGENTS.legacy.md`.
- **Project map** (`resources/project-shell/PROJECT_MAP.md`, rendered by `renderManagedAsset`). Sections: *Project direction* (Project Subject, `PROJECT_SETTINGS.md`), *Sources and processed knowledge* (`sources/`, `sources/excluded/`, `state/source-registry.json`, `knowledge/corpus/CORPUS_MAP.md`, `WORK_LOG.md`), *Work* (`work/<document-id>.PLAN.md` only when requested; starter/examples/user-template links marked not evidence; `work/`; `work/<document-id>.VERIFICATION.md` only for a requested full review; the medical evidence index path listed without a link; `work/IMPAIRMENT_SUMMARY.md` only on explicit request; evidence gaps; unclear pages; `templates/defaults/`), *Skills* (native envelopes under `.agents/skills/` and `.claude/skills/`; `user Skills/` with per-host discovery stubs; relevant user procedures take precedence over overlapping defaults), *Evidence rule* (everything under `sources/` except the four direct reserved subtrees; excluded documents are moved before use). `refreshManagedProjectMap` appends a generated *Installed project capabilities* block (hosts, enabled releases, reload pending) between `editorlm-capabilities` markers. The map is a small navigation entry point, not chat memory, a source viewer, a database or a skills runtime; it is distinct from the Project Subject and from the repository's `Docs/Repository_Context.md`. It is replaced on every managed refresh.
- **Skill envelopes** (`src/project/projectAssets.ts`). For each selected host and each skill declared by the enabled `editorlm.core` release, the bundled stub `resources/project-shell/skills/stubs/<name>/SKILL.md` is rendered to `.agents/skills/editorlm-<name>/SKILL.md` or `.claude/skills/editorlm-<name>/SKILL.md`; skills declared by other enabled packages (medical) get a generated envelope whose first action is `get_skill`. `.editorlm/state/managed-skill-stubs.json` (schema 2) records name, host, package, release and hash; a collision with a differently-hashed file aborts the refresh; retired envelopes are removed only when their hash still matches ([Chapter 5](05_VS_Code_Extension.md#project-setup-and-managed-assets)).
- **User skills** (`src/project/userSkills.ts`). `user Skills/<name>/SKILL.md` with matching `name:` and `description:` front matter (name `^[a-z][a-z0-9-]{0,63}$`, never `editorlm-*`) gets a per-host stub at `.agents/skills/<name>/SKILL.md` and/or `.claude/skills/<name>/SKILL.md` that tells the agent to read the user-owned source. `.editorlm/state/user-skill-stubs.json` tracks generated stubs; a foreign native skill with the same name is never overwritten; a user-modified stub is retained; the source folder is never copied or edited.
- **Languages.** `PROJECT_SETTINGS.md` carries `conversation_language`, `artifact_language`, `ocr_languages` (default `eng,heb`) and `layout_version` in front matter, followed by the response-language rule, the artifact-language rule (preserve quotations; translate only on request) and the configured paths. Interface language (panel), conversation language and artifact language are independent choices; English is the default.
- **Git.** EditorLM never initializes Git, commits or reverts. `ensureEditorLmGitIgnore` appends `.editorlm/` to an existing `.gitignore` (or creates one) only when no line already ignores it.
- **`.editorlm/tools/`.** `refreshManagedTools` copies the 25 tools on every refresh and removes only known retired implementations by exact content hash (`extract-html.py`, `build_hebrew_docx.py`); an edited or unknown file is never deleted.

## Source lifecycle and local data contracts

### Corpus navigation levels

The agent enters the corpus in a fixed order: router → `.editorlm/PROJECT_MAP.md` → `work/PROJECT_SUBJECT.md` → `CORPUS_MAP.md` → the selected `GENERAL_SUMMARY.md` (level B) → selected context summaries (level C) and/or semantic results → canonical text, locations and original passages (level D). A level-A corpus overview was specified, never implemented and removed; letters B–D are kept so references stay valid, and `CORPUS_MAP.md` plus semantic retrieval cover source selection. The agent may skip levels when the user directs it to a document, but must open original material before relying on a summary for an important claim, quotation, citation or legal/academic conclusion. Semantic retrieval is a parallel narrowing route (question → level-D passage or B/C artifact), not a replacement for the navigation structure; exact-word search is not an EditorLM feature (the agent uses workspace search or Python over canonical text). The registry, watcher, processing log and index are EditorLM's internal state; the agent needs no metadata-search tool.

### Registry (schema 2)

`.editorlm/state/source-registry.json` is the single source of truth (`src/sources/sourceRegistry.ts`, `src/shared/sourceState.ts`, `resources/project-shell/tools/source_state.py`, `registry_state.py`). `schemaVersion: 2`; schema 1 is rejected before any write ("Use a new test project") with no migration. `.editorlm/state/processing-log.jsonl` is an append-only event journal; `CORPUS_MAP.md` is a derived view.

Root keys: `schemaVersion`, `updatedAt`, `sources[path]` (canonical NFC `sources/...` path), `deletedSources[sourceId]`, `approvals[approvalId]`, `unresolvedIdentities[path]`.

Per active record:

| Field | Meaning |
| --- | --- |
| `sourceId` | Permanent identity `source-<uuid>`, created once, never derived from path or content, never recycled |
| `format`, `sizeBytes`, `modifiedAtMs` | Registration metadata; size/mtime are hints only — content is verified before processing, reading, embedding and search |
| `sourceSha256` | Content fingerprint; must equal `versions[currentVersion].sourceSha256` |
| `currentVersion`, `versions[vN]` | Monotonic `v1, v2, …` allocated under the registry lock; each version holds `sourceSha256`, `canonicalRevision` (0 until first publication), `canonicalTextSha256`, `locationMapSha256`, `locationsSha256` (fingerprint of logical locations), optional `parsedTextPath`/`locationMapPath`, and the four `domains` |
| `maintenance.approvalRefs` | domain → approval ids; maintained domains are derived from valid approvals with `maintainOnUpdate: true` |
| `activeOperations` | per-domain run ownership `{operationId, ownerId, ownerPid, sourceId, versionId, sourceSha256, canonicalRevision, startedAt, heartbeatAt}`; internal, not a product state |
| `extractionRequest` | the single latest desired local processing target `{id, sourceId, versionId, sourceSha256, requestedAt, processor: "ocr" or "extract", mode, languages, pages?, notebookLimits?, operationId?}` |
| `ocrLanguageSelection` | captured OCR language codes; survives failures; not inherited by a new identity at the same path |
| `lastProcessed`, `lastAttempt` | processor-owned publication record: canonical/map paths and hashes, `coverage`, `visualCoverage`, OCR review counters, `markdownImageInventory`, outcome and error code |
| `navigation` | agent-facing knowledge record: `description`, `version` (source+canonical pair the description rests on), `summaryKind: "combined"`, `generalSummaryPath`, `context` (all initial contexts as one string, or `general`), `complete`, `stale`, `summaryHashes`, `contextSummaries` (id → `{id, path, context, version, complete, sha256, stale}`), `summaryPublication`, `summaryRequirement`, `retiredSummaries` |
| `summaryDirectory`, `optionalReviewItems`, `identityDecision`, `relocationRecovery`, `supersededCorrection`, `acquisition` | pinned summary folder; declined optional proposals; recorded identity decision; recovery markers after relocation; a correction outliving its source version; provenance of acquired files |

Approvals (`approvals[id]`): `{sourceId, domains[], scope, contexts[], maintainOnUpdate, approvedAt, requestQuote, replacesApprovalIds?}`; `scope` is `{kind: "whole_source"}` or `{kind: "source_locations", versionId, locations[≤10000]}`. Bounded approvals are never merged into whole-source permission; the exact user request quote is recorded; consent is never inferred from a note, a summary or a `finished` state. `deletedSources[sourceId] = {record, lastPath, deletedAt}` retains the full record for re-identification and links. `unresolvedIdentities[path] = {path, sourceSha256, candidateSourceIds[], reason: "multiple_identity_matches" | "changed_content_after_deletion"}` is an inquiry record, not a state.

The agent reports through `editorlm_update_source_record` with `source`, `version` and allowed `fields` (description, summary paths, context summaries, `approval`, `identityResolution`); processor-owned and technical fields are rejected; a stale version key is rejected; the agent never edits the JSON. Every writer saves the previous valid file to `source-registry.json.bak` before an atomic rename; a corrupt file never overwrites the backup; a failed backup stops the replacement; there is no automatic reset.

Status metrics (`editorlm_project_status`): `registeredSources`; `processedSources` (complete) and `embeddableSources` are computed from the same readiness rules but reported separately; `corpusMappedSources` counts map rows; `canonicalText.usable` means current canonical text exists, not summary or embedding readiness; `unresolvedPages` (or `null` when unknown) with `nextAction`; `pathCollisions` are reported, never merged. Errors are codes (`source_changed_during_processing`, `registry_busy`, `embedding_in_progress`, …), never raw tool output.

### Source identity, versions and reconciliation

`src/sources/sourceIdentity.ts` `reconcileSourceIdentities` works on a settled file inventory (watcher events batched for 750 ms in `sourceReconciliation.ts`; deletion delayed by a 60 s absence window), never on event order:

- same path, same bytes → same identity and version, nothing reprocessed;
- content change at the same path (including delete-and-recreate within 60 s) → same identity, new `vN`, maintenance targets kept, affected domains `pending`, no `finished` copied from the old version; a return to old bytes still gets a new version number;
- unique `sourceSha256` + format match between a newcomer and the latest version of a vanished or deleted source → automatic reconnection at any evidence path (also after the window or while EditorLM was not running); identity, version, approvals, summary folder, canonical text, retained evidence and index rows are kept; `relocateSourceArtifacts` writes rebound metadata snapshots under `.editorlm/processed/identity-<uuid>/` without touching old files; missing or damaged artifacts are flagged in `relocationRecovery` (`processing_recovery_needed`), never marked done by the match alone;
- an extra copy while the original still exists → a separate identity with no inheritance (the corpus map notes `Duplicate of:`);
- several candidates, or changed content after a committed deletion → `unresolvedIdentities`; while unresolved there is no approval inheritance, no extraction request, no opening through old links and no search eligibility (`identity_unresolved` with `identityInquiry`); the agent resolves with `fields.identityResolution {inquiryRevision, selectedSourceId | null, requestQuote}` (stale revisions rejected; identical retry idempotent; `null` = fresh identity without inherited permissions);
- deletion after the window moves the record to `deletedSources`; the file is ineligible for search and opening from the moment it is missing; files moved into an excluded folder leave the corpus and are not restoration candidates.

Summary artifacts keep their registered paths across renames; the corpus map and index bindings are updated instead.

### Domains and states

Each registered version carries exactly four domains, each in exactly one of five states, each `{status, note}` (note ≤4,000 characters, explanatory only — never a basis for permission or scheduling):

| Domain | Covers | Finished when |
| --- | --- | --- |
| `extraction` | direct extraction or OCR by local tools; canonical text and location map published | the run ended and usable results were published (finish is not full coverage); missing dependency or engine failure = `failed` |
| `completion` | visual review, text correction, unextracted components — within a user-approved scope | all known mandatory completions for the version are handled |
| `summary` | creating or updating the combined summary under the summary policy | the required summary exists and matches the current canonical publication; a valid waiver = `not_required` |
| `embedding` | user-selected scope, execution, refresh | all chunks of the selected canonical scope are indexed and current |

States: `not_required`, `pending`, `processing`, `finished`, `failed`. There is no "blocked" state and no per-source aggregate. Fresh version: extraction `pending`; completion `pending` ("Completion needs have not been assessed."); summary `pending` (or `not_required` under a valid waiver); embedding `pending` ("Awaiting an approved source scope."). `pending → processing` only when work starts; `processing → finished | failed | pending`; a change affecting a finished product returns the domain to `pending` without deleting its maintenance target; an interrupted run never stays `processing` after recovery. Canonical publication (`publishCanonicalRevision`, TypeScript and Python) sets extraction `finished`, sets completion to the publisher's decision, and, when text or location fingerprints changed, increments `canonicalRevision` and resets summary and embedding to `pending`. Budget shortage is embedding `pending` "Waiting for budget."

### Automatic local pipeline

1. **Registration** (`src/sources/basicProcessing.ts`, `sourceDiscovery.ts`): metadata-only when size/mtime match the baseline, otherwise hashed; project open scans `sources/` once; `starter/`, `examples/`, `templates/`, `excluded/` and `work/` are never inspected. Direct-text formats (Markdown, text, code, structured text; `src/shared/sourceFormats.ts`) are published in the registration step itself — the file is its own canonical text, `lastProcessed.kind = "text-validated"`, coverage and (for Markdown) an image inventory are computed at read time, and all four domains are published in the same write. Stability: two 200 ms samples and hash checks before and after reading, up to four attempts; a file that keeps changing ends `failed` with a note and succeeds on the next registration.
2. **Automatic extraction request** (`src/sources/automaticSourceExtraction.ts`, wired from `src/extension.ts` after each reconciliation and on project open; requires a trusted workspace, a single project root and a valid initialization): every supported, non-direct-text evidence source with extraction `pending` and no current canonical text gets an `extractionRequest` — processor `ocr` for PDF and images (selectable PDF text is kept; only pages that need it are OCRed), `extract` for HTML, Office, CSV, RTF, XLS/XLSX, PPTX and notebooks. OCR languages come from `ocrLanguageSelection`, else a prior publication, else project settings (`eng+heb`).
3. **Queue dispatch** (`src/sources/sourceProcessingQueue.ts`, one queue per project root; `managedToolService.ts` `runQueuedSource`): spawns `extract-source.py` or `ocr-source.py` with the ownership token; timeouts 15 min (OCR) / 2 min (converters); stderr bounded to 64 KiB. Only installed local capabilities are used; a missing language pack, converter or dependency becomes `failed` with the reason; nothing is installed or downloaded. Agent requests (`editorlm_extract_source`, `editorlm_start_source_ocr`) enter the same queue and return `queued` or `started`; `queued` is acceptance, not a process.
4. **Canonical publication** (`registry_state.py` `save_registry_state` under the shared lock): verifies the ownership token, rejects a publication whose source bytes changed, rebinds the location map to the current fingerprints, computes coverage counters and projects the domain states. Text and map commit as one unit; a failure before the pointer swap leaves the previous publication intact. OCR text is published **before** review, marked unverified; publication, summary or embedding never closes a mandatory review.
5. **Usable text** (`src/sources/canonicalTextReadiness.ts` `inspectCanonicalTextReadiness`): the single read-only readiness check for reading, quoting, summarizing, estimating, embedding and search. It requires only current canonical text bound to the current version with a valid location map; it returns `usableText`, `entries` and a `reviewState` (`pendingOcrPages`, `unresolvedOcrPages`, `pendingVisualItems`, `pendingDomains`, `verification: "not_assessed"`). A pending summary, open review or coverage gap does not block; a changed original, broken fingerprint, invalid map or relocation recovery does.
6. **Agent completions and summaries** happen in the next conversation within a recorded approval (`editorlm_get_source_processing_status` returns `agentMaintenance.tasks` with `read_approved_scope` or `propose_scope_mapping`); whole-source approvals apply to every later version, bounded approvals need a mapping proposal after a content change (`replacesApprovalIds`). There is no background agent.
7. **Embedding** of the user-selected scope is independent of completion (see [Embedding and retrieval architecture](#embedding-and-retrieval-architecture)).

### Canonical text

`.editorlm/processed/<slug>--<12hex>/parsed-text.txt` is the single canonical text per converted source; direct-text sources are used in place until a correction creates a derived canonical copy. There are no section files, chunk files or document maps. Line contract (`src/shared/textLines.ts`): a terminator ends a line (LF/CRLF/CR counted uniformly), no phantom trailing line, real blank lines preserved, empty file = 0 lines; converters never strip late, so locations do not drift. `editorlm_read_source_text` returns numbered lines for a range or exact location, bounded literal search with context and continuation, `rangeClipped`, `textOrigin`, the `version` pair and a location link. `editorlm_correct_source_text` creates a derived canonical for direct-text sources, preserves the original, invalidates summary completion and records `supersededCorrection` (path, hashes, origin, reason) when a later version overtakes it. Text origins are recorded per unit: selectable, OCR (unreviewed / confirmed / corrected), `visual_transcription`, `visual_description`, `user_supplied_unverified` (a user completion from `work/UNREADABLE_PAGES.md`; usable, never presented as verified) or `original_verified`.

### Location map

`location-map.json` maps canonical line ranges (`parsedTextLineStart/End`) to `sourceLocation`: PDF page, sheet/row/column/cell, slide/shape/notes, DOCX paragraph/table cell/story element, HTML anchor/block, notebook cell/output, byte range (RTF). Schema 4 is the base (`pageCount` mandatory for paginated formats; single image = 1); schema 5 carries the shared visual contract for PPTX and notebooks, 6 the DOCX OOXML inventory (`docxInventory`, inventory version 5), 7 the XLSX inventory (`xlsxInventory`) (`src/shared/locationMap.ts`, `visualSourceContract.ts`, `xlsxInventory.ts`). The map is bound to the publication's source and canonical fingerprints; a map that does not match the text is rejected; there is no approximate matching. Physical page links are identity-bound `vscode://editorlm.editorlm/open-pdf?sourceId=…&versionId=…&canonicalRevision=…&page=N`.

Per-format behaviour (`extract-source.py::SUPPORTED`: `.html/.htm`, `.rtf`, `.csv`, `.xlsx`, `.xls`, `.pdf`, `.docx`, `.pptx`, `.ipynb`; images and scanned pages through `ocr-source.py`):

| Format | Tool | Locations and inventory |
| --- | --- | --- |
| Markdown / text / code | in place (registration) | line ranges; Markdown linked images inventoried (`src/shared/markdownImages.ts`) |
| CSV | `extract-source.py` | `row[N]`; strict UTF-8 or BOM-marked UTF-16/32, no code-page guessing; adapter `csv:2` |
| XLSX / XLS | `xlsx_source.py`, `xlsx_inventory_contract.py` | `Sheet!C2` cells, formulas preserved, hidden sheets included; XLSX drawing-object inventory (charts, pictures, groups) with anchors; XLS via `xlrd` without rendering |
| PDF | `pdf_source.py`, `ocr-source.py` | `page[N]` with `pdfInventory` (version 2): per-page raster/inline images, vector paint operations, geometry and clipping, scan classification (≥95 % coverage), attachments scan; OCR only for non-selectable/defective pages (Tesseract 5, 300 DPI, `eng+heb`), three mandatory review reasons computed only by `ocr-source.py` |
| DOCX | `docx_source.py`, `office_renderer.py` | body paragraphs, physical table cells, text boxes, headers/footers per section role, footnotes/endnotes; every drawing a separate occurrence with `elementId` and `candidateSha256`; chart/SmartArt stored labels from the AlternateContent fallback; Writer derivative for rendering |
| PPTX | `pptx_source.py` | `slide[N]`, shapes, tables, notes, hidden slides, SmartArt text; visual candidates in the shared queue; Impress rendering with limited fidelity |
| Notebook | `notebook_source.py` | cells and outputs never executed; per-output limits (2,000 lines / 256,000 bytes; 2,000,000 bytes total) with explicit truncation markers |
| HTML | `html_source.py` | static DOM text with block grouping and labelled attributes; scripts/CSS never executed, resources never loaded; object inventory (`html:4`) |
| RTF | `extract-source.py` | body, footnotes, annotations, headers/footers, field results with byte-range locations; strict code pages and `\u` escapes; `pict` occurrences queued |
| Images | `ocr-source.py` | OCR for text scans; `agent_vision` for photographs, illustrations and diagrams |

### Coverage receipts and retained visual evidence

Coverage (`resources/project-shell/tools/source_coverage.py`, `src/shared/sourceCoverage.ts`) records per-format domains (text, cells, objects, presentation, external-content, structure, appearance, attachments, visuals, linked-content) with adapter versions (`csv:2`, `html:4`, `rtf:4`, `pdf:4`, `docx:7`, others `:1`). A domain is complete only when `reviewed` or `not_material` (one defined exception: a PDF `attachments` domain with zero findings from a bounded catalog scan). Older adapter versions are rejected for new submissions and pointed to re-extraction; setup never reprocesses automatically. Submissions carry `submission_id`, version and map hash; identical retries are accepted only while the published revision is current.

Every published visual review binds source, occurrence, context hash, evidence bytes (rendered PDF/image plus manifest) and the inspected page range (`src/sources/retainedVisualEvidence.ts`). Retained evidence lives beside the source artifacts, outside the render cache, and is what `mode: review` + `review_element_id` reopens without Office. Missing or damaged evidence yields a focused error, never a silent fresh render; it downgrades only the dependent occurrences to `unresolved`/`evidenceUnavailable` (their readings stay in canonical text with `verification: "evidence_unavailable"`), and restoring unchanged evidence restores verification without a new review. Writer/Calc or font changes alone do not reopen a saved review.

### Review queue

The review queue is a per-source, version-bound list of open work: `item_type` (`page`, `visual`, `all`, `proposal`) × `status` (`pending`, `unresolved`, `all`) × `view` (`work`, `history`), with cursors bound to version and filters. Mandatory items are pages with one of the three OCR reasons and every identified independent image in any format; vector-only drawings and context-specific findings are optional proposals; mandatory items are never closed by publication, embedding, summary, deferral or `not_material`. Page and visual decisions, format-specific mappings, atomic batches and the rendering contract of `editorlm_get_rendered_source_page` (modes, crops, size limits, the leased render cache under `.editorlm/tmp/render/`) are owned by [Chapter 6](06_MCP_and_Local_Tools.md#ocr-and-visual-review-details); the OCR thresholds are computed only by `ocr-source.py`. Viewing never changes review state, and `editorlm_complete_source_review` republishes canonical text with the corrections without closing pending appearance or attachment items.

### Corpus map

`.editorlm/knowledge/corpus/CORPUS_MAP.md` is rendered by `renderCorpus` from the registry only — never from sources or a model — after every saved registry change (TypeScript paths call it directly; `managedToolService.run()` refreshes after registry-changing scripts; background OCR refreshes on completion; no event queue, no batching). On failure the last valid map is kept and the failure reported separately. It is a grouped Markdown list (not a table, not an Explorer duplicate), grouped by processing status and sorted by NFC code points, containing every registered source including unprocessed ones and ones without a description (nothing invented from a filename). Per source: description, state (complete/stale/failed/incomplete), summary requirement and reason, `Duplicate of: `<representative NFC path>`` for evidence sources with identical valid `sourceSha256` (representative = smallest path in code-point order; byte identity only, records never merged), unresolved pages, scan-detection limitation note, optional visual proposals, and links to original, canonical text, location map, general summary and each context summary with its own state. The agent never edits it; presence in the map is not completion; stale flags come from readiness checks and never override newer reports; Markdown completion markers are not authoritative — `editorlm_project_status` and the registry are.

### Source summaries

One combined `GENERAL_SUMMARY.md` per source whose policy requires a summary, at `.editorlm/knowledge/documents/<slug>--<12hex>/GENERAL_SUMMARY.md` only (never under `work/` or another source's folder; one file never serves two sources). Structure: a short opening description, then headings for chapters, witnesses or topics in source order, each with a concise general description plus context-relevant detail (qualifications and contradictions included) and canonical line references `[L120-L245]` / `[L120]` (ASCII digits, plain hyphen; malformed reserved syntax such as `[L0]`, `[L9-L2]`, `[L1–L3]` is rejected with its position; `[LOGO]`, `[Link]` are free text; bounds `1 ≤ start ≤ end ≤ totalLines` of the checked canonical version). No word cap, ratio or per-unit limit. A partial summary ends with a single `<!-- editorlm-summary-progress: L245 -->` marker (end of the contiguous reviewed sequence); resume verifies the version, reads the headings and the tail of the last unit, and continues with overlap; `complete: true` is rejected while a marker remains.

Context handling: initial processing includes every context known at the time; direct processing without a subject records `context: "general"`; a subject defined before completion is folded into the initial summary; the first subject defined after completion is a later context and gets `contexts/<id>.md` (id `[a-z0-9][a-z0-9-]{0,63}`; existing ids keep topic and path) only with user approval, preserving earlier summaries. Units relying on `user_supplied_unverified` text or unreviewed OCR say so inline. A summary may be written on published canonical text while a mandatory review is open, stating the gap; an error found while summarizing is published to the canon through the correction tools first, and the summary then binds to the new `canonicalRevision`. Minimum tool checks at `complete: true`: real source and version, valid canonical and map, registered context, path in the source folder, non-empty Markdown, current hash, at least one in-bounds canonical reference, no progress marker; the tool never validates truth, coverage or continuity — the agent does. A partial or stale later-context summary never blocks anything; a source change invalidates only its dependent artifacts, and unchanged sources, chunks, embeddings and summaries are preserved.

### Summary waiver

`navigation.summaryRequirement` (`src/sources/summaryPolicy.ts`): `{status: "required" | "waived", decidedBy: "editorlm" | "agent" | "user", reason: "managed_source" | "law_default" | "user_decision", sourceSha256, decidedAt, explanation, userRequestQuote?, scope?: "source" | "version", classification?: {version, lineRanges[]}, managedAsset?: {packageId, packageVersion, sourceVersion, sha256}}`; absent = required. Eligible content is the text of laws and regulations themselves including schedules — not judgments, opinions, contracts, pleadings, orders or commentary; mixed collections stay required. The agent classifies content within authorized processing (first ≤200 canonical lines plus bounded heading search) and records the ranges; the watcher never classifies. Precedence for a matching `sourceSha256`: user > valid managed identity > agent classification. A user decision with `scope !== "version"` follows the identity across versions and cannot be overridden by an agent classification; agent and managed decisions are bound to `sourceSha256` and re-examined after a content change; `decidedBy: "editorlm"` arises only through `readManagedSourceIdentities` (signature-verified `medical.il-disability` release, `project-assets` component digest). Effect: only the summary obligation is waived (`synchronizeSummaryState` → summary `not_required`); canonical text, locations, description, reviews, completion checks and embedding still apply; reporting a summary path on a waived source is rejected; earlier summaries move to `retiredSummaries`; the corpus map shows only the policy line. Managed regulations route: the law asset is installed under `.editorlm/law/impairment-schedule/` (outside `sources/`, not registered); with explicit scope approval it is copied unchanged to `sources/regulations/DisabilityStatue.html` (`src/capabilities/medicalSource.ts`), registered normally (auto-waived by digest), extracted, described, mapped and embedded as a legal reference, not patient evidence.

### Medical evidence index

`work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md` (medical capability; `src/capabilities/`, skill `medical-evidence-classification`) is a visible user-facing working document created on first approved medical use; the initializer never creates it and the project map lists the path without a link. Top of file: an `Approved scope` bullet list of explicit project-relative NFC evidence paths in code spans (no folders or globs; adding a source never widens it), then one `<!-- editorlm-medical-progress: {"source":"sources/x.pdf","version":{"sourceSha256":"…","canonicalTextSha256":"…"},"throughLine":245} -->` per source whose classification is started and incomplete; a source listed in the version note is fully classified at that version. Per impairment: a readable heading, a hidden stable anchor `<a id="editorlm-hearing-001"></a>` (never reused, independent of the schedule provision), one candidate provision as a link to the HTML anchor returned by `search_impairment_schedule` (`source_locator.startAnchor`, exact id in a hidden comment), and a chronological entry per visit, test or event with date, document identity, exact `[sources/<path>#L…]` references, clickable page labels and supporting/contradicting/qualifying findings. Duplicates are marked, not counted twice. `work/IMPAIRMENT_SUMMARY.md` links to index anchors and is written only on explicit request, one impairment at a time, after complete coverage of the approved scope. `search_impairment_schedule(query?, chapter?, provision_id?, limit?, view: structured | source | both)` sends only the query or provision id; structured JSON stays server-side; the original law HTML is retained locally.

### Writing, verification and delivery contracts

Every user-facing document has a stable id — its file name without extension — and its companions share it: `work/<document-id>.PLAN.md` (only when planning is requested), `work/<document-id>.VERIFICATION.md` (only for a requested full review), `work/<document-id>.delivery.md` (delivery input) and the exported formats. References in working documents use `[sources/<path>#L120-L245]` or `[sources/<path>#L120]` (project-relative, decoded once, NFC; `%`, `[`, `]`, `#` percent-encoded; exactly one `#L`; only outside code spans and fences; the source must be registered and an allowed evidence path). Hidden exact references may sit in `<!-- editorlm-source-ref: [sources/path#L1-L3] -->` next to a readable label (document name and physical page). One `<!-- editorlm-source-versions: {"schemaVersion":1,"sources":{"<path>":{"sourceSha256":"…","canonicalTextSha256":"…"}}} -->` note per document records the cited versions; registered summaries carry their version in the registry. Anchors are explicit only (`<a id="editorlm-findings"></a>`, `#editorlm-findings`, unique per file; no slug computation).

`editorlm_check_references` (`src/sources/referenceChecker.ts`, `src/shared/markdownReferences.ts`) is technical only: per position it returns `valid | broken | not_evidence | stale | unverifiable | not_checked` with reason and scope, validating line references and versions, summary `[L…]` ranges, local links (existence and path safety), identity-bound `open-pdf` links (page bounds only when the current map has `pageCount`), and explicit anchors; external URLs and non-Markdown targets are `not_checked`; deleted or replaced sources are reported, never substituted; it never fetches, never opens DOCX/PDF, never decides whether a claim is supported and never edits. `work/` is never scanned automatically.

Delivery: on Finalize the agent creates `work/<document-id>.delivery.md` with readable labels ("Visit summary, p. 3"), no reserved reference syntax, hidden refs, version note or raw `#editorlm-…` anchors. `editorlm_finalize_word` (DOCX via installed Word COM on Windows or Pandoc 3.10.2 with the selected template; `render_only` validates and renders an existing DOCX) and `editorlm_finalize_document` (HTML/PDF via Pandoc and headless LibreOffice) accept only `.delivery.md`, reject leftover active references and metadata, never resolve sources or maps, and run structural validation (`docx_validation.py`, `document_validation.py`, `local_document_links.py`) before publication; review images go to `.editorlm/tmp/word-review/` and `document-review/`. Structural validation and visual inspection are part of delivery, need no separate verification document, and the content-verification status is reported truthfully.

Evidence packets (`editorlm_build_evidence_pdf`): the agent writes one selection JSON under `.editorlm/tmp/` (schema 4; schema 3 accepted) naming a new PDF under `work/`, an index title and the approved original PDF pages, optionally grouped into sections with document rows; the tool renders the index and covers, assembles the original pages unmodified with `/GoTo` links and outlines, verifies `sourceSha256` before assembly and before publication, publishes PDF and manifest (`.editorlm/knowledge/evidence/`) atomically and reports `visualReview: not_performed` until someone inspects the result. The selection schema, validation rules and builder are owned by [Chapter 6](06_MCP_and_Local_Tools.md#evidence-packets-and-finalization).

### Approval boundaries and continuation

Approving the Project Subject approves nothing else. A processing approval (recorded through `fields.approval` with the request quote before work starts) covers the named completion/summary scope, and in a medical task index creation — not the impairment summary. Embedding selection is a separate recorded approval; a whole-source scope is maintained on later versions automatically, a bounded scope is remapped only after a proposal. External actions (web search, download, non-EditorLM provider, package installation, environment change, OCR-language installation, budget purchase) always need separate explicit approval; installation consent is the standing authorization for embedding and semantic-query calls. Gaps, stale versions or incomplete classification never become complete because of a stopping point; partial artifacts exist only on explicit request and are labelled. `.editorlm/WORK_LOG.md` records intent on resumption points (purpose, open questions, target artifact, whether creation was approved or only recommended); it proves intent, never completion, and status is never inferred from it. At every new writing request the agent checks the relied-on sources through status tools and gives one concise notice of pending mandatory reviews, missing required summaries and missing or stale canonical text, then continues from valid text with qualifications (no block, no repeat per section).

### Evidence links

Links identify document, version and location (`src/sources/pdfEvidenceLink.ts`, URI handler in `src/extension.ts`, `src/integrations/pdfViewer.ts`): `vscode://editorlm.editorlm/open-pdf?sourceId=…&versionId=…&page=…` plus `canonicalRevision` for canonical-line citations; `path` is a display hint only. Opening resolves the current path by identity and checks the hash; a deleted identity reports "The document referenced by this link was deleted."; a superseded version reports `version_changed` and offers the current document at page 1 with a statement that the cited location is not verified there; an unresolved identity refuses; a path-only link opens as an unverified hint and is reported `unverifiable` by the checker. Renames never break identity links; existing documents are not rewritten to upgrade links. The Office Open XML viewer forwards DOCX link clicks — PDF to page, HTML to the internal viewer, Markdown to an anchor in the RTF editor.

## Embedding and retrieval architecture

Layers (`src/embedding/`):

1. `projectCorpus.ts` turns registry state into the eligible corpus through `inspectCanonicalTextReadiness`: registered, present, current version, committed canonical publication with matching hashes and valid locations — no summary or review requirement.
2. `chunker.ts` creates deterministic document-aware chunks: target 6,000 characters, maximum 8,000, overlap 500 (characters, `defaultTargetCharacters` …), never exceeding the provider's 8,192-token input limit as counted by the pinned `cl100k_base` tokenizer (`src/gateway/embeddingInput.ts`); units respect page, heading, paragraph and slide boundaries; empty lines are kept in chunk line numbering so location shifts invalidate the index; each chunk records id, source path and version, line and page spans, source locations, visual-content label when applicable, chunking version, model and dimension. `scopedChunks.ts` restricts chunks to an approved `source_locations` scope.
3. `embeddingService.ts` quotes changed chunks, batches gateway requests (≤8 chunks, ≤8,000 UTF-16 code units per chunk, ≤24,000 per request), recovers uncertain requests by request id, persists vectors and performs query embedding; `sourceEmbeddingMaintenance.ts` refreshes approved scopes automatically; `semanticRanker.ts` ranks by exact local cosine similarity.
4. `indexStore.ts` owns `.editorlm/index.sqlite` through `node:sqlite`, schema **8** (`models.ts` `embeddingIndexSchemaVersion`). Tables: `sources` (`source_id` primary key, `source_path` current-path column, `source_revision_json`, `source_fingerprint`, `model`, `embedding_scope_json`), `chunks` (keyed by `chunk_id`, foreign key `source_id`, text, fingerprints, line/page spans, locations, `input_tokens`), `vectors` (3,072-dimensional Float32 BLOBs), `vector_inputs` (keyed by model + text fingerprint; identical text reuses vectors with exact-text comparison), `quotes` and `quote_chunks` (bound to source-set fingerprints, snapshot and `source_scopes_json`, 15-minute expiry), `job_batches` (request id, recovery request id, provider usage and charged tokens per batch), `query_cache`, `query_requests`, `readiness_cache`. An index of another schema is rejected ("Use a new test project"); there is no migration. `indexIdentity.ts` rebinds paths on verified renames without a provider call; a deleted identity or stale revision never becomes eligible through a replacement at the same path.

Model: OpenAI `text-embedding-3-large` behind the embedding gateway; no local vector extension (re-evaluate only with evaluation-corpus evidence).

Selection and execution: nothing is embedded because a file was added or finished. The agent proposes a scope, the user selects, and the Embedding skill records it as a continuing approval (`domains: [embedding]`, `maintainOnUpdate: true` unless limited to one execution). `editorlm_quote_embedding` `mode: estimate` counts local tokenizer input for explicit sources without an account, index or saved quote; `mode: quote` computes changed input against the index, saves a quote with account snapshot and allowance, and binds version, scope and quota (a quote is not a provider reservation). `editorlm_embed_sources` takes ownership of all quoted sources atomically (`activeOperations.embedding`; conflict = `embedding_in_progress`, no provider call), obtains a versioned internal quote with an exact local token count, sends chunk text only, stores provider responses with usage before publishing, rechecks source, locations, approvals and account under the registry lock before publication, and never lets a late response overwrite a newer publication. The gateway recomputes the count, reserves under an attempt UUID, dispatches with the server-side key, settles the provider-reported usage idempotently (`usage.totalTokens`, `usage.basis`, `usage.chargedTokens`) and releases the hold once; one linked recovery (`recoveryOfRequestId`) replaces blind re-dispatch. Automatic maintenance (`SourceEmbeddingMaintenance`, coalescing registry, source-resume and account events; requires trust, usage consent, an initialized project and the active root) creates internal quotes under the existing approval, publishes `finished`, `pending` ("Waiting for budget.", "Waiting for a valid signed-in account and usage consent.", "Waiting for current source and approval reconciliation.") or `failed`, waits when the balance is exhausted and resumes when credit returns; it never buys budget or asks again. Paid vectors stay in `vector_inputs` for reuse; a path change updates bindings, a review-state change updates metadata, a canonical change re-chunks the affected range.

Search: `semantic_search_sources(query, scope?, limit?)` computes per-source eligibility (`loadSearchSources`: registered, present, current canonical text with valid locations, matching index identity/version/revision, model), filters before top-k, rechecks survivors after ranking, embeds the query only when the vector is not cached (`query_cache`) and sends no paid call when no eligible candidate exists. Results carry `status`, excerpts with version, exact location and `reviewState`/`reviewSuggestions`, `searchedSourcePaths`, `excludedSources` with reasons (missing, unresolved identity, invalid text or map, no current chunks) and `partialSources` (`approved_locations_only`, `missing_current_chunks`). Results are navigation evidence, never proof; vectors are never deleted and scope is never expanded during search. `query-usage.jsonl` records metadata only.

Consent and accounting: the two acknowledgements accepted during installation (EditorLM local tools including embedding and semantic search; EditorLM token consumption) authorize embedding and semantic-query calls with no per-source, quote or time-limited approval and disclose MCP tool registration; they never authorize a purchase. Free beta accounts receive 2,000,000 tokens, replenished manually through My Account; warnings at 75 % and at exhaustion (`src/core/allowanceWarnings.ts`). Only chunk text and query text leave the machine.

## Capability architecture

Capabilities are signed immutable releases (`src/capabilities/contracts.ts`) with id, category, version, dependencies, supported platform/architecture, localized labels, declared skills and declared assets/components. Current packages: `editorlm.core` (managed skills and envelopes), `provider.codex`, `provider.claude-code` (host integration and MCP registration), `medical.il-disability` (medical skills, schedule lookup, the `project-assets` law component installed to `.editorlm/law/impairment-schedule/`), `ocr.fra` (Tesseract language data). Release envelopes and assets are served from `gateway/skill-service/capability-releases/<id>/<version>/`.

Flow (`src/capabilities/`):

1. the authenticated managed service returns a filtered catalog or resolves requested releases (`resolver.ts`, `src/gateway/capabilityGatewayClient.ts`);
2. the client validates the contract and the signature against `resources/capability-trust.json` (`signatures.ts`, `trust.ts`);
3. assets are downloaded only from declared service paths and verified by size and hash (`download.ts`);
4. `manager.ts` journals the operation in `.editorlm/state/capability-transactions/<operation-id>.json` and applies package handlers transactionally with idempotency keys and resumable states (`service.ts`);
5. managed assets use ownership receipts (`.editorlm/state/asset-receipts.json`) and backups (`.editorlm/state/asset-backups/`) so rollback or repair cannot delete user content (`ownedAssets.ts`);
6. `.editorlm/state/capabilities.json` records selected hosts and enabled releases (`projectState.ts`);
7. routers, envelopes, `.mcp.json` and the Codex `[mcp_servers.editorlm]` table reflect that state (`src/integrations/capabilityIntegration.ts`, `codexMcpRegistration.ts`, `claudeMcpRegistration.ts`, `mcpRuntime.ts`); host registrations are inventoried under the application data root (`registrationInventory.ts`).

Every mutation requires native confirmation in VS Code (`editorlm.manageCapabilities`); no agent-supplied approval flag or download URL is ever accepted. `readManagedSourceIdentities` is the only path that grants a managed summary waiver, and only after signature verification.

## Concurrency, locking and recovery

The implementation assumes several VS Code windows, concurrent Python and TypeScript writers, and process interruption at any point.

- **Registry lock.** `.editorlm/state/source-registry.lock` is a directory plus an `owner` pid file, shared by `withRegistryLock` (`src/sources/sourceRegistry.ts`) and `registry_lock` (`registry_state.py`); acquisition polls for up to 30 s, then fails with `registry_busy`; a lock whose owner pid is dead is renamed aside and reaped; an ownerless directory is removed only after a 10 s grace period and only when empty (never renamed, because `rmdir` atomically refuses a newly written owner). Writers read the latest record under the lock, update only owner-held fields, preserve unknown fields and publish by atomic rename with a `.bak` of the previous valid file.
- **Owned file locks.** `src/shared/ownedFileLock.ts` `acquireOwnedFileLock` provides diagnostic locks with serialized dead-owner recovery (2 s publication grace) for account refresh (`src/gateway/accountService.ts`), capability recovery (`src/capabilities/manager.ts`), the host registration inventory and the Codex/Claude MCP registrations (`src/integrations/`); live locks are never stolen and unknown liveness retains ownership. Per-source review work uses `.editorlm/ocr-review-locks/<sha256>/`, shared by `ocr-source.py` and the tool service.
- **Run ownership and the heavy-operation limit.** `activeOperations` is claimed and released under the registry lock (`src/sources/sourceOperationRegistry.ts`, `src/shared/sourceOperations.ts`); one canonical writer per source (extraction and completion share the slot; corrections wait for an active extraction), at most **two** heavy extraction operations per project (`maximumHeavySourceOperations = 2`, counting deleted-but-running records), and all quoted sources or none for embedding. Every run binds `sourceId`, `versionId`, `sourceSha256` and expected `canonicalRevision`; on every queue pump live workers whose source changed identity or version, was deleted, moved or lost ownership are aborted, and publication is decided under the lock by matching operation id and revision (`assertSourceOperation`, Python `processor_operation`), so a stale owner is rejected even when it could not be stopped; a timeout alone never permits overwriting.
- **Queue recovery.** `recoverInterruptedSourceOperations` runs on each pump and before embedding acquisition: an operation whose owner pid no longer exists is released and, if its domain was `processing`, returned to `pending` ("The previous worker exited; resume the uncommitted work."); a terminal committed result keeps its request cleared; age is never proof of death. Requests live on the source record, so disposal (extension deactivation, workspace-folder change) aborts workers, keeps ownership until the process closes and preserves unpublished requests for resumption; stability sampling (two 200 ms stats, hash check, third stat) precedes every dispatch with backoff `2000 ms × 2^(attempts−1)` and a bounded failure after four attempts.
- **Bridge and hosted calls.** Bridge descriptors route a request only to a live window for the same workspace; a lost or rejected managed call is not retried against another window when that could repeat an effect; account refreshes share an owned lock and preserve valid sessions on uncertain failures.
- **Capabilities and assets.** Installation uses operation journals, idempotency keys, locks, receipts, backups and resumable states; managed-asset and evidence-packet publication are atomic and recover interrupted owned outputs.
- **Embedding.** Batches retain request ids and support one linked recovery rather than blind re-dispatch; unsettled prior batches are recovered before any new request; final publication rechecks source and location fingerprints under the registry lock.
- **Usage collection.** Runs in a worker (`src/usage/usageWorker.ts`) and uses the durable `project-identity.json` to avoid path-reuse attribution.

## Platform support

Windows x64 is the supported platform. The installer (`installer/EditorLM.iss`, `Install-EditorLM.ps1`) provisions under `%LOCALAPPDATA%\EditorLM\runtime\`: a private Python 3.12.10 with `python-requirements-runtime.txt`, a private Node 24.20.0 runtime for the MCP server, Tesseract 5.5.3 with `eng`+`heb` data, LibreOffice 26.8.0 (rendering, evidence packets, HTML→PDF), Pandoc 3.10.2 (DOCX fallback), the maintained RTF Markdown editor, the Office Open XML viewer and the EditorLM extension; installed Microsoft Word is used for DOCX creation when present. Managed tools resolve the OCR runtime under `%LOCALAPPDATA%\EditorLM\runtime\ocr\`, `~/Library/Application Support/EditorLM/runtime/ocr` or `$XDG_DATA_HOME/EditorLM/runtime/ocr`; `renderManagedAsset` renders platform-specific private-Python commands into project assets.

macOS bundle sources exist (`installer/macos/`, `scripts/build-macos-installer.py`) and the Writer environment validation supports macOS, but OCR-runtime redistribution, Word automation, clean-machine acceptance, signing and notarization are future work ([Chapter 9](09_Future_Planning_and_Known_Gaps.md)). Linux is not a product target; the hosted services and parts of the test stack run on Linux.

## Architectural invariants

- Never modify original sources during processing, review or delivery; corrections create derived canonical copies.
- Never treat the direct `starter/`, `examples/`, `templates/` or `excluded/` subtrees as evidence; never register or index them.
- Never send project paths, filenames, vectors, summaries, plans or conversations to the embedding gateway; never send patient text to the schedule lookup.
- Never store project sources or vectors in the hosted account database; never expose provider or service-role keys to the extension or project.
- Never bypass signed capability verification or asset ownership checks; never accept an agent-supplied approval flag or download URL for capability installation.
- Never let the panel become a second workflow engine, chat, file browser or document editor: after initialization it shows only account state and balance, registration counts and "Ask the agent how to continue".
- Never claim processing, embedding, review or visual verification without the corresponding current-state check; `queued`, `finished` extraction and a summary never certify a review.
- Never edit generated registry, corpus, index or receipt state outside the owning operation; the agent reports through tools.
- Never infer consent: approvals are recorded with the user's request quote; a note, summary or `finished` state is not permission.
- Never publish over a newer version: every publication matches operation id, version and canonical revision under the lock.
- Never adopt unowned files or delete unrelated ones during setup, update, repair or uninstall; retire managed files only by exact hash.
- Never migrate old projects or old registry/index schemas silently; unsupported schemas are rejected in favour of a new project.
- Never run an agent in the background; local automation is limited to registration, extraction, OCR, corpus-map refresh and embedding refresh of approved scopes.

## Architecture implementation map

| File | Architectural responsibility |
| --- | --- |
| `src/extension.ts` | Composition root: activation, watcher and reconciliation wiring, automatic source work, embedding maintenance, URI handler, bridge, UI |
| `src/core/projectLayout.ts`, `resources/project-shell/tools/project_layout.py` | Layout version, reserved source subtrees, canonical evidence paths |
| `src/core/projectWorkflow.ts`, `src/core/projectSettings.ts` | Default folders; `PROJECT_SETTINGS.md` schema 2 |
| `src/project/projectInitializer.ts`, `projectAssets.ts`, `projectFileVisibility.ts`, `userSkills.ts`, `projectStructureMigration.ts` | Project creation and refresh, routers, project map, envelopes, tools, templates, Explorer hiding, user-skill stubs, legacy migration |
| `src/shared/workspaceIdentity.ts`, `src/shared/projectPaths.ts` | Workspace identity and safe path resolution across extension, MCP and windows |
| `src/shared/ownedFileLock.ts`, `src/shared/atomicWrite.ts`, `atomicReplace.ts` | Owned locks and atomic publication primitives |
| `src/sources/sourceRegistry.ts`, `src/shared/sourceState.ts`, `resources/project-shell/tools/registry_state.py`, `source_state.py` | Registry schema 2, domains, approvals, lock, backup, corpus rendering, Python publication |
| `src/sources/sourceIdentity.ts`, `sourceReconciliation.ts`, `sourceDiscovery.ts`, `basicProcessing.ts`, `sourceFileStability.ts` | Registration, settled-inventory reconciliation, identities and versions, direct-text publication |
| `src/sources/automaticSourceExtraction.ts`, `sourceProcessingQueue.ts`, `sourceProcessingRequests.ts`, `sourceOperationRegistry.ts`, `src/shared/sourceOperations.ts` | Automatic extraction requests, queue, run ownership, heavy-operation limit, recovery |
| `src/sources/sourceStatePublication.ts`, `canonicalTextReadiness.ts` | Domain projection after publication; the single readiness check |
| `src/sources/sourceText.ts`, `src/shared/locationMap.ts`, `textLines.ts` | Focused reading, corrections, location-map validation, line contract |
| `src/sources/sourceCoverage.ts`, `src/shared/sourceCoverage.ts`, `resources/project-shell/tools/source_coverage.py` | Coverage domains, adapters and submissions |
| `src/sources/visualReview.ts`, `pdfReview.ts`, `linkedImageReview.ts`, `retainedVisualEvidence.ts`, `src/shared/pdfReview.ts`, `visualSourceContract.ts` | Unified review queue, page/occurrence decisions, retained evidence |
| `src/sources/summaryPolicy.ts` | Summary requirement and waiver precedence |
| `src/sources/referenceChecker.ts`, `src/shared/markdownReferences.ts`, `src/sources/pdfEvidenceLink.ts` | Reference syntax, version notes, anchors, identity-bound links |
| `src/tools/managedToolService.ts`, `renderedSourcePage.ts`, `evidenceSelection.ts`, `sourceReviewRequest.ts` | Managed-tool orchestration, rendering contract and cache leases, packet selection validation |
| `src/embedding/projectCorpus.ts`, `chunker.ts`, `scopedChunks.ts`, `embeddingService.ts`, `sourceEmbeddingMaintenance.ts`, `indexStore.ts`, `indexIdentity.ts`, `semanticRanker.ts`, `models.ts`, `queryUsage.ts` | Eligible corpus, chunking, quotes and execution, automatic refresh, index schema 8, identity rebinding, ranking |
| `src/gateway/embeddingInput.ts`, `embeddingContract.ts`, `transportPolicy.ts` | Exact token counting shared with the Edge Function, request bounds, pinned origins |
| `src/capabilities/contracts.ts`, `signatures.ts`, `trust.ts`, `resolver.ts`, `download.ts`, `manager.ts`, `service.ts`, `ownedAssets.ts`, `projectState.ts`, `managedSourceIdentities.ts`, `medicalSource.ts` | Capability packages: contracts, verification, transactional install, owned assets, project state, managed law source |
| `src/integrations/editorLmBridge.ts`, `bridgeSecurity.ts`, `src/mcp/bridgeClient.ts`, `src/mcp/server.ts`, `src/integrations/mcpRuntime.ts` | Authenticated bridge, MCP process, private runtime |
| `src/usage/usageService.ts`, `usageWorker.ts`, `usageCollector.ts`, `projectIdentity.ts` | Per-project usage ledger and durable identity |
| `resources/project-shell/PROJECT_MAP.md`, `AGENTS.md`, `skills/stubs/` | Templates for the project map, routers and native skill envelopes |

Chapters 5–7 expand these boundaries into exhaustive component file maps.
