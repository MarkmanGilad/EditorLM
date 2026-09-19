> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Stage 4 — Source Registration and Status

**Status:** **Finished.** EditorLM automatically discovers and registers every supported source under `sources/`; it does not extract, summarize, or send source content anywhere.

The registry/corpus changes below are implemented in local code, not yet released. Their validation and publication boundary are recorded in [Registry and Corpus](../Document_plan/implementation/01_Registry_and_Corpus.md).

## Contents

- [Goal](#goal)
- [What happens automatically](#what-happens-automatically)
- [Registry and log](#registry-and-log)
- [Status and placement alerts](#status-and-placement-alerts)
- [Boundaries](#boundaries)
- [Acceptance criteria](#acceptance-criteria)

## Goal

Make the active source corpus visible and reliable before Codex reads or summarizes it. Stage 4 is the automatic local intake step: it identifies the supported files under `sources/`, including subfolders, and records enough technical state to tell whether a source is new, changed, registered, or failed.

It is not AI Source Processing. It creates no summaries, parsed text, embeddings, or provider request. Registry saves generate a corpus navigation map; new sources appear without an invented description or completion claim.

## What happens automatically

When the user adds, copies, moves, or changes a supported file under `sources/`, VS Code's normal watcher triggers a short local registration run. Opening an already initialized project also registers supported files already present in `sources/`.

Every supported source receives a registry record containing its relative path, format, size, modification time and SHA-256 source fingerprint. Initial registration reads file bytes to compute the fingerprint. Routine registration skips content reads when size/time and the stored baseline match; changed metadata triggers a content check. A metadata-only change updates the baseline without repeating extraction. Processing, focused source checks, updates and embedding/search retain full content verification, including changes hidden by matching metadata.

Directly readable files—Markdown, plain text, supported source code, and supported text configuration—are additionally read locally as UTF-8, checked for null bytes, and given character, line, and estimated-token counts when validation is needed. PDF, DOCX, PPTX, RTF, CSV, Excel, and image files are fingerprinted without parsing or extracting their content; approved later extraction adds the readable-text metrics and structural-unit count.

Supported formats are Markdown, plain text, HTML (`.html`, `.htm`), RTF (`.rtf`), CSV, Excel (`.xls`, `.xlsx`), PDF, DOCX, PPTX, common image files, and common code/configuration text. The directly readable code set includes Python, JavaScript/TypeScript, C#, Java, C/C++, Go, Rust, Ruby, PHP, Swift, Kotlin, Scala, common shells/PowerShell, SQL, R, Lua, Perl, Dart, F#, and Visual Basic. Structured text includes JSON/JSONC, YAML, TOML, XML/XSD, CSS preprocessors and component files, INI/config/properties, Gradle/Groovy, TeX, and BibTeX. Microsoft Office temporary files whose names begin with `~$` are ignored completely. Binary program outputs such as `.exe`, `.dll`, `.class`, and `.pyc` remain unsupported.

## Registry and log

```text
project/
├─ sources/                         Original evidence
└─ .editorlm/                       Internal state, never source evidence
   ├─ state/
   │  ├─ source-registry.json       Current record for every supported source
   │  ├─ source-registry.json.bak   Previous valid registry, when one exists
   │  └─ processing-log.jsonl       Registration and processing history
   └─ knowledge/corpus/
      └─ CORPUS_MAP.md              Generated agent-facing navigation
```

`source-registry.json` is one local dictionary, keyed by the workspace-relative source path. It holds technical processing state, the observed `sourceSha256`, and the published `lastProcessed.canonicalTextSha256` (null before canonical text). Its `navigation` area holds the agent-written description, summary paths, context, the source/canonical version used, summary fingerprints and completion/staleness state. It does not contain source text, full summary bodies, conversations, vectors or credentials. `processing-log.jsonl` is an append-only registration and processing history for the project.

TypeScript and Python writers share a lock, save the previous valid registry atomically to `.bak`, and then atomically replace the main file. A corrupt registry is preserved and cannot overwrite the backup. Recovery guidance points to the backup; there is no automatic reset or restore. Every saved change regenerates `CORPUS_MAP.md` from the registry alone. A refresh failure preserves the last map and is reported separately from the registry save.

Codex selects sources through `CORPUS_MAP.md` and uses `editorlm_get_source_processing_status` for state and registered versions; passing `source` verifies one current version. `editorlm_get_source_record` retrieves one full record only when needed. After reading, Codex reports permitted fields through `editorlm_update_source_record`, not by editing JSON or generated Markdown. Full checks that detect changed content invalidate dependent navigation and refresh the map; they do not relabel old products with the new version. Both existing summaries remain required in this implementation stage.

## Status and placement alerts

The EditorLM panel shows concise counts for source files, registered files, pending or failed registrations, unsupported files, excluded files, and possible source files outside `sources/`. It does not list those paths or explain the corrective workflow. EditorLM never moves a file; the user may move it normally or ask Codex for help.

For layout version 2, `work/` and `.editorlm/` never enter source registration or placement alerts. The exact case-insensitive direct subtrees `sources/starter/`, `sources/examples/`, and `sources/templates/` are reserved non-evidence material; a same-named folder deeper in the evidence tree remains registrable. The first populated use of each reserved subtree produces one persisted notice explaining that genuine evidence belongs elsewhere under `sources/`.

The panel has no processing or stage-specific action. It always displays **Ask the agent how to continue** after initialization. Codex decides whether deeper processing would help, recommends the smallest useful scope, and waits for explicit approval.

## Boundaries

- Stage 4 is automatic, local, and fast.
- It reads special-format bytes only for local fingerprinting; it does not parse them, extract text, use vision, install dependencies, run a provider, or make a network request.
- It generates corpus navigation from saved records; source interpretation and summaries require the approved agent workflow.
- It uses VS Code's normal file watcher; adding files through Windows File Explorer works as well as adding them through VS Code Explorer.
- Original source files remain unchanged.

## Acceptance criteria

- Existing and newly added supported files in `sources/` and its subfolders receive a local registry record.
- Directly readable document, code, and configuration sources receive local readability validation; special formats receive metadata and fingerprint registration without extraction.
- Office temporary files beginning with `~$` do not count as sources or unsupported files and do not remain in the registry.
- The panel accurately shows concise registration, unsupported, excluded, and possible-misplacement counts without duplicating VS Code Explorer or listing paths.
- `excluded/` never enters the corpus, alerts, or registry.
- Every saved registry change refreshes corpus navigation; map presence alone does not establish processing completion or embedding readiness.
- No Stage 4 action interprets special-format content, creates a summary, calls Codex, installs software, or contacts a provider.
