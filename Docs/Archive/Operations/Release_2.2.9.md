> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.2.9

Date: 2026-09-16. Windows installation candidate for owner acceptance.

## Changes

PPTX and stored notebook processing use typed slide/cell locations, explicit visual coverage, bounded output extraction and atomic batch visual review. Impress uses scoped temporary-copy Calibri theme repair and reports limited fidelity. Source readiness follows current extraction, summaries and resolved material coverage. Existing PPTX records may require approved re-extraction; no legacy migration override is included. Source navigation guidance is deployed separately in catalog 68.

## Verification and distribution

- Reused the verified, versioned 2.2.9 VSIX without rebuilding it. Its full regression passed 603 of 607 tests, four existing skips, no failures; TypeScript compilation, isolated extension loading and tokenizer/WASM execution passed.
- Inno Setup compiled the Windows installer with the matching main VSIX and existing independently versioned viewer/RTF packages. Installer scripts passed the build's PowerShell syntax and ASCII checks; EXE product version is 2.2.9. The EXE was not executed or independently extracted; clean-install and existing-profile acceptance remain pending.
- All 54 packaged project-shell files match current source bytes. The VSIX was installed successfully through the VS Code CLI; five installed changed modules matched the verified package. Active-window reload is not verified.
- The existing hosted service reports health ok and catalog 68. No duplicate service deployment was performed. Authenticated body read-back and live acceptance in Codex/Claude remain pending.
- Windows EXE and VSIX are available in the local release directory and in the published GitHub prerelease linked below. This does not claim Marketplace publication, completed host acceptance or a new macOS package. Existing independently versioned capability/viewer packages are preserved.

## Artifacts

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| EditorLM-Setup-2.2.9.exe | 31653966 | 68898a44120f36a77dd813b342ca3d2de11c6fc118dd8609b463259c3b950220 |
| editorlm-2.2.9.vsix | 19945436 | 304884e6cb0fbc7f3bf01fb661e6287873185d3fac778b9f1f680471e7676c51 |

## GitHub publication — 2026-09-16

Owner-authorized push of commit `54db29f278a11bab4172db057cb810cefe6fbd21` completed, followed by [GitHub prerelease v2.2.9](https://github.com/MarkmanGilad/EditorLM/releases/tag/v2.2.9) targeting that exact commit. Both Windows artifacts report state `uploaded`; GitHub-reported sizes and SHA-256 digests match the table above. The release is published (not draft) and marked prerelease because installed-host/clean-install acceptance remains pending. Existing unrelated local logs and review images were not committed or uploaded. Managed service catalog 68 was already live; no duplicate service deployment was performed.
