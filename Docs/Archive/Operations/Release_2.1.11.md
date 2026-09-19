> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.1.11

Built and locally verified on 2026-09-10 at the user's request to package, commit and push.

## Changes

Summary-waiver policy is bound to source content, with signed managed-source identity, atomic policy/completion reporting, server-stamped hash/time, retired summary metadata and policy-aware readiness. Registration verifies identity once per batch; lazy reconciliation avoids locking before conversion and preserves existing descriptions. Managed guidance catalog 54 requires client 2.1.11.

## Verification

- Offline `package:vsix` passed: TypeScript compilation, 582 Node tests (578 passed, 4 optional skips, no failures), including all 111 Python service tests using the existing `.test-runtime` interpreter. Windows DPAPI checks passed outside the sandbox.
- The first full run exposed stale supported-client versions in two Python route test fixtures. They now use the manifest minimum; explicit old-client rejection tests remain intact. No production gate was weakened.
- VSIX isolated module loading and tokenizer/WASM verification passed; packaged version, policy module and Python registry helper match the build inputs.
- Windows installer PowerShell parsing and Inno Setup compilation passed. The EXE was not executed or extracted.
- macOS ZIP integrity passed; all three embedded VSIX files match the verified inputs byte for byte. No clean-Mac installation was performed.
- Existing RTF 3.3.5 and Office 0.86.3 packages were reused after matching their SHA-256 hashes to Release 2.1.10. The initial aggregate build could not resolve existing RTF build dependencies; no dependencies were downloaded or installed. Independent capability packages are preserved.
- Superseded core 2.1.10 installers were removed after verification. Installer binaries and private operator files are not committed.
- No active installation or hosted deployment was performed. The repository's `EDITORLM_MANAGED_DEPLOY_ENABLED` variable was absent at the pre-push check. Installed behavioral acceptance, including document-development stages 9 and 10, remains open.

## Artifacts

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `release/editorlm-2.1.11.vsix` | 19858362 | `219a913beec59a08dd5e6baf34777e2947975d9f9876ad86c319d6f290faa8e5` |
| `release/EditorLM-Setup-2.1.11.exe` | 31570574 | `e7126fbfec4c0384dd3d7703be8c9c5ec2ea5b0ce702c376231a0739d86a29b5` |
| `release/EditorLM-Setup-2.1.11-macOS.zip` | 31686372 | `0e576405e35a1c4c145726be5e03b92ede4c44fec8b1beb04f7ea1c4dd47d0d9` |

Next: run behavioral acceptance in a dedicated test project; managed-service deployment remains a separate action.

## Production deployment — 2026-09-10

The user subsequently approved server deployment. Skill-service CI run [34476800078](https://github.com/MarkmanGilad/EditorLM/actions/runs/34476800078) passed, including service tests, container build and Windows publisher checks. The existing Render service was manually deployed at exact commit `36511c881ae1b95a6b9d8ad6d7bb8d05212a3ebd`; [deployment dep-daha5cqjnfac738v8rug](https://dashboard.render.com/web/srv-dach3sifngtc73dfthc0/deploys/dep-daha5cqjnfac738v8rug) reports **Deploy succeeded | Live** (31.8 seconds). The previous live commit was `aa2523c86c24026fe7ca3d0ce405968202046ea8`.

Post-deployment HTTPS checks passed: HTTP 200 with status `ok`, catalog `54`, dataset `1.0.0`; unauthenticated skill access returned HTTP 401. No hosting configuration, deployment trigger, database or Edge Function was changed. The full authenticated content smoke remains pending: no test-account token was supplied for this run. Use the documented hidden-input smoke wrapper; never place a token in chat. Installed behavioral acceptance remains open.
