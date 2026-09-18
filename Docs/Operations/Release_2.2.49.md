# Release 2.2.49 — review corrections

Local Windows package and extension installation completed on 2026-09-18. GitHub publication, CI and managed catalog 113 deployment are still pending.

Corrections cover OCR text provenance, read-only source text access, legacy CSV/RTF coverage rejection, PDF inventory gates, DOCX inventory metadata, Pandoc version parsing, rendering diagnostics and consolidated XLSX guidance.

Validation: full regression 702 tests, 701 passed, zero failed, one optional live-accounting skip; 138 Python service tests passed. Word and evidence rendering enabled. Receipt: `.test-runtime/rearrange-review-regression-final.log`.

VSIX isolated module/tokenizer check passed; 168 packaged product files matched the tested workspace. Inno Setup built the EXE and its product version is 2.2.49. The EXE was not executed. VS Code CLI reported successful installation of the VSIX. Actual agent behavior and clean-host acceptance remain separate gates.

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| editorlm-2.2.49.vsix | 19801706 | f6689bb775a3e753dcfebefac89c98f08e7a78663357871eca2a0f91b55a07ba |
| EditorLM-Setup-2.2.49.exe | 31513077 | f9c827d92e527dd367298ec0cc784d15cc246d7486563d642f37f6ad40d0d701 |
