> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.1.9 — Workflow approval boundaries

> **Superseded as an acceptance candidate — 2026-09-10.** The existing 2.1.9 packages predate the installer-order fix, packaging changes and removal of medical-index migration. Do not use them for stage 08 acceptance check 9.1. The verification and hashes below describe those historical packages, not the corrected working tree. The replacement candidate **2.1.10** has now been built and verified from the corrected source; see [Release 2.1.10](Release_2.1.10.md).

## Changes

- Processing completes source summaries, embedding and the approved medical evidence index. An impairment summary is created or updated only when explicitly requested; an argument can use complete indexed evidence without an extra summary file.
- Writing approval survives inquiry and task resumption. Required processing or classification outside the approved scope is proposed once for approval; after approval, work continues to the requested document without renewed writing approval.
- Shared guidance replaces duplicated rules. Unprocessed registered sources are unexamined information, not proof of missing evidence. The corrected guidance is catalog 51 / workflow 1.0.11.
- Clarified the packaged project map and excluded local Claude output from VSIX packaging and validation. Retained the existing verified Office 0.86.3 and RTF 3.3.5 packages.

## Verification and limits

- TypeScript compiled. Full Node suite: 572 tests, 568 passed, zero failures, four optional skips. The suite also ran all 110 managed-service tests successfully with the existing isolated Python interpreter.
- Initial sandbox tests failed three Windows DPAPI cases; the complete repeat outside the sandbox passed. No dependencies were installed.
- VSIX isolated extension loading and tokenizer/WASM execution passed. The packaged project map matches the source bytes; local outputs and protected hosted skills are excluded.
- Existing Office/RTF package verification passed. Windows installer parsing and Inno compilation passed. All three VSIX inputs match their macOS ZIP entries byte for byte.
- Installers were not run. Behavioral acceptance, installed-client acceptance and clean-Mac evaluation remain open. See [stage 09](../Document_plan/implementation/09_Workflow_Approval_Boundaries.md) for the behavioral scenarios.
- Hosted guidance is not bundled in the client. Commit/push does not deploy catalog 51; service deployment remains a separate action. No service deployment was performed.
- A Dropbox conflict copy under `.git/refs/heads/` blocked fetch; it was preserved in an ignored local backup before removing it from active refs. Remote history is retained without force-push.

## Packages

| File | Bytes | SHA-256 |
|---|---:|---|
| `release/editorlm-2.1.9.vsix` | 19852226 | `a42c7757a57b15aa3b64067a421522a5ac13934bbae4ca9cb06a4a96eab7c329` |
| `release/EditorLM-Setup-2.1.9.exe` | 31563725 | `56172a121e614fab068d386cece6f4c86f0e1812c0e89b2334ed4bc156158c81` |
| `release/EditorLM-Setup-2.1.9-macOS.zip` | 31680041 | `fc3fed945856de51cfa017d6f455c461e9518bdb95a80b2513da0055db511c5a` |

Remote integration retained existing planning/security/utility history. Conflict resolution kept the tested 2.1.9 product bytes, including 2.1.8 rollback and PDF fixes; an automatic duplicate import was removed. The local utility copy was retained in the ignored merge backup.
