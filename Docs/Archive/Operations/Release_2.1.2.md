> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.1.2 — resilient source-registry locks

An Osmo 6 source-summary update committed its registry and corpus files but left an empty lock directory when cleanup failed. OCR later produced artifacts for 111 pages, then could not register them. The unchanged lock implementation reproduced `EBUSY` on directory removal in three Dropbox-workspace runs; three control runs outside that directory passed 1,000 cycles each. This demonstrates the filesystem-race trigger, but does not identify the process holding the original handle.

Node and Python now share a 10-second grace period for recovering old empty lock directories. Recovery uses nonrecursive `rmdir`, which refuses a directory containing a newly published owner. A live owner is preserved regardless of directory age. Both implementations retry transient owner-file and directory deletion failures up to 20 times with 50 ms intervals. Exhausted cleanup does not replace the action's result or error; an empty leftover directory is recovered by later acquisition. Busy-registry timeouts have the dedicated `registry_busy` code, including Python OCR diagnostics. The generic `bridge_error` no longer claims that the extension disconnected or that reopening VS Code will solve an unknown failure.

The existing activation upgrade refreshes bundled `registry_state.py` in initialized projects before source reconciliation. Regression coverage replaces an old project helper and verifies it matches the bundled asset. Installing this release and reloading the project therefore applies both sides of the protocol; no manual script patch is required. No Osmo 6 sources, registry or processing products were edited during development, and source processing was not resumed.

This release also associates HTML/HTM with VS Code's built-in browser during project setup and refresh, preserving explicit existing editor associations. Capability packages remain at 2.1.0; no service deployment is required.

## Verification

- Focused lock tests cover old empty recovery, fresh empty protection, live-owner timeout, transient deletion retries, preserved action errors after exhausted cleanup, public errors, Python parity, and concurrent Node/Python increments without lost updates.
- The original Dropbox stress scenario passed 3,000 cycles after directory-cleanup repair. The added mixed-runtime test subsequently exposed transient owner-file deletion failure; matching retries fixed it, all nine lock tests passed, and the final release code passed another 3,000 Dropbox cycles.
- The existing RTF 3.3.3 VSIX passed its identity, license, exclusions and isolated module-load verifier. It is unchanged and reused; rebuilding that unrelated artifact requires its separate esbuild dependencies, absent from the default environment.
- Full Node suite: 565 tests, 562 passed, three optional checks skipped, zero failures. Included managed-service Python suite: all 107 tests passed using the existing development virtual environment. TypeScript compilation passed.
- Capability publication preflight, isolated VSIX module/tokenizer/WASM verification, packaged Python-helper byte comparison, packaged Node/HTML checks, Inno Setup compilation and installer PowerShell parsing passed.

## Artifacts

- `release/editorlm-2.1.2.vsix`: 19,833,846 bytes; SHA-256 `5126c9a89db5a359d33f6816b8ef407292a58f55c0764f3f210a2bf9e669cc96`.
- `release/EditorLM-Setup-2.1.2.exe`: 26,159,441 bytes; SHA-256 `c61c45aaa55c018b5a27fca00bf9152c870d399676f74bd5cfe3edf4774f194b`.
- Superseded 2.1.1 installers were removed. After the owner closed the running 2.1.0 installer, its EXE was also removed; the release root now contains only the verified 2.1.2 installer pair. Published capability packages are retained.

Next user action: review the change, install 2.1.2, reload Osmo 6, and inspect source status before resuming the approved work from existing OCR products. Installing the release is not verification that the 111-page OCR review or embedding is complete.
