> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.2.48

## Published and deployed — 2026-09-18

[PR #1](https://github.com/MarkmanGilad/EditorLM/pull/1) passed all applicable checks and merged as `93ec3438be8d2ba540dcdfd6649ca1949f0a9b71`; `codex/rearrange-tools` is retained. Main CI passed [managed service](https://github.com/MarkmanGilad/EditorLM/actions/runs/35330769930) and [accounts/billing](https://github.com/MarkmanGilad/EditorLM/actions/runs/35330769951), including Linux extraction dependencies and the corrected historical-receipt test fixture. Production SQL was not changed or executed.

Native Render **After CI Checks Pass** automatically deployed that exact commit as `dep-damgfl8u01pc738t2j70`; GitHub deployment `6521721250` reports success at 09:44:25 UTC. At 09:45:26 UTC the public health endpoint returned `ok`, catalog `112`, dataset `1.0.0`; a correctly shaped anonymous skill request returned HTTP 401. Authenticated body read-back and live agent behavior remain unverified. The independent GitHub deploy job remains intentionally disabled to avoid competing writers.

[GitHub prerelease v2.2.48](https://github.com/MarkmanGilad/EditorLM/releases/tag/v2.2.48) is published, with both Windows files uploaded and GitHub sizes/digests matching the artifact table. It targets the merged commit. The verified 2.2.48 VSIX was reused without rebuilding; the matching Windows EXE was built in this session. Superseded local Windows 2.2.10 installers were removed after verification; independently versioned packages and the older macOS bundle were preserved. No new macOS or Marketplace release is claimed.


Date: 2026-09-18. Owner authorized application publication and deployment, explicitly without an old-client compatibility rollout requirement.

## Scope

Build from `codex/rearrange-tools`, including preceding source-coverage/extraction changes. The 13 Rearange tools groups are locally accepted; group 10 retains the file and exact-PDF-page openers. The catalog contains 28 core tools plus the optional medical tool. Managed catalog 112 supplies matching workflow, guide and skills. The client rejects obsolete managed bodies.

## Verification

- Full host-session regression: 694 passed, zero failed, one optional deployed-accounting skip (695 total); all 137 service tests passed. Word and evidence rendering were enabled.
- Fresh TypeScript compilation passed. All 607 packaged build/source files checked against the current tree match the already verified 2.2.48 VSIX; no VSIX rebuild or version reuse occurred. The installed 613-file comparison and controlled installed-code PDF/MCP/compatibility smoke are recorded in the acceptance audit.
- Isolated VSIX module/tokenizer verification and capability metadata checks passed. Bundled RTF 3.3.5 and Office 0.86.5 verification passed.
- Inno Setup successfully built the Windows EXE from the verified VSIX; PowerShell parser/ASCII checks passed and EXE product version is 2.2.48. The EXE was not executed or independently extracted. Clean-install, live agent behavior and complete authenticated service acceptance remain unproven.
- No new macOS package or Marketplace publication is claimed. Distribution follows the existing GitHub prerelease channel while acceptance remains open.

## Artifacts

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| editorlm-2.2.48.vsix | 19801322 | fbbccbdc320e034b2f59c886cc6a1c955331c8359cb6d887ac4f145eea5bdabb |
| EditorLM-Setup-2.2.48.exe | 31520338 | bde47bd1681b1a459b69abd5fa496e3c77d5e0bf74630baec2acdab78c6b9332 |

Publication and deployment receipts will be recorded after verification. The owner subsequently approved native Render automatic deployment from main after CI passes; activation and deployment are verified separately. The independent GitHub deployment controller remains disabled.

## GitHub verification follow-up

The initial PR run passed service/container, publisher and Windows protected-storage checks. Linux client-accounting tests exposed a missing CI dependency (`python-docx`) in the new DOCX retrieval regression. The accounts workflow now installs the existing pinned source-extraction runtime requirements alongside account-service requirements; no test was skipped or weakened. Product/package bytes are unchanged. CI rerun pending.

Native Render **After CI Checks Pass** was enabled and verified on the existing managed service following explicit owner approval. Branch remains main; no compute, environment, account-service or Blueprint-sync setting changed. Fresh compilation and the focused deployment/Blueprint checks passed, including all 137 service tests using the existing service Python environment. An initial local invocation used the general Python without httpx; the corrected invocation passed.

The Linux rerun passed source-retrieval checks, then exposed a pre-existing stale beta-reset test expectation: the frozen September 5 operator verifier rejects receipts from the subsequently changed generator. The test now verifies that historical mismatch is rejected and binds only its disposable positive fixture to the current generated receipts. Historical operator SQL and production database code are unchanged; local PostgreSQL rehearsal and CI rerun follow.

The corrected beta-reset test passed all 22 checks against a dedicated local PostgreSQL 17.11 instance on loopback port 55449; the test database was dropped and the temporary server stopped. Receipt: `.test-runtime/release-2.2.48-reset-test.log`. CI rerun is still required.
