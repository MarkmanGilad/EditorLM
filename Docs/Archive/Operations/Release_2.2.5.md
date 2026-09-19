> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.2.5

Date: 2026-09-12. Scope: the user-approved evidence-packet tool correction and coordinated client/service release.

## Changes

- Schema 4 supports separate document rows that share physical source pages. Overlapping and nested ranges are valid in start order, with complete approved-page coverage and one original source per range.
- Each source page appears once within a section. Approved copies across sections remain supported, and each link targets its own section's copy.
- The manifest retains separate document records and all link rectangles, with one entry per shared destination. Originals, publication protections and schema-3 compatibility are unchanged.
- Evidence Packet 1.0.7, catalog 60, describes shared-page rows in short bullets and requires client 2.2.5. Other managed skill and capability versions are unchanged.

## Verification

- Before packaging: TypeScript compilation, 24 Python assembly tests, 13 new shared selection cases, 9 focused Node tests, 97 workflow/asset tests, 120 service tests and skill validation passed.
- The Windows Hebrew rendering acceptance passed in 22.20 seconds. It produced 61 pages, including 52 source occurrences and nine navigation pages; all navigation pages were visually inspected. Two rows share page 6 in section one and page 36 in section two. Source bytes and reopened internal links passed verification.
- The initial restricted release run could not access Windows DPAPI: 582 passed, three DPAPI failures and four optional skips. The complete gate then passed outside the sandbox: 589 tests, 585 passed, zero failures and four optional skips, in 52.07 seconds. It used the existing service-test interpreter and included all 120 service tests; no encryption code or dependencies were changed.
- VSIX isolated extension loading and tokenizer/WASM execution passed. Both packaged validators and the builder exactly match the tested source bytes. Inno Setup compilation succeeded, and the Windows installer reports product version 2.2.5. The macOS archive embeds exactly the verified VSIX; no installer was executed.

## Packaged artifacts

| Artifact under `release/` | Bytes | SHA-256 |
| --- | ---: | --- |
| editorlm-2.2.5.vsix | 19861300 | 76fbcec6596c363ca154cbb5cd4b35f624dc37467d4eefbf8cc90e232de77892 |
| EditorLM-Setup-2.2.5.exe | 31571917 | 584fea82508f78933cc654502321550e3105701723d207d1e4f2d60d11af6ff5 |
| EditorLM-Setup-2.2.5-macOS.zip | 31689385 | a8925449906667f0586c2e98e71afe3c924820f68ead43cdf0c6444f7a59c95d |

Superseded 2.2.4 VSIX, Windows and macOS installers and the formerly locked 2.2.2 EXE were removed after verification. They can be rebuilt from their source commits. Independently versioned capability and viewer packages were preserved.

Release commit `68cafb3e022e76fbfb578baeb3164c1c72c33d5e` was pushed to `main`. [CI 34653526780](https://github.com/MarkmanGilad/EditorLM/actions/runs/34653526780) passed both required jobs: service tests/production container and Windows wording-publisher tests. The automatic deployment job remained disabled/skipped.

## Production deployment

- Exact-commit manual deployment `dep-dai7u68jo6nc73bp8u60` on existing Render service `srv-dach3sifngtc73dfthc0` reached **Deploy succeeded | Live**. Render reports 30.1 seconds, completed 2026-09-12 at 01:22:47 Asia/Jerusalem. The displayed source is the release commit above.
- `https://skills.editorlm.com/healthz` returned `status: ok`, catalog `60` and dataset `1.0.0`. An unauthenticated Evidence Packet request with client version 2.2.5 returned HTTP 401. The initial sandboxed socket was denied; the same bounded checks passed with approved network access.
- No plan, environment, Blueprint or automatic-deployment setting changed. The service remains on the existing Docker/0.5c-512mb configuration.
- Authenticated exact-content read-back remains pending: dedicated smoke credentials are not configured and no test-account access token was supplied. Public health and exact-commit deployment do not substitute for that check or actual Osmo12 packet acceptance.

## Release boundaries

No patient sources or user packet were changed. No database migration, account reset, capability republication, hosting-plan change, environment change or automatic-deployment setting change is included. Installing the client in the user's application and running the actual Osmo12 packet remain separate from package verification. Production authenticated smoke remains pending unless a dedicated test identity or token is supplied through the existing protected procedure.
