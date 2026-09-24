> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# RTF editor caret direction verification

Status: source fix verified locally on Windows, including a VS Code Extension Development Host limited to the user-requested fee-refund project. Not packaged, globally installed, or published. The installed RTF editor remains 3.3.5. No version bump is made until a new VSIX is built.

## Reproduction and fix

The installed editor displayed a Hebrew numbered paragraph's Home caret at its left edge, although subsequent selection began at the first Hebrew letter on the right. A separate synthetic document confirmed that typing after Home inserted at the logical beginning. Manual RTL did not correct the displayed caret. Consistently reversed left/right arrows were not reproduced; the evidence supports a caret-rendering problem rather than reversing arrow bindings.

The maintained editor stylesheet applied `unicode-bidi: plaintext` to blocks with explicit `dir="rtl"` and `dir="ltr"`. This lets first-strong-character inference override the selected paragraph direction. The fix changes only those two declarations to `unicode-bidi: isolate`, retaining the existing automatic/manual direction selection, alignment, and native keyboard handling.

A controlled comparison used the same compiled editor with the original and changed stylesheets. In the original numbered Hebrew paragraph, Home painted the caret on the left and End on the right. With the fix, Home painted it on the right and End on the left. An automatic RTL paragraph starting with `ABC` also failed the visual-order assertion with the original CSS and passed with the fix.

The initial test also observed the existing delayed direction update during content loading. Waiting for that update resolved the observation; no loading-code defect or loading-code change is claimed.

## Validation

- `node scripts/test-rtf-editor.cjs vendor/rtf-markdown-editor`: passes, compiling and running the actual editor bundle in locally installed Edge through the existing Puppeteer harness. Includes original link/save checks and the new `scripts/test-rtf-direction.cjs` suite.
- Hebrew paragraphs and numbered items: Home/End positions, insertion at the beginning, left/right movement, and inspected screenshots of the painted caret.
- English paragraphs and numbered items in both initially RTL and initially LTR documents: left/right, Shift+Right, Home/End, insertion at both ends, and Backspace. LTR initialization uses a fresh editor instance, not only a direction toggle.
- Mixed Hebrew/English/numbers: automatic RTL order and manual LTR/RTL direction cycling.
- `node scripts/test-rtf-save.cjs vendor/rtf-markdown-editor`: explicit/blur save, dirty-state preservation on error, and retry pass.
- `npm run compile`: passes.

Local screenshots and test output are retained under `output/rtl-caret-verification/` (not committed). No user document was modified by the fix or tests.

## Isolated VS Code trial

At the user's request, the maintained extension was bundled into `output/rtl-caret-verification/development-extension/` and loaded with `--extensionDevelopmentPath` in `Fee-Refund-RTL-Test.code-workspace`. That workspace contains only the requested fee-refund project. The regular project windows remain on the installed 3.3.5 extension; its original `plaintext` stylesheet declarations were checked unchanged. The development window loads the corrected bundle directly, without replacing any globally installed extension or building a VSIX.

Native Windows UI verification in that development window confirmed Home paints the caret on the right of a Hebrew list paragraph and End on the left. Testing used the existing synthetic temporary Markdown file. General installed-package verification and macOS checks remain pending. The development host logged a Bluebird/Mammoth `navigator` deprecation warning; it did not prevent Markdown editing, and import/conversion functionality was not part of this trial.

Release verification: `npm run package:release` passed 922 Node tests, zero failures and four conditional skips. The native packaged-extension check opened editor 3.3.6 in VS Code and verified Word DOT rejection plus hidden traceback logging. Both platform installers carry the same verified 2.5.20 VSIX. Published privately at https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.5.20. The separate project-root/PDF-link diagnosis is outside this patch; native macOS and clean Windows installer acceptance remain unperformed.
