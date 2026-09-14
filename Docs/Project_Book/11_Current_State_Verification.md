# 11. Current-State Verification

Plan-15 local verification, 2026-09-14: all 123 Python service tests passed using the existing private test runtime, including served readiness/outline/deferred-action contracts and both host filters; TypeScript compilation and all 17 focused Node integration tests passed using that runtime. These are loading/content and API tests, not behavioral acceptance. Catalog 62 was pushed and deployed at `7e2c399872638a1254ab64defa04237200000ee8` after green CI; public health and HTTP 401 rejection passed. Authenticated read-back and dedicated Codex/Claude experiments remain open. No installer was built.

## Contents

- [Purpose](#purpose)
- [Verified snapshot](#verified-snapshot)
- [Original dossier requirements](#original-dossier-requirements)
- [Code-to-book reconciliation](#code-to-book-reconciliation)
- [File-coverage audit](#file-coverage-audit)
- [Build and test evidence](#build-and-test-evidence)
- [Resolved working-tree contract check](#resolved-working-tree-contract-check)
- [How to keep the book authoritative](#how-to-keep-the-book-authoritative)

## Purpose

This chapter records why the project book can be used as the current-state entry point. It does not claim that historical implementation, release, experiment, and operations records can be deleted: some are still evidence or detailed runbooks. It does establish that understanding the present product no longer requires reconstructing it from their chronology.

## Verified snapshot

| Fact | Current evidence |
| --- | --- |
| Review date | 2026-09-11 |
| Extension version | `package.json` = 2.2.4 |
| Supported beta path | Windows x64; current installer/release evidence |
| Managed skill catalog | `gateway/skill-service/manifest.json`: revision 57, workflow 1.0.15, tool guide 1.0.21, fifteen skills, minimum client 2.1.11 |
| MCP surface | `src/mcp/server.ts`: 32 declared tools with medical capability, 31 without it |
| Local managed tools | Twelve Python files under `resources/project-shell/tools/` |
| Active extension source | 118 tracked TypeScript files under `src/`; one additional physical Dropbox conflict copy is excluded by `tsconfig.json` |
| Main test inventory | 97 files under `test/`, plus service-local Python and Deno tests |
| Hosted service source | 29 physical account-service files including `.python-version`; 87 managed-service files; 32 gateway Supabase files |
| Project shell | 28 files: router/map, fourteen core envelopes, and twelve managed tools |
| Large bundled dependencies | 377 PDF-viewer files and 58 tokenizer-runtime files, catalogued by ownership boundary |

## Original dossier requirements

| Requirement | Where it is satisfied |
| --- | --- |
| English project book in a new repository location | `Docs/Project_Book/`, with numbered Markdown files |
| General contents and chapter contents | `00_README.md` plus a Contents section in every numbered chapter |
| Non-technical product explanation | Chapter 1 |
| NotebookLM distinction, local files, developer-style planning/writing | Chapter 1, including the comparison table and local-first explanation |
| User signs in to Codex/ChatGPT or Claude directly | Chapters 1, 2, 4, and 7 |
| EditorLM pays/operates only the embedding provider path while model use remains under the user's agent account | Chapter 1, with the account/data boundaries in Chapters 3 and 7 |
| Local vector database | Chapters 1, 2, 3, 5, and 7 |
| Non-technical end-to-end workflow | Chapter 2 |
| Preliminary automatic source registration before agent processing | Chapter 2, backed by `sourceDiscovery.ts`, `basicProcessing.ts`, and `sourceRegistry.ts` |
| Current repository and file explanation | Chapters 3 and 10 |
| Managed Skills | Chapter 4 |
| VS Code extension | Chapter 5 |
| MCP and managed local tools | Chapter 6 |
| Data, authentication, signup, and hosted servers | Chapter 7 |
| Testing, packaging, installation, and operations | Chapter 8 |
| Consolidated future planning | Chapter 9 |
| What each maintained file/family does and how | Component file maps in Chapters 4–8 and the audited catalog in Chapter 10 |
| Current state rather than development chronology | Source-of-truth rules in `00_README.md` and the reconciliation below |

## Code-to-book reconciliation

The review used current code and manifests as authority, then used documentation for intent, historical context, acceptance evidence, and areas not inferable from code alone.

The principal reconciliations were:

- `package.json` and `Docs/Operations/Release_2.2.4.md` override older version snapshots in repository/architecture/readiness/account overview documents.
- `gateway/skill-service/manifest.json` defines the active managed catalog; directory presence alone does not make a skill active.
- `src/mcp/server.ts` defines the actual agent tool surface; older implementation documents that label now-existing tools “proposed” are historical.
- `src/core/projectLayout.ts`, `src/sources/sourceDiscovery.ts`, and the managed Python layout checks define the actual reserved/non-evidence paths.
- `src/sources/sourceRegistry.ts` and `resources/project-shell/tools/registry_state.py` define completion/currentness, not Markdown completion markers.
- `src/embedding/` plus the generated Edge runtime define chunking, quote, accounting, recovery, local-vector, and query behavior.
- Current physical filenames were used for the renumbered planning documents in `Docs/Document_plan/implementation/`, including the new managed-guidance cleanup record.
- `Docs/Archive/` and versioned release notes explain history but never override current code or the latest matching release evidence.

## File-coverage audit

The audit combined current tracked files with non-ignored untracked files and discarded tracked paths no longer present in the physical working tree. It then checked the current project book against every non-vendor path.

- 638 files remained after excluding this book itself and the explicitly grouped `vendor/`, PDF.js, tokenizer-runtime, and binary-media trees.
- Every one of those 638 files is named directly or belongs to an exact unambiguous family whose members and implementation contract are recorded in Chapter 10.
- All 118 active `src/` files are described in Chapter 5.
- All 97 `test/` files are described in Chapter 10.
- All 55 `scripts/` files and twelve `installer/` files are described in Chapter 8.
- Hidden and easily missed files—such as `.agents/skills/...`, `gateway/account-service/.python-version`, Supabase link metadata, non-code fixtures, license files, and zero-byte cleanup artifacts—are explicitly classified in Chapter 10.
- Large upstream snapshots are intentionally described at the ownership/integration boundary because their individual locale, font, CMap, WASM, generated wrapper, and vendored source files are not EditorLM domain modules.

The Markdown verification also confirmed that every chapter-local Contents anchor, every relative Markdown link, and every concrete repository path cited in backticks resolves in the current working tree.

## Build and test evidence

The review ran the current TypeScript compilation successfully. The first full `npm test` run discovered 589 Node tests: 580 passed, four optional tests skipped, and five failed.

Four failures were isolated as environment-selection effects rather than product-contract failures:

- three Windows DPAPI test files failed inside the restricted sandbox and all eleven focused tests passed in the normal Windows environment;
- the managed-service launcher selected system Python without `httpx`; when `EDITORLM_TEST_SERVICE_PYTHON` was pointed to `.test-runtime/Scripts/python.exe`, all 120 currently discovered managed-service Python tests passed.

The matching 2.2.4 release record remains the release evidence: 588 Node tests, 584 passed and four optional skips, plus 114 then-discovered managed-service Python tests. The difference in discovered counts reflects the later dirty working tree and must not be presented as a new release result.

## Resolved working-tree contract check

The initial review found one stale assertion. The edited `gateway/skill-service/skills/source-processing/references/visual-sources.md` no longer states the “more than 20% low-confidence content tokens” implementation threshold because the approved managed-guidance cleanup removes method and tool-schema prose, while `test/mcpStage8.test.ts` still required the phrase.

The test now checks the retained user-visible contract—that OCR starts asynchronously and returns immediately—and `test/serverSkillAssets.test.ts` explicitly verifies that the removed threshold prose does not return. This keeps the OCR implementation threshold in code while preventing an internal method detail from becoming duplicated managed guidance.

After that correction, the final full run in the normal Windows environment with `.test-runtime` Python discovered 589 tests: 585 passed, four optional tests skipped, and zero failed. Its nested managed-service run passed all 120 currently discovered Python tests.

## How to keep the book authoritative

1. Update the relevant component chapter whenever behavior, a public contract, a trust boundary, or a maintained file's purpose changes.
2. Update Chapter 10 whenever a maintained file or Markdown document is added, deleted, renamed, or materially repurposed.
3. Update the verified snapshot only from current code/manifests and a matching release record; never copy an older status paragraph forward.
4. Keep proposals in Chapter 9 until code, tests, packaging, and required acceptance evidence prove implementation.
5. Run the link, anchor, concrete-path, file-inventory, compilation, and applicable test checks before describing a new snapshot as authoritative.
6. Preserve historical release/operations evidence, but route new maintainers to this book first.
