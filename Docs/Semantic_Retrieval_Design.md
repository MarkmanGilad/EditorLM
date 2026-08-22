# EditorLM Semantic Retrieval Design

## Contents

- [Purpose](#purpose)
- [Boundary: EditorLM versus Codex](#boundary-editorlm-versus-codex)
- [User-visible behavior](#user-visible-behavior)
- [Processing and retrieval flow](#processing-and-retrieval-flow)
- [Local data model](#local-data-model)
- [Embedding-provider boundary](#embedding-provider-boundary)
- [MVP decision and later options](#mvp-decision-and-later-options)
- [Acceptance criteria](#acceptance-criteria)
- [Open decisions](#open-decisions)

## Purpose

Semantic retrieval is EditorLM's one essential technical addition to Codex. It lets Codex find source passages by meaning across a large processed corpus without repeatedly reading every file from the beginning.

It is not a second search product, a cloud knowledge base, or a replacement for Codex's normal research behavior. Its result is a short list of pointers that helps Codex decide which project artifacts and original passages to read next.

## Boundary: EditorLM versus Codex

| EditorLM provides | Codex continues to provide |
| --- | --- |
| Deterministic chunks, embedding vectors, and a persistent local semantic index for approved processed sources | Reading source files, processing sources, creating summaries, normalized text, and working documents |
| A semantic search result containing relevant chunks and source pointers | Keyword search using workspace search, Python, or shell tools |
| The vector-to-source-version and location metadata required to keep retrieval results correct | Deciding which result to inspect and whether evidence supports a claim |
| User-facing processing status based on VS Code file-change signals | Reasoning, research, planning, drafting, review, and revision |

EditorLM must not add wrappers for `read source`, `open location`, `get summary`, `list files`, `get project context`, or `get processing status`. These are files in the normal workspace or information visible in the EditorLM panel. Codex uses its existing capabilities to access them.

The principal retrieval capability exposed to Codex is:

```text
semantic_search_sources(query, scope?, limit?)
```

It returns relevant normalized chunks and pointers, not the complete source or a custom file-reading response. Codex decides whether to call it, writes the query, selects the scope and requested result count, then may refine the query or make additional calls before opening sources.

Stage 8 also exposes narrow supporting tools for project status, embedding quotes, approved embedding execution, and embedding status. These are workflow and index-management operations, not substitutes for Codex's normal file-reading or project-navigation capabilities. The managed embedding skill explains when to use them and requires a separate quote and explicit user approval before source text is sent to the embedding gateway.

## User-visible behavior

1. The user adds sources through Windows or the VS Code Explorer; EditorLM automatically completes bounded, local Basic Source Processing and shows readiness/status.
2. The user and Codex create or select a Project Subject, then Codex proposes the smallest useful Source Processing scope and waits for approval.
3. Codex creates or updates local global and context-directed knowledge artifacts for the approved sources.
4. When semantic retrieval would materially help, Codex obtains an embedding quote, explains its scope and allowance impact, and waits for separate explicit approval.
5. EditorLM embeds only the approved processed-source chunks and updates the local semantic index.
6. Later, the user asks Codex an ordinary question or requests an artifact.
7. When meaning-based retrieval would help, Codex calls EditorLM with the query, scope, and result count it judges useful. It may make further, refined calls.
8. Codex opens the indicated summaries or original source files itself, verifies the material, and responds or proposes a Markdown edit.

The user does not manage vectors, chunk IDs, or a separate search screen. VS Code's workspace watcher identifies file additions, changes, renames, and deletions; EditorLM presents concise registration counts in its panel. Codex follows `.editorlm/PROJECT_MAP.md` and corpus artifacts to locate generated knowledge.

## Processing and retrieval flow

```text
Source file added or changed
  -> automatic local Basic Source Processing and readiness record
  -> Codex proposes AI Source Processing scope and user approves
  -> Codex-assisted text extraction and source-location capture where needed
  -> normalized text + source map (local)
  -> Codex obtains embedding quote and separate user approval
  -> deterministic chunks tied to their source version (local)
  -> embedding provider creates vectors from chunks
  -> local semantic index
  -> semantic result: chunk excerpt + source pointer
  -> Codex opens the relevant local summary or original source
```

Context Processing does not rerun RAG for unchanged source text. It reuses the normalized text, chunks, vectors, and unchanged semantic index; Codex creates only a new high-recall context-directed summary. The active context and question shape Codex's later query, not the stored RAG data.

Keyword search remains separate. Codex searches local normalized text directly when exact wording, a name, a quotation, or a citation is important. Semantic retrieval is for concepts expressed in different words.

## Local data model

All persistent corpus data remains in the project. `knowledge/` contains readable artifacts; `.editorlm/` contains derived state that can be rebuilt.

```text
knowledge/
  corpus/CORPUS_MAP.md
  documents/<document_id>/GENERAL_SUMMARY.md
  documents/<document_id>/task_summaries/<context_id>.md

.editorlm/
  processed/<source_id>/parsed-text.txt
  processed/<source_id>/location-map.json
  state/account-snapshot.json
  index.sqlite
```

The MVP uses one local SQLite database, `.editorlm/index.sqlite`, principally for chunks and embedding vectors stored as binary BLOBs. It also stores only the source-version hash, source-location metadata, and context/processing links required to keep those retrieval records correct. It is not a general project database, a replacement for VS Code's file index, or a second file watcher. It works without a separately installed database service and is safe to delete and rebuild from the source files.

The MVP does not depend on a SQLite vector-search extension. The packaged local MCP runtime uses Node's built-in SQLite support, stores Float32 vector BLOBs, and performs exact cosine ranking locally, returning the number of ranked source pointers Codex requests. This is simple, inspectable, and avoids shipping a native vector extension across VS Code and future Code - OSS platforms. SQLite vector extensions remain later acceleration candidates if real evaluation corpora show that exact local ranking is too slow.

Each chunk record must contain at least:

- stable chunk ID;
- source path and source-version fingerprint;
- chunk text or a pointer to the local normalized text;
- exact available location: page, slide, heading, paragraph, text range, or visual-content label;
- embedding model/provider identifier and vector format;
- processing time and status.

VS Code provides the live discovery signal. When the user runs **Process Sources**, EditorLM hashes the candidate file and compares it with the fingerprint stored beside that file's retrieval records. A changed hash marks only those vectors, chunks, and dependent generated artifacts stale.

## Embedding-provider boundary

Embedding computation is the only external service unique to EditorLM's implemented retrieval path. For the MVP, the provider is OpenAI and the model is `text-embedding-3-large`. A hosted provider receives the normalized text chunks selected for embedding—or focused query text during a disclosed authorization window—not the whole project folder, summaries, Codex thread history, or stored vectors. The numeric vectors and index remain local.

OpenAI offers embeddings as a separate API capability, distinct from Codex/ChatGPT sign-in. The provider choice and its billing therefore cannot be silently covered by a user's Codex account. See the [official OpenAI embeddings guide](https://developers.openai.com/api/docs/guides/embeddings).

The provider interface must be replaceable. It needs only to accept batches of text chunks and return vectors plus usage information where available. EditorLM owns all non-Codex provider credentials; they must never appear in the extension, project files, generated Markdown, logs, or Codex prompts.

## MVP decision and later options

**Approved MVP design:**

- hosted embeddings for reliable, low-device-requirement semantic retrieval;
- OpenAI `text-embedding-3-large` as the initial model, chosen for its stated English and non-English capability;
- vectors and indexes stored locally in the project;
- an EditorLM account, used only to authenticate the extension to a narrow EditorLM embedding gateway;
- EditorLM pays the embedding provider with its own server-side key;
- no user-supplied embedding-provider API key and no hosted vector database.

The gateway receives an authenticated request containing only the chunk batch that needs embedding, calls the selected provider, and returns vectors to the extension. It must not store the user's source corpus, vectors, Codex conversations, or project files. It may keep the minimum account and usage records necessary for access control, abuse protection, and future billing.

The provider key must stay on the EditorLM server. Official OpenAI API documentation says API keys must not be exposed in client-side applications and should be loaded on the server from an environment variable or key-management service. [Official OpenAI API reference](https://developers.openai.com/api/reference/overview#authentication)

The user has two distinct sign-ins:

1. **ChatGPT/Codex account** — managed by Codex in its own VS Code extension for all agent work.
2. **EditorLM account** — used by EditorLM only for its paid-by-EditorLM external services, beginning with embeddings.

The beta provides a manually assigned or included embedding-token allowance with a hard server-side limit and no payment collection. Before an embedding provider call, Codex obtains a versioned quote, explains the estimated token/credit impact, and waits for separate approval. The gateway then reserves the estimate, settles successful actual usage idempotently, and releases unused allowance. A later paid plan may add subscriptions, prepaid credits, and a usage dashboard without changing the local source-data boundary.

Later options are:

| Option | Benefit | Reason not to make it MVP |
| --- | --- | --- |
| Paid EditorLM plans and usage dashboard | Sustainable pricing and user-visible usage controls | Requires payment collection, pricing policy, and customer-support operations. |
| Local embedding model | Offline processing and stronger data locality | Requires model download, disk space, CPU/GPU support, quality testing, and platform support. |
| Additional hosted providers | More customer choice and regional/privacy options | Adds provider integration and support work before the core workflow is proven. |

## Acceptance criteria

- A processed source has local normalized text, a location map, chunks, a source-version fingerprint, and a general summary.
- A semantic result names the exact source file and the most precise available location.
- Codex can open the linked local source itself; EditorLM does not provide a duplicate read/open method.
- Changing only the work context does not recompute vectors for unchanged sources.
- Changing a source file marks only its related chunks and summaries stale and reprocesses only that source when selected.
- The user can delete generated state and rebuild it from the local sources.
- No embedding-provider credential appears in the project folder, generated artifacts, or logs.
- Exact-word queries continue to work through Codex's ordinary workspace/Python search without an EditorLM keyword index.

## Open decisions

The local architecture decisions are implemented: stdio MCP with extension-initiated one-click consent plus explicit recovery/removal, a named-pipe extension bridge that keeps SecretStorage inside VS Code, eight-hour revocable query authorization, and built-in SQLite with Float32 BLOBs and exact cosine ranking.

Remaining decisions are evaluation-driven:

1. Define the minimum performance target: corpus size, expected query latency, and incremental-update time.
2. Define and run a small evaluation corpus that includes legal and academic sources, multilingual material, PDFs, DOCX, PPTX, Markdown, spreadsheets, images, and long documents.
3. Measure exact SQLite-backed ranking against the evaluation corpus before considering a SQLite vector extension or another acceleration layer.
4. Re-evaluate the provider/model only when the evaluation corpus, cost, or regional/privacy requirements justify a change.
