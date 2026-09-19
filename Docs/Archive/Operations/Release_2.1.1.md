> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.1.1 — accurate source readiness and tool errors

The Osmo 6 user test exposed PDF metadata registration incorrectly reported as canonical text completion. The status tool now requires a canonical text fingerprint before advancing to summary work; unconverted PDFs request extraction, and recorded no-text extraction failures explicitly direct OCR. The original extraction failure was the absence of selectable PDF text, not a missing extractor. Its curated `source_ocr_required` response now explains the next operation without exposing arbitrary stderr.

Impairment-schedule request validation now returns `invalid_schedule_request` with actionable guidance rather than the misleading bridge-unavailable/reopen-VS-Code message. Source and combined views require a provision ID from an initial structured search. The exact original failing request was not supplied, but query-only source retrieval reproduced the reported error; valid structured search, combined retrieval and local provision extraction all passed through the installed Osmo 6 bridge using a generic test term. No patient document was transmitted or processed for that check.

## Verification and artifacts

- 38 focused regression tests passed, including metadata-only PDF status, failed extraction directing OCR and public request-error handling.
- Full Node suite: 556 tests, 550 passed, three optional checks skipped and three sandbox-restricted DPAPI checks failed. All 11 tests in the affected files passed outside the sandbox. Managed-service tests: 107 passed.
- Capability preflight, isolated VSIX module/tokenizer/WASM verification, and matching Inno Setup build and PowerShell parse checks passed.
- `release/editorlm-2.1.1.vsix`: 19,831,113 bytes; SHA-256 `615264b62e8ce43eabcd9f4d13df233c5f39760c4baae48115d07cae076b0ad2`.
- `release/EditorLM-Setup-2.1.1.exe`: 26,156,333 bytes; SHA-256 `d88921fcba43b90b8c10fbcb9e8ad0f243e8dccaf59d04ba1cc0185f1af6fedc`.

Capabilities remain at published version 2.1.0. This client-only fix requires installing the update and reloading the project window. No project source, registry or managed project script was manually edited. OCR and embedding were not exercised on the user's sources; their readiness is not claimed. Next user action: install 2.1.1, reload Osmo 6 and ask the agent to recheck source processing status before continuing the already approved scope.

Superseded VSIX 2.1.0 was removed. Its EXE was still open in another process and could not be removed; it was preserved rather than interrupting the user's installer. Remove it after that process closes.
