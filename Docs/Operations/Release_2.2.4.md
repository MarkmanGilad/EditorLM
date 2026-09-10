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
