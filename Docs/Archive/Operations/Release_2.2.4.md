> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.2.4

Date: 2026-09-10.

## Changes

- Regulation search now searches valid provision IDs with their ancestor titles. A heading such as the knee can return retrievable child provisions even when the heading ID is not itself in the result-ID list. Results remain unique and chapter/limit filters apply.
- The reference checker accepts valid medical-progress provenance in the medical index for sources in its Approved scope. It rejects duplicates, invalid metadata, conflicting versions and changed sources. It does not advance progress, change files or declare full classification coverage.
- No skill bodies, regulation source text or capability package versions changed. Client 2.2.4 is based on released 2.2.3.

## Verification and deployment

- TypeScript compilation and focused tests passed: 15 reference-checker tests and 7 schedule-store tests.
- Full managed-service validation passed all 114 tests using the existing project Python environment.
- Running the new local checker against the original Osmo8 partial index returned 15 valid references/links; its hash remained unchanged. This is technical validation, not completed medical classification.
- Full release gate, packaging and live deployment results will be recorded below as completed.
- Installation in the user's project is left to the user as requested.

- Full release gate passed: 588 Node tests, 584 passed, 4 optional skips, zero failures, including all 114 Python service tests with EDITORLM_TEST_SERVICE_PYTHON set to the existing .test-runtime environment. The first run used system Python without httpx; the corrected environment passed without installing dependencies.

## Packaged artifacts

Packaging and verification completed. VSIX integrity, isolated module loading and tokenizer/WASM execution passed; its package version is 2.2.4 and the compiled checker contains the progress-version fix. Windows Inno compilation succeeded. macOS archive integrity and its embedded main VSIX bytes were checked; no installer was executed.

| Artifact | Bytes | SHA-256 |
|---|---:|---|
| editorlm-2.2.4.vsix | 19861157 | 64a46b2d6623a9221f3fb23127d4d1338c276bd1e92b460dd009cd77420661ea |
| EditorLM-Setup-2.2.4.exe | 31572884 | a6658181b7eeb07837c6b5f21445eb3d9abccfd4f5ac7c51cb7159e281787967 |
| EditorLM-Setup-2.2.4-macOS.zip | 31689566 | 14c95353495fe6a4c30658e8e5377839c719a8308e7ecba7624616798d05ac75 |

Superseded 2.2.3 installers and VSIX were removed after verification. EditorLM-Setup-2.2.2.exe remains because another process holds it open; deletion was attempted without terminating that process. Independently versioned capability/viewer packages were retained.

Release source commit: `43baea4c2f6675ff41701779eae32fe2d06758e0`, pushed to main. Service CI: https://github.com/MarkmanGilad/EditorLM/actions/runs/34497819284 .

## Production deployment

Both required CI jobs passed on release commit 43baea4c2f6675ff41701779eae32fe2d06758e0 (run 34497819284); the automatic deploy job remained disabled/skipped. Render manual exact-commit deployment `dep-dahd2rafngtc739155q0` reached **Deploy succeeded | Live** on the existing managed service. No plan, environment or auto-deploy setting changed.

Production /healthz returned status ok, catalog 55 and dataset 1.0.0. An authenticated lookup through the existing Osmo8 EditorLM connection returned three knee candidates for query ברך (previously empty). A returned child provision was retrieved with view=both. These are targeted live checks, not the full twelve-request authenticated smoke suite. No patient content was read or submitted, and no source processing or embedding was performed.

The user reinstalled 2.2.4 in Osmo8. The installed 2.2.4 MCP runtime, bound explicitly to that project through its existing bridge, checked the original partial synthetic index: all 15 references/links passed, with the index hash unchanged. Knee search and selected source retrieval also passed. This is an installed-runtime check; it does not repeat the earlier native child-tool inheritance test. Whole-document delegation follow-up is recorded in the Codex feasibility report.
