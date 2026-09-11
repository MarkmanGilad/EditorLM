# 3. Technical Architecture and Repository Structure

## Contents

- [Runtime topology](#runtime-topology)
- [Trust and data boundaries](#trust-and-data-boundaries)
- [Repository structure](#repository-structure)
- [Generated user-project structure](#generated-user-project-structure)
- [Source lifecycle and local data contracts](#source-lifecycle-and-local-data-contracts)
- [Embedding and retrieval architecture](#embedding-and-retrieval-architecture)
- [Capability architecture](#capability-architecture)
- [Concurrency, locking, and recovery](#concurrency-locking-and-recovery)
- [Platform support](#platform-support)
- [Architectural invariants](#architectural-invariants)
- [Architecture implementation map](#architecture-implementation-map)

## Runtime topology

```text
User
  -> VS Code
      -> EditorLM extension host (TypeScript/Node)
          -> local project files and managed Python tools
          -> local named-pipe bridge
          -> EditorLM account / managed-service HTTPS clients
      -> Codex and/or Claude Code extension
          -> retained private Node MCP runtime (stdio)
              -> named-pipe bridge to the matching EditorLM window
                  -> local source/embedding services in the extension host

Hosted boundaries
  account website (Render/FastAPI)
  managed skill/capability/schedule service (Render/FastAPI)
  Supabase Auth + PostgreSQL
  embedding Edge Function -> OpenAI embeddings
```

`src/extension.ts` is the desktop entry point. It owns UI registration, account state, capability setup, project initialization/upgrade, source watching, PDF navigation, usage collection, and the authenticated bridge.

`src/mcp/server.ts` is a separate stdio process launched with a retained private Node runtime that includes `node:sqlite`. It exposes MCP tools to the agent. It never holds hosted credentials. Calls are routed to the live VS Code extension window through a per-window bridge descriptor and secret.

## Trust and data boundaries

### Local project boundary

The active workspace is the authority for originals, generated text, summaries, work products, and the vector index. Path normalization rejects traversal, absolute-path substitution, reserved source material, source spelling collisions, hard-link aliasing in protected paths, and cross-workspace calls.

### Extension-host boundary

The extension holds the EditorLM session in VS Code SecretStorage and is the only desktop process that talks to hosted services. The MCP process authenticates to it with a random bridge secret and must match the registered workspace and selected host. Mutating tool calls require a trusted VS Code workspace.

### Hosted boundary

Three HTTPS origins are pinned by the client:

- the Supabase project for Auth/PostgREST and the embedding function;
- `https://skills.editorlm.com` for managed content and capability transport;
- `https://app.editorlm.com` for browser account flows.

Clients refuse redirects, bound response sizes and time, validate response freshness and request identity, and expose only allowlisted public errors.

## Repository structure

| Path | Responsibility |
| --- | --- |
| `src/` | VS Code extension, local domain logic, MCP runtime, bridge, hosted clients, source registration, embedding, UI, and usage collection |
| `resources/project-shell/` | Managed assets copied into initialized projects: routers, project map, skill envelopes, and Python tools |
| `gateway/account-service/` | Hosted passwordless sign-in completion, My Account, admin, credit request, browser handoff, and closure web application |
| `gateway/skill-service/` | Hosted managed workflow/skill delivery, impairment schedule, capability catalog/authorization/assets, and deployment controller |
| `gateway/supabase/` | Consolidated PostgreSQL baseline, historical migrations, embedding Edge Function, and database tests |
| `test/` | TypeScript integration/unit tests plus managed-tool Python tests and fixtures |
| `scripts/` | Build, verification, release, signing, account database, key setup, smoke, and operator utilities |
| `installer/` | Windows Inno/PowerShell installer, private-runtime installation, macOS bundle, and installer tests |
| `resources/pdf-viewer/` | EditorLM PDF custom editor and bundled PDF.js upstream assets |
| `resources/runtime-dependencies/` | Pinned tokenizer runtime used without download |
| `resources/templates/` | Default managed document templates |
| `resources/Law/` | Retained original law HTML and version; structured schedule data stays server-side |
| `skills/` | Development-team workflow skills; not the user-project managed skill catalog |
| `Docs/` | Product, architecture, implementation, operations, account, planning, future, archive, and this current-state book |
| `.github/workflows/` | Account/billing and managed-service CI/deployment workflows |
| `vendor/` | Third-party extension source/build inputs used by packaging; not EditorLM domain code |
| `out/`, `release/`, `output/` | Generated build, installer, and local review artifacts; not source of truth |
| `.test-*`, `node_modules/`, `.playwright-cli/` | Local dependencies and test environments; not source of truth |

## Generated user-project structure

New projects use layout version 2:

```text
project/
├── sources/
│   ├── starter/        # optional, protected, not evidence
│   ├── examples/       # optional, protected, not evidence
│   ├── templates/      # optional, protected, not evidence
│   └── excluded/       # optional, outside corpus
├── work/               # all editable/generated user-facing artifacts
├── user Skills/        # visible user-authored skill sources
├── AGENTS.md            # Codex router when selected
├── CLAUDE.md            # Claude router when selected
├── .agents/skills/      # Codex native managed/user discovery envelopes
├── .claude/skills/      # Claude native managed/user discovery envelopes
├── .editorlm/
│   ├── PROJECT_MAP.md
│   ├── PROJECT_SETTINGS.md
│   ├── WORK_LOG.md
│   ├── knowledge/
│   │   ├── corpus/CORPUS_MAP.md
│   │   └── documents/<source-id>/GENERAL_SUMMARY.md
│   ├── processed/<source-id>/
│   ├── state/
│   ├── templates/defaults/
│   ├── tmp/
│   ├── tools/
│   └── index.sqlite
└── .vscode/settings.json
```

Managed internal trees are hidden in normal Explorer use and protected with `files.readonlyInclude`. This is an accidental-edit safeguard, not an operating-system security boundary. User skills, sources, settings, knowledge artifacts, and work products remain editable according to their role.

Legacy layout version 1 remains readable. New initialization uses version 2; routine startup deliberately does not migrate old user content.

## Source lifecycle and local data contracts

### Registry

`.editorlm/state/source-registry.json` is a schema-1 structured registry keyed by canonical `sources/...` paths. It records source format, source hash and observed metadata, last conversion, canonical text and location-map hashes/paths, OCR review state, navigation description, summary policy, active/retired summaries, and completion state.

The registry is updated only under a cross-language owned lock. TypeScript and Python writers share the same lock and atomic publication behavior. A rotating backup allows recovery without silently choosing stale state.

### Canonical text

`.editorlm/processed/<source-id>/parsed-text.txt` is the normalized, line-addressable representation used by summaries, retrieval, and reference validation. It is derived data and never replaces the original.

### Location map

`location-map.json` maps canonical line ranges back to source locations: PDF pages, document paragraphs/headings, presentation slides, spreadsheet sheets/cells/rows/columns, HTML anchors, or direct line ranges. It is version-bound to the source and canonical text.

### Corpus map

`.editorlm/knowledge/corpus/CORPUS_MAP.md` is generated from the registry. It presents source descriptions, readiness, duplicates, summary policy, and artifact links. It is navigation, not a second database.

### Source summaries

Required summaries live in `.editorlm/knowledge/documents/<source-id>/GENERAL_SUMMARY.md`. Completion is validated against current hashes and canonical line coverage. Later context summaries are separate only when a genuinely new context is approved after initial completion.

## Embedding and retrieval architecture

The local embedding implementation has four layers:

1. `projectCorpus.ts` loads only current, completed, registry-approved sources.
2. `chunker.ts` creates deterministic token-bounded chunks with line and page spans.
3. `embeddingService.ts` quotes changed chunks, batches gateway requests, recovers uncertain requests, persists vectors, and performs query embedding.
4. `indexStore.ts` owns schema-versioned SQLite storage and exact local cosine ranking inputs.

The current model is fixed to `text-embedding-3-large`, producing 3,072-dimensional vectors. Input is counted locally and again at the Edge Function with the pinned tokenizer contract. Quotes expire after 15 minutes and are bound to exact source/chunk fingerprints. The database stores rebuildable chunk text, provenance, vectors, quotes, job checkpoints, query-vector cache, and readiness cache.

Semantic search validates that indexed source fingerprints still match current completed sources, embeds only the query when the query vector is not cached, ranks locally, and returns an excerpt plus exact source pointers. It does not return an assertion that the excerpt proves a claim.

## Capability architecture

Capabilities are signed immutable releases with category, version, dependencies, supported platform/architecture, localized labels, declared skills, and declared assets. The current core, provider, medical, and OCR-language package model separates optional or protected material from the base extension.

The flow is:

1. the authenticated managed service returns a filtered catalog or resolves requested releases;
2. the client validates the contract and signature against `resources/capability-trust.json`;
3. assets are downloaded only from declared service paths and verified by size/hash;
4. `CapabilityManager` journals the operation and applies package handlers transactionally;
5. managed assets use ownership receipts and backups so rollback or repair cannot delete user content;
6. project state records selected hosts and enabled releases;
7. the generated router/envelopes and MCP registrations reflect that state.

Every mutation requires native confirmation. Agents cannot pass an approval boolean or arbitrary download URL.

## Concurrency, locking, and recovery

The implementation assumes multiple VS Code windows and possible process interruption:

- bridge descriptors route a request only to a live window for the same workspace;
- lost or rejected managed calls are not retried against another matching window when that could repeat an effect;
- account refreshes share an owned lock and preserve valid sessions on uncertain failures;
- capability installation uses operation journals, idempotency keys, locks, receipts, and resumable states;
- source registry writes use a shared Node/Python lock;
- evidence-packet and managed-asset publication are atomic and recover interrupted owned outputs;
- embedding batches retain request IDs and support one linked recovery rather than re-dispatching blindly;
- local usage collection runs in a worker and uses durable per-project identity to avoid path-reuse attribution.

## Platform support

Windows x64 is the supported beta platform. The installer provisions a private Python 3.12.10 runtime, a SQLite-capable private Node runtime, Tesseract OCR, LibreOffice/renderer dependencies, the maintained RTF Markdown editor, the Office Open XML viewer, and the EditorLM extension.

macOS installer code and package assembly exist, but native OCR redistribution, Word automation, clean Apple-silicon/Intel testing, signing, and notarization are not complete. Linux is not a product target; parts of the service and test stack run on Linux CI.

## Architectural invariants

Maintainers should preserve these rules:

- Never modify original sources during processing or delivery.
- Never treat reserved starter/example/template/excluded trees as evidence.
- Never send project paths, filenames, vectors, summaries, plans, or conversations to the embedding gateway.
- Never store project sources or vectors in the hosted account database.
- Never expose provider or service-role keys to the extension or project.
- Never bypass signed capability verification or asset ownership checks.
- Never let the panel become a second workflow engine, chat, file browser, or document editor.
- Never claim processing, embedding, review, or visual verification without the corresponding current-state check.
- Never edit generated registry/corpus state directly when a managed operation owns it.
- Preserve user-authored files and unrelated host configuration during setup, update, repair, and uninstall.

## Architecture implementation map

| File | Architectural responsibility and implementation |
| --- | --- |
| `src/extension.ts` | Composition root for the extension-host process and lifecycle. |
| `src/core/projectLayout.ts` | Defines versioned visible/internal project paths and reserved source roles. |
| `src/core/projectSettings.ts` | Parses/renders durable project settings and localized path descriptions. |
| `src/shared/workspaceIdentity.ts` | Normalizes and compares workspace identity across extension, MCP, and multi-window routing. |
| `src/shared/ownedFileLock.ts` | Provides bounded owner-aware file locking and stale-owner recovery used by local state writers. |
| `src/sources/sourceRegistry.ts` | Implements source-state authority, atomic publication, backup, completion, and corpus generation. |
| `resources/project-shell/tools/registry_state.py` | Implements the Python side of the same registry/lock/publication contract. |
| `src/embedding/projectCorpus.ts` | Converts current registry state into the exact eligible local embedding corpus. |
| `src/embedding/indexStore.ts` | Owns the project-local SQLite schema and durable vector/provenance/recovery data. |
| `src/embedding/embeddingService.ts` | Coordinates deterministic chunks, remote vector creation, local persistence, and search. |
| `src/capabilities/contracts.ts` | Defines package/release/asset contracts and compatibility fields. |
| `src/capabilities/signatures.ts` | Verifies signed immutable release envelopes against trusted public keys. |
| `src/capabilities/manager.ts` | Journals and commits capability changes with ownership-aware rollback/resume. |
| `src/capabilities/projectState.ts` | Persists and validates per-project selected hosts and enabled releases. |
| `src/integrations/editorLmBridge.ts` | Owns the extension-side authenticated local bridge and hosted-client boundary. |
| `src/mcp/bridgeClient.ts` | Selects the correct live workspace descriptor and transports bounded MCP operations. |
| `src/integrations/mcpRuntime.ts` | Installs, retains, and prunes the private versioned MCP runtime. |
| `src/usage/usageService.ts`, `src/usage/usageWorker.ts` | Isolate local usage scanning in a bounded worker so UI/account paths do not perform synchronous history traversal. |
| `resources/project-shell/PROJECT_MAP.md` | Template for agent navigation through generated user-project artifacts. |
| `resources/project-shell/AGENTS.md` | Minimal generated Codex router and invariant set. |

Chapters 5–7 expand these boundaries into exhaustive component file maps.
