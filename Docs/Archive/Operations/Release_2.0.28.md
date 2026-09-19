> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.0.28: restore the shared assistant sidebar

The previous Copilot default set `chat.disableAIFeatures: true`. In the installed VS Code host this also hid the shared secondary sidebar, making Codex and Claude inaccessible there. The earlier 2.0.26 claim that their visibility was unaffected was incorrect.

Extension activation now restores `chat.disableAIFeatures: false` once in the independently configured named EditorLM profile. A new migration key also repairs profiles that already completed the old migration. Later explicit user settings remain respected. Default, shared and ambiguous profiles are preserved. Windows installer defaults and the profile repair helper use the same restored value, with the helper retaining its settings backup.

This update restores the shared surface; it does not automatically hide only the Chat tab. Tab visibility remains a VS Code layout choice. The installed host's visual result must be checked after reloading the EditorLM window.

This release supplies a VSIX update only. The existing 2.0.27 EXE remains the latest installer and does not include this correction; apply the 2.0.28 VSIX after using it.

## Verification

TypeScript compilation and all six focused profile, migration and installer tests passed. The full suite ran 490 tests: 485 passed, two installed-Word tests were skipped, and three Windows DPAPI tests failed under sandbox restrictions. All three passed when rerun outside the sandbox (11 tests across the affected files passed). Publication preflight and isolated VSIX module/tokenizer/WASM verification passed.

VSIX SHA-256: `baf079a73ff02bcf8a8b4ff2c3bd7a70fd531242c5169ddc4bc9c3d879e8c5c2`.

The installed VS Code implementation exposes per-container pinning through its internal composite-bar context menu. No public extension API or registered command for hiding only Chat was identified; the VSIX does not edit internal layout storage.

## Installed-window follow-up

In the Osmo 5 workspace, the profile setting was confirmed false but the secondary sidebar retained a separate closed layout state. Version 2.0.28 does not reopen that saved layout automatically. The user reported opening it using the sidebar button; visibility of each agent tab was not independently verified.

