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
