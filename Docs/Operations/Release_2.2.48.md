# Release 2.2.48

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
