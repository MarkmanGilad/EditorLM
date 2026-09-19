> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# EditorLM 2.0.25: Markdown editing and local source links

## Distribution

EditorLM installs the maintained `editorlm.rtf-markdown-editor` extension, version 3.3.2, from a bundled VSIX. Its source is in `vendor/rtf-markdown-editor`; upstream provenance and the pilot patch are in `resources/rtf-editor`. The upstream MIT notice is preserved. The independent extension, command, configuration and view identifiers prevent Marketplace updates to NGPowerToys from replacing these fixes or colliding with its commands.

The distributed editor includes the formatting toolbar and Hebrew direction handling. Upstream AI PDF conversion and restricted third-party skill resources are excluded. PDF citations use EditorLM's existing PDF viewer. No project document or source is embedded in the packages.

New projects associate `.md` and `.markdown` with `editorlm-rtf-markdown-editor.editor`. Activation migrates previous built-in Markdown Preview and upstream RTF associations; explicit choices of other editors remain intact. The project-file bridge also opens Markdown in the maintained editor. PDF citations receive separate tabs and retain the selected page.

## Updating an existing installation

Install `release/rtf-editor/editorlm-rtf-3.3.2.vsix` first, then `release/editorlm-2.0.25.vsix`, into the same VS Code profile. Reload that window. A subsequent update needs only the VSIX of the component that changed. The Windows EXE installs both and provisions missing host/runtime dependencies for a new machine. VSIX-only updates do not repair missing system runtimes.

## Building

Run `npm run package:rtf` with dependencies matching the vendored lockfile. Existing dependencies may be selected with `EDITORLM_RTF_NODE_MODULES`; `EDITORLM_VSCE_PATH` selects an already installed VSCE executable script. The builder does not download dependencies or use an installed extension as source. It bundles the maintained source into a temporary staging directory, excludes upstream resources, verifies the archive and emits the independent VSIX under `release/rtf-editor/`.

Windows and macOS packaging include the same editor package. The Windows installer verifies the editor's extension ID before accepting bootstrap completion. The macOS path is updated in source but has not been run on a Mac.

## Verification

The maintained editor passed the eight-document regression: 2,189 links, including 1,984 PDF references, preserved through three conversion cycles. Checks include single click dispatch, no dirty state from initial Hebrew layout, no save from navigation/blur/unload, repeated blur without duplicate saving, and real edit synchronization and save/reload. Isolated archive checks passed for extension identity, default editor registration, license, excluded resources and module loading without development dependencies. VS Code successfully installed the final editor VSIX into disposable user-data and extension directories and reported version 3.3.2.

Release source is built in an isolated checkout, excluding unrelated unfinished account, capability UI, Copilot profile and documentation changes. The existing source-law fixture requires its hash-verified bytes, and managed-service tests use the existing Python environment. Full core test and final installer results are recorded below before delivery. Clean-machine interactive acceptance remains a user test.

## Final release gate

- All 481 core tests ran sequentially: 479 passed, zero failures, two installed-Word tests skipped. Parallel runs exposed an existing settings-test fixture lock race; sequential execution passed without changing product behavior or weakening assertions.
- EditorLM VSIX isolated loading/tokenizer checks, capability publication preflight, PowerShell parsing and Inno compilation passed. EXE 2.0.25 includes the RTF 3.3.2 VSIX.
- No installer was run against the active profile. Fresh-machine interactive installation remains the next acceptance check.

SHA-256:

- `editorlm-2.0.25.vsix`: `a436c0f8d9495db7dc97a706a89580dd303829615169d22fccfb966e796c5229`
- `EditorLM-Setup-2.0.25.exe`: `991ded6f138753e88cd5493b4d19f68523255c8d9eef229e52533fe6557336d6`
- `rtf-editor/editorlm-rtf-3.3.2.vsix`: `886ac147a9bde178a135c6bc51b690f80520d27ef10b00ff8afb0e06a46c51f0`
