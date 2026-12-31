# Embedded PDF viewer

This directory contains the viewer assets from `mathematic.vscode-pdf` 0.2.7,
copyright Mathematic, Inc., distributed under the Apache License 2.0 in
`LICENSE.txt`. Upstream: https://github.com/mathematic-inc/vscode-pdf

The source is [revision f0ce7755](https://github.com/mathematic-inc/vscode-pdf/tree/f0ce77559cb17aae6c1e502dda8f77f60d3fe701)
with PDF.js 6.5.438. Copy `assets/pdf.js/` without source maps. Keep the
local licenses (trim trailing spaces on generated comments and license lines),
`main.mjs`, `pdfReadingTags.mjs` and `readingTags.mjs`.
Resolve WASM, worker modules, fonts and localization from the extension.

The upstream link service now acquires the VS Code API. The editor allows one
acquisition per webview. In `web/viewer.mjs` export that single instance as
`editorlmHost` for both the upstream service and `assets/main.mjs`.
In `build/pdf.mjs` bind the evidence data attribute from the worker before
ordinary URLs. Keep the evidence handler in capture phase.

EditorLM changes `assets/main.mjs` to wait for PDF.js page creation and accept an
explicit initial-page value or `goToPage` message. It reports the applied page
back to the TypeScript provider. Fragment handling remains only as an upstream
compatibility fallback; EditorLM exact-page links do not depend on it.
The TypeScript custom-editor integration is implemented by EditorLM.

The worker in `assets/pdf.js/build/pdf.worker.mjs` preserves EditorLM evidence
annotations, including `/open-slide`. Retain the allowlist and full query string
when updating PDF.js. The host validates the project, source and location
before navigation. After compiling, run `scripts/test-pdf-evidence-click.cjs`
with a test PDF and its expected evidence URI. This exercises the real provider
HTML, a single webview API, the CSP, a reload and browser print forwarding.
Exercise Hebrew text and scanned pages with `scripts/test-reading-tags.cjs`.
The public PDF.js event interface uses `on` and `off`. Keep scanned words
mounted through redundant canvas draws while the text layer stays empty.
