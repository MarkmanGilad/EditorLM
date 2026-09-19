> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# RTF Markdown editor pilot

The September 7, 2026 local pilot uses RTF Markdown Editor 3.3.1, upstream commit `5a7a5283aa6bcbc3b470614d67acf627dfdc6689`. Its toolbar and Hebrew direction controls fit the requested editing workflow. The MIT license and reproducible source patch are retained in `resources/rtf-editor/`.

## Changes and verification

The patch preserves links when converting table cells back to Markdown, accepts the bounded EditorLM PDF URI scheme, routes local links through the extension host, and stops duplicate click dispatch. Editing now synchronizes the custom-document state before Ctrl+S, without depending on blur. Initial content loading is guarded against being treated as user input.

EditorLM assigns each PDF citation view a unique internal URI and matches pending page requests by request ID. The original PDF resource remains unchanged. An installed VS Code check opened page 91 in a new tab while the existing page 7 tab retained its page. A real editor edit followed by Ctrl+S preserved both the typed text and table links.

The portable regression harness is `scripts/test-rtf-editor.cjs`. Supply the patched upstream source checkout as its first argument and, optionally, a folder of Markdown documents as its second. It uses existing dependencies and an installed Edge browser; it does not install packages or modify those documents.

The follow-up navigation/save fix gates blur, hide and unload saves on an actual pending edit. Automatic block-direction transactions have an explicit marker and cannot create dirty state. The host also skips byte-identical disk writes. Regression checks passed for initial Hebrew layout without dirty messages, link navigation plus blur/unload without save messages, repeated blur without duplicate saves, and real edits still synchronizing and saving. The updated bundles were installed locally; an existing VS Code window must reload to activate them.

The harness passed 11 host routing cases, five handled error cases, single click dispatch, synchronization before blur, and edit/save/reload. All eight working Markdown documents passed three conversion cycles with 2,189 links, including 1,984 PDF references, preserved. Browser errors: zero. Historical snapshots allowed recovery of 491 PDF links in the impairment reference document and 407 in the committee preparation document, retaining the current visible text and separate backups. Existing local file destinations were checked; this was a technical link check, not verification of the underlying evidence.

EditorLM compilation and all five PDF-navigation tests passed. The broader suite retained a Python managed-service failure caused by unavailable `httpx`; it is not a clean full-suite result. Upstream RTF type checking also has existing configuration/type errors, although the bundled builds and targeted runtime tests passed.

## Distribution boundary

The pilot below was subsequently integrated into [Release 2.0.25](Release_2.0.25.md), using an independent maintained extension identity. The following describes the earlier pilot only.

The pilot modified the locally installed RTF 3.3.1 bundles and the installed EditorLM navigation implementation, retaining originals in the temporary pilot backup directory. Marketplace updates can replace these pilot changes. No new RTF VSIX, EditorLM VSIX, or installer was produced for this pilot.

Before distribution, package the maintained editor with a deliberate extension identity/update policy, retain its MIT license, integrate that verified package into installation, and run the normal versioning, installer and clean-host release checks. The saved patch and regression harness are the transfer artifacts; their presence does not mean the installer already includes the editor.

## Upstream contribution

On 2026-09-07 the maintainer received [issue #8](https://github.com/NextGenPowerToys/rtf-markdown-editor/issues/8), in English, with the complete relevant patch and a standalone synthetic regression harness. `resources/rtf-editor/upstream-links-save.patch` is the LF-normalized contribution, checked against the upstream baseline. It preserves upstream identifiers and excludes our installer and fork-identity changes. No project documents were submitted. The remaining Marketplace compatibility and migration task is recorded in [Open Technical Decisions](../Future_Plans/Open_Technical_Decisions.md#return-to-the-official-rtf-markdown-editor-after-upstream-fixes-ship).

The save-lifecycle follow-up was [submitted to the maintainer](https://github.com/NextGenPowerToys/rtf-markdown-editor/issues/8#issuecomment-5566561965) with `resources/rtf-editor/upstream-save-lifecycle.patch` and the standalone provider test. It explicitly corrects the earlier proposal: host dirty tracking must be paired with VS Code-managed saves, not direct file writes. Toolbar and Hebrew-layout shortcut tests were included; no user documents were submitted.

## Local HTML navigation — 3.3.4 (2026-09-09)

Local `.html` and `.htm` links now use `vscode.openWith` with `workbench.editor.browser`, matching the project Explorer association. The complete target URI, including the section fragment, is passed to the internal viewer. Previously these links called `openExternal`, which could fail through the Windows HTML association.

The maintained source was packaged as RTF 3.3.4 and installed locally through the VS Code CLI. VSIX identity, license, exclusions and isolated module-load checks passed. The regression harness passed 14 host cases (including six handled errors), relative and file-URI HTML targets, encoded Hebrew paths, uppercase HTM, preserved section fragments, and missing HTML files. Browser editing, save/reload and single-dispatch checks passed with zero browser errors. The current VS Code window must reload; actual in-window section scrolling remains to be confirmed after reload.

## Medical evidence navigation and preservation — 3.3.5

The maintained editor now opens Markdown fragments in RTF after content readiness, preserves hidden source comments and metadata through editing, decodes link attributes during Markdown serialization, and blocks overwriting externally changed files. Windows and macOS installer references select 3.3.5. See [Release 2.1.4](Release_2.1.4.md) for validation and outstanding active-window acceptance; the HTML routing fix from 3.3.4 is included.
