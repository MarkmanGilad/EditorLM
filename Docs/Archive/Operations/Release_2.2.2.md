> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.2.2

- Date: 2026-09-10.
- Request: ensure the update package installs the corrected Office viewer.
- Observed profile: EditorLM 2.2.1 with Office Viewer 0.86.3; 0.86.4 absent. Latest full Windows installer log was 2.1.11. No claim that the 2.2.1 EXE had run.
- Full installers force-install bundled Office Viewer 0.86.4 and now verify that exact version in the EditorLM profile.
- Missing, old, wrong-publisher or unreadable version results stop installation before success.
- Updating only the core VSIX does not update bundled viewers. Use the complete Windows EXE or macOS bundle.
- The user declined an agent-run viewer installation and will install the package manually.

## Verification

- Executed Windows and Bash version-check functions with current, old, missing, wrong-publisher and CLI-error fixtures; all expectations passed.
- Integration checks require the forced Office install immediately followed by version verification on both platforms.
- Full offline release gate: 584 Node tests (580 passed, 4 optional skips), including 112 passing Python service tests; TypeScript compilation passed.
- VSIX version, ZIP integrity, isolated module load and tokenizer/WASM checks passed.
- Windows PowerShell parsing and Inno Setup compilation passed; EXE not executed or independently extracted.
- macOS ZIP integrity, all three embedded VSIX bytes and the version-checking installer script match the build inputs.
- Superseded core 2.2.1 installers removed after verification; independently versioned packages preserved.
- Office Viewer 0.86.4 reuses the tested 2.2.1 release bytes and browser regression evidence.
- No active installation or installed-app acceptance claimed.

## Approved server deployment

- Commit: `3c720a0912bba6199a5f849327b1919b5b16d763`.
- [CI 34488998207](https://github.com/MarkmanGilad/EditorLM/actions/runs/34488998207): service tests, production container and Windows publisher checks passed.
- [Render deployment dep-dahbtelbedkc73a0qh4g](https://dashboard.render.com/web/srv-dach3sifngtc73dfthc0/deploys/dep-dahbtelbedkc73a0qh4g): Live; 32.0 seconds.
- Public health: HTTP 200, status `ok`, catalog 55, dataset 1.0.0. Valid unauthenticated skill request: HTTP 401.
- Auto-deploy remains off; no plan, environment, database or Edge Function changes.
- Full authenticated smoke and medical-workflow behavioral acceptance remain open; no test-account token was supplied.

## Artifacts

| File | Bytes | SHA-256 |
|---|---:|---|
| `release/editorlm-2.2.2.vsix` | 19858361 | `9330decd09c759830fd880c6b0ef21ea52e286b2a2983758151fc95a98ee9ba4` |
| `release/EditorLM-Setup-2.2.2.exe` | 31569273 | `636e815f7c13af4dd1ea7c763d8c3e1d8711de0a5388508273a2bd2042b5a1c8` |
| `release/EditorLM-Setup-2.2.2-macOS.zip` | 31686739 | `10e63adc3b3a6e4c2d7ba5d29b1761482b5cd5317eb2f1744be08ca6645b31ea` |
| `release/office-viewer/editorlm-office-0.86.4.vsix` | 5404033 | `00002e5fcb7ed543a966673c5d9b7c3cb032e134f612dcdc874314fa8cf2bcdd` |

Next: run the full installer, reopen EditorLM, and test the affected Word document.
