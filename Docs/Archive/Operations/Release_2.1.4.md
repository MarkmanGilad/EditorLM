> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.1.4 — Medical evidence navigation and preservation

Local Windows release candidate with RTF 3.3.5. Server guidance changes are prepared but not deployed. Capability packages remain at 2.1.0; the signed medical source extractor is unchanged.

## Behavior

- The visible evidence index uses the shared runtime path `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`. Managed project refresh migrates a legacy hidden index, rebases its relative links and repairs working-document references, preserving the original as `.md.legacy`. Divergent indexes or backups remain untouched with a reconciliation notice in the refreshed project map. A manually moved index also receives link repair. No evidence sources are edited.
- Both medical working documents show readable PDF document/page labels. Exact canonical ranges remain in reserved hidden comments validated for source versions and line bounds. Stable impairment anchors are hidden; heading labels have no technical numeric suffix. Regulations use a single readable provision link with separately retained ID, anchor, path and source-version metadata.
- RTF opens Markdown anchor links in its own editor, queues navigation until content is loaded and handles already-open panels. Missing anchors are reported. The previous HTML internal-browser fix is included. HTML remains the original regulations format; no additional Markdown regulations copy is required for these navigation fixes.
- HTML-to-Markdown conversion decodes link attributes once and preserves comments, source-version records, reserved source references and anchors. Disk fingerprints are tracked separately from unsaved content; conflicting external changes block saves and retain both disk content and unsaved edits. Content revisions reject messages from a stale webview. Revert reloads disk content; Save As can preserve unsaved edits separately.
- Reference checking validates unique HTML `id`/anchor `name` targets. This checks structure, not actual scrolling, legal currency or applicability.

## Verification

- TypeScript compilation and the complete Node suite: 569 tests, 566 passed, 3 optional skips, no failures. Included Python managed-service suite: 107 tests passed with the existing development environment. Earlier sandbox/default-Python failures were resolved by using the existing runtime and DPAPI-compatible execution; no dependencies were installed.
- Additional final migration tests passed after extending repair to already-moved indexes and shared reference-style link definitions. Coverage includes repeat execution, relative links, preserved anchors/metadata, backups and divergent user documents.
- RTF browser regression: link routing, encoded Hebrew targets, HTML fragments, single table click, edit/save/reload, visible anchors, hidden metadata and source-reference preservation, correct `page` URL parameter, requested anchor scroll target, Hebrew save shortcut, and no save on navigation. Zero browser errors.
- Provider regression: save lifecycle, real-file external conflicts, stale revisions, immediate external changes after save, and navigation queued for new panels versus immediate delivery to ready panels.
- RTF 3.3.5 package identity, license, exclusions and isolated extension load passed. EditorLM isolated VSIX load and tokenizer/WASM verification, capability preflight, installer PowerShell parsing and Inno Setup compilation passed.

## Deployment and acceptance

The owner reported that existing PDF links open the intended physical pages in the current project. This is prior user acceptance, not an assertion that the new release was tested in the active VS Code window. The remaining live acceptance checks are summary to the selected PDF page, summary to a regulations section in the internal browser, and summary to the matching impairment in the RTF index after installing this release. Parent-section regulation anchors remain broader than some subclauses.

The affected managed skills require client 2.1.3 or newer. Publish only the reviewed release commit through the normal service deployment procedure, followed by health and authenticated checks; do not deploy via the wording-only publisher because this change includes a service test. Current user project documents have not been edited by this development task. Restoring missing impairment fragments and refreshing presentation in existing documents remains agent work under the updated skills, preserving approved evidence and versions.

An interim 2.1.3 VSIX was superseded during local verification; it is not the final candidate. RTF 3.3.4's prior HTML change is included in 3.3.5, and all Windows/macOS installer references now select 3.3.5. macOS clean-host testing and active-window acceptance remain open.

## Verified local artifacts

- `release/editorlm-2.1.4.vsix`: 19,836,938 bytes; SHA-256 `1c4358c883f0b1e69a9060585e654e8f20a86951f798f6e1524214003f69c8ff`.
- `release/EditorLM-Setup-2.1.4.exe`: 26,152,265 bytes; SHA-256 `75dafc7cdd3c61b7769517a7d4a38af76b342c2a7b4a284135628c79b4434acf`.
- `release/rtf-editor/editorlm-rtf-3.3.5.vsix`: SHA-256 `8fb87e296f47f77c93dc6ecee6dda13e80518c7fec058a01ca856e53c2d9329f`.

The superseded 2.1.2 EXE/VSIX and interim 2.1.3 VSIX were removed after verification. Independently versioned capability packages and previous RTF packages remain preserved. No installer was run against the user's active project during this task.
