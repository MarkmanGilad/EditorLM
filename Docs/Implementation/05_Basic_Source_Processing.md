# Stage 5 — Basic Source Processing

**Status:** Implemented for directly readable Markdown and plain-text files. Special-format Basic Source Processing and richer per-file panel status remain later work.

## Contents

- [Goal](#goal)
- [Scope](#scope)
- [Stage 5 structure](#stage-5-structure)
- [Source registry](#source-registry)
- [Processing log](#processing-log)
- [Processing rules](#processing-rules)
- [Out of scope](#out-of-scope)
- [Acceptance criteria](#acceptance-criteria)
- [Open decisions before approval](#open-decisions-before-approval)

## Goal

Create efficient, automatic local processing state for directly readable source files. Stage 5 lets EditorLM know which Markdown and plain-text sources are new, changed, successfully processed, or failed. It does not create AI knowledge artifacts for Codex yet.

Stage 5 runs automatically after an eligible watcher create/change event has settled. Initialization and opening an already initialized project also scan existing directly readable files already under `sources/` and process them locally. The existing **Process Sources** action remains the user's explicit confirmation for later **AI Source Processing**, not for Stage 5. Stage 5 adds no extra button, custom editor, AI request, provider request, or network request.

## Scope

Stage 5 handles only directly readable files under `sources/`:

- Markdown (`.md`, `.markdown`)
- Plain text (`.txt`)

For each eligible added or changed file, EditorLM reads it, records its modification time and size, verifies readable text, and updates its internal state. The original stays unchanged and remains the canonical text artifact.

HTML/HTM, PDF, DOCX, PPTX, images, and OCR begin in Stage 6 because they need extraction or visual understanding.

## Stage 5 structure

```text
project/
│
├─ sources/                         Original evidence the user added
│  ├─ cases/Smith v Jones.md
│  └─ notes.txt
│
└─ .editorlm/                       Internal EditorLM state, not a source corpus
   ├─ source-registry.json          Current state for every source
   └─ processing-log.jsonl          History of all processing attempts
```

At this stage, the user and Codex use the normal VS Code Explorer and the original files under `sources/`. `knowledge/corpus/CORPUS_MAP.md` is deliberately **not** created until the later AI Source Processing stage, when it can navigate generated summaries and context knowledge rather than duplicate the Explorer.

## Source registry

`.editorlm/source-registry.json` is the single current-state record for the corpus. EditorLM loads it once into memory as a dictionary, updates it during a run, and writes it back safely. It avoids opening one metadata file per source.

Each key is the source-relative path itself, such as `cases/Smith v Jones.md`. A rename or move creates a new key.

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-08-17T12:00:00.000Z",
  "sources": {
    "cases/Smith v Jones.md": {
      "format": "markdown",
      "lastProcessed": {
        "sourceModifiedAtMs": 1786968000000,
        "sourceSizeBytes": 12450,
        "processedAt": "2026-08-17T12:00:00.000Z",
        "processorVersion": 1,
        "characterCount": 12450,
        "lineCount": 421
      },
      "lastAttempt": {
        "at": "2026-08-17T12:00:00.000Z",
        "outcome": "processed"
      }
    }
  }
}
```

The VS Code watcher marks a registry entry stale when it sees a change. When EditorLM next checks a source, it compares the current modification time and size with the saved values. On failure, the previous `lastProcessed` record remains and `lastAttempt` records `failed` with a concise error code/message.

The registry never stores source text, credentials, Codex conversations, embeddings, or provider responses. Codex does not need a registry-search tool: the registry is for EditorLM's incremental processing only.

## Processing log

`.editorlm/processing-log.jsonl` is one append-only, content-free history for the whole project. Each line records a source attempt: run ID, time, selected scope, relative path, current modification time, current size, outcome, and error code if relevant.

```text
source-registry.json  = current state of every source
processing-log.jsonl  = history of processing attempts
```

## Processing rules

- A watcher creation or change event queues the eligible source for automatic local processing after a short debounce, so Windows/Explorer copy operations have time to finish.
- A queued source with no successful registry record, a stale watcher state, or a different modification-time/size pair receives Basic Source Processing automatically.
- Repeated watcher events for the same path during the debounce window are coalesced into one attempt.
- There is no Stage 5 scope dialog: **Process Sources** is reserved for later user-approved AI Source Processing.
- Processing is sequential in the first implementation.
- A missing source is not automatically deleted from the registry; cleanup and durable stale-record policy are later work.
- The panel can show **Processed**, **Unchanged**, **Failed**, or **Unsupported** from registry and current-run data.

## Out of scope

- `CORPUS_MAP.md`, general summaries, context-directed summaries, or any other AI knowledge artifact.
- HTML/HTM, PDF, DOCX, PPTX, images, scanned pages, vision, and OCR.
- Embeddings, SQLite, chunks, semantic retrieval, and semantic search.
- A browser, downloads, crawling, JavaScript execution, or remote source resources.
- A custom source tree, upload flow, editor, agent chat, or metadata-search tool.

## Acceptance criteria

- An eligible Markdown/plain-text source added or changed under `sources/` is automatically processed locally after the watcher debounce; initialization and project opening process eligible existing sources already in that folder.
- **Process Sources** does not invoke Stage 5; it remains reserved for user-approved AI Source Processing in a later stage.
- Original sources are never changed and no duplicate parsed-text file is created.
- EditorLM loads and updates one `source-registry.json` dictionary for the corpus.
- The registry detects unchanged and changed sources through VS Code watcher state plus persisted file modification time and size.
- `processing-log.jsonl` records compact, content-free history for the whole project.
- Stage 5 does not create a Corpus Map or any generated knowledge artifact for Codex.
- Invalid or unreadable text produces a visible, retryable failure without overwriting a previous successful registry entry.
- Stage 5 makes no Codex, embedding, provider, SQLite, or network request.

## Open decisions before approval

1. Confirm the exact decoding policy for invalid or mixed-encoding text files.
2. Define the richer per-file panel presentation beyond the implemented aggregate locally-prepared, awaiting-AI, and failed counts.
3. Decide whether a later long-running local parser needs an explicit cancel control.
