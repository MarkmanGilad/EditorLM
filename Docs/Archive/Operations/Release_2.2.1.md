> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.2.1

- Date: 2026-09-10.
- Fix: Office Viewer 0.86.4 loads parser WASM in the webview and passes a data URL to the parser worker.
- Cause reproduced: denying worker access to the WASM resource produces the reported HTTP/WebAssembly compilation error with Viewer 0.86.3.
- Installed 0.86.3 script and DOCX WASM bytes matched the verified package; no missing or changed asset was found.
- DOCX, XLSX and PPTX use the shared loader. Failed resource responses now identify a viewer-component load failure.
- The user's original document was not read or changed.

## Verification

- Viewer: 21 tests and TypeScript checks passed.
- Browser regression: old bundle failed with the reported error; corrected bundle rendered the synthetic DOCX with worker WASM requests blocked.
- Both original PDF-page and local regulation-anchor links passed; rendered page inspected.
- Office VSIX identity, navigation, licenses, three WASM headers and loader checks passed.
- Full offline release gate passed: TypeScript compilation; 582 Node tests (578 passed, 4 optional skips), including 112 Python service tests.
- First release run caught one installer test still expecting viewer 0.86.3; corrected to 0.86.4 and the complete gate rerun passed.
- VSIX version, ZIP integrity and isolated module/tokenizer/WASM checks passed.
- Windows PowerShell parsing and Inno Setup compilation passed; EXE not executed or independently extracted.
- macOS ZIP integrity and all three embedded VSIX byte comparisons passed.
- Superseded core 2.2.0 installers removed after verification; independent capability packages preserved.
- Installed VS Code reproduction with the user's document and clean-Mac acceptance remain open.
- No installation, provider call or hosted-service deployment.

## Artifacts

| File | Bytes | SHA-256 |
|---|---:|---|
| `release/editorlm-2.2.1.vsix` | 19858361 | `8e09e421dd5d9c71e772a26a7bf7ee1cd86a3812945d71cd940f0c7867ecb469` |
| `release/EditorLM-Setup-2.2.1.exe` | 31569068 | `ef7d82ef36140607e57860834c718f6c303620d66dd663c3c6bbccd68968a850` |
| `release/EditorLM-Setup-2.2.1-macOS.zip` | 31686367 | `017a1abb4dd4f935d897cc5cd6bb0466df249baa5e4876b90fe2dd43f89f6fd9` |
| `release/office-viewer/editorlm-office-0.86.4.vsix` | 5404033 | `00002e5fcb7ed543a966673c5d9b7c3cb032e134f612dcdc874314fa8cf2bcdd` |

Next: install 2.2.1 and reopen the affected Word document in EditorLM.
