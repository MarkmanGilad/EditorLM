> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.0.26: Copilot profile defaults and assistant visibility

## Included changes

This release builds on the complete 2.0.25 release, retaining the bundled RTF 3.3.2 editor, Markdown associations, link preservation and separate PDF citation tabs.

The Windows installer now applies `chat.disableAIFeatures: true` to an existing, independently configured named EditorLM profile as well as a new profile. The focused Python helper preserves JSONC comments, unrelated values and trailing-comma formatting, retains an original settings backup, and does not edit shared/default profiles, ambiguous profile metadata or settings explicitly shared across profiles. Portable VS Code is excluded by the installer guard. Errors are surfaced rather than silently claiming a successful update.

Extension activation also attempts a one-time migration in the safely identified independent EditorLM profile. After migration, later explicit user choices are respected. Codex and Claude are not disabled by the Copilot setting.

The capability settings page now explains why an unselected assistant may remain visible. It offers native Codex/Claude extension-detail links for the current local project and directs the user to VS Code's workspace enable/disable controls. The link action does not install, uninstall or enable/disable any extension itself and cannot target an unrelated project or extension.

## Audit of changes omitted from 2.0.25

The functional pending changes were the new-profile installer Copilot default and project-scoped assistant visibility controls; these are included here, together with the existing-profile correction. The previously shipped activation-time default was already in 2.0.25, but respected existing explicit settings and required identifiable independent-profile storage; saying Copilot support was wholly absent from that release was inaccurate.

The remaining broad working-tree edits reorganize development documentation: consolidate duplicates, move historical releases/plans to the archive, update the repository index, and separate current behavior from future work. They are not omitted runtime fixes and are not bundled into this focused release. The upstream RTF issue and its future Marketplace-migration check remain recorded in the development documentation.

## Verification

Targeted tests cover new and existing profiles, JSONC preservation, original backups, no-op repeat application, shared and invalid profile rejection, one-time extension migration and later user choices. Assistant navigation tests cover known IDs, current-project checks, pre-project hiding and no unintended setup submission. Full release results and package hashes follow below.

The existing local named EditorLM profile was updated successfully and read back with Copilot disabled. This verifies the setting, not a screenshot of every open VS Code window. Clean-machine interactive acceptance remains a user test.

## Final release results

- Full sequential release suite: 490 tests, 488 passed, zero failures, two installed-Word checks skipped.
- Compilation, publication preflight, isolated VSIX module/tokenizer checks, Windows PowerShell parsing and Inno compilation passed.
- RTF editor 3.3.2 is unchanged and retained in the installer.
- The EXE has been built for interactive acceptance; it was not run against a new machine in this task.

SHA-256:

- `editorlm-2.0.26.vsix`: `06bb527cecfa364a96b86628baab28c4d57997edfc15154b33ff102c1bc5f700`
- `EditorLM-Setup-2.0.26.exe`: `9cc8c6452b496fb1beced3f68cecfd02fe83ead49784f3975d69b1800755de1b`

Cleanup exception: the superseded 2.0.25 VSIX was removed, but its EXE is locked by the running 2.0.25 installer processes. The installer was not interrupted. Remove that EXE after the user closes the older installer; keep the verified 2.0.26 pair and RTF capability package.
