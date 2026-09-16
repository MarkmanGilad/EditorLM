# Release 2.2.9

Date: 2026-09-16. Windows installation candidate for owner acceptance.

## Changes

PPTX and stored notebook processing use typed slide/cell locations, explicit visual coverage, bounded output extraction and atomic batch visual review. Impress uses scoped temporary-copy Calibri theme repair and reports limited fidelity. Source readiness follows current extraction, summaries and resolved material coverage. Existing PPTX records may require approved re-extraction; no legacy migration override is included. Source navigation guidance is deployed separately in catalog 68.

## Verification and distribution

- Reused the verified, versioned 2.2.9 VSIX without rebuilding it. Its full regression passed 603 of 607 tests, four existing skips, no failures; TypeScript compilation, isolated extension loading and tokenizer/WASM execution passed.
- Inno Setup compiled the Windows installer with the matching main VSIX and existing independently versioned viewer/RTF packages. Installer scripts passed the build's PowerShell syntax and ASCII checks; EXE product version is 2.2.9. The EXE was not executed or independently extracted; clean-install and existing-profile acceptance remain pending.
- All 54 packaged project-shell files match current source bytes. The VSIX was installed successfully through the VS Code CLI; five installed changed modules matched the verified package. Active-window reload is not verified.
- The existing hosted service reports health ok and catalog 68. No duplicate service deployment was performed. Authenticated body read-back and live acceptance in Codex/Claude remain pending.
- Windows EXE and VSIX are available in the local release directory for the owner to install. This does not claim a GitHub/Marketplace upload, completed host acceptance or a new macOS package. Existing independently versioned capability/viewer packages are preserved.

## Artifacts

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| EditorLM-Setup-2.2.9.exe | 31653966 | 68898a44120f36a77dd813b342ca3d2de11c6fc118dd8609b463259c3b950220 |
| editorlm-2.2.9.vsix | 19945436 | 304884e6cb0fbc7f3bf01fb661e6287873185d3fac778b9f1f680471e7676c51 |
