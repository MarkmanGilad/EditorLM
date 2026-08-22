# Stage 8 — Embeddings and Semantic Retrieval

**Status:** Core MVP implemented and tested locally. Deterministic chunking, durable per-batch incremental SQLite vectors, exact ranking, local quotes, approval-bound execution, stable retries, bounded EditorLM-funded recovery, time-bounded query authorization, the narrow stdio MCP server, extension-initiated one-click Codex registration, explicit removal/recovery commands, uninstall cleanup, constant-time local bridge authentication, and the authenticated extension bridge are present. The new Supabase migrations and Edge Function revision, real database tests, actual Codex discovery after installing the packaged VSIX, and a real approved-corpus retrieval evaluation remain deployment/acceptance gates.

## Goal

Give Codex an EditorLM-owned, narrowly scoped tool interface for optional source embedding and local semantic retrieval. Codex decides when semantic retrieval would materially help, selects the smallest useful set of already processed sources, explains the recommendation, and waits for explicit user approval. EditorLM performs deterministic chunking, authenticated gateway calls, allowance enforcement, local vector storage, and exact semantic ranking.

Embedding is adjacent to Source Processing but is not silently included in Source Processing approval. Source Processing reads and creates local knowledge artifacts. Embedding additionally sends approved normalized text chunks to the EditorLM gateway, consumes an account allowance, and therefore requires its own informed approval.

The EditorLM panel does not gain embedding, retrieval, processing, or workflow buttons. After initialization it continues to show account/file-registration information and the direction **Ask the agent how to continue**. Codex guides the workflow through the managed skills and tools.

## Implemented local slice

- `src/embedding/` owns source validation, SHA-256 fingerprints, deterministic paragraph/line-aware chunking, the `.editorlm/index.sqlite` schema, vector serialization, durable per-batch checkpoints, incremental reuse, quote/job persistence, query caching, and exact cosine ranking.
- `src/mcp/server.ts` exposes only `editorlm_project_status`, `editorlm_quote_embedding`, `editorlm_embed_sources`, `editorlm_embedding_status`, `semantic_search_sources`, and `editorlm_revoke_query_authorization` over stdio.
- `src/integrations/editorLmBridge.ts` keeps the EditorLM session inside the extension and accepts authenticated local named-pipe requests only for the active VS Code workspace. Its ephemeral bridge secret is stored in extension global storage, never in a project or Codex configuration.
- `src/integrations/codexMcpRegistration.ts` detects a missing registration when the extension activates and offers to finish installation with one explicit confirmation. After approval it installs the packaged runtime into stable extension global storage and adds only EditorLM's personal Codex MCP section. A declined offer is not repeatedly shown; **EditorLM: Enable Tools in Codex** remains a recovery command and **EditorLM: Remove Tools from Codex** removes only EditorLM's section. The Node-only `vscode:uninstall` hook in `src/integrations/uninstall.ts` performs the same scoped cleanup when VS Code completes extension removal.
- The panel remains initialization/status only. Tool registration is extension lifecycle work rather than a workflow button or a normal user-directed step.

## Approved architectural direction

Use a minimal local MCP integration rather than accumulating shell commands with custom output conventions. One embedding command would be slightly quicker to prototype as a CLI, but Stage 8 needs several related, repeated, structured interactions: project status, an embedding quote, embedding execution, embedding status, and semantic search. MCP gives Codex typed arguments and results and creates one stable interface for those operations.

The MCP implementation is EditorLM product code, not a user-project artifact and not executable logic embedded in a skill. Its implemented structure is:

```text
src/
  mcp/
    server.ts
    bridgeClient.ts
  embedding/
    chunker.ts
    embeddingService.ts
    indexStore.ts
    projectCorpus.ts
    fingerprints.ts
    models.ts
    semanticRanker.ts
```

The MCP layer validates and routes tool calls. Deterministic embedding/index behavior belongs under `src/embedding/` so it remains independently testable and is not coupled to the transport. The compiled MCP runtime is packaged with EditorLM's VSIX and updated with the extension. It is not copied into every initialized project.

[OpenAI's tool documentation](https://developers.openai.com/api/reference/cli/resources/responses/methods/create) describes MCP and custom tools as supported ways for a model to call application code. The implementation must nevertheless verify the current Codex local-MCP transport, registration, authentication, and packaging behavior before committing to a specific transport. EditorLM must request explicit consent before changing the user's Codex MCP configuration; it must never install or register the server silently.

The local architecture proof passes: the installed Codex configuration uses stdio `mcp_servers`, the packaged Node runtime supports `node:sqlite`, the EditorLM server completes MCP initialization and lists only the narrow tool surface, configuration edits are round-trip tested, and the named-pipe bridge validates the active workspace without exposing SecretStorage. Direct invocation of the Windows Store `codex.exe` is blocked in this development sandbox, so actual Codex discovery/calling after explicit registration remains a packaged acceptance test rather than a claimed result.

## Skill and tool responsibilities

The managed embedding skill determines the workflow:

1. Confirm that useful source summaries and normalized text already exist.
2. Assess whether semantic retrieval would materially improve the work.
3. Recommend the smallest useful processed-source scope and explain why.
4. Call `editorlm_project_status` to refresh the versioned account allowance/pricing snapshot.
5. Obtain a no-cost local embedding quote.
6. Show the estimated scope, token usage, allowance impact, and maximum charge or credits.
7. Wait for explicit user approval.
8. Call the embedding tool with the approved quote.
9. Report completed, reused, skipped, and failed sources and the remaining allowance.

The skill does not implement chunking, gateway requests, vectors, SQLite writes, retries, or ranking. A skill can tell Codex when and how to call a tool; it does not itself create a native callable capability.

The MCP tools and underlying EditorLM services own:

- validation that paths belong to the active initialized project and approved corpus;
- validation that sources are registered and have the required processing artifacts;
- deterministic chunking and source-location mapping;
- source and chunk fingerprints;
- unchanged-content reuse and changed-content invalidation;
- authenticated EditorLM gateway requests;
- quote, allowance, reservation, usage, and settlement handling;
- retries and idempotency;
- local SQLite schema and vector writes;
- exact local vector ranking and structured result validation.

Codex passes source identifiers or relative paths and user-directed scope. It must not create vectors, manipulate `.editorlm/index.sqlite` directly, provide provider credentials, or construct arbitrary gateway requests.

## Initial tool surface

Start with the smallest read-only proof and add tools incrementally:

```text
editorlm_project_status()
editorlm_quote_embedding(sources)
editorlm_embed_sources(quote_id)
editorlm_embedding_status(sources?)
semantic_search_sources(query, scope?, limit?)
```

`editorlm_project_status` is the first prototype. It proves that Codex can discover and call the local EditorLM MCP integration and receive structured workspace status before any credential, provider, file-write, or billing behavior is introduced.

`editorlm_quote_embedding` is a local, read-only beta operation. It computes the quote from deterministic local chunk/token counts and a sufficiently fresh, cached, versioned account allowance/pricing snapshot created by `editorlm_project_status`. If no snapshot exists or its TTL has expired, the quote tool fails fast with a structured `account_snapshot_required` result directing Codex to call `editorlm_project_status` first; it never refreshes the snapshot itself or silently reaches the network. With a valid snapshot, it makes no quote-specific gateway round-trip, reserves no allowance, and sends no source text to the embedding provider. It stores an expiring local quote ID bound to the selected source and chunk fingerprints, then returns the source count, estimated chunk/token counts, reused content, allowance snapshot, pricing version, estimated provider cost when available, and EditorLM credits required.

`editorlm_embed_sources` accepts an approved, unexpired quote ID rather than arbitrary chunks. It revalidates source versions before execution, reserves the allowance, embeds only the approved changed chunks, stores successful vectors locally, settles actual usage, and releases unused reservations.

`editorlm_embedding_status` reports local index readiness, stale sources, model identity, and account allowance without reading source content.

`semantic_search_sources` accepts a query, optional source scope, and result limit. It returns a short ranked set of normalized excerpts and precise source pointers. It does not provide a general file-reading, listing, summary, or project-context API. Codex opens and verifies the indicated local source or knowledge artifact with its normal tools.

## Credential and process boundary

The existing EditorLM account credential remains in VS Code SecretStorage. It must not be copied into `.editorlm/`, Codex configuration, an MCP argument, a generated skill, logs, or environment variables exposed to project commands.

A separately launched process cannot assume access to VS Code SecretStorage. The local MCP integration must therefore either run within the trusted EditorLM extension boundary or use a thin, authenticated local bridge back to the running extension. The extension remains responsible for the existing `EditorLmEmbeddingGatewayClient` and authenticated provider requests. The MCP proof must select and test the smallest Codex-supported transport that preserves this boundary.

The intended call path is:

```text
Codex
  -> local EditorLM MCP tool
  -> trusted EditorLM extension/service boundary
  -> authenticated EditorLM gateway
  -> embedding provider
  -> vectors returned to the extension
  -> local .editorlm/index.sqlite
```

No provider key or project file is hosted by the MCP server. The gateway receives only the normalized chunk batches approved for the current embedding job. Vectors, source paths, summaries, drafts, index records, and complete project files remain local.

## User approval boundary

The default workflow requires separate explicit approval after the user sees the quote. Approval must identify at least the source scope and estimated allowance impact. A source-processing approval alone does not authorize embedding.

The tool must reject an expired quote, a changed source set, a materially changed estimate, an inactive account, or insufficient allowance and return a new quote instead of silently expanding the operation. It must never convert a quote request into a provider request.

An approved source-embedding quote explicitly includes eight hours of semantic-query embedding authorization for that project. The skill must disclose this before approval. The expiry is stored locally in `.editorlm/index.sqlite`, appears in embedding status, remains subject to the authoritative gateway allowance on every query, and can be revoked immediately with `editorlm_revoke_query_authorization`. Identical normalized queries reuse a bounded local vector cache and create no repeat provider call.

## Charging and allowance design

Because the EditorLM gateway uses EditorLM's server-side provider credential, the provider charges EditorLM. The gateway—not Codex, the skill, MCP client, or extension estimate—is authoritative for account entitlements and billable usage.

For the beta, use an included or manually assigned monthly embedding-token allowance with a hard limit. Do not collect payments or permit negative balances in Stage 8. Measure real corpus and query usage before setting subscription prices, prepaid-credit packages, or margins.

Use this billing sequence:

```text
quote
  -> user approval
  -> reserve estimated allowance
  -> embed approved batches
  -> settle successful actual usage
  -> release unused reservation
```

The local quote uses a cached snapshot of the gateway's current, versioned allowance and model-price configuration. Only `editorlm_project_status` refreshes that snapshot; the quote tool rejects a missing or stale snapshot without making a network request. The actual embedding request still performs authoritative server-side allowance validation. Provider prices must not be hard-coded into the VSIX or skill. During the free beta, the user-facing quote may emphasize estimated tokens and allowance impact rather than a monetary charge. As of the planning update, [OpenAI lists `text-embedding-3-large`](https://developers.openai.com/api/docs/models/text-embedding-3-large) at USD 0.13 per one million input tokens; this is planning context rather than a permanent EditorLM price promise.

Each server-side usage record must include only the minimum billing and operational metadata:

- EditorLM account ID;
- quote/job ID and idempotency key;
- model and pricing version;
- reserved, successful, settled, and released token counts or credits;
- provider cost and EditorLM credits charged;
- timestamps and terminal status.

It must not include source text, source paths, source identifiers, project names, summaries, vectors, queries, or Codex conversation data.

Retries must not create duplicate user charges. Successful batches are settled once, and failed or unaccepted batches release their reservation. Stage 7 now provides a conservative UTF-8 reservation bound with bounded per-chunk padding, an actual-usage settlement cap, safe released-request re-reservation, and rejection of in-flight or completed duplicates before provider use. Its forward migration and matching Edge Function revision must be deployed and reverified together before Stage 8 sends real source chunks.

OpenAI documents client request IDs for tracing but does not document replayable embedding responses. EditorLM therefore implements one bounded recovery for a completed request whose vectors were not received locally. The original stable request ID is retried first; a `request_already_completed` result permits one linked recovery request UUID. The recovery stores no source metadata or vectors server-side, does not reserve or settle against the user's allowance, and is limited by a unique account/original-request constraint. If that single recovery response is also lost, the job stops for manual support rather than opening unbounded provider calls.

Cost controls include:

- embed only the smallest approved processed-source scope;
- skip unchanged source and chunk fingerprints;
- re-embed only changed chunks;
- never re-embed merely because `PROJECT_SUBJECT.md` changed;
- cap tokens per job, account, and time period at the gateway;
- use bounded chunk overlap;
- store and reuse vectors locally;
- cache identical normalized query embeddings locally when appropriate;
- stop before provider submission when the allowance is insufficient.

## Local processing and index design

An embeddable source must already have registered source metadata, normalized text, a source-location map, and the required visible knowledge artifact. Long-document decomposition may create navigational subdocuments, but chunks must retain their relationship to the original source version and precise original location.

The local project stores derived retrieval state at:

```text
.editorlm/index.sqlite
```

The EditorLM development repository may be stored in Dropbox, but initialized user projects and their `.editorlm/index.sqlite` files are expected to reside in ordinary local folders rather than synchronized storage.

The SQLite database contains only rebuildable local retrieval data, including source versions, deterministic chunks, source-location metadata, embedding model/vector format, vector BLOBs, local job state, and any bounded query-embedding cache. It is not a project database, file registry replacement, cloud vector store, or second file watcher.

The database and other internal `.editorlm/` files may contain normalized source text. Project initialization and managed upgrades therefore preserve the user's existing root `.gitignore` and add `.editorlm/` exactly once. This prevents ordinary broad Git staging from adding untracked EditorLM internal state; EditorLM does not initialize Git or silently remove already tracked files from a repository.

The concrete SQLite runtime is `node:sqlite`, loaded only by the separate MCP process. This choice adds no npm package, native binary, WASM bundle, or platform-specific VSIX artifact and preserves Stage 1's zero-runtime-dependency packaging model. Because `node:sqlite` requires a sufficiently recent Node.js version, explicit MCP registration probes the selected Codex-bundled or system Node runtime before changing Codex configuration and fails with a clear update requirement when support is absent. The implementation does not add a native SQLite vector extension: it stores vectors as Float32 BLOBs, loads compatible vectors locally, and performs exact cosine ranking. The deterministic chunker targets about 6,000 characters, caps a normal chunk at 8,000 characters, and carries up to 500 characters of whole-unit overlap. A native acceleration layer may be evaluated later only if representative corpora fail the retrieval performance target.

File additions, changes, moves, and deletions continue to come from the existing VS Code watcher and source registry. Stage 8 uses stored source-version fingerprints to mark related chunks and vectors stale; it does not rescan the whole corpus after every file event or introduce another watcher.

Changing the Project Subject creates new context-directed summaries only. It does not rebuild unchanged normalized source text, chunks, or vectors. Deleting `.editorlm/index.sqlite` is safe; an approved rebuild can recreate it from the registered sources and local processing artifacts.

## Semantic retrieval behavior

Semantic search embeds only the query needed for the search, ranks against local vectors, and returns the requested number of compact results. Each result must include:

- source path or stable local source reference;
- source-version fingerprint;
- precise available page, slide, heading, paragraph, cell/range, text range, or visual label;
- bounded normalized excerpt;
- similarity score;
- stale/current status.

Retrieval results are navigation evidence, not verified claims. Codex must open the cited local artifact or original source and verify the relevant material before relying on it in writing.

Keyword search remains a normal Codex/workspace operation for names, quotations, citations, and exact wording. EditorLM does not build a competing keyword-search interface.

## Implementation sequence

1. **Implemented locally:** stdio MCP transport, extension-initiated one-click consent, explicit recovery/removal, uninstall cleanup, active-workspace validation, read-only project status, and the secure extension bridge.
2. **Implemented locally:** deterministic chunking, source fingerprints, SQLite schema, Float32 serialization, and exact ranker.
3. **Implemented locally:** versioned account snapshots, local quotes, approval-bound execution, stable request IDs, incremental reuse, one EditorLM-funded recovery, status, search, query cache, and revocation.
4. **Implemented locally:** managed embedding skill and project map/tool guidance.
5. **Pending external verification:** apply the Stage 7/8 migrations and matching Edge Function together, run pgTAP/concurrency tests, accept the packaged extension's one-click MCP offer, and make an approved real-project embedding/retrieval call.
6. **Pending broader evaluation:** run privacy, billing, multilingual and format-representative retrieval, incremental-change, performance, update/uninstall, and lost-response evaluations before final Stage 8 approval.

## Required tests

- Codex discovers and calls the read-only MCP status tool in a packaged extension environment.
- MCP registration is offered automatically by the extension but occurs only after explicit confirmation and remains removable; project initialization never changes Codex configuration silently.
- No credential appears in project files, MCP arguments, logs, errors, or generated skills.
- Quote creation is local, uses a cached versioned account snapshot, makes no gateway or provider call, sends no source text externally, and reserves no allowance.
- A missing or stale account snapshot makes the quote tool return `account_snapshot_required`; it never refreshes through the network, and a successful `editorlm_project_status` call allows a later quote retry.
- Approval is required before the first source-embedding provider request.
- Expired quotes and changed source versions require requoting.
- Server-side allowance checks reject over-budget work before provider submission.
- Reservation, settlement, release, partial failure, cancellation, and retry paths are idempotent.
- Every retry of the same logical embedding batch reuses its persisted request ID; concurrent retries produce exactly one executable reservation, and a new request ID is created only for a newly quoted batch or changed chunk/source fingerprint.
- Server-side preflight never under-reserves multilingual input, including representative Hebrew text, and actual settlement cannot silently exceed the account allowance.
- A lost response after provider completion follows the approved bounded recovery policy, produces usable local vectors, and never charges the user's allowance twice.
- Every successful provider batch is transactionally checkpointed with its stable request membership and usage before the next batch begins; interruption and resume do not resubmit an already durable batch or spend the recovery budget on deferred local writes.
- Gateway persistence and logs contain no source text, source path, query text, vector, summary, project name, or Codex data.
- Chunking is deterministic and every chunk maps to an exact available source location.
- Repeating an unchanged embedding job reuses local vectors and creates no provider charge.
- Changing one source invalidates and re-embeds only its changed chunks.
- Changing only the Project Subject creates no new source-vector work.
- SQLite deletion and approved rebuild produce a valid equivalent local index.
- Semantic results point to the correct passages on representative English, Hebrew, legal, academic, PDF, DOCX, PPTX, Markdown, spreadsheet, and long-document sources.
- Exact local ranking meets the defined corpus-size and query-latency target without a native vector extension.
- Packaged VSIX installation, update, reset, and uninstall behavior leave no orphaned running MCP process or invalid registration.
- Project initialization and upgrades preserve existing `.gitignore` content while excluding `.editorlm/` once.

## Acceptance criteria

- Codex controls the embedding/retrieval workflow through the managed skill and narrow EditorLM tools; the panel remains initialization/status only.
- No source embedding occurs without a current quote and explicit approval for the selected processed-source scope.
- The gateway authoritatively enforces account allowance and idempotently settles only successful provider usage.
- EditorLM credentials and provider credentials remain outside project files, Codex prompts, MCP arguments, and logs.
- Source text is sent externally only as approved normalized chunks; project files, paths, summaries, drafts, vectors, and conversations are not hosted.
- Unchanged content is never re-embedded, and a Project Subject change alone does not rebuild vectors.
- Vectors and retrieval metadata remain local in `.editorlm/index.sqlite` and can be deleted and rebuilt.
- Successful batches become durable before later provider batches start, so local interruption resumes from the first incomplete batch.
- `semantic_search_sources` returns compact, current, precisely located source pointers that Codex verifies using normal local file tools.
- The implementation passes billing, privacy, incremental-update, multilingual retrieval, performance, and packaged-installation tests.

## Remaining implementation decisions

1. Verify discovery, workspace identity, extension restart/update behavior, and removal using the packaged extension's one-click confirmed MCP entry.
2. Fix representative corpus-size and query-latency release targets using real academic and legal corpora; the current exact ranker remains the MVP until evidence requires acceleration.
3. Validate chunking/retrieval quality across English, Hebrew, extracted office/PDF/spreadsheet text, and decomposed long documents; tune the implemented bounds only from evaluation evidence.
4. Decide the post-beta subscription/credit model only after measured usage; Stage 8 implements allowance-ready metering but no payment collection.
