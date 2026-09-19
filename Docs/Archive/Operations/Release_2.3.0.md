> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.3.0 — version milestone and review closure

Requested version increase from 2.2.49 to 2.3.0 on 2026-09-18. Product behavior and managed catalog remain the reviewed 2.2.49 / 113 implementation; this change updates the client version and review-status documentation. It does not close outstanding agent-behavior, clean-host or platform acceptance gates.

## Verification and packaging

Full regression passed: 702 tests, 701 passed, zero failed, one optional live-accounting skip; all 138 Python service tests passed. Word and evidence rendering were enabled. Log: `.test-runtime/release-2.3.0-regression.log`. Capability publication metadata checks passed without downloading dependencies.

VSIX was built with the existing cached VSCE. Isolated extension loading and tokenizer/WASM execution passed; 606 packaged product files matched the tested workspace byte-for-byte. Inno Setup compiled the EXE successfully and its ProductVersion is 2.3.0. Neither new installer was executed or installed in this version-only release task.

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| editorlm-2.3.0.vsix | 19801704 | `0068319341df6031f38552b3f81f94d6df526750f56a21632643a102f4922dcb` |
| EditorLM-Setup-2.3.0.exe | 31513514 | `1c1511b17d53584a866b45cd74cbe21c4a4f9ab298b20c0285a446d51010d5d6` |

Package receipt: `.test-runtime/release-2.3.0-package-receipt.json`. Superseded 2.2.49 VSIX/EXE files were removed. The old 2.2.48 EXE remains locked by another process and could not be deleted; no user process was terminated. Independently versioned capability packages and the existing macOS installer were preserved.

## Upgrade for manual testing

On a working 2.2.48 or 2.2.49 installation, install `release/editorlm-2.3.0.vsix`, reload VS Code and start a new agent conversation. No full EXE reinstall or project reset is required; installer dependencies have not changed. Extension activation refreshes the managed tools and project guidance. Missing prerequisites on a fresh or incomplete machine still require normal setup.

## Publication scope

The requested operation is a source commit and push on `codex/rearrange-tools`. A branch push is not a main merge, a published GitHub Release or a service deployment. Catalog 113 is already live and is unchanged by this version increase. Installer binaries remain ignored and are not committed.
