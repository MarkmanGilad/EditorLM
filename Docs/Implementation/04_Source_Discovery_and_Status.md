# Stage 4 — Source Registration and Status

**Status:** **Finished.** EditorLM automatically discovers and registers every supported source under `sources/`; it does not extract, summarize, or send source content anywhere.

## Contents

- [Goal](#goal)
- [What happens automatically](#what-happens-automatically)
- [Registry and log](#registry-and-log)
- [Status and placement alerts](#status-and-placement-alerts)
- [Boundaries](#boundaries)
- [Acceptance criteria](#acceptance-criteria)

## Goal

Make the active source corpus visible and reliable before Codex reads or summarizes it. Stage 4 is the automatic local intake step: it identifies the supported files under `sources/`, including subfolders, and records enough technical state to tell whether a source is new, changed, registered, or failed.

It is not AI Source Processing. It creates no summaries, corpus overview, context summary, parsed text, embeddings, or provider request.

## What happens automatically

When the user adds, copies, moves, or changes a supported file under `sources/`, VS Code's normal watcher triggers a short local registration run. Opening an already initialized project also registers supported files already present in `sources/`.

Every supported source receives a registry record containing its relative path, format, size, and modification time. Directly readable files—Markdown, plain text, supported source code, and supported text configuration—are additionally read locally as UTF-8, checked for null bytes, and given character, line, and estimated-token counts. PDF, DOCX, PPTX, RTF, CSV, Excel, and image files are registered without opening or extracting their content; approved later extraction adds the readable-text metrics and structural-unit count.

Supported formats are Markdown, plain text, HTML (`.html`, `.htm`), RTF (`.rtf`), CSV, Excel (`.xls`, `.xlsx`), PDF, DOCX, PPTX, common image files, and common code/configuration text. The directly readable code set includes Python, JavaScript/TypeScript, C#, Java, C/C++, Go, Rust, Ruby, PHP, Swift, Kotlin, Scala, common shells/PowerShell, SQL, R, Lua, Perl, Dart, F#, and Visual Basic. Structured text includes JSON/JSONC, YAML, TOML, XML/XSD, CSS preprocessors and component files, INI/config/properties, Gradle/Groovy, TeX, and BibTeX. Microsoft Office temporary files whose names begin with `~$` are ignored completely. Binary program outputs such as `.exe`, `.dll`, `.class`, and `.pyc` remain unsupported.

## Registry and log

```text
project/
├─ sources/                         Original evidence
└─ .editorlm/                       Internal state, never source evidence
   ├─ source-registry.json          Current record for every supported source
   └─ processing-log.jsonl          Content-free registration history
```

`source-registry.json` is one local dictionary, keyed by the workspace-relative source path. It does not store source text, prompts, Codex conversations, embeddings, credentials, or summaries. `processing-log.jsonl` is one append-only, content-free history for the whole project.

Codex does not need a registry-search tool. The registry lets EditorLM keep its panel status current, and Codex may inspect its metadata during Source Processing to identify possible exceptionally long sources without reading their contents. Byte size remains only a preliminary signal; readable-text metrics after validation or approved extraction guide the final decomposition decision.

## Status and placement alerts

The EditorLM panel shows concise counts for source files, registered files, pending or failed registrations, unsupported files, excluded files, and possible source files outside `sources/`. It does not list those paths or explain the corrective workflow. EditorLM never moves a file; the user may move it normally or ask Codex for help.

For layout version 2, `work/` and `.editorlm/` never enter source registration or placement alerts. The exact case-insensitive direct subtrees `sources/starter/`, `sources/examples/`, and `sources/templates/` are reserved non-evidence material; a same-named folder deeper in the evidence tree remains registrable. The first populated use of each reserved subtree produces one persisted notice explaining that genuine evidence belongs elsewhere under `sources/`.

The panel has no processing or stage-specific action. It always displays **Ask the agent how to continue** after initialization. Codex decides whether deeper processing would help, recommends the smallest useful scope, and waits for explicit approval.

## Boundaries

- Stage 4 is automatic, local, and fast.
- It does not read special-format content, extract text, use vision, install dependencies, run a provider, or make a network request.
- It does not create knowledge artifacts for Codex.
- It uses VS Code's normal file watcher; adding files through Windows File Explorer works as well as adding them through VS Code Explorer.
- Original source files remain unchanged.

## Acceptance criteria

- Existing and newly added supported files in `sources/` and its subfolders receive a local registry record.
- Directly readable document, code, and configuration sources receive local readability validation; special formats receive metadata-only registration.
- Office temporary files beginning with `~$` do not count as sources or unsupported files and do not remain in the registry.
- The panel accurately shows concise registration, unsupported, excluded, and possible-misplacement counts without duplicating VS Code Explorer or listing paths.
- `excluded/` never enters the corpus, alerts, or registry.
- No Stage 4 action reads special-format content, creates a summary, calls Codex, installs software, or contacts a provider.
