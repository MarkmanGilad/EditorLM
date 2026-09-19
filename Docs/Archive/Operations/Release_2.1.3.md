> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.1.3 — recover failed initial setup

When a provider failed after core installation, rollback restored the empty capability baseline and then refreshed managed skill envelopes. The ordinary missing-core safeguard rejected the remaining core manifest with `capability_state_repair_required`, preventing registration cleanup and every subsequent retry. The UI continued displaying the original provider error.

Rollback now explicitly permits retirement of core envelopes only when its recorded baseline did not contain core. Ordinary refresh retains the missing-state safeguard. Existing hash-based retirement preserves edited files and user additions. No ownership check on Codex settings was relaxed.

## Verification

- The installation regression includes the real bundled core declarations before both providers, three failed attempts, recovery of an old interrupted-rollback journal, and a successful retry after resolving the independent Codex conflict. Normal refresh still rejects missing core state.
- TypeScript compilation passed. Full suite: 565 tests, 558 passed, three optional skips and four environment failures. The three Windows DPAPI failures passed outside the sandbox (11 tests in their files). The service test passed with the existing `.test-runtime/Lib/site-packages` on Python's process-local path (all 11 tests in its file); no dependencies were installed. All initially failing tests passed in these targeted reruns.
- Capability publication preflight, isolated VSIX module/tokenizer/WASM checks, installer PowerShell parsing and Inno Setup compilation passed.
- VS Code CLI installed 2.1.3 successfully; the installed version and rollback option were read back. Reloading the user's window and completing the actual setup retry remain user acceptance checks. No project source content was read or changed.

## Artifacts

- `release/editorlm-2.1.3.vsix`: 19,834,013 bytes; SHA-256 `6a15b5a0eb405df6639e25c0972dc864443d81e25298990d07cd655c47b15328`.
- `release/EditorLM-Setup-2.1.3.exe`: 26,159,491 bytes; SHA-256 `85d2488b8bdb87c39601f57d9f24536ede5e2a6a96317ea15c72944bd1374618`.
- Capability packages remain at 2.1.0. The existing RTF editor package is unchanged. Superseded 2.1.2 installers are removed after verification.

Next action: reload the existing VS Code window, reopen EditorLM setup and retry the interrupted installation.
