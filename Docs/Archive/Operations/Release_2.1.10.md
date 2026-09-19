> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.1.10 — Installer order and removal of medical migration

Built locally on 2026-09-10. This candidate supersedes 2.1.8 and 2.1.9 for document-development acceptance check 9.1.

## Changes

- Windows and macOS install the maintained Office viewer and main EditorLM extension before removing the old Office dependency.
- Removed medical-index migration, link rewriting and migration guidance. Map refresh only advertises the visible working-index path; medical work creates it under the user's approval.
- Platform packaging consumes prebuilt VSIX files. `package:release` built RTF, Office and EditorLM once, then Windows; `package:macos` reused that exact set.
- Dropbox conflict copies are ignored by Git. Added regression coverage for installer order, shared packaging, schema-4 rejection cases, ODT trailing paragraphs and repeating PDF navigation headers.
- Local managed catalog 52: workflow 1.0.12 and medical classification 1.1.18. These hosted instructions are not included in the core VSIX and have not been deployed.

## Verification and limits

- `package:release` succeeded using existing dependencies and offline npm. TypeScript compiled; Node: 572 tests, 568 passed, 4 optional skips, zero failures. The suite included 110 passing local managed-service Python tests.
- Office: 17 tests, type checking, build and package verification passed. RTF package verification passed. Capability publication preflight passed.
- Main VSIX: isolated extension loading and tokenizer/WASM execution passed. Selected packaged code and tool bytes match the build inputs; the deleted migration module and migration call are absent.
- Windows: PowerShell parsing and Inno Setup compilation succeeded with the corrected installer and all three VSIX inputs. The EXE was not executed or independently extracted.
- macOS ZIP: the three embedded VSIX files match the Windows build inputs byte for byte. The packaged installer matches the current script and removes the old Office viewer after the main extension install. The ZIP was not installed on macOS.
- The previously run schema-4 LibreOffice regression passed on the unchanged PDF implementation, including repeating section/table headers. No new visual review is claimed for this release.
- No active installation or hosted service deployment was performed. Installed acceptance and clean-Mac evaluation remain open. The deployment workflow requires `EDITORLM_MANAGED_DEPLOY_ENABLED == 'true'`; the repository variable was absent at the pre-push check.
- Superseded 2.1.9 installers and core VSIX were removed from `release/` only after successful build and verification. Independently versioned capability packages were preserved. Installer binaries and private/local outputs are not committed.

## Packages

| File | Bytes | SHA-256 |
|---|---:|---|
| `release/editorlm-2.1.10.vsix` | 19849809 | `b4046f13d896a395b6f1158e6dd21c9c81a03f1b295dff33dd01b2192a270e52` |
| `release/rtf-editor/editorlm-rtf-3.3.5.vsix` | 6536383 | `4b1afee89f31793b28d7ecbf200787a2342f5eb200a99895e788cf52b4ca09df` |
| `release/office-viewer/editorlm-office-0.86.3.vsix` | 5403820 | `0cef372ddff525360cdcb9851af92febcde2981c33f08cfce6c1d09989c37c31` |
| `release/EditorLM-Setup-2.1.10.exe` | 31561278 | `c9510c9c0410e570be4fa8540d1ce8c13a5612bd186218122ef7eaf9ce05ad9b` |
| `release/EditorLM-Setup-2.1.10-macOS.zip` | 31677605 | `8247cb9585e6d9c453dea7220b1eafa1921610af4b69a469b6a2261c0aec784a` |

Next: install the 2.1.10 candidate in a dedicated test environment and perform [stage 08 acceptance](../Document_plan/implementation/08_Medical_Evidence_Integration.md#9-בדיקות-ההרצה-שהמשתמש-יבצע).
