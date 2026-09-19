> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.0.24

## Scope

- Explicit page-selection Agent Vision requests now include selectable-text pages needing visual inspection, retaining extracted text beside the rendered original. Default whole-source routing is unchanged.
- Completed OCR records retain the manifest pointer; earlier completed records resolve through their validated source location map, without rewriting saved reviews.
- The independent English Handwriting Transcription skill covers Hebrew, English and mixed documents, requiring original close-ups before concluding unreadability. It contains no user-completion-document procedure.
- Source Processing, Review and Resolve Unclear Sources receive that complete skill through authenticated included references, without changing native skill-envelope declarations or installed capability packages.
- Resolve Unclear Sources owns editable `work/UNREADABLE_PAGES.md` for printed and handwritten text: recovered transcription, inline gaps, original-page links, preserved user additions and gap-only completion.
- The webview security test checks every script's nonce rather than assuming one script; production UI is unchanged.

## Boundaries

This release is built in an isolated worktree. Pending account, setup-agent-visibility, Copilot installer and documentation-reorganization changes are not included. Original sources and live project processing records were not modified. No new Python packages or rendering tools are installed by these changes. Source processing and embedding are not claimed complete merely because the tools have been repaired.

## Verification

- Full isolated release gate: 480 tests, 478 passed, zero failures, two installed-Word tests skipped. Existing Python dependencies and disposable Supabase test mirrors were supplied locally; no downloads were needed.
- Managed-service Python suite: all 104 tests passed. Skill validators passed. Exact-byte reference tests now preserve Windows line endings instead of comparing normalized text with raw served bytes.
- OCR/MCP coverage includes real Python completion followed by TypeScript lookup, explicit selectable-page vision routing, retained source bytes and unrelated completed reviews, legacy completed records, source identity and path rejection.
- Read-only lookup against Carmit Or Lev 2 found saved unresolved records with the registry and corrections unchanged.
- Skill loading tests verify the complete new skill is included exactly once in each calling workflow.
- Packaged VSIX isolated module load and tokenizer/WASM execution passed. Publication trust preflight, Windows PowerShell parsing and Inno Setup compilation passed.

## Delivery

Built Windows EXE and matching VSIX 2.0.24. Managed skill catalog 28 is live on the managed service; the new transcription skill is version 1.0.0. Clean Windows Sandbox and real handwriting acceptance remain manual checks, not proven by unit tests.

Publication verified on 2026-09-07:

- Release commit `65e43ddadf2ff955e074ff7ddf78e8450c44c105` was pushed to `origin/main`.
- GitHub Skill service run `34063993340` and Accounts and billing run `34063993313` both completed successfully.
- Render automatically deployed that exact commit after CI: deployment `dep-daeui8rm8hqs73df4b00`, Live, 30.5 seconds. No service settings were changed for this release.
- `https://skills.editorlm.com/healthz` returned `status: ok`, `skillCatalogRevision: 28`, `datasetVersion: 1.0.0`. This endpoint loads all skill bodies and included references; this is not an end-user sign-in or real-handwriting acceptance test.
- The EXE reports ProductVersion 2.0.24. Release-directory copies match the hashes below. Older EXE/VSIX files were moved to `.test-runtime/superseded-by-2.0.24/`; independent capability packages were retained.
- Comparing the new VSIX with 2.0.23, excluding line-ending and generated Python-cache differences, changes only package/version metadata, the managed OCR script and compiled managed-tool service. Unrelated UI and installation behavior are unchanged.

SHA-256:

- `editorlm-2.0.24.vsix`: `b51211a7e20aa60029e8d2ceea45767865f4391a2aa67ea3f4105594c8a93c71`
- `EditorLM-Setup-2.0.24.exe`: `5bee85f042a2b0a8dde9e6854e386d8d3688b699a773938ed46671b5dec87374`
