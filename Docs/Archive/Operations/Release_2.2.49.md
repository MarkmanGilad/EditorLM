> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.2.49 — review corrections

Local Windows package and extension installation completed on 2026-09-18. GitHub publication, main CI and managed catalog 113 deployment completed successfully.

Corrections cover OCR text provenance, read-only source text access, legacy CSV/RTF coverage rejection, PDF inventory gates, DOCX inventory metadata, Pandoc version parsing, rendering diagnostics and consolidated XLSX guidance.

Validation: full regression 702 tests, 701 passed, zero failed, one optional live-accounting skip; 138 Python service tests passed. Word and evidence rendering enabled. Receipt: `.test-runtime/rearrange-review-regression-final.log`.

VSIX isolated module/tokenizer check passed; 168 packaged product files matched the tested workspace. Inno Setup built the EXE and its product version is 2.2.49. The EXE was not executed. VS Code CLI reported successful installation of the VSIX. Actual agent behavior and clean-host acceptance remain separate gates.

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| editorlm-2.2.49.vsix | 19801706 | f6689bb775a3e753dcfebefac89c98f08e7a78663357871eca2a0f91b55a07ba |
| EditorLM-Setup-2.2.49.exe | 31513077 | f9c827d92e527dd367298ec0cc784d15cc246d7486563d642f37f6ad40d0d701 |

## GitHub and installed verification

PR #3 merged after all checks passed: https://github.com/MarkmanGilad/EditorLM/pull/3 . Merge commit: `07533cb66197de6cd6fa9d3a15d2385cec54aa07`. Draft release ID 391383625 contains both assets; GitHub sizes and SHA-256 digests match the table. Main CI runs 35334213872 and 35334213902 passed; release v2.2.49 is a published prerelease, not a draft.

Installed 2.2.49 matched all 168 packaged product files. A controlled project upgraded from the previous fixture preserved 12 protected files, its stored vector and editor setting. Scripted MCP through the live 2.2.49 extension bridge succeeded in both host contexts for status, page and sheet; five protected files remained unchanged and no provider was called. Receipts: `.test-runtime/release-2.2.49-installed.json`, `.test-runtime/rearrange-upgrade-2.2.48-to-2.2.49/upgrade-receipt.json`, `.test-runtime/rearrange-live-tools-2.2.49-receipt.json`. These checks do not prove autonomous agent tool selection.

## Deployment verification

Native Render deployment `dep-damh2e6gekts73eaacpg` succeeded for the merge commit (GitHub deployment 6522325354). At 2026-09-18 10:25 UTC, `/healthz` returned catalog 113 and status ok; anonymous skill access returned 401. The authenticated installed bridge returned guide 1.0.58 in both Codex and Claude host contexts, with valid request identity, expiry, wire hash and content matching the local composed guide. Receipts: `.test-runtime/release-2.2.49-deployment.json` and `.test-runtime/rearrange-live-guide-2.2.49-receipt.json`. No provider calls or autonomous agent conversations were performed.

Published artifacts: https://github.com/MarkmanGilad/EditorLM/releases/tag/v2.2.49 . The obsolete 2.2.48 VSIX was removed locally. Removal of its obsolete EXE was blocked by a Windows file lock; no process was terminated.

## Manual testing upgrade from 2.2.48

For an existing working 2.2.48 installation, install `release/editorlm-2.2.49.vsix` over the existing extension and reload VS Code. A full EXE reinstall or project reset is not required: installer/runtime files did not change between the published 2.2.48 and 2.2.49 commits. Extension activation refreshes the managed project assets and tools in an initialized project (`upgradeProjectSubjectStartGuidance`). Use a new agent conversation after reload so it obtains the current tool catalog and guidance. Existing sources and user skills must be preserved. A machine missing the prerequisite runtimes still needs the normal installer; the VSIX alone does not install those prerequisites.

The earlier statements about no autonomous conversations describe the release checks at that time. Later read-only CLI agent acceptance in Codex and Claude is recorded in [Acceptance Audit](../Rearange%20tools/Acceptance_Audit.md); other behavior and clean-host gates remain open.
