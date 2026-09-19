> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.2.0

- Date: 2026-09-10.
- Requested version: 2.2; package version: 2.2.0.
- Change: medical gap review explicitly proposes the missing impairment summary. “No additions, continue” approves that named proposal; explicit alternative writing requests remain valid.
- Managed guidance: catalog 55, workflow 1.0.14, evidence review 1.0.13; minimum client 2.1.11 unchanged.
- Hosted skill bodies are excluded from the VSIX. This packaging does not deploy catalog 55.

## Verification

- Reused RTF 3.3.5 and Office 0.86.3 after matching the verified 2.1.10 hashes.
- Offline `package:vsix`: TypeScript build passed; 582 Node tests (578 passed, 4 optional skips), including 112 passing Python service tests.
- Initial sandbox run: three Windows DPAPI failures. Full rerun outside the sandbox passed.
- VSIX: version, ZIP integrity, isolated module load and tokenizer/WASM checks passed.
- Windows: PowerShell parsing and Inno Setup compilation passed; EXE not executed or independently extracted.
- macOS: ZIP integrity and all three embedded VSIX byte comparisons passed; no clean-Mac install.
- Superseded 2.1.11 installers removed after verification; independently versioned capability packages preserved.
- No active installation, hosted deployment or behavioral acceptance run.
- Behavioral scenarios: [Workflow Approval Boundaries](../Document_plan/implementation/09_Workflow_Approval_Boundaries.md).

## Artifacts

| File | Bytes | SHA-256 |
|---|---:|---|
| `release/editorlm-2.2.0.vsix` | 19858362 | `94e6de774fee0ea3657f7e553930601037fd3a7620cf5f7c758d6ffacff3467e` |
| `release/EditorLM-Setup-2.2.0.exe` | 31570397 | `75b9dc03d043a7816721e74211f2dfea05d2224e5771b8056fa67fe83b5f295a` |
| `release/EditorLM-Setup-2.2.0-macOS.zip` | 31686309 | `27ddeddd61b680ccc25409a1837ae4387a7dbbf0a796d391e83127ace4c844b9` |

Next: deploy managed catalog 55, then repeat the medical continuation scenario in a dedicated test project.
