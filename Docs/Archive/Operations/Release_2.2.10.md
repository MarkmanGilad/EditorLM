> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.2.10

Date: 2026-09-16. Windows installation candidate for owner acceptance.

## Changes

Bundles EditorLM Office Viewer 0.86.5. Returning to a hidden DOCX/XLSX/PPTX tab now initializes the recreated webview, even when VS Code reuses the same HTML session. Duplicate initialization is guarded inside each runtime; stale sessions and disposed panels remain rejected. Both message listeners are installed before readiness/HTML publication. This is a general tab-restoration fix, not a language-specific fix.

The Office packaging gate compares packaged assets with the fresh build and runs the Windows browser regression against the output VSIX. Client and installer references consistently select Office 0.86.5; the unchanged, verified RTF 3.3.5 package is reused.

## Verification

- Full release gate: 608 tests, 604 passed, four existing optional skips, zero failures. The first run caught an old Office version in installer-test regexes; expectations were updated and the complete suite passed on rerun.
- Office gate: 24 tests passed; TypeScript, bundle generation, VSIX identity/assets and fresh-build byte parity passed. The browser test ran directly against Office 0.86.5 VSIX bytes and passed duplicate-init, same-session reload and link checks.
- Main VSIX: isolated module loading and tokenizer/WASM execution passed. All 612 packaged runtime/resource files matched the current build inputs. Capability trust metadata and the reused RTF 3.3.5 VSIX verification passed.
- Inno Setup compiled the Windows EXE with main 2.2.10, Office 0.86.5 and RTF 3.3.5; PowerShell syntax and ASCII checks passed. EXE product version is 2.2.10. The installer was not executed or independently extracted.
- Existing local tools/dependencies were used; no package downloads, extension installation, service deployment or remote publication were performed.

## Artifacts

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| EditorLM-Setup-2.2.10.exe | 31662075 | 08d27f944a9d1822e1a173bb38768b3e4bb277bcbf84ffeddace61a3a59ddd0e |
| editorlm-2.2.10.vsix | 19945436 | fa1ba8d865982267ddcd1b9fce747bc95929223362888fc8e7c7b9cdc50cb4b2 |
| office-viewer/editorlm-office-0.86.5.vsix | 5404035 | 9d73dec7f1e683ef3a276bfa68983e27c005535d4803fc9924d7476b56a207b3 |

## Remaining acceptance

No installation, GitHub publication or service deployment is authorized by this build request. Verify switching away from and back to an Office document tab in VS Code after installation; browser reload coverage does not replace installed-host acceptance. Clean-install acceptance remains open. Failed loads still need a recreated runtime to retry, and zoom/scroll state is not preserved across runtime recreation.

Unrelated in-progress GitHub Projects managed-service work is excluded from this release commit and is not deployed. The full workspace test run includes those local tests; managed server files and tests are excluded from the client package.
