> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.2.6

Date: 2026-09-12. Scope: local processing diagnostics and registry recovery.

## Changes

- Managed process failures identify missing files, unsupported formats, runtime/dependency failures, access failures, termination and output limits. Messages include the operation and next action; secondary corpus refresh failures retain the original cause. Raw tracebacks and source text are not exposed.
- Image extraction and readiness direct the agent to OCR/agent vision.
- Node and Python registry publication retry transient replacement failures without deleting the previous registry.

## Verification and installation

- Focused gate: compilation and 56 Node tests passed, two optional rendering tests skipped. Python registry publication tests passed. Full release gate passed: 596 tests, 592 passed, four optional skips, zero failures, including service tests using the existing private test environment. The initial sandboxed run failed three Windows DPAPI checks; the authorized run passed without changing encryption code.
- Diagnosed user-project failures: the three reported PDF/PPTX paths are absent; JPG extraction used an unsupported route. Nine pending Markdown notebooks registered on isolated copies using installed 2.2.4 code. The original watcher failure and the process causing historical file contention remain unidentified.
- No hosted service deployment is included. Existing unrelated service/documentation edits are outside this release commit.

- VSIX isolated loading and tokenizer/WASM verification passed. Windows installer compilation and product version 2.2.6 were verified. macOS archive integrity and embedded VSIX byte equality passed. Superseded 2.2.5 installers were removed; independent capability/viewer packages were retained.
- VS Code CLI successfully installed 2.2.6. Its installed product updater refreshed ML-Gilad managed tools. The targeted recovery found no pending notebooks or linked images: all nine previously pending notebooks already had successful registration records before the recovery invocation. This observation does not establish that this update caused their registration.
- Installed-module checks against ML-Gilad returned `managed_file_missing` for the absent PDF and `source_ocr_required` for JPG extraction. Hash comparisons preserved all 519 source files and 94 files in the document-summary tree during recovery. Registry backup and detailed recovery output remain private under ignored `output/release-2.2.6/`.
- The active VS Code extension host reload was not verified. End-to-end agent processing, missing-source resolution and the historical cause of file contention remain open; registration is not completed source processing.

## Artifact SHA-256

| Artifact | SHA-256 |
| --- | --- |
| editorlm-2.2.6.vsix | 88f9a8e04f72a630ea7f9d31a93d8fcdab2ea6c8e62cc23c58032f7bce2b6fdb |
| EditorLM-Setup-2.2.6.exe | 9ab65782b54b12e4d3fb4ee3e3dad370f155b706a731ae873af381db11f974d2 |
| EditorLM-Setup-2.2.6-macOS.zip | 393c2c43815385587b86fe62f183f56c482273a16b78950246cc833c9a659bcd |
