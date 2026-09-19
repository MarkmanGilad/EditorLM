> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.0.27: reliable Markdown save controls

The maintained RTF editor is updated to 3.3.3. The toolbar now has a visible Save button, and Ctrl+S/Cmd+S is handled using the physical KeyS code as well as the logical key, including Hebrew keyboard layouts.

Manual and blur-triggered save requests now use VS Code's `workspace.save(document.uri)` lifecycle. The provider updates the custom document before saving; VS Code invokes `saveCustomDocument` and owns clearing the dirty indicator. Previously direct disk writes from the blur path could leave a stale dirty dot. Disk-write failures are propagated, so a failed save cannot be reported as successful; retries use the retained host content. Intentionally deleting the document contents is permitted after a real edit. An unedited document is still protected from blur-triggered rewriting.

Tests cover provider save ordering, manual and blur saves, dirty state retained on error and successful retry; browser tests cover the toolbar, a Hebrew-layout Ctrl+S event, no save from unedited navigation, and preservation of links through three round trips across eight local documents. The browser harness does not write those documents. The editor VSIX passed isolated packaging checks and was installed into the named local EditorLM profile; the existing window was not reloaded and open user documents were not modified by installation.

For an already open editor, use File > Save All before reloading the window. After reload, use the Save button or Ctrl+S. An existing 2.0.26 installation can receive this fix by updating only the RTF VSIX; the 2.0.27 full installer bundles the same editor for new installations. RTF 3.3.2 is retained as an independently versioned package for prior installer compatibility.

Full core release results and package hashes are recorded below. Interactive verification in the user's currently open VS Code window remains separate from the automated provider/browser checks.

## Final verification

The full core suite passed: 490 tests, 488 passed, zero failures and two installed-Word tests skipped. The RTF provider lifecycle and browser regressions passed, including visible Save button inspection on a synthetic Hebrew document. Publication preflight, isolated package/module verification, PowerShell parsing and Inno compilation passed. The final EXE is 2.0.27.

SHA-256:

- `editorlm-2.0.27.vsix`: `10463a3c588851b7a5e9ef50e1dd2e1c8afe980e8d296bea3d3533625d016859`
- `EditorLM-Setup-2.0.27.exe`: `fc37f14cc87f8d6d3f3b6f470dc177ea10d35fbcd23545d556da35021752202a`
- `editorlm-rtf-3.3.3.vsix`: `6d1a0e8180016a0b38654fda62e7a29d492dd50dfb1cf2060ee197b5d236d3e1`
