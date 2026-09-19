> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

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

Stage 8 also exposes narrow supporting tools for project status, internal embedding quotes, embedding execution, and embedding status. These are workflow and index-management operations, not substitutes for Codex's normal file-reading or project-navigation capabilities. The managed skill uses them automatically for completed sources under the standing installation consent.

## User-visible behavior

1. The user adds sources through Windows or the VS Code Explorer; EditorLM automatically completes bounded, local Basic Source Processing and shows readiness/status.
2. The user and Codex create or select a Project Subject, then Codex proposes the smallest useful Source Processing scope and waits for approval.
3. Codex creates or updates the combined summary and other required local knowledge artifacts for each approved source; an optional later-context summary exists only when separately approved.
4. When a source is fully processed, Codex obtains an internal embedding quote and embeds it automatically with an exact scope.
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
  -> Codex obtains and executes an internal embedding quote
  -> deterministic chunks tied to their source version (local)
  -> embedding provider creates vectors from chunks
  -> local semantic index
  -> semantic result: chunk excerpt + source pointer
  -> Codex opens the relevant local summary or original source
```

A later-context summary does not rerun retrieval processing for unchanged source text. It reuses the normalized text, chunks, vectors and unchanged semantic index. The active context and question shape Codex's later query, not the stored retrieval data.

Keyword search remains separate. Codex searches local normalized text directly when exact wording, a name, a quotation, or a citation is important. Semantic retrieval is for concepts expressed in different words.

## Local data model

**Local implementation update, 2026-09-19 — plan 14:** Index schema 6 separates durable provider-input results (`vector_inputs`, keyed by text fingerprint and model, with exact-text comparison on reuse) from published source occurrences. Batch receipts preserve paid work without changing searchable locations; final publication rechecks source and canonical location fingerprints under the registry lock. The source fingerprint includes original bytes, canonical text and logical locations. Review metadata alone does not require new vectors. The selected scope can use current canonical text before mandatory reviews or summaries finish; search exposes pending reviews and never treats them as verified. This is local implementation, not a deployment or completion claim for plan 14. Older index schemas remain rejected; no migration is provided.

All persistent corpus data remains in the project. `.editorlm/knowledge/` contains readable artifacts; the rest of `.editorlm/` contains derived state that can be rebuilt.

```text
.editorlm/
  knowledge/
    corpus/CORPUS_MAP.md
    documents/<document_id>/GENERAL_SUMMARY.md
    documents/<document_id>/contexts/<context_id>.md  # optional, separately approved
  processed/<source_id>/parsed-text.txt
  processed/<source_id>/location-map.json
  index.sqlite
  query-usage.jsonl                 # local metadata-only record of semantic queries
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

VS Code provides the live discovery signal. When Codex runs approved Source Processing or automatic embedding, EditorLM hashes the candidate file and compares it with the fingerprint stored beside that file's retrieval records. A changed hash marks only those vectors, chunks, and dependent generated artifacts stale.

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

The free beta grants each verified account 2,000,000 embedding tokens, replenished manually by the owner, with no payment collection. Installation records the two usage acknowledgements once. Before an embedding provider call, Codex obtains a versioned internal quote with an exact `cl100k_base` count; the gateway independently recomputes the count, reserves it, settles the provider-reported usage idempotently, and releases the hold. The extension warns at 75% and exhaustion. A later purchase flow requires separate transaction confirmation ([Accounts and Billing](../Accounts_and_Billing/00_Accounts_Signup_and_Billing_Plan.md)).

Later options are:

| Option | Benefit | Reason not to make it MVP |
| --- | --- | --- |
| Paid EditorLM plans | Sustainable pricing | Requires payment collection, pricing policy, and customer-support operations ([Track B](../Accounts_and_Billing/Future_Plans.md)). |
| Local embedding model | Offline processing and stronger data locality | Requires model download, disk space, CPU/GPU support, quality testing, and platform support. |
| Additional hosted providers | More customer choice and regional/privacy options | Adds provider integration and support work before the core workflow is proven. |

## Acceptance criteria

- A processed source has local normalized text, applicable locations, chunks, a source-version fingerprint, a description and a combined summary when required by its registered policy.
- A semantic result names the exact source file and the most precise available location.
- Codex can open the linked local source itself; EditorLM does not provide a duplicate read/open method.
- Changing only the work context does not recompute vectors for unchanged sources.
- Changing a source file marks only its related chunks and summaries stale and reprocesses only that source when selected.
- The user can delete generated state and rebuild it from the local sources.
- No embedding-provider credential appears in the project folder, generated artifacts, or logs.
- Exact-word queries continue to work through Codex's ordinary workspace/Python search without an EditorLM keyword index.

## Open decisions

The local architecture decisions are implemented: stdio MCP with extension-initiated registration plus explicit recovery/removal, a named-pipe extension bridge that keeps SecretStorage inside VS Code, shared installation-consent enforcement without timed query authorization, and built-in SQLite with Float32 BLOBs and exact cosine ranking.

The remaining evaluation-driven decisions (performance target, evaluation corpus, whether exact ranking needs acceleration, provider re-evaluation) are listed in [Open Technical Decisions](../Future_Plans/Open_Technical_Decisions.md).

**Identity integration, 2026-09-19 — local implementation:** Index schema 7 keys published sources by stable source ID and persists content version and canonical revision. Chunk identity and source fingerprints no longer depend on the current filename. Registration refreshes update matching index paths under the registry lock without replacing vectors; a read-only projection covers interrupted path publication until the next explicit refresh. Status uses a read-only SQLite connection and does not create an absent index. Search resolves current paths, then rechecks canonical bytes and locations; deleted identities and changed revisions remain ineligible. Identical copies retain separate occurrences and require an explicit publication, while exact text/model inputs can be reused. No schema migration is provided. Integrated host acceptance and remaining plan 14 units stay open.
