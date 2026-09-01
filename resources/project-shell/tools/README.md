# EditorLM Tools

Use these product tools; do not edit their scripts or make direct gateway calls. **EditorLM: Enable Tools in Codex** restores MCP tools when needed.

## MCP tools

| Tool | Use | Approval |
| --- | --- | --- |
| `editorlm_project_status` | Check source and embedding readiness. | None |
| `editorlm_quote_embedding` | Prepare embedding for ready sources. | Installation consent |
| `editorlm_embed_sources` | Embed the quoted sources. | Installation consent |
| `editorlm_embedding_status` | Check embedding status and stale sources. | None |
| `semantic_search_sources` | Find relevant source passages. Verify results in originals. | Installation consent |
| `search_impairment_schedule` | Search the managed impairment schedule. | None |
| `editorlm_open_project_file` | Open an explicitly requested project file; Markdown opens in preview. | None |

Open each file created or updated under `work/` with `editorlm_open_project_file`; this automatic rule does not apply to other files. The tool may open a summary or other project file when the user asks.

## Local scripts

| Script | Use | Approval |
| --- | --- | --- |
| `extract-source.py` | Convert one approved HTML/HTM, RTF, CSV, XLS/XLSX, selectable PDF, DOCX, or PPTX source. | Source Processing scope |
| `extract-html.py` | Convert one approved static HTML/HTM source. | Source Processing scope |
| `ocr-source.py` | Read a scanned or image source with OCR or agent vision. | Source Processing scope |
| `build-evidence-pdf.py` | Build an evidence PDF from approved original pages. | Approved page list |
| `build_hebrew_docx.py` | Create a Hebrew or mixed-language DOCX. | User request |
| `finalize-word.py` | Create a DOCX through local Word, or use the Hebrew DOCX fallback. | Finalize request |
| `finalize-document.py` | Use managed Pandoc to create HTML or PDF from a Markdown working document. | Finalize request |

<!-- editorlm-managed-tools: v2 -->
## Managed-tool update rule

EditorLM updates may replace these scripts. Do not customize them inside a project; keep project-specific instructions in skills or work files.

## Conversion

Directly readable Markdown, plain text, source code, and supported text configuration need no script. For a supported file, run one approved conversion from the project root:

<!-- editorlm-html-extractor: v1 -->
```{{PRIVATE_PYTHON_CODE_FENCE}}
{{PRIVATE_PYTHON_COMMAND}} .editorlm/tools/extract-html.py --source sources/path/to/file.html
```

<!-- editorlm-local-source-extractor: v2 -->
```{{PRIVATE_PYTHON_CODE_FENCE}}
{{PRIVATE_PYTHON_COMMAND}} .editorlm/tools/extract-source.py --source sources/path/to/file.ext
```

For a conventional English scan, run OCR first. For Hebrew, mixed-language, or named pages that need visual transcription, use agent vision:

```{{PRIVATE_PYTHON_CODE_FENCE}}
{{PRIVATE_PYTHON_COMMAND}} .editorlm/tools/ocr-source.py --source sources/path/to/file.ext
{{PRIVATE_PYTHON_COMMAND}} .editorlm/tools/ocr-source.py --source sources/path/to/file.ext --agent-vision-pages 2,5-7
```

Use `ocr/review-queue.json`, `ocr/corrections.jsonl`, and `--complete-review` as required by [Source Processing](../skills/defaults/source-processing/SKILL.md). Never guess unreadable text.

<!-- editorlm-evidence-pdf-tool: v2 -->
## Evidence PDF

Follow [Evidence Packet](../skills/defaults/evidence-packet/SKILL.md). Save the approved selection under `.editorlm/tmp/`, then run:

```{{PRIVATE_PYTHON_CODE_FENCE}}
{{PRIVATE_PYTHON_COMMAND}} .editorlm/tools/build-evidence-pdf.py --selection .editorlm/tmp/name_EVIDENCE_SELECTION.json
```

<!-- editorlm-hebrew-docx-tool: v1 -->
## Hebrew DOCX

Follow [Finalize](../skills/defaults/finalize/SKILL.md) and its [Hebrew DOCX reference](../skills/defaults/finalize/references/hebrew-docx.md). Do not replace `build_hebrew_docx.py` with ad hoc `python-docx` code.

## Word DOCX

For Markdown or HTML under `work/`, use `finalize-word.py`. It converts Markdown to local HTML without AI, saves the DOCX beside the source by default, and leaves a tool-owned Word window open unless asked otherwise. Hebrew/RTL output selects the managed DOTX template; when several DOTX templates are eligible, present their filenames for the user to choose. Use `--open-in vscode` for the existing VS Code viewer or `--open-in none` to close Word.

## HTML and PDF

Follow [Finalize](../skills/defaults/finalize/SKILL.md). Generate an HTML or PDF copy from Markdown under `work/`:

```{{PRIVATE_PYTHON_CODE_FENCE}}
{{PRIVATE_PYTHON_COMMAND}} .editorlm/tools/finalize-document.py --source work/document.md --output work/document.html --format html
{{PRIVATE_PYTHON_COMMAND}} .editorlm/tools/finalize-document.py --source work/document.md --output work/document.pdf --format pdf
```

Pandoc converts Markdown to HTML with EditorLM's language and RTL template. PDF uses that HTML with the installed LibreOffice renderer. The script accepts only Markdown inputs and outputs under `work/`.

## PDF links

Link an original PDF page as `vscode://editorlm.editorlm/open-pdf?path=<URL-encoded project-relative PDF path>&page=<1-based page>`.
