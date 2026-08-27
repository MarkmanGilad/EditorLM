# Embedded PDF viewer

This directory contains the viewer assets from `mathematic.vscode-pdf` 0.1.11,
copyright Mathematic, Inc., distributed under the Apache License 2.0 in
`LICENSE.txt`. Upstream: https://github.com/mathematic-inc/vscode-pdf

EditorLM adds one functional change in `assets/main.mjs`: it waits for PDF.js
to finish creating its pages before applying an incoming `#page=N` fragment.
The TypeScript custom-editor integration is implemented by EditorLM.
