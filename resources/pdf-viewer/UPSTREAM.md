# Embedded PDF viewer

This directory contains the viewer assets from `mathematic.vscode-pdf` 0.1.11,
copyright Mathematic, Inc., distributed under the Apache License 2.0 in
`LICENSE.txt`. Upstream: https://github.com/mathematic-inc/vscode-pdf

EditorLM changes `assets/main.mjs` to wait for PDF.js page creation and accept an
explicit initial-page value or `goToPage` message. It reports the applied page
back to the TypeScript provider. Fragment handling remains only as an upstream
compatibility fallback; EditorLM exact-page links do not depend on it.
The TypeScript custom-editor integration is implemented by EditorLM.

The worker in `assets/pdf.js/build/pdf.worker.mjs` preserves EditorLM evidence
annotations, including `/open-slide`. Retain the allowlist and full query string
when updating PDF.js. The host validates the project, source and location
before navigation. See `scripts/test-pdf-evidence-click.cjs`.
