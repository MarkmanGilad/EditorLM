> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Stage 20 — Managed local operations through MCP

**Status:** **Delivered.** Every managed local operation is exposed as a task-level MCP tool routed through the authenticated workspace-bound bridge, and the protected tool guide contains no direct `.editorlm/tools/` invocation, meeting this stage's completion criterion. Installed-VSIX acceptance evidence is not recorded; see [Release Readiness](../Operations/Release_Readiness.md).

## Decision

Replace agent-initiated execution of EditorLM-managed Python scripts with a small, task-level MCP interface. The MCP server remains a separate local process and reaches the VS Code extension through the existing authenticated, workspace-bound bridge. The extension is the only component that launches the private runtime.

Python remains the implementation layer. It is not an agent-facing interface, and no MCP tool is created merely because a Python file exists.

## Why this change

The current protected tool guide documents direct invocations of scripts under `.editorlm/tools/`. That lets an agent choose a runtime, construct arguments, and sequence stateful operations itself. This is particularly unsafe for OCR: preparation, targeted review, correction submission, and canonical publication are distinct states, and publication must not be possible while review work remains unresolved.

The new boundary gives the agent stable, meaningful operations; centralizes path, input, state, and runtime validation; and permits later implementation changes without changing the agent contract.

## Scope

Add these MCP operations. `editorlm_open_project_file` already exists and remains the general project-file opening operation.

| MCP tool | Responsibility | Internal implementation |
| --- | --- | --- |
| `editorlm_extract_source` | Extract one approved supported source, including local static HTML. | Select `extract-source.py` or `extract-html.py`; do not expose that choice. |
| `editorlm_get_source_processing_status` | Read the per-source processing state and the actionable source inventory without loading source text. | Extension-host source discovery plus the existing registry/readiness logic. |
| `editorlm_start_source_ocr` | Start conventional OCR or prepare a specified page set for Agent Vision. | `ocr-source.py` in its start/preparation mode. |
| `editorlm_get_source_review_queue` | Return only pages whose review is still required. | Read and validate OCR state. |
| `editorlm_get_source_unresolved_pages` | Return only completed pages marked unresolved, for the user-decision workflow. | Read validated completed OCR state; never return a stale review queue. |
| `editorlm_open_source_page` | Open one exact original PDF page when the user asks to view it. | Existing validated PDF-page navigation and custom viewer. |
| `editorlm_get_rendered_source_page` | Return one queued OCR page image directly to the agent for visual verification. | Validated local OCR manifest and rendered PNG; no user-visible PDF. |
| `editorlm_submit_source_page_review` | Submit a corrected or complete transcription for one queued page. | `ocr-source.py` correction/state update path. |
| `editorlm_complete_source_review` | Validate the review state and publish canonical processed text. | `ocr-source.py --complete-review` equivalent. |
| `editorlm_build_evidence_pdf` | Build an evidence PDF from an approved, bounded page selection. | `build-evidence-pdf.py`. |
| `editorlm_finalize_document` | Produce HTML or PDF from a Markdown work product. | `finalize-document.py`. |
| `editorlm_finalize_word` | Produce a DOCX, including template and Hebrew/RTL support. | `finalize-word.py`, which may invoke `build_hebrew_docx.py`. |

`editorlm_get_source_processing_status` must distinguish registered, automatically processed direct-text, extractable, OCR-required, awaiting review, canonically complete, unsupported, excluded, and incorrectly placed sources. It returns identifiers, paths, state, and next permitted action only; it does not return source text.

`editorlm_open_source_page` accepts a canonical PDF source path and a one-based page number, reuses the existing page-target validation, and opens only that page in the EditorLM PDF viewer. It is not a general file browser and does not expose arbitrary workspace paths. `editorlm_get_rendered_source_page` is the agent-review path: it reads one manifest-recorded PNG, bounds its transfer size, and returns it as MCP image content without opening a user interface. Images and non-paginated files continue to use `editorlm_open_project_file`.

`build_hebrew_docx.py` is an internal renderer for `editorlm_finalize_word`, and `project_layout.py` is an internal validation library. Neither receives an MCP schema. Existing project/embedding status, embedding, semantic retrieval, impairment-schedule, managed-guidance, and general file-opening tools are unchanged and must not be duplicated.

## Contract rules

Every new tool must:

- accept workspace-relative identifiers or paths only; the extension resolves and validates them beneath the active workspace;
- use schemas with bounded strings, arrays, page ranges, and output formats; reject unknown properties;
- return structured, task-level results, including source identity, produced project-relative paths, state, and any next permitted operation;
- use coded, safe errors without command lines, credentials, machine paths, document content, or Python tracebacks;
- preserve originals and make no state change before all validation has succeeded; and
- open a created output only through the existing `editorlm_open_project_file` flow when an open action is requested or required by the calling workflow.

### OCR state machine

The OCR tools must enforce this order:

```text
registered source
  -> start OCR / prepare Agent Vision pages
  -> review queue
  -> page-review submissions (zero or more)
  -> complete review
  -> canonical processed source
```

`editorlm_get_source_review_queue` never returns pages that do not need review, including after a page submission. `editorlm_get_source_unresolved_pages` is deliberately separate: after publication it returns only durable `unresolved` outcomes, not the stale pre-publication queue. `editorlm_submit_source_page_review` accepts only a page currently present in that queue. `editorlm_complete_source_review` must fail closed if the source is not in an eligible state, a required manifest is missing or invalid, or any queued page remains unresolved. It must not publish partial or inferred canonical text.

## Private-runtime requirement

This is a separate acceptance requirement, not merely an implementation detail.

1. The extension resolves the packaged/private EditorLM runtime by absolute path and launches managed scripts only through that path.
2. Before reading or writing any project file, every managed script verifies that its executable and expected EditorLM runtime/version match the launch contract.
3. A script started by another interpreter terminates with the stable `wrong_runtime` code and makes no project change.
4. Scripts do not re-exec themselves. The MCP/extension boundary owns runtime selection and launch; configuration errors fail closed and visibly.
5. Dependency errors distinguish a genuinely incomplete private runtime from `wrong_runtime`; an accidentally selected system Python must never be reported as a missing private dependency.

Define one shared, tested runtime-verification helper used by every managed script. Its expected runtime marker/version and error taxonomy are supplied by the trusted launcher, not inferred from ambient `PATH` or environment variables.

## Architecture and implementation sequence

1. Define TypeScript request/result contracts, coded errors, size limits, and the OCR state model. Reuse the existing `EmbeddingBridgeError`-style error transport or extract a neutral bridge-error type where appropriate.
2. Add a typed local-operation service in the extension host. It validates workspace scope and product policy, resolves the private runtime and installed managed scripts, invokes them without a shell, captures bounded structured output, and maps failures to safe codes.
3. Extend `src/integrations/editorLmBridge.ts` with one bridge method per task-level operation. Require the existing bridge secret and exact active-workspace match before dispatch.
4. Extend `src/mcp/bridgeClient.ts` with matching typed bridge calls. Do not let the MCP process discover runtimes, access account credentials, or construct Python commands.
5. Add MCP schemas and dispatch in `src/mcp/server.ts`. Keep schemas purpose-based and include only inputs an agent may safely choose.
6. Add the ten names to `editorLmMcpTools` in `src/integrations/codexMcpConfig.ts`, so installation consent provisions the known scoped tool set. Implement the status operation from the existing source inventory, processing registry, and corpus-readiness data; reuse the existing PDF-page navigation for the page-opening operation. Update registration tests accordingly.
7. Refactor the seven managed scripts to use the shared runtime guard and machine-readable result/error protocol. Keep `project_layout.py` internal. Preserve the scripts' existing format behavior and project artifact formats unless a contract change is explicitly approved.
8. Replace direct-script sections in `gateway/skill-service/tool-guide/TOOL_GUIDE.md` and managed workflow references with the new MCP operations. Remove agent-facing private-runtime commands only after installed MCP parity passes.
9. Migrate in a compatibility release: new MCP tools first, direct commands deprecated but still operational only for a bounded transition if required by existing projects, then removed from guidance and finally disabled after telemetry-free installed acceptance testing.

## Required tests and acceptance checks

- MCP initialization lists exactly the existing tools plus these ten, with no internal-script tools.
- Source-processing status returns correct actionable states without returning source contents. Exact PDF page opening rejects paths outside canonical sources and page numbers outside the document bounds.
- Each schema rejects traversal, absolute paths, unexpected fields, unsupported formats, oversized inputs, and invalid page ranges before a script is started.
- Bridge requests fail for a bad secret, inactive extension, or workspace mismatch.
- The extension invokes the exact private runtime by absolute path; a system-Python invocation of every managed script returns `wrong_runtime`, leaves no output or state mutation, and does not re-execute.
- Source extraction covers every currently supported type and preserves the existing registry, processed-text, location-map, and source-preservation guarantees.
- OCR tests cover empty/selectable/scanned inputs, Agent Vision preparation, queue filtering, invalid and duplicate page submissions, incomplete review rejection, manifest rejection, successful canonical publication, and idempotent retry behavior.
- Evidence-PDF tests prove that only approved original pages in the submitted bounded selection appear, with the expected manifest and no source mutation.
- HTML/PDF/DOCX finalization tests cover valid work-file inputs, output location restrictions, template selection, Hebrew/RTL fallback, renderer failures, and optional opening through `editorlm_open_project_file`.
- Installed VSIX acceptance verifies consent/registration, private-runtime discovery, no visible terminal window, safe user-facing errors, clean upgrades, removal of the MCP section, and old-project behavior.

## Non-goals

- Do not turn arbitrary Python execution into an MCP tool.
- Do not expose `build_hebrew_docx.py`, `project_layout.py`, runtime paths, or command-line construction to the agent.
- Do not change the current embedding, retrieval, schedule, skill, workflow, tool-guide, or file-opening contracts except where registration and documentation must acknowledge the expanded tool list.
- Do not use automatic script self-relaunch as runtime recovery.

## Completion criteria

The migration is complete only when managed skills instruct the agent exclusively through the task-level MCP tools, all ten operations work in an installed extension against a real initialized project, direct agent-side Python invocation is no longer documented or required, and wrong-runtime attempts fail before any project mutation.
