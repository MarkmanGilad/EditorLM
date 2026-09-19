> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.1.6 — evidence packets and maintained Office viewer

Local candidate, 2026-09-10. Packages were built without installing them, changing the active EditorLM profile, pushing commits or deploying the managed service. The existing demonstration installation is unchanged.

## Included implementation

- Includes 2.1.4's visible medical evidence index, readable source/page labels with retained machine references, stable impairment anchors, HTML links, RTF anchor navigation and save/conflict handling.
- Evidence selection schema 4 adds explicit document records within impairment chapters. The main contents has one short entry per chapter; chapter tables show document title, short finding, date and date type, readable source name, source pages and a numeric packet-page link. Tables preserve dates and rows, repeat headings and include numeric return navigation. Schema 3 remains supported.
- Page occurrences and their approved order are preserved. Navigation pagination stabilizes before publication; source signatures, page order, links and bookmarks are checked. The documented schema-4 visual fixture has 35 pages, including five inspected navigation pages; this is synthetic developer QA, not medical verification.
- Maintained Office viewer `editorlm.office-open-xml-viewer@0.86.3` routes validated DOCX links through the extension host. External Word `w:anchor` values are preserved in a memory-only copy, including shared relationships with different anchors. Internal bookmarks and originals remain intact. The upstream WASM engine is not modified.
- Windows and macOS installer sources bundle Office 0.86.3 and RTF 3.3.5. The Office replacement is installed before removal of the legacy viewer. Logs and local test output are excluded from the product package.
- Final integration checks exposed two lock races. Readiness completion now waits for its own installation transaction to release the lock after publishing terminal status. Python registry locking retries the specific short-lived Windows pending-delete denial, with a bounded retry and without removing another owner's lock. Persistent permission failures still propagate. The usage privacy test now checks token fields instead of rejecting the digits `999` inside a legitimate timestamp or digest.
- Managed evidence-packet and Finalize guidance includes the new navigation and Word-link requirements. These changes are local service sources, not a live service update.

## Verification

- TypeScript compilation and the final complete Node suite passed: **570 tests, 567 passed, three optional skips, zero failures**. Intermediate runs found CRLF in managed Python tools, a timestamp-sensitive privacy assertion and the two lock races described above. These were corrected with regression coverage, including a deterministic terminal-journal/lock-cleanup test and bounded Windows denial tests.
- The local Python service suite passed all 107 tests using the existing `.test-runtime` interpreter.
- Office: 17 tests and TypeScript passed. An isolated browser loaded the actual renderer and clicked the synthetic DOCX's HTML and PDF links. Messages retained `#Seif9` and `page=3`; no JavaScript errors, and the screenshot was inspected. Host routing is covered by test doubles, not a claim of installed-window acceptance.
- RTF: browser regression passed 14 routing cases, including six handled errors; table click, Hebrew save shortcut, edit/save/reload and no save on navigation passed with zero browser errors. Provider save lifecycle and conflict checks passed.
- Real PDF rendering acceptance: all five tests passed with the existing private runtime and LibreOffice. Synthetic project: `editorlm-evidence-real-PLRKWc` under the local temporary directory. The broader schema-4 visual record remains in the evidence-packet verification document.
- Office and RTF VSIX identity/assets/license checks passed. Main VSIX isolated extension load and tokenizer/WASM execution passed; its identity and exclusion of `output/` were checked. Capability publication preflight and Windows installer compilation passed. The macOS ZIP contains byte-identical copies of the three verified VSIX files; it has not been tested on a clean Mac.
- After restart, ten repeated local file reads took about 4 ms, compared with about 20 seconds before restart. Prior settings timeouts did not recur in the full suite. This establishes a changed runtime condition, not the root cause of the earlier overnight interruption.

## Local packages

2.1.5 was an intermediate package, superseded after the final integration findings. After verification of 2.1.6, the superseded 2.1.4 and 2.1.5 main installers/packages were removed from `release/`. Independently versioned capability and viewer packages remain preserved.

| File | Bytes | SHA-256 |
|---|---:|---|
| `release/editorlm-2.1.6.vsix` | 19,851,597 | `024c11f8309fe9b02e8d6b0433797293db4f1b3300a4aa1ee8a68a8628e90eec` |
| `release/EditorLM-Setup-2.1.6.exe` | 31,563,214 | `f8a413cab95515b78da8328646f0e876e61b6d706736b9ff2ef2c4618e7609b9` |
| `release/EditorLM-Setup-2.1.6-macOS.zip` | 31,679,677 | `a060ebda62863259b182b7b1751fb18e9615784a7b43ea62d182b90692fbf262` |
| `release/office-viewer/editorlm-office-0.86.3.vsix` | 5,403,820 | `f9b34251b83daa9f2637772648d54cb45b85d76a5b53b257d7a8a4ded1ed4344` |

RTF 3.3.5 is retained unchanged; SHA-256 `8fb87e296f47f77c93dc6ecee6dda13e80518c7fec058a01ca856e53c2d9329f`. The final main VSIX's changed tool and JavaScript bytes match the tested working tree. macOS bundled bytes and executable script permissions passed verification. Windows installer compilation passed; the installer has not been run.

## Commit and deployment gates

The owner approved backup, GitHub download, recovery in the backup, then copying the verified object packs into the original repository. `main` at `009de00514ec4b17616248a4271ad6208b0eda4d` now traverses all 5,826 historical objects without missing objects; the release diff and whitespace check are readable and pass. No branches, index entries or working files were replaced during recovery, and no push occurred. The remaining 17 missing objects are outside `main`'s history, including a local commit required by three older development branches; those branches were preserved. This is not a claim that a whole-repository fsck is clean. The original cause remains unproven. Recovery records are in the local `EditorLM/Recovery/git-check-20260910-123051` directory. The release is to be retained as a local commit; installed acceptance and service deployment remain separate.

The local service catalog is 48. Tool guide 1.0.18, evidence-packet 1.0.6 and Finalize 1.0.12 require client 2.1.5. Deploy a compatible client before deploying the reviewed service commit; verify older-client behavior, health and authenticated guidance loading. Live service deployment and installed-window acceptance require a separate approved step. Existing medical documents have not been rewritten in this development pass.

See the [central implementation and distribution register](../Document_plan/implementation/08_Medical_Evidence_Integration.md) for component status and the remaining acceptance sequence. No claim is made of clean-Mac acceptance, exact subclause scrolling where HTML lacks an anchor, portable local file links, or diagnosis of the historic overnight interruption.
