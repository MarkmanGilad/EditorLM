> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Evidence packet implementation verification

Date: 2026-09-08. Scope: local implementation of [stage 07](implementation/07_Evidence_Packets.md), following the [rendering feasibility trial](Evidence_Packet_Rendering_Trial.md). The pre-implementation checkpoint is `19e7fb3`. No installer or service release was produced.

## Shared-page document correction — 2026-09-12

- Schema 4 now permits overlapping/nested document ranges in nondecreasing start order. Their union must cover all approved occurrences; each range must belong to one source. Existing schema-3 and disjoint schema-4 selections remain valid.
- Separate rows can share a first-page target. The manifest records each target once with all link rectangles, while retaining every document's source/output range. Pages remain unique within a section and may repeat across approved sections.
- Added 13 shared TypeScript/Python selection cases: same-page rows, continuations, shared boundaries, nested ranges, cross-section reuse, source boundaries, gaps, reversed/out-of-order ranges, duplicate page copies and duplicate document IDs.
- Verification passed: TypeScript compilation; 24 Python assembly/regression tests; 9 focused Node tests (two opt-in rendering tests skipped in that run); 97 project workflow/asset and gateway tests; 120 managed-service tests; skill validation. Service gating rejects clients through 2.2.4 and accepts 2.2.5.
- The opt-in schema-4 managed-tool rendering test passed separately in 22.20 seconds with the installed Windows runtime. It produced 61 pages: 52 original occurrences and nine navigation pages. Each of two sections has 27 document rows over 26 unique selected pages. Two separate rows link to source page 1; one continues onto page 2. Their packet targets are 6 in the first section and 36 in the second.
- All nine navigation PNGs were visually inspected: separate shared-page rows, readable Hebrew, numeric-only links, intact rows and repeated headers. Source bytes remained unchanged; reopened GoTo links and page order passed. This synthetic fixture does not verify an actual user packet or medical claims. The manifest truthfully retains `visualReview: not_performed`; this report records the subsequent agent visual inspection.
- The initial correction prepared local code and companion evidence-packet skill 1.0.7/catalog 60 without changing installed user-project tools, originals or user packets. The user subsequently approved packaging, commit/push and deployment; version 2.2.5 packages are built and verified. See [Release 2.2.5](../Operations/Release_2.2.5.md) for the coordinated release record and remaining installation/authenticated-smoke boundaries.

## Implemented contract

- One schemaVersion 3 selection, validated in TypeScript and Python using 37 shared positive and negative fixtures. Flat pages and sections are mutually exclusive; the front index is optional. External cover PDFs and schemas 1/2 are rejected.
- The builder renders section covers in one LibreOffice batch and stabilizes the front index in at most four passes. It resolves reserved HTTPS placeholders into final GoTo destinations and adds section outlines.
- Original source bytes are snapshotted and checked against registered SHA-256 identities; current source files and registry identities are checked again before publication. Reopened output is checked for page order/content, all index rectangles and destinations, and outlines.
- A single 90-second internal budget stays inside the existing 120-second service limit. Renderer calls are bounded, timed-out subprocess trees are terminated, and safe diagnostics include the actual renderer version when available.
- PDF/manifest publication prevents overwrite and retains transaction recovery. Normal success and failure clean owned temporary rendering directories. The manifest explicitly leaves user-document visual review unperformed.
- The managed helper is included in project assets. MCP description, skill, selection reference and tool guide use the new contract. New evidence guidance requires client 2.0.29; package and installers were not updated or released here.

## Automated verification

| Check | Result |
| --- | --- |
| `npm.cmd run compile` | Passed. |
| Focused Node evidence selection, evidence tool and project workflow tests | 104 passed; one gated real-render test skipped in the ordinary run. |
| Private-runtime `python -B test/evidence_pdf_test.py` | 12 passed, including 37 shared schema cases, page/hash failures, invalid links, pagination failure, timeout cleanup and publication collision. |
| Existing service test runtime: `python -m unittest discover -s gateway/skill-service -p 'test_*.py'` | 107 passed, including old-client rejection for the new evidence skill. |
| Full Node suite with the service test interpreter selected | 553 tests: 549 passed, 3 skipped, 1 transient failure in `settingsChanges.test` due to `EEXIST` on the installation cache lock. |
| Isolated rerun of `out/test/settingsChanges.test.js` | All 5 passed. The full run is not represented as a single clean pass. |

The full suite needed Windows credential-store access outside the restricted sandbox. Existing local Python runtimes supplied dependencies; no packages were installed. Test logs and synthetic output remain local and are not repository artifacts.

## Real managed-tool acceptance

The gated `test/evidencePdfTool.test.ts` acceptance test called the actual managed tool in a dedicated synthetic project, using private Python 3.12.10, pypdf 5.9.0, pypdfium2 5.13.0 and installed LibreOffice 26.8.0.3 on Windows.

- Output: 113 pages, including a six-page Hebrew index and section covers of one and two pages; 106 logical index entries, 210 link rectangles and two section outlines.
- Pagination stabilized in two index passes. All final destinations and printed page numbers were checked, including numbers extracted from the rendered PDF's page-number column.
- The last two successful runs took approximately 18.75 and 21.72 seconds, including managed-tool setup and assertions. The last run includes subprocess-tree timeout handling.
- All nine generated index/cover pages were rendered and visually inspected: Hebrew direction, A4 layout, legible text and page numbers, and the multi-page cover. Long index rows can continue on the following page; their text and links remain present. The final run's complete page signatures matched the visually inspected run.
- Normal completion left no owned render-run or LibreOffice profile directories. The acceptance test keeps source PDFs synthetic and separate from this development repository.

To reproduce, compile and run `out/test/evidencePdfTool.test.js` with `EDITORLM_TEST_EVIDENCE_RENDER=1`, using the existing private renderer runtime. Optional `EDITORLM_EVIDENCE_ACCEPTANCE_DIR` preserves artifacts in a new dedicated directory; it must not point to an existing user project.

## Findings incorporated into code

- On this Windows installation, deeply nested LibreOffice profile paths caused a renderer failure. Profiles now use short unique directories directly under the project's temporary root.
- LibreOffice page-box precision exceeds pypdf's serialized precision. Geometry comparison uses six decimal places (micro-points); decoded page-content hashes remain exact. A round-trip test covers this case.
- Renderer version fields are validated before entering user-facing diagnostics; raw subprocess output is never returned as an error explanation.

## Document navigation verification — 2026-09-09

Schema 4 adds explicit document records, section-only contents and numeric-only links. Schema 3 remains supported. Shared Python/TypeScript validation checks document occurrence coverage, boundaries and display metadata; the assembler test preserves repeated evidence across sections while recalculating links after cover pagination changes. An ODT regression test checks retained header rows, links and cell styling after applying row keep settings.

The real Windows builder with existing LibreOffice 26.8.0.3 produced a synthetic 35-page packet: 30 original-page occurrences, 28 document records, two sections and five navigation pages. Reopened page-order, link and bookmark verification passed. All five navigation pages were rendered and visually inspected: short contents, readable Hebrew, numeric link targets, intact dates, unsplit document rows and repeated chapter/table headers. The first HTML-only attempt split dates and rows; the final internal HTML → ODT → PDF pass corrected these observed defects. This is developer fixture QA, not verification of a user's medical content or installed viewer.

TypeScript compilation, the focused evidence tool/selection suite (nine passed, one separately gated legacy render case skipped), and all 107 skill-service tests passed. The focused suite includes Python assembly/schema tests. Updated managed guidance requires client 2.1.5; client packaging and authenticated service deployment remain coordinated release steps. This pass does not update a user project's existing PDF or claim cloud deployment.

## Remaining limits

- macOS execution, alternative installed LibreOffice versions and heavy real scanned sources still need release acceptance. Synthetic pages test structure and linking, not large-image memory pressure or representative source appearance.
- A hard process interruption may leave temporary run files; publication recovery protects the PDF/manifest pair, while automatic scavenging of abandoned render directories is not implemented.
- Agent or user visual review of each real deliverable remains distinct from the tool's structural verification. The tool never upgrades its manifest to claim that visual review occurred.
- Installed MCP viewer acceptance and the human medical-workflow trial remain separate pending checks from the wider document workflow plan.


## Review hardening verification — 2026-09-08

- Cleanup access errors in both render-run and isolated LibreOffice profile directories no longer turn a successfully published packet into failure. Failure to remove the completed transaction marker is also non-fatal; subsequent recovery validates the complete pair.
- Source snapshots now use `BytesIO`: the first source read feeds both SHA-256 and pypdf without creating source copies on disk. A final original-file hash remains required. Registry metadata is reloaded once before the final source checks.
- Publication first uses hard links, with an exclusive `xb` copy and post-copy hash check where links are unavailable. Existing destinations are never overwritten. A crash or disk failure during a fallback copy may leave a partial file: recovery preserves it and reports `evidence_recovery_conflict` for inspection, rather than deleting unverifiable bytes. Actual exFAT and network-share acceptance remains pending; simulated unsupported-link and partial-copy cases passed.
- The latest diagnostic traceback is stored under `.editorlm/tmp/evidence-publish/<output-id>.log`; failures before a valid output is known use a hash of the selection path. Logging is best-effort and never changes the original error or returns private traceback text through MCP.
- Version probing uses an isolated profile. Section titles in the index are bold. Invalid artifact language reports `project_settings_invalid`. Evidence assembly requires both runtime launch variables; the shared runtime guard checks the exact configured Python version when supplied. Other scripts retain their explicit source-tree migration behavior when neither variable is supplied.
- The expanded Python suite passed 18 tests, covering successful-publication cleanup denial, memory snapshots, link fallback, partial-copy preservation, recovery conflicts, private diagnostics, isolated version probing and missing/mismatched runtime configuration.
- Real managed-tool acceptance also passed in a dedicated test project under the repository's Dropbox directory: approximately 20.27 seconds, 113 output pages, six index pages, 106 logical entries and verified printed numbers and links. All nine generated pages were visually inspected again. This checks the Dropbox path, not a guarantee that every synchronizer or antivirus lock schedule was reproduced.
- Compilation and the final focused Node run passed (105 passed, one gated rendering test skipped in that run; the real rendering test passed separately). No installer, release or commit was produced by this hardening pass.


## Final review corrections — 2026-09-08

- Diagnostic logging occurs once at the build boundary. Each output's log is opened with `w`, preserving the most recent diagnostic failure and its original exception chain. Routine validation errors do not write logs. Logging failure remains non-fatal and tracebacks remain local.
- The 90-second deadline is checked immediately before publication begins. Once admitted, hard-link or exclusive-copy publication and its hash verification complete without additional internal deadline checks. The existing 120-second service timeout remains in force; interruption by that outer limit can still leave a partial fallback copy requiring inspection. This change reduces avoidable interruption, not the need for recovery.
- The Python regression suite passed 20 tests, including exactly one log write per unexpected failure, replacement of previous log content, quiet schema validation, and successful fallback publication after the internal budget expires during the first copy.
- Exact installer/tool-service Python version synchronization is documented beside the constant and in Windows Installer. Remaining scripts' runtime enforcement, unused-script audit and line-ending review are recorded in the standing Release Readiness list alongside installer/filesystem/platform acceptance.
- Final compilation and focused Node regression passed: 105 passed, one optional real-render test skipped. Rendering code did not change in this review pass; the preceding Dropbox acceptance remains the latest real-render result.
