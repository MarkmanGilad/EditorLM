> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.1.0 — development user-test candidate

Prepared on 2026-09-08 for the owner's user testing. This packages the current document workflow implementation, evidence-packet corrections and assistant-sidebar fixes. It does not claim completion of the standing installed-host, representative-source or clean-machine acceptance checks.

## Artifacts

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `release/EditorLM-Setup-2.1.0.exe` | 26212704 | `01aefadc1c551136ef1523f47999a8b556f08d7c1f6e8c9dba16ca4aea30cee8` |
| `release/editorlm-2.1.0.vsix` | 19830777 | `1c6c7a49fbc96969e8d81186e61c1b1c7e944c0c1412588f6b18a29d967c03f8` |

The Windows installer bundles the existing verified RTF editor 3.3.3. Its independent version is unchanged. Rebuilding that unchanged editor was unavailable because its local esbuild dependency was absent; no dependencies were installed. The existing VSIX passed its archive and isolated module checks again before inclusion.

All five capabilities (core, Codex, Claude Code, Israeli medical and French OCR) were rebuilt as 2.1.0, signed with the existing approved Ed25519 key, and verified against the embedded public trust key. Dependencies point to core 2.1.0. Signed envelopes and assets are retained under `gateway/skill-service/capability-releases/*/2.1.0/`; offline publication inputs and verified SQL are under `release/capabilities-2.1.0/`. Version 1.4.0 is preserved while still published. Server deployment and database publication are separate from client packaging; a local signed package alone does not update installed-user catalogs.

## Verification

- TypeScript compilation and full Node regression: 554 tests; 548 passed, three Windows DPAPI checks failed inside the sandbox, and three optional acceptance checks were skipped. All 11 tests in the affected DPAPI files passed outside the sandbox, including the three original failures.
- Managed-service suite: 107 passed; Python compilation passed.
- Capability manifest preflight, all five signatures and asset hashes, offline publication SQL generation and staged-copy verification passed.
- Actual VSIX isolation check passed: extension modules, tokenizer and WASM load without development dependencies; server and optional medical payload exclusions passed.
- Inno Setup compiled the matching EXE successfully; embedded PowerShell passed ASCII and parser checks.
- Optional installed Word and deployed accounting checks remain unperformed. Installed-runtime evidence acceptance passed separately: all five tests passed, including Hebrew covers, a linked multi-page index, 104 source pages and printed-number verification (23 seconds total). This run did not include human visual inspection.

## User test

1. Run `release/EditorLM-Setup-2.1.0.exe` and complete the normal interactive setup in a dedicated test project, outside the development repository.
2. Confirm account sign-in, assistant visibility, capability selection and local tools. Record the capability versions actually shown; client version alone is not evidence of server publication.
3. Add representative sources, define the subject, approve processing and check reviewed text, summaries and embedding. Exercise evidence-PDF generation and the document format needed for the real workflow.
4. Report the first failure with its action, expected result and observed result. Existing projects and clean-machine installation are separate acceptance cases.

Remaining runtime-enforcement and unused-script audit items in Release Readiness are not represented as resolved by this development candidate. No unknown scripts or private operator files were removed.


## Live publication and owner installation follow-up

The owner approved live publication. Required Skill service CI passed on release commit `aa2523c86c24026fe7ca3d0ce405968202046ea8` (run `34277277824`). Render deployment `dep-dag7cc67bikc7390p3vg` reached **Deploy succeeded | Live** for that exact commit. Production health reports `status: ok`, catalog revision 41 and dataset 1.0.0; unauthenticated catalog access returns 401.

After the service became live, the verified publication SQL added all five 2.1.0 releases to the production catalog. A read-back confirmed `published` for each and exact SHA-256 equality with every signed local envelope. Existing 1.4.0 publications remain available. Authenticated installed-client end-to-end acceptance remains a user-test gate.

The owner's first 2.1.0 install stopped at Office Open XML Viewer with exit code 1 after successful runtime verification. The original transcript omitted the child process diagnostic, so the cause is unknown. Retrying that exact supporting-extension install with output capture succeeded; a separate profile listing confirmed `silurus.office-open-xml-viewer@0.86.1`. The owner can rerun the same installer. This does not establish successful installation of EditorLM itself.

The separate Accounts CI initially rejected the additional signed-version directories (`baseline_release_inventory_changed`). Its offline handoff now explicitly allows and verifies both reviewed versions, while preserving the 1.4.0 historical baseline/reset contract. Eleven focused tests and reproducible baseline/reset generation and checks passed. No baseline or reset SQL was applied to production; only the capability publication SQL was applied. This operator-script correction does not change the packaged VSIX or installer.

The follow-up CI passed the offline handoff and exposed its first-activation fingerprint still pinned to the previous generator. The offline first-activation script now pins the reviewed regenerated baseline (`4a0515b3...1c2a0077`), retaining all operator, empty-state, publication and replay guards. All 81 real local PostgreSQL checks passed, including concurrent operations and backup/restore. The test cluster was stopped afterward. This activation script was not executed against production.
