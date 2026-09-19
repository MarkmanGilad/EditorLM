> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release 2.2.3

- Date: 2026-09-10.
- Fix: medical capability setup installed the impairment schedule internally but did not publish it as a project source.
- Successful setup now requires publication and local registration under `sources/regulations/DisabilityStatue.html`. Opening an initialized project also repairs the missing source, using the installed medical capability and trusted signed identity.
- Verify the installed bytes against the signed digest before publication. Keep the internal copy for the existing regulation tool.
- Preserve every existing source. If the conventional name contains different bytes, use a deterministic digest-qualified filename; never replace either existing file. Repeated and concurrent publication is idempotent.
- Registration uses the existing registry and Corpus Map path, including the verified managed-source summary waiver. It does not convert HTML, declare processing complete, or embed automatically during installation.
- No server deployment or capability-package update required. Office Viewer remains 0.86.4.
- No installation or changes to the user's Osmo projects performed by the agent. User acceptance remains pending.

## Verification

- TypeScript compilation and 14 focused capability/source tests passed.
- Coverage: fresh/existing setup, concurrent and repeated publication, preserved source bytes, collision handling, disabled capability, invalid signature identity, altered installed bytes, and failed-registration retry before setup completion.
- A separate scratch project using the installed 2,636,854-byte schedule and signed 2.1.0 identity published and registered successfully; summary waiver recorded, processing incomplete, no embeddings. Osmo 8 was not changed.
- The sandbox run failed only three Windows DPAPI tests; the normal-user release gate subsequently passed outside the sandbox.
- Full offline gate: 587 Node tests, 583 passed, 4 optional skips, no failures; TypeScript compilation passed.
- VSIX ZIP integrity, isolated module loading and tokenizer/WASM checks passed.
- Windows installer PowerShell parsing and Inno compilation passed. macOS ZIP integrity, all three bundled VSIX bytes and installer script verified. Installers were not executed; clean-machine acceptance remains pending.
- Superseded 2.2.2 VSIX and macOS ZIP removed after verification. The old Windows EXE could not be removed because another process holds it open; it remains until that process closes. Independently versioned packages retained.

## Artifacts

- `release/editorlm-2.2.3.vsix`
- `release/EditorLM-Setup-2.2.3.exe`
- `release/EditorLM-Setup-2.2.3-macOS.zip`

Next: install 2.2.3, reopen Osmo 8, and confirm the regulations appear under `sources/regulations` and in the local source registry.

## Artifact hashes

| File | Bytes | SHA-256 |
|---|---:|---|
| `editorlm-2.2.3.vsix` | 19860585 | `3d494c850ddeffc919ded747669b6e0d74d1d035dc4013b9f0967afc6e20da4e` |
| `EditorLM-Setup-2.2.3.exe` | 31572158 | `9ce556eaee30a9acf27d0239de2e9e2a6176b96b097c3a70d1931f48d9201a2b` |
| `EditorLM-Setup-2.2.3-macOS.zip` | 31688727 | `fb608d8a5bb2ed55629a50c4f4398986d738e819a80a30d170e86bb2dde7e2ad` |
