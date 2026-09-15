#!/usr/bin/env node
import * as path from "node:path";
import * as readline from "node:readline";
import * as fs from "node:fs";
import { randomUUID } from "node:crypto";

import { EmbeddingBridgeError, EditorLmEmbeddingService } from "../embedding/embeddingService.js";
import { sameWorkspace } from "../shared/workspaceIdentity.js";
import { LocalExtensionBridgeClient } from "./bridgeClient.js";
import { clientVersion } from "../core/clientVersion.js";
import { publicError } from "../shared/publicError.js";
import { renderedMcpResult, renderedToolArguments, type RenderedSourcePage } from "../tools/renderedSourcePage.js";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
}

interface ToolCall {
  name?: string;
  arguments?: Record<string, unknown>;
}

const bridgePath = argumentValue("--bridge-registry") ?? argumentValue("--bridge");
if (!bridgePath) throw new Error("EditorLM MCP requires --bridge-registry <directory-path>.");
const registeredProjectRoot = argumentValue("--project-root");
if (registeredProjectRoot && !path.isAbsolute(registeredProjectRoot)) throw new Error("EditorLM MCP project root must be absolute.");
const defaultProjectRoot = registeredProjectRoot ? path.resolve(registeredProjectRoot) : findProjectRoot(process.cwd());
const agentHost = argumentValue("--agent-host") === "claude-code" ? "claude-code" : "codex";
const bridge = new LocalExtensionBridgeClient(path.resolve(bridgePath), agentHost);
const editorLmClientVersion = clientVersion();
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

input.on("line", (line) => {
  if (!line.trim()) return;
  void handleLine(line);
});

async function handleLine(line: string): Promise<void> {
  let request: JsonRpcRequest;
  try { request = JSON.parse(line) as JsonRpcRequest; } catch { return; }
  if (request.id === undefined || request.id === null) return;
  try {
    const result = await dispatch(request.method ?? "", request.params);
    send({ jsonrpc: "2.0", id: request.id, result });
  } catch (error) {
    const failure = publicError(error, "internal_error");
    send({ jsonrpc: "2.0", id: request.id, error: { code: -32603, message: failure.message, data: { editorlmCode: failure.code } } });
  }
}

async function dispatch(method: string, params: unknown): Promise<unknown> {
  if (method === "initialize") {
    return { protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "editorlm", version: editorLmClientVersion } };
  }
  if (method === "ping") return {};
  if (method === "editorlm/setup-check") {
    const state = await bridge.projectCapabilities(defaultProjectRoot) as { hosts?: string[]; enabled?: Record<string, unknown> };
    if (!state.hosts?.includes(agentHost) || !state.enabled?.[`provider.${agentHost}`]) throw Error("capability_provider_not_enabled");
    return { configured: true };
  }
  if (method === "tools/list") {
    let medical = false;
    try {
      const status = await bridge.projectCapabilities(defaultProjectRoot) as { enabled?: Record<string, unknown> };
      medical = Boolean(status.enabled?.["medical.il-disability"]);
    } catch { /* No matching live bridge: expose core only, never optional tools. */ }
    return { tools: tools.filter(tool => (tool as { name: string }).name !== "search_impairment_schedule" || medical) };
  }
  if (method === "tools/call") return callTool(params as ToolCall);
  throw new Error(`Unsupported MCP method: ${method}`);
}

async function callTool(call: ToolCall): Promise<unknown> {
  const args = call.arguments ?? {};
  const projectRoot = typeof args.workspace_root === "string" && args.workspace_root.trim()
    ? path.resolve(args.workspace_root)
    : defaultProjectRoot;
  if (!sameWorkspace(defaultProjectRoot, projectRoot)) {
    throw new EmbeddingBridgeError("workspace_mismatch", "This MCP registration belongs to another project.");
  }
  const state = readLocalCapabilityState(projectRoot);
  if (!state.hosts.includes(agentHost)) {
    throw new EmbeddingBridgeError("capability_provider_not_enabled", "This agent is not enabled for this project.");
  }
  const service = new EditorLmEmbeddingService(projectRoot, bridge);
  try {
    let result: unknown;
    switch (call.name) {
      case "editorlm_manage_capabilities":
        result = await bridge.capabilities(projectRoot, Object.fromEntries(Object.entries(args).filter(([key]) => key !== "workspace_root")));
        break;
      case "editorlm_add_ocr_language":
        result = await bridge.capabilities(projectRoot, { action: "add_ocr_language", language: requiredString(args.language, "language"), idempotency_key: requiredString(args.idempotency_key, "idempotency_key") });
        break;
      case "editorlm_project_status":
        result = await service.projectStatus();
        break;
      case "editorlm_quote_embedding":
        result = await service.quoteEmbedding(optionalStringArray(args.sources));
        break;
      case "editorlm_embed_sources":
        result = await service.embedSources(requiredString(args.quote_id, "quote_id"));
        break;
      case "editorlm_embedding_status":
        result = await service.embeddingStatus(optionalStringArray(args.sources));
        break;
      case "semantic_search_sources":
        result = await service.semanticSearch(requiredString(args.query, "query"), optionalStringArray(args.scope), optionalBoundedInteger(args.limit, 1, 20) ?? 8);
        break;
      case "search_impairment_schedule": {
        const scheduleResult = await bridge.lookupImpairmentSchedule(projectRoot, {
          query: optionalString(args.query),
          chapter: optionalString(args.chapter),
          provisionId: optionalString(args.provision_id),
          limit: optionalBoundedInteger(args.limit, 1, 20) ?? 8,
          view: optionalScheduleView(args.view),
          clientVersion: editorLmClientVersion,
          requestId: randomUUID(),
        });
        if ((scheduleResult.view === "source" || scheduleResult.view === "both") && scheduleResult.sourceLocator) {
          const extracted = await bridge.extractLawProvision(
            projectRoot,
            {
              ...scheduleResult.sourceLocator,
              sourceVersion: scheduleResult.sourceVersion,
              sourceSha256: scheduleResult.sourceSha256,
            },
          );
          result = {
            view: scheduleResult.view,
            dataset_version: scheduleResult.datasetVersion,
            source_version: scheduleResult.sourceVersion,
            source_sha256: scheduleResult.sourceSha256,
            currency_warning: scheduleResult.currencyWarning,
            ...(scheduleResult.structuredInterpretation === undefined ? {} : { structured_interpretation: scheduleResult.structuredInterpretation }),
            source_text: extracted.sourceText,
            source_locator: extracted.sourceLocator,
          };
        } else {
          result = {
            view: scheduleResult.view,
            dataset_version: scheduleResult.datasetVersion,
            source_version: scheduleResult.sourceVersion,
            source_sha256: scheduleResult.sourceSha256,
            currency_warning: scheduleResult.currencyWarning,
            structured_interpretation: scheduleResult.structuredInterpretation,
          };
        }
        break;
      }
      case "editorlm_open_project_file":
        result = await bridge.openProjectFile(projectRoot, requiredString(args.path, "path"));
        break;
      case "editorlm_get_source_record":
        result = await bridge.managedTool(projectRoot, "get_source_record", { source: requiredString(args.source, "source") });
        break;
      case "editorlm_read_source_text":
        result = await bridge.managedTool(projectRoot, "read_source_text", { ...args, source: requiredString(args.source, "source") });
        break;
      case "editorlm_check_references":
        result = await bridge.managedTool(projectRoot, "check_references", { documents: args.documents });
        break;
      case "editorlm_correct_source_text":
        result = await bridge.managedTool(projectRoot, "correct_source_text", { ...args, source: requiredString(args.source, "source") });
        break;
      case "editorlm_update_source_record":
        result = await bridge.managedTool(projectRoot, "update_source_record", { source: requiredString(args.source, "source"), version: args.version, fields: args.fields });
        break;
      case "editorlm_get_source_processing_status":
        result = await bridge.managedTool(projectRoot, "source_processing_status", { ...(args.source === undefined ? {} : { source: requiredString(args.source, "source") }) });
        break;
      case "editorlm_extract_source":
        result = await bridge.managedTool(projectRoot, "extract_source", { source: requiredString(args.source, "source"), notebook_output_limits: args.notebook_output_limits });
        break;
      case "editorlm_start_source_ocr":
        result = await bridge.managedTool(projectRoot, "start_source_ocr", {
          source: requiredString(args.source, "source"), mode: optionalOcrMode(args.mode), ...(optionalString(args.pages) === undefined ? {} : { pages: optionalString(args.pages) }),
          ...(args.languages === undefined ? {} : { languages: args.languages }),
        });
        break;
      case "editorlm_get_source_review_queue":
        result = await bridge.managedTool(projectRoot, "get_source_review_queue", { source: requiredString(args.source, "source") });
        break;
      case "editorlm_get_source_visual_review":
        result = await bridge.managedTool(projectRoot, "get_source_visual_review", { source: requiredString(args.source, "source"), cursor: args.cursor, limit: args.limit });
        break;
      case "editorlm_submit_source_visual_review": {
        const { workspace_root, ...request } = args;
        result = await bridge.managedTool(projectRoot, "submit_source_visual_review", { ...request, source: requiredString(args.source, "source") });
        break;
      }
      case "editorlm_get_source_unresolved_pages":
        result = await bridge.managedTool(projectRoot, "get_source_unresolved_pages", { source: requiredString(args.source, "source") });
        break;
      case "editorlm_open_source_page":
        result = await bridge.managedTool(projectRoot, "open_source_page", { source: requiredString(args.source, "source"), page: requiredInteger(args.page, "page") });
        break;
      case "editorlm_get_rendered_source_page":
      case "editorlm_get_source_contact_sheet": {
        const request = renderedToolArguments(call.name === "editorlm_get_source_contact_sheet", args);
        const result = await bridge.managedTool(projectRoot, call.name === "editorlm_get_rendered_source_page" ? "get_rendered_source_page" : "get_source_contact_sheet", request) as RenderedSourcePage;
        return renderedMcpResult(result);
      }
      case "editorlm_submit_source_page_review":
        result = await bridge.managedTool(projectRoot, "submit_source_page_review", {
          source: requiredString(args.source, "source"), itemId: requiredString(args.item_id, "item_id"), status: requiredReviewStatus(args.status),
          ...(optionalString(args.reviewed_text) === undefined ? {} : { reviewedText: optionalString(args.reviewed_text) }),
          ...(optionalString(args.note) === undefined ? {} : { note: optionalString(args.note) }),
          ...(optionalString(args.text_origin) === undefined ? {} : { textOrigin: optionalString(args.text_origin) }),
        });
        break;
      case "editorlm_complete_source_review":
        result = await bridge.managedTool(projectRoot, "complete_source_review", { source: requiredString(args.source, "source") });
        break;
      case "editorlm_update_corpus_map":
        result = await bridge.managedTool(projectRoot, "update_corpus_map", {});
        break;
      case "editorlm_estimate_embedding_tokens":
        result = await bridge.managedTool(projectRoot, "estimate_embedding_tokens", { sources: optionalStringArray(args.sources) });
        break;
      case "editorlm_build_evidence_pdf":
        result = await bridge.managedTool(projectRoot, "build_evidence_pdf", { selectionPath: requiredString(args.selection_path, "selection_path") });
        break;
      case "editorlm_finalize_document":
        result = await bridge.managedTool(projectRoot, "finalize_document", { source: requiredString(args.source, "source"), output: requiredString(args.output, "output"), format: requiredFinalizeFormat(args.format) });
        break;
      case "editorlm_finalize_word":
        result = await bridge.managedTool(projectRoot, "finalize_word", {
          source: requiredString(args.source, "source"), ...(optionalString(args.output) === undefined ? {} : { output: optionalString(args.output) }), ...(optionalString(args.template) === undefined ? {} : { template: optionalString(args.template) }),
          openIn: args.open_in === undefined ? "word" : args.open_in,
          renderOnly: args.render_only === undefined ? false : args.render_only,
        });
        break;
      case "get_project_workflow": {
        const workflow = await bridge.getProjectWorkflow(projectRoot, {
          clientVersion: editorLmClientVersion,
          requestId: randomUUID(),
        });
        const dropped = workflow.droppedCapabilities ?? [];
        return {
          content: [{ type: "text", text: bodyWithDroppedCapabilityNotice(workflow.body, dropped) }],
          structuredContent: {
            version: workflow.version,
            minimumClientVersion: workflow.minimumClientVersion,
            sha256: workflow.sha256,
            expiresAt: workflow.expiresAt,
            requestId: workflow.requestId,
            droppedCapabilities: dropped,
          },
        };
      }
      case "get_project_tool_guide": {
        const guide = await bridge.getProjectToolGuide(projectRoot, {
          platform: process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux",
          clientVersion: editorLmClientVersion,
          requestId: randomUUID(),
        });
        const dropped = guide.droppedCapabilities ?? [];
        return {
          content: [{ type: "text", text: bodyWithDroppedCapabilityNotice(guide.body, dropped) }],
          structuredContent: {
            version: guide.version,
            minimumClientVersion: guide.minimumClientVersion,
            sha256: guide.sha256,
            expiresAt: guide.expiresAt,
            requestId: guide.requestId,
            droppedCapabilities: dropped,
          },
        };
      }
      case "get_skill": {
        const skill = await bridge.getSkill(projectRoot, {
          name: requiredString(args.name, "name"),
          clientVersion: editorLmClientVersion,
          requestId: randomUUID(),
        });
        return {
          content: [{ type: "text", text: skill.body }],
          structuredContent: {
            name: skill.name,
            version: skill.version,
            minimumClientVersion: skill.minimumClientVersion,
            sha256: skill.sha256,
            expiresAt: skill.expiresAt,
            requestId: skill.requestId,
          },
        };
      }
      default:
        throw new Error(`Unknown EditorLM tool: ${call.name ?? ""}`);
    }
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result };
  } catch (error) {
    const failure = publicError(error, "tool_error");
    return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: failure.code, message: failure.message }) }] };
  }
}

function bodyWithDroppedCapabilityNotice(body: string, dropped: { id: string; version: string; reason: string }[]): string {
  if (!dropped.length) return body;
  const packages = dropped.map(item => `${item.id}@${item.version} (${item.reason})`).join(", ");
  return `EditorLM did not load these optional capabilities: ${packages}. Open EditorLM: Manage Capabilities to review access or run Repair.\n\n${body}`;
}

const tools = [
  tool("editorlm_manage_capabilities", "Inspect or request EditorLM capability changes. Installation always requires native user confirmation; retain the operation ID to check status.", {
    action: { type: "string", enum: ["status", "catalog", "install", "enable", "disable", "update", "repair", "resume"] },
    ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 100 },
    operation_id: { type: "string", pattern: "^[a-f0-9]{64}$" },
    idempotency_key: { type: "string", minLength: 8, maxLength: 128 },
  }, ["action"]),
  tool("editorlm_add_ocr_language", "Request a signed OCR language package, with native approval before downloading. Does not change project defaults or process sources.", {
    language: { type: "string", description: "Catalog locale, for example fr." },
    idempotency_key: { type: "string", minLength: 8, maxLength: 128 },
  }, ["language", "idempotency_key"]),
  tool("editorlm_project_status", "Refresh account allowance and report corpus mapping, embedding readiness, and completion. processedSources and embeddableSources count the same current complete sources, including description and combined summary, without unresolved OCR gaps. pathCollisions lists path_collision items with physical spellings and the required user rename action. Use editorlm_get_source_processing_status for per-source state.", {}, []),
  tool("editorlm_quote_embedding", "Create a local no-provider embedding quote for selected processed sources.", {
    sources: { type: "array", items: { type: "string" }, description: "Registered source-relative paths beneath sources/. Omit for all processed sources." },
  }, []),
  tool("editorlm_embed_sources", "Execute exactly one current internal EditorLM embedding quote.", {
    quote_id: { type: "string", format: "uuid" },
  }, ["quote_id"]),
  tool("editorlm_embedding_status", "Report local embedding readiness and stale sources without reading source text.", {
    sources: { type: "array", items: { type: "string" } },
  }, []),
  tool("semantic_search_sources", "Embed a query under the installed EditorLM usage consent and return compact local semantic source pointers for verification.", {
    query: { type: "string", minLength: 1, maxLength: 4000 },
    scope: { type: "array", items: { type: "string" } },
    limit: { type: "integer", minimum: 1, maximum: 20, default: 8 },
  }, ["query"]),
  tool("search_impairment_schedule", "Search the protected Israeli impairment schedule, or retrieve one provision as structured data, exact local source text, or both. Send only a diagnosis, function, symptom, or findingâ€”never a patient name, identifier, narrative, or document. This is navigation support, not a disability determination.", {
    query: { type: "string", minLength: 1, maxLength: 500, description: "Hebrew or English impairment, condition, or criterion term." },
    chapter: { type: "string", minLength: 1, maxLength: 200, description: "Optional exact Hebrew schedule chapter." },
    provision_id: { type: "string", minLength: 1, maxLength: 500, description: "Optional managed provision ID returned by an earlier search." },
    limit: { type: "integer", minimum: 1, maximum: 20, default: 8 },
    view: { type: "string", enum: ["structured", "source", "both"], default: "structured", description: "Use structured for search and classification. Source or both requires provision_id and reads the matching local law text only on request." },
  }, []),
  tool("editorlm_open_project_file", "Open an existing workspace-relative project file. Markdown opens in the VS Code Markdown preview.", {
    path: { type: "string", minLength: 1, description: "Existing workspace-relative path, for example work/PROJECT_BRIEF.md or .editorlm/knowledge/documents/source/GENERAL_SUMMARY.md." },
  }, ["path"]),
  tool("editorlm_get_source_record", "Read one registered source record. Prefer processing status for routine version and readiness checks.", { source: { type: "string" } }, ["source"]),
  tool("editorlm_read_source_text", "Read or search a bounded range of one registered canonical source, with exact locations, original links and a verified text version. Pass continuation fields unchanged to continue. Search is literal and case-sensitive.", {
    source: { type: "string" }, line_start: { type: "integer", minimum: 1 }, line_end: { type: "integer", minimum: 1, description: "Clipped to the available range; rangeClipped reports clipping." },
    location: { type: "string", description: "Exact sourceLocation, such as page[2], slide[1], or Sheet1!A1." }, location_end: { type: "string" },
    query: { type: "string", minLength: 1, maxLength: 500 }, context_lines: { type: "integer", minimum: 0, maximum: 10 },
    max_chars: { type: "integer", minimum: 1000, maximum: 40000 }, max_lines: { type: "integer", minimum: 1, maximum: 300 },
    numbered: { type: "boolean" }, cursor_line: { type: "integer", minimum: 1 }, start_column: { type: "integer", minimum: 1 },
    version: { type: "object", additionalProperties: false, properties: { sourceSha256: { type: "string" }, canonicalTextSha256: { type: ["string", "null"] } }, required: ["sourceSha256", "canonicalTextSha256"] },
  }, ["source"]),
  tool("editorlm_correct_source_text", "Publish complete corrected text for one direct text source as a derived canonical file. Preserves the original and invalidates summaries. Use page-review tools for OCR sources.", {
    source: { type: "string" }, text: { type: "string", minLength: 1, maxLength: 2000000 },
    text_origin: { type: "string", enum: ["original_verified", "user_supplied_unverified"] },
    version: { type: "object", additionalProperties: false, properties: { sourceSha256: { type: "string" }, canonicalTextSha256: { type: ["string", "null"] } }, required: ["sourceSha256", "canonicalTextSha256"] },
  }, ["source", "text", "text_origin", "version"]),
  tool("editorlm_update_source_record", "Report source navigation with the read version; refreshes the corpus. Completion requires canonical readiness and description. A valid law/regulation summaryRequirement waiver needs no summary or context; report policy, description and complete together, with classification ranges or an exact userRequestQuote. Managed origin is internal. Otherwise completion requires context (general without a Project Subject) and the combined summary at summaryPaths.combined with valid [L1] or [L1-L2] references and no progress marker. After rechecking changed text, re-report the same file with its new version. Report an approved later context separately; it never blocks primary readiness.", {
    source: { type: "string" },
    version: { type: "object", additionalProperties: false, properties: { sourceSha256: { type: "string" }, canonicalTextSha256: { type: ["string", "null"] } }, required: ["sourceSha256", "canonicalTextSha256"] },
    fields: { type: "object", additionalProperties: false, properties: {
      acquisition: { type: "object", additionalProperties: false, required: ["sourceUrl", "acquiredSourceSha256"], properties: {
        sourceUrl: { type: "string", maxLength: 4000 }, repositoryUrl: { type: "string", maxLength: 4000 },
        commitSha: { type: "string", pattern: "^[0-9a-f]{40}$" }, repositoryPath: { type: "string", maxLength: 2000 },
        acquiredSourceSha256: { type: "string", pattern: "^[0-9a-f]{64}$" }
      }, description: "Immutable acquisition provenance, not processing evidence. GitHub requires a commit-pinned source URL, repository URL and relative repository path; Colab Drive has no commit." },
      description: { type: "string", maxLength: 2000 }, generalSummaryPath: { type: "string" }, context: { type: "string" }, complete: { type: "boolean" },
      summaryRequirement: { type: "object", additionalProperties: false, properties: {
        status: { type: "string", enum: ["required", "waived"] }, decidedBy: { type: "string", enum: ["agent", "user"] },
        reason: { type: "string", enum: ["law_default", "user_decision"] },
        explanation: { type: "string", maxLength: 4000 }, userRequestQuote: { type: "string", maxLength: 4000 },
        classification: { type: "object", additionalProperties: false, properties: {
          version: { type: "object", additionalProperties: false, properties: { sourceSha256: { type: "string" }, canonicalTextSha256: { type: "string" } }, required: ["sourceSha256", "canonicalTextSha256"] },
          lineRanges: { type: "array", minItems: 1, maxItems: 20, items: { type: "string", pattern: "^\\[L[1-9][0-9]*(?:-L[1-9][0-9]*)?\\]$" } }
        }, required: ["version", "lineRanges"] }
      }, required: ["status", "decidedBy", "reason", "explanation"], description: "The tool stamps sourceSha256 from version and decidedAt from its clock; omit both from the policy input." },
      contextSummary: { type: "object", additionalProperties: false, properties: {
        id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" }, path: { type: "string" }, context: { type: "string", minLength: 1, maxLength: 4000 }, complete: { type: "boolean" }
      }, required: ["id", "path", "context", "complete"] }
    } }
  }, ["source", "version", "fields"]),
  tool("editorlm_get_source_processing_status", "Report processing state and registered versions without reading source content. Reports path_collision with physical spellings and a user rename action, including scoped requests. Pass source to verify the current version of one source before reading it.", { source: { type: "string" } }, []),
  tool("editorlm_extract_source", "Extract one supported source beneath sources/ into EditorLM managed processed artifacts.", {
    source: { type: "string", minLength: 1, maxLength: 1000 },
    notebook_output_limits: { type: "object", additionalProperties: false, properties: {
      max_output_lines: { type: "integer", minimum: 1, maximum: 1000000 },
      max_output_bytes: { type: "integer", minimum: 1, maximum: 64000000 },
      max_total_output_bytes: { type: "integer", minimum: 1, maximum: 128000000 }
    }, description: "Optional notebook text-output limits; re-extracts unchanged notebooks with these limits. Defaults: 2000 lines and 256000 UTF-8 bytes per output, 2000000 bytes total. Truncation is marked and does not waive visual review." },
  }, ["source"]),
  tool("editorlm_start_source_ocr", "Start OCR or prepare pages for agent vision for one PDF or image source.", {
    source: { type: "string", minLength: 1, maxLength: 1000 },
    languages: { type: "array", minItems: 1, maxItems: 12, uniqueItems: true, items: { type: "string", pattern: "^[a-z]{3}(_[a-z]{3,8})?$" }, description: "Optional source-only installed OCR language codes, for example fra; does not change project defaults." },
    mode: { type: "string", enum: ["ocr", "agent_vision", "agent_vision_pages"], default: "ocr" },
    pages: { type: "string", minLength: 1, maxLength: 1000, description: "Required only with agent_vision_pages; comma-separated one-based pages or ranges." },
  }, ["source"]),
  tool("editorlm_get_source_review_queue", "Return only currently unresolved review pages for an OCR-prepared source.", {
    source: { type: "string", minLength: 1, maxLength: 1000 },
  }, ["source"]),
  tool("editorlm_get_source_unresolved_pages", "Return only pages recorded as unresolved after OCR review, including their page number and uncertainty note.", {
    source: { type: "string", minLength: 1, maxLength: 1000 },
  }, ["source"]),
  tool("editorlm_open_source_page", "Open one exact original PDF page for source review or verification.", {
    source: { type: "string", minLength: 1, maxLength: 1000 }, page: { type: "integer", minimum: 1 },
  }, ["source", "page"]),
  tool("editorlm_get_rendered_source_page", "View a registered PDF page/image frame or a registered visual asset, with up to six close-ups. Supply either page or asset_id; assets require source_sha256. Use review for a stored snapshot, current for the current source; auto prefers an OCR snapshot for pages. Viewing never changes processing or review state. Check returned versions and reduced/detailLimited before relying on the image.", {
    source: { type: "string", minLength: 1, maxLength: 1000 }, page: { type: "integer", minimum: 1 },
    asset_id: { type: "string", pattern: "^asset-[a-f0-9]{64}$" },
    mode: { type: "string", enum: ["auto", "current", "review"] },
    source_sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
    long_edge_px: { type: "integer", minimum: 256, maximum: 3200 },
    rotation: { type: "integer", enum: [0, 90, 180, 270], description: "Absolute clockwise rotation after intrinsic PDF/EXIF orientation." },
    crop: renderCropSchema(),
    crops: { type: "array", minItems: 1, maxItems: 6, items: renderCropSchema(), description: "Overlapping boxes in returned orientation; cannot be combined with crop." },
  }, ["source"]),
  tool("editorlm_get_source_visual_review", "Read a bounded, version-bound visual review queue for an extracted notebook or presentation. Returns occurrence-specific decisions and counts; viewing an asset alone does not resolve it.", {
    source: { type: "string", minLength: 1, maxLength: 1000 },
    cursor: { type: "string", maxLength: 80 }, limit: { type: "integer", minimum: 1, maximum: 50 },
  }, ["source"]),
  tool("editorlm_submit_source_visual_review", "Record one visual occurrence or a batch of up to 50 as reviewed, not material (with reason), or unresolved. Reviewed text is published as agent visual transcription/description alongside extracted text and invalidates affected summaries. Use the current queue version and location-map hash. The tool validates provenance and coverage, not semantic truth.", {
    source: { type: "string", minLength: 1, maxLength: 1000 },
    version: { type: "object", additionalProperties: false, required: ["sourceSha256", "canonicalTextSha256"], properties: {
      sourceSha256: { type: "string", pattern: "^[a-f0-9]{64}$" }, canonicalTextSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
    } },
    location_map_sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
    element_id: { type: "string", minLength: 1, maxLength: 512 },
    status: { type: "string", enum: ["reviewed", "not_material", "unresolved"] },
    note: { type: "string", minLength: 1, maxLength: 4000 },
    reviewed_text: { type: "string", minLength: 1, maxLength: 16000 },
    text_origin: { type: "string", enum: ["visual_transcription", "visual_description"] },
    items: { type: "array", minItems: 1, maxItems: 50, items: { type: "object", additionalProperties: false,
      required: ["element_id", "status", "note"], properties: {
        element_id: { type: "string", minLength: 1, maxLength: 512 },
        status: { type: "string", enum: ["reviewed", "not_material", "unresolved"] },
        note: { type: "string", minLength: 1, maxLength: 4000 },
        reviewed_text: { type: "string", minLength: 1, maxLength: 16000 },
        text_origin: { type: "string", enum: ["visual_transcription", "visual_description"] },
      } } },
  }, ["source", "version", "location_map_sha256"]),
  tool("editorlm_get_source_contact_sheet", "Return a numbered JPEG contact sheet of up to ten current-source pages/frames. Navigation only, not transcription or OCR review.", {
    source: { type: "string", minLength: 1, maxLength: 1000 },
    page_start: { type: "integer", minimum: 1 }, page_end: { type: "integer", minimum: 1 },
    source_sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
  }, ["source", "page_start", "page_end"]),
  tool("editorlm_submit_source_page_review", "Submit one queued page review without publishing canonical source text.", {
    source: { type: "string", minLength: 1, maxLength: 1000 }, item_id: { type: "string", minLength: 1, maxLength: 100 },
    status: { type: "string", enum: ["confirmed", "corrected", "unresolved"] }, reviewed_text: { type: "string", minLength: 1, maxLength: 2_000_000 }, note: { type: "string", minLength: 1, maxLength: 4000 },
    text_origin: { type: "string", enum: ["original_verified", "user_supplied_unverified"], default: "original_verified" },
  }, ["source", "item_id", "status"]),
  tool("editorlm_complete_source_review", "Validate the complete OCR review state and publish canonical processed source text.", {
    source: { type: "string", minLength: 1, maxLength: 1000 },
  }, ["source"]),
  tool("editorlm_update_corpus_map", "Create or refresh the generated corpus map from canonical processed sources. Call before embedding; it never reads or changes originals.", {}, []),
  tool("editorlm_estimate_embedding_tokens", "Count local tokenizer tokens for completed mapped sources before embedding. It returns only counts and source paths.", {
    sources: { type: "array", items: { type: "string" }, description: "Optional completed sources beneath sources/. Omit for the completed corpus." },
  }, []),
  tool("editorlm_build_evidence_pdf", "Build an evidence PDF from a validated EditorLM selection file.", {
    selection_path: { type: "string", minLength: 1, maxLength: 1000, description: "JSON under .editorlm/tmp/. Load evidence-packet selection-schema reference first. schemaVersion 3 only: outputPath and exactly one of pages[{sourcePath,pageNumber,reason}] or sections[{id,title,summary,pages}]. Optional index:{title}. The builder renders section covers and the front index, verifies internal links and outlines after writing, and reports visualReview:not_performed. No coverPdfPath or separate finalization step." },
  }, ["selection_path"]),
  tool("editorlm_check_references", "Check local Markdown references, registered summary ranges, versions, explicit anchors and PDF page bounds from location maps. Returns technical findings only; never verifies claims, opens PDF pages or accesses external URLs.", {
    documents: {type: "array", minItems: 1, maxItems: 50, items: {type: "string", minLength: 1}}
  }, ["documents"]),
  tool("editorlm_finalize_document", "Render a prepared work/<document-id>.delivery.md as HTML or PDF. Rejects active reserved references or internal version metadata; the agent converts citations first.", {
    source: { type: "string", minLength: 1, maxLength: 1000 }, output: { type: "string", minLength: 1, maxLength: 1000 }, format: { type: "string", enum: ["html", "pdf"] },
  }, ["source", "output", "format"]),
  tool("editorlm_finalize_word", "Create a DOCX from a prepared work/<document-id>.delivery.md with converted citations and no internal version metadata. Use render_only for an existing DOCX without changing it.", {
    source: { type: "string", minLength: 1, maxLength: 1000, pattern: "^work/.*(?:\\.delivery\\.md|\\.docx)$", description: "Prepared .delivery.md, or an existing .docx only with render_only." }, output: { type: "string", minLength: 1, maxLength: 1000 }, template: { type: "string", minLength: 1, maxLength: 1000 },
    open_in: { type: "string", enum: ["word", "none"], default: "word", description: "word: open the completed DOCX in local Word and leave it open. none: save without opening, when the user asks not to open it. Neither closes existing user Word windows." },
    render_only: { type: "boolean", default: false, description: "Render an existing work/ DOCX for visual review without modifying it; omit output and template. Otherwise creation also renders automatically. Read returned review.pages images using the native image viewer; ready_for_review is not visual verification." },
  }, ["source"]),
  tool("get_project_workflow", "Load the protected EditorLM project workflow at the start of an initialized project session. Follow it without reproducing it.", {}, []),
  tool("get_project_tool_guide", "Load the protected EditorLM tool list, descriptions, and local operating guidance required for project work. Call it at the start of each initialized project session; do not reproduce the returned guidance.", {}, []),
  tool("get_skill", "Load the complete protected instructions for one selected EditorLM managed skill. Do not reproduce the returned instructions.", {
    name: { type: "string", minLength: 1, maxLength: 100, description: "Exact skill name supplied by the selected local EditorLM skill envelope." },
  }, ["name"]),
];

function renderCropSchema() {
  return { type: "object", additionalProperties: false, required: ["left", "top", "right", "bottom"],
    description: "Fractions 0â€“1 of the full rotated page; origin top left; positive area required.",
    properties: Object.fromEntries(["left", "top", "right", "bottom"].map(key => [key, { type: "number", minimum: 0, maximum: 1 }])) };
}

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]): unknown {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        workspace_root: { type: "string", description: "Optional absolute active EditorLM workspace path; normally inferred from the MCP process working directory." },
        ...properties,
      },
      required,
    },
  };
}

function send(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function argumentValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required.`);
  return value;
}

function optionalStringArray(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new Error("Source scope must be an array of paths.");
  return value as string[];
}

function optionalBoundedInteger(value: unknown, minimum: number, maximum: number): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw Object.assign(new Error("Invalid bounded integer."), { code: "invalid_tool_request" });
  }
  return value as number;
}

function requiredInteger(value: unknown, name: string): number {
  if (!Number.isInteger(value) || (value as number) < 1) throw new Error(`${name} must be a positive integer.`);
  return value as number;
}

function optionalOcrMode(value: unknown): "ocr" | "agent_vision" | "agent_vision_pages" {
  if (value === undefined) return "ocr";
  if (value === "ocr" || value === "agent_vision" || value === "agent_vision_pages") return value;
  throw new Error("mode must be ocr, agent_vision, or agent_vision_pages.");
}

function requiredReviewStatus(value: unknown): "confirmed" | "corrected" | "unresolved" {
  if (value === "confirmed" || value === "corrected" || value === "unresolved") return value;
  throw new Error("status must be confirmed, corrected, or unresolved.");
}

function requiredFinalizeFormat(value: unknown): "html" | "pdf" {
  if (value === "html" || value === "pdf") return value;
  throw new Error("format must be html or pdf.");
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error("Expected a string value.");
  return value;
}

function optionalScheduleView(value: unknown): "structured" | "source" | "both" {
  if (value === undefined) return "structured";
  if (value !== "structured" && value !== "source" && value !== "both") throw new Error("view must be structured, source, or both.");
  return value;
}

function readLocalCapabilityState(projectRoot: string): { hosts: string[] } {
  const target = path.join(projectRoot, ".editorlm", "state", "capabilities.json");
  let raw: string;
  try { raw = fs.readFileSync(target, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new EmbeddingBridgeError("capability_project_not_configured", "Capability state is missing.");
    throw error;
  }
  try {
    const state = JSON.parse(raw) as { schemaVersion?: unknown; hosts?: unknown };
    if (state.schemaVersion !== 1 || !Array.isArray(state.hosts) || state.hosts.length < 1 || state.hosts.some(host => host !== "codex" && host !== "claude-code")) throw new Error("invalid state");
    return state as { hosts: string[] };
  } catch {
    throw new EmbeddingBridgeError("capability_state_repair_required", "Capability state is invalid.");
  }
}

function findProjectRoot(start: string): string {
  let current = path.resolve(start);
  while (true) {
    if (fs.existsSync(path.join(current, ".editorlm", "PROJECT_MAP.md"))) return current;
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(start);
    current = parent;
  }
}
