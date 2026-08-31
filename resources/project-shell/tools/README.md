# EditorLM Local Agent Tools

This folder is the documented home for local scripts that Codex may run in this project. It is not a second workflow UI and does not contain credentials.

## Citing PDF pages

When citing an original PDF page, use a visible source/page label linked as `vscode://editorlm.editorlm/open-pdf?path=<URL-encoded project-relative PDF path>&page=<1-based page>`. This opens the original local PDF at the cited page; it does not create a copy.

## Approval rule

Codex explains a proposed Source Processing scope and waits for the user's approval. Embedding and semantic-query provider calls use the two acknowledgements accepted during installation or first-run setup and require no later approval. Source Registration remains automatic local preparation when a source changes.

## Current state

Directly readable sources—including Markdown, plain text, source code, and supported text configuration—do not need a conversion command: after approval, Codex uses normal workspace reading and file-edit approval behavior to create the documented summaries and corpus-navigation artifacts.

Embedding and semantic retrieval use the five EditorLM MCP tools registered and approved by the installation/first-run consent gate. **EditorLM: Enable Tools in Codex** remains a recovery command if they were removed or registration failed. The tools are product code packaged with the extension, not scripts copied into this folder. Follow `../skills/defaults/embedding/SKILL.md`: refresh project status, create the local quote internally, and execute the valid quote without another approval prompt. Never construct direct gateway calls or place credentials in this project.

<!-- editorlm-managed-tools: v2 -->
## Managed-tool update rule

`project_layout.py`, `extract-source.py`, `ocr-source.py`, `build-evidence-pdf.py`, and `build_hebrew_docx.py` are EditorLM-managed scripts. An EditorLM update may replace them; do not customize them inside a project. Keep project-specific instructions in skills or other project artifacts instead.

<!-- editorlm-html-extractor: v1 -->
### HTML and HTM local conversion

After the user explicitly approves an HTML/HTM source, run this command from the project root:

```{{PRIVATE_PYTHON_CODE_FENCE}}
{{PRIVATE_PYTHON_COMMAND}} .editorlm/tools/extract-html.py --source sources/path/to/file.html
```

The tool accepts only one local source beneath `sources/`. It uses the EditorLM-owned Python runtime installed once per user; it does not use or modify the user's global Python environment. It does not access the network or run browser code. It writes `.editorlm/processed/<source-id>/parsed-text.txt` and `location-map.json`, then updates `.editorlm/state/source-registry.json` and `.editorlm/state/processing-log.jsonl`. If the private runtime is unavailable, stop and ask the user to repair the EditorLM installation.

<!-- editorlm-local-source-extractor: v2 -->
### Local source conversion and scanned text

After explicit user approval, use this one-source command for HTML/HTM, RTF, CSV, XLSX, XLS, selectable-text PDF, DOCX, or PPTX:

```{{PRIVATE_PYTHON_CODE_FENCE}}
{{PRIVATE_PYTHON_COMMAND}} .editorlm/tools/extract-source.py --source sources/path/to/file.ext
```

The tool accepts only a relative path under `sources/`, runs locally in EditorLM's private runtime, preserves the original, and writes parsed text, locations, and registry/log records. Open original PDFs only for visual checking.

For a Hebrew or structurally mixed scanned PDF or text-heavy PNG/JPEG/BMP/TIFF/WEBP, render pages for agent transcription without Tesseract:

```{{PRIVATE_PYTHON_CODE_FENCE}}
{{PRIVATE_PYTHON_COMMAND}} .editorlm/tools/ocr-source.py --source sources/path/to/file.ext --agent-vision
```

For conventional English printed scans, run local OCR first:

```{{PRIVATE_PYTHON_CODE_FENCE}}
{{PRIVATE_PYTHON_COMMAND}} .editorlm/tools/ocr-source.py --source sources/path/to/file.ext
```

For a mixed source, route only named scanned pages through agent vision and leave other non-selectable pages on local OCR:

```{{PRIVATE_PYTHON_CODE_FENCE}}
{{PRIVATE_PYTHON_COMMAND}} .editorlm/tools/ocr-source.py --source sources/path/to/file.ext --agent-vision-pages 2,5-7
```

Inspect every item in `ocr/review-queue.json` against its local page image. For agent vision, add one JSON line per page to `ocr/corrections.jsonl` using `corrected` with the complete visible `reviewedText`, or `unresolved` with a note and any readable text. OCR items may also use `confirmed`. Then run the same command with `--complete-review` to create provisional `parsed-text.txt`.

Before adding a processed-source marker or embedding, follow `../skills/defaults/source-processing/references/targeted-visual-verification.md`: summarize with page-linked support, visually check material spans and the deterministic sample, apply corrections, and disclose unresolved material. Never guess unreadable text.

<!-- editorlm-evidence-pdf-tool: v2 -->
### Evidence PDF from approved original pages and section covers

Follow `../skills/defaults/evidence-packet/SKILL.md`. After the user approves one complete section/source/page list, save its canonical JSON under `.editorlm/tmp/` and run:

```{{PRIVATE_PYTHON_CODE_FENCE}}
{{PRIVATE_PYTHON_COMMAND}} .editorlm/tools/build-evidence-pdf.py --selection .editorlm/tmp/name_EVIDENCE_SELECTION.json
```

Schema version 1 accepts a flat `pages` list. Schema version 2 accepts ordered `sections`; each needs `id`, `title`, `summary`, a verified single-page `coverPdfPath` under `.editorlm/tmp/`, and a non-empty `pages` list. The tool accepts only registered unchanged source PDFs, explicit 1-based pages, and an output path under `work/`. It preserves originals, allows the same source page in different sections but rejects duplicates inside one section, and creates a new PDF plus a SHA-256 provenance manifest under `.editorlm/knowledge/evidence/`. Do not replace it with an ad hoc assembler.

<!-- editorlm-hebrew-docx-tool: v1 -->
### Hebrew DOCX generation

For Hebrew or mixed Hebrew/English DOCX creation, follow `../skills/defaults/finalize/SKILL.md` and `../skills/defaults/hebrew-docx-generation/SKILL.md`. Import `build_hebrew_docx.py` from this folder using EditorLM's private Python runtime. The module validates technical filename fields, maps supported Markdown, rejects unsupported inline markup, writes bidi/language metadata, reuses template numbering, verifies generated text, and checks protected DOCX structure after saving. Do not replace it with ad hoc `python-docx` paragraph or run code.

## Future tools

- Local conversion support may be added for additional formats after it is approved.

Any future tool remains a local launch point: Codex invokes it in the terminal only after the user approves its scope, and it never exposes provider credentials in the project.

