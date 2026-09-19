> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.1.8 — Medical evidence integration

Local development and automatic verification are complete. The Windows installer, VSIX and macOS bundle are ready for user-run application acceptance. No installer was run, no service was deployed, and no existing user document was edited.

## Changes

- Restored the active-source integration that was present only in Dropbox conflict copies: the main extension depends on `editorlm.office-open-xml-viewer`, installer package scripts build Office, project-map refresh migrates the medical index and renders its visible path. The existing setup rollback handling remains intact. Conflict copies are preserved locally and excluded from compilation and delivery.
- Added an integration regression for a fresh project, legacy medical-index migration and conflicting copies. Divergent evidence is preserved, with an agent-facing reconciliation notice in the project map.
- Retained the maintained Office 0.86.3 and RTF 3.3.5 navigation and save fixes and verified their rebuilt packages. No dependency installation or provider calls were required.
- Fixed an extra blank page produced after some schema-4 navigation tables. Writer's required trailing empty paragraph inherited body spacing and overflowed; only that generated paragraph now uses minimal spacing. Original PDF pages, including approved blank pages, remain untouched.
- Added a real-renderer schema-4 regression for intact document rows and dates, numeric link rectangles, original-page occurrence order, source-byte preservation and absence of empty navigation pages.
- Strengthened VSIX checks for version and viewer identity and exclusion of conflict copies, test output and recovery data. The integration development document is now [08](../Document_plan/implementation/08_Medical_Evidence_Integration.md), directly after evidence packets. Later plans are not implemented by this release.

## Verification

| Check | Result |
|---|---|
| TypeScript and complete Node suite | 572 tests: 568 passed, zero failed, four opt-in tests skipped. |
| Managed Python service | All 107 tests passed using the existing `.test-runtime` interpreter; also exercised by the full suite. This is not a live-service check. |
| Office | 17 tests, TypeScript, package verification and headless browser clicks passed. DOCX links retain `w:anchor` and the PDF page argument. |
| RTF | Build/package checks, save lifecycle and 14 routing cases passed; six handled-error cases. Hebrew save shortcut, table click, save/reload and navigation without saving passed, with no browser errors. |
| PDF with existing private runtime and LibreOffice | All six integration tests passed, including the two real-renderer tests skipped by the default suite. |
| Schema-4 visual review | All seven generated navigation pages of the final synthetic 59-page packet were inspected after the fix: no empty navigation page, clipped row or broken date. The other 52 pages are approved source occurrences, including repeats across two chapters. |
| Main VSIX | Isolated module loading and tokenizer/WASM execution passed. Packaged map, integration JavaScript and PDF tools match the tested working files byte for byte. |
| Installers | Windows PowerShell parsing and Inno compilation passed. The macOS bundle contains byte-identical copies of all three VSIX inputs and an executable entry-point script. Installers were not run. |

The default suite reports four skips. Both real PDF tests were subsequently run explicitly; installed Word-rendering acceptance was left to the user. Application acceptance remains with the user; these results do not establish clean-Mac or installed-window behavior.

Initial sandbox runs could not access DPAPI or resolve esbuild's ancestor paths; the default Python lacked `httpx`. These checks passed outside the sandbox with existing local dependencies. The new migration test initially lacked the required project-capability fixture; it now initializes a proper isolated test project.

## Packages

2.1.7 was an intermediate local candidate. Visual inspection then found the blank-page defect, which was fixed and tested before building 2.1.8. Superseded main installers/packages are removed only after the final pair and bundle pass verification. Independently versioned capability and viewer packages remain preserved; rebuilt viewer ZIP metadata may change package hashes without a component version change.

| File | Bytes | SHA-256 |
|---|---:|---|
| `release/editorlm-2.1.8.vsix` | 19852170 | `0f5b75bbde493e07a56ca2ff1b7369425d4c276080831b705b334c8ec3ea5146` |
| `release/EditorLM-Setup-2.1.8.exe` | 31563721 | `f1e0102f7b392723c2191d16ab6143bcd6a5a8104960cb62f442c3b60cb4fc93` |
| `release/EditorLM-Setup-2.1.8-macOS.zip` | 31680079 | `79b07aed81e1f02f367b0ffe9201c2b12abfe1e143d6a9869374e0126a6c0825` |
| `release/office-viewer/editorlm-office-0.86.3.vsix` | 5403820 | `3a93aed307f67a34209b169ff85a784d3f92c3debb15eae18f0d76b6d6f09735` |
| `release/rtf-editor/editorlm-rtf-3.3.5.vsix` | 6536383 | `a06be5c9c223b6c74e21cc301bc7f6d1db353a3369b1d9ec20b9bc6b06849a81` |

## User acceptance and deployment

The concrete manual checklist is in [stage 08, section 9](../Document_plan/implementation/08_Medical_Evidence_Integration.md). Check installation/version identity, the visible medical-index path in a new project, PDF/HTML/Markdown navigation from Word and RTF, save/reload and a real approved evidence packet.

At the time of the 2.1.8 build, the local managed-service catalog was 48; tool guide 1.0.18, evidence-packet 1.0.6 and Finalize 1.0.12 require client 2.1.5 or newer. Client 2.1.8 satisfies that requirement. Service changes remain local and require a separately approved exact-commit deployment after compatible-client acceptance. Do not claim that installing the extension updates hosted instructions. Workflow-approval and summary-waiver plans remain unimplemented.

Local `file:` links are not portable to another computer. A regulation subsection without its own HTML anchor cannot receive an exact jump. The historic overnight interruption is not diagnosed by this release. Existing user outputs will be updated only within a separately approved scope after acceptance.

The release source, versions and verification record are retained in a local commit; no push or deployment is part of this release operation.

Review on 2026-09-10 found that legacy Office removal preceded the main extension upgrade. The source fix is recorded in document-plan implementation 08, section 10; the historical binaries and hashes in this report do not include it. A newly versioned and verified installer is required to accept that upgrade fix.

Product decision on 2026-09-10: medical-index migration was removed from current source because the application has not shipped. Migration entries above describe historical 2.1.8 behavior only; current acceptance uses new projects (implementation 08, section 11).
