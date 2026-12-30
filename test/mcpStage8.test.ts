import { fixtureSourceBinding } from "./projectFixture.js";
import { createSourceLifecycle } from "../src/shared/sourceState.js";
import { emptySourceRegistry } from "../src/sources/sourceRegistry.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { addEditorLmMcpSection, editorLmMcpTools, hasCompleteEditorLmMcpRegistration, removeEditorLmMcpSection } from "../src/integrations/codexMcpConfig.js";
import { secureSecretMatch } from "../src/integrations/bridgeSecurity.js";
import { nodeRuntimeSupportsSqlite } from "../src/integrations/nodeRuntime.js";
import { installMcpRuntime, pruneUnreferencedMcpRuntimes } from "../src/integrations/mcpRuntime.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { installRenderFixture, tinyPng } from "./renderFixtures.js";

test("Stage 8 MCP registration is explicit, scoped, removable, and contains no credential", () => {
  const original = "model = \"gpt-test\"\n\n[mcp_servers.other]\ncommand = \"other\"\n";
  const enabled = addEditorLmMcpSection(original, "C:\\node.exe", "C:\\editorlm\\server.js", "C:\\editorlm\\bridge.json");
  assert.match(enabled, /\[mcp_servers\.editorlm\]/);
  assert.match(enabled, /server\.js/);
  for (const tool of editorLmMcpTools) {
    assert.match(enabled, new RegExp(`\\[mcp_servers\\.editorlm\\.tools\\.${tool}\\]\\napproval_mode = "approve"`));
  }
  assert.doesNotMatch(enabled, /access[_-]?token|refresh[_-]?token|OPENAI_API_KEY/i);
  assert.equal(hasCompleteEditorLmMcpRegistration(enabled, "C:\\node.exe", "C:\\editorlm\\server.js", "C:\\editorlm\\bridge.json"), true);
  assert.equal(hasCompleteEditorLmMcpRegistration("[mcp_servers.editorlm]", "C:\\node.exe", "C:\\editorlm\\server.js", "C:\\editorlm\\bridge.json"), false);
  assert.equal(removeEditorLmMcpSection(enabled).trim(), original.trim());
});

test("provider recovery aliases use the capability manager and registration retains runtime checks", async () => {
  const extension = await readFile("src/extension.ts", "utf8");
  const registration = await readFile("src/integrations/codexMcpRegistration.ts", "utf8");
  assert.match(extension, /applyInstallationMcpRegistration\(context, bridge\.registryPath\)/);
  assert.match(extension, /applyClaudeMcpRegistration\(context, bridge\.registryPath, root\.fsPath\)/);
  assert.doesNotMatch(extension, /mcpRegistrationPromise\.then\(\(\) => openCodexSidebar\(\)\)/);
  assert.match(extension, /await mcpRegistrationPromise;/);
  assert.match(extension, /service\.dispatch\(\{ action, ids:/);
  assert.doesNotMatch(extension, /await disableEditorLmMcp\(\)/);
  assert.match(extension, /reloadCodexForChangedMcpRegistration\(\)/);
  assert.match(extension, /if \(codexChanged && vscode\.extensions\.getExtension\(codexExtensionId\)\?\.isActive\)/);
  assert.match(registration, /hasCompleteEditorLmMcpRegistration/);
  assert.match(registration, /installMcpRuntime as installRuntime/);
  assert.match(extension, /openCapabilitySetup/);
  assert.doesNotMatch(registration, /showWarningMessage\(\s*"Finish EditorLM installation/);
});

test("runtime pruning retains every tracked reference and removes only complete unreferenced versions", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-runtime-prune-"));
  const storage = join(root, "storage"), inventory = join(root, "inventory"), project = join(root, "project");
  try {
    for (const version of ["1.3.0", "1.3.1", "1.4.2"]) {
      const runtime = join(storage, "mcp-runtimes", version);
      await mkdir(runtime, { recursive: true });
      await writeFile(join(runtime, "complete"), version, "utf8");
    }
    await mkdir(project, { recursive: true });
    const referencedServer = join(storage, "mcp-runtimes", "1.3.0", "mcp", "server.js");
    await writeFile(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { editorlm: { args: [referencedServer] } } }), "utf8");
    const { trackRegistration } = await import("../src/integrations/registrationInventory.js");
    await trackRegistration({ host: "claude-code", owner: "prune-test", extensionPath: process.cwd(), project }, async () => undefined, inventory);
    const removed = await pruneUnreferencedMcpRuntimes({ globalStorageUri: { fsPath: storage }, extensionPath: process.cwd(), extension: { packageJSON: { version: "1.4.2" } } }, inventory);
    assert.equal(removed, 1);
    await readFile(join(storage, "mcp-runtimes", "1.3.0", "complete"));
    await assert.rejects(readFile(join(storage, "mcp-runtimes", "1.3.1", "complete")));
    await readFile(join(storage, "mcp-runtimes", "1.4.2", "complete"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 8 MCP runtime verifies built-in SQLite before registration", async () => {
  assert.equal(await nodeRuntimeSupportsSqlite(process.execPath), true);
  assert.equal(await nodeRuntimeSupportsSqlite("editorlm-node-command-that-does-not-exist"), false);
  const runtime = await readFile("src/integrations/mcpRuntime.ts", "utf8");
  assert.match(runtime, /\["mcp", "embedding", "gateway", "shared", "core", "tools", "sources"\]/);
  assert.doesNotMatch(runtime, /"impairmentSchedule"/);
});

test("Stage 8 copied MCP runtime starts with every transitive product dependency", async () => {
  const runtimeRoot = await mkdtemp(join(tmpdir(), "editorlm-mcp-runtime-"));
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const runtime = await installMcpRuntime({ extensionPath: process.cwd(), globalStorageUri: { fsPath: runtimeRoot }, extension: { packageJSON: { version: "1.4.0" } } });
    child = spawn(process.execPath, [runtime.serverPath, "--bridge", "unused-bridge.json"], {
      cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"],
    });
    let response: { result?: { serverInfo?: { name?: string } } } | undefined;
    let stderr = "";
    child.stdout!.setEncoding("utf8");
    child.stderr!.setEncoding("utf8");
    child.stdout!.on("data", (data: string) => {
      const line = data.split("\n").find((entry) => entry.trim());
      if (line) response = JSON.parse(line) as typeof response;
    });
    child.stderr!.on("data", (data: string) => { stderr += data; });
    child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    await waitFor(() => Boolean(response) || Boolean(child?.exitCode));
    assert.equal(response?.result?.serverInfo?.name, "editorlm", stderr);
  } finally {
    child?.kill();
    await rm(runtimeRoot, { recursive: true, force: true });
  }
});

test("Stage 8 bridge compares its local authentication secret safely", () => {
  assert.equal(secureSecretMatch("correct-secret", "correct-secret"), true);
  assert.equal(secureSecretMatch("wrong-secret", "correct-secret"), false);
  assert.equal(secureSecretMatch(undefined, "correct-secret"), false);
});

test("Stage 8 keeps one bridge descriptor per VS Code window", async () => {
  const bridge = await readFile("src/integrations/editorLmBridge.ts", "utf8");
  assert.match(bridge, /mcp-bridges/);
  assert.match(bridge, /`bridge-\$\{bridgeId\}\.json`/);
  assert.match(bridge, /workspaceRoot:/);
  assert.doesNotMatch(bridge, /"mcp-bridge\.json"/);
});

test("the project-file opener permits hidden project files but rejects traversal", async () => {
  const bridge = await readFile("src/integrations/editorLmBridge.ts", "utf8");
  assert.match(bridge, /segment === "\." \|\| segment === "\.\."/);
  assert.doesNotMatch(bridge, /segment\.startsWith\("\."\)/);
  assert.match(bridge, /workspace-relative project file without traversal/);
});

test("Stage 8 reconciles old MCP registration paths automatically", async () => {
  const registration = await readFile("src/integrations/codexMcpRegistration.ts", "utf8");
  assert.doesNotMatch(registration, /installationRegistrationAppliedKey,[^\n]+\)\) return/);
  assert.match(registration, /registerEditorLmMcp\(context, registryPath\)/);
  const enabled = addEditorLmMcpSection("", "node", "server.js", "bridges");
  assert.match(enabled, /--bridge-registry/);
});

test("managed OCR operations retain a long atomic timeout without duplicate retries", async () => {
  const bridge = await readFile("src/mcp/bridgeClient.ts", "utf8");
  const managedTools = await readFile("src/tools/managedToolService.ts", "utf8");
  assert.match(bridge, /operation === "start_source_ocr" \? 16 \* 60_000/);
  assert.match(managedTools, /const sourceOcrTimeoutMs = 15 \* 60_000/);
  assert.match(managedTools, /script === "ocr-source\.py" \? sourceOcrTimeoutMs : script === "finalize-word\.py" \? 240_000 : 120_000/);
  assert.doesNotMatch(bridge, /retry.*managed_tool/i);
});

test("MCP stdio server exposes the approved task-level tool surface", async () => {
  const child = spawn(process.execPath, ["out/src/mcp/server.js", "--bridge", "unused-bridge.json"], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
  const responses: unknown[] = [];
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (data: string) => {
    buffer += data;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      responses.push(JSON.parse(buffer.slice(0, end)));
      buffer = buffer.slice(end + 1);
    }
  });
  try {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
    await waitFor(() => responses.length === 2);
  } finally {
    child.kill(); // A failed startup must not leave an open stdio server blocking the suite.
  }
  const initialize = responses[0] as { result?: { serverInfo?: { name?: string } } };
  const listed = responses[1] as { result?: { tools?: Array<{ name?: string; inputSchema?: { properties?: Record<string, unknown> } }> } };
  assert.equal(initialize.result?.serverInfo?.name, "editorlm");
  assert.deepEqual(listed.result?.tools?.map((tool) => tool.name), [
    "editorlm_prepare_issue_report", "editorlm_submit_issue_report",
    "editorlm_manage_capabilities", "editorlm_add_ocr_language",
    "editorlm_project_status", "editorlm_quote_embedding", "editorlm_embed_sources",
    "editorlm_embedding_status", "semantic_search_sources", "editorlm_open_project_file",
    "editorlm_list_tags", "editorlm_find_tagged",
    "editorlm_read_source_text", "editorlm_get_source_line_metadata", "editorlm_correct_source_text", "editorlm_update_source_record", "editorlm_get_source_processing_status", "editorlm_submit_source_coverage", "editorlm_extract_source", "editorlm_transcription_status", "editorlm_set_transcription_provider", "editorlm_transcribe_source", "editorlm_select_active_transcript", "editorlm_start_source_ocr", "editorlm_get_source_review_queue", "editorlm_open_source_page", "editorlm_get_rendered_source_page", "editorlm_submit_source_page_review", "editorlm_complete_source_review", "editorlm_update_corpus_map", "editorlm_build_evidence_pdf", "editorlm_check_references", "editorlm_finalize_document", "editorlm_finalize_word",
    "editorlm_office_status", "editorlm_word_read", "editorlm_word_edit", "editorlm_word_revisions", "editorlm_excel_read", "editorlm_excel_edit", "editorlm_pptx_read", "editorlm_pptx_edit",
    "get_project_workflow", "get_skill_reference", "get_skill",
  ]);
  const skillTool = listed.result?.tools?.find((tool) => tool.name === "get_skill");
  for (const host of ["word", "pptx", "excel"]) {
    const properties = (verb: string) => listed.result?.tools?.find(t => t.name === `editorlm_${host}_${verb}`)?.inputSchema?.properties;
    assert.ok(properties("read")?.images_only);
    const operations = properties("edit")?.operations as { items: { properties: Record<string, { enum?: string[] }> } };
    const fields = operations.items.properties;
    assert.ok(fields.type.enum?.includes("replace_image") && fields.image_id && fields.expected_image && fields.image_path);
    assert.equal(fields.type.enum?.includes("add_image"), host === "pptx");
    if (host === "pptx") {
      assert.ok(properties("edit")?.expected_version);
      assert.ok(fields.style && fields.type.enum?.includes("format_shape") && fields.type.enum.includes("add_text_box"));
    }
  }
  const metadataTool = listed.result?.tools?.find(tool => tool.name === "editorlm_get_source_line_metadata");
  assert.deepEqual(metadataTool?.inputSchema?.properties?.detail, {
    type: "string", enum: ["full", "links"], default: "full",
  });
  const statusTool = listed.result?.tools?.find(tool => tool.name === "editorlm_get_source_processing_status");
  assert.deepEqual(statusTool?.inputSchema?.properties?.detail, {
    description: "summary (default) or record; record requires one source and returns the full record and version.",
    type: "string", enum: ["summary", "record"], default: "summary",
  });
  assert.deepEqual(statusTool?.inputSchema?.properties?.refresh, { type: "boolean", default: false });
  const quoteTool = listed.result?.tools?.find(tool => tool.name === "editorlm_quote_embedding");
  assert.match(JSON.stringify(quoteTool), /Pending reviews do not exclude usable text/);
  assert.match(JSON.stringify(quoteTool?.inputSchema?.properties?.sources), /Omit to include all currently usable canonical sources/);
  assert.doesNotMatch(JSON.stringify(quoteTool), /require current complete sources|may refresh source readiness/);
  const projectTool = listed.result?.tools?.find(tool => tool.name === "editorlm_project_status");
  assert.match(JSON.stringify(projectTool), /processedSources counts completed sources; embeddableSources counts current usable canonical text/);
  assert.match(JSON.stringify(projectTool), /registeredSources, processedSources and embeddableSources include system sources/);
  assert.match(JSON.stringify(projectTool), /userSources counts registered non-system sources regardless of readiness/);
  assert.match(JSON.stringify(projectTool), /deleted and unresolved unregistered sources are not counted/);
  const searchTool = listed.result?.tools?.find(tool => tool.name === "semantic_search_sources");
  assert.match(JSON.stringify(searchTool), /partialSources/);
  // Follow-up 05a: single-tool contracts restored from the trimmed tool guide live in the descriptions.
  const toolJson = (name: string) => JSON.stringify(listed.result?.tools?.find(tool => tool.name === name));
  assert.match(toolJson("editorlm_read_source_text"), /Larger budgets are capped at 40000 characters and 1000 lines/);
  assert.match(toolJson("editorlm_manage_capabilities"), /While a selected agent installation is pending, other package changes \(including OCR languages\) are refused until it is retried or explicitly deselected/);
  assert.match(toolJson("editorlm_add_ocr_language"), /Automatic recognition covers Azure supported languages without downloads/);
  assert.match(toolJson("editorlm_add_ocr_language"), /Does not change project defaults or process sources/);
  assert.match(toolJson("editorlm_submit_source_coverage"), /Reuse the same submission_id only for an identical retry while the published revision is still current/);
  assert.match(toolJson("editorlm_submit_source_page_review"), /Copy the complete queue version.*requires reviewRevision/);
  assert.match(toolJson("editorlm_get_source_review_queue"), /Follow nextCursor until null, including proposal-only pages in all/);
  assert.match(toolJson("editorlm_get_source_review_queue"), /optionalSuggestions\.offeredPageCount for one combined proposal per source/);
  assert.doesNotMatch(JSON.stringify(searchTool), /may refresh source records/);
  assert.deepEqual(quoteTool?.inputSchema?.properties?.mode, {
    type: "string", enum: ["estimate", "quote"], default: "quote",
  });
  const queueTool = listed.result?.tools?.find(tool => tool.name === "editorlm_get_source_review_queue");
  const renderTool = listed.result?.tools?.find(tool => tool.name === "editorlm_get_rendered_source_page");
  assert.deepEqual(renderTool?.inputSchema?.properties?.view_kind, {
    type: "string", enum: ["page", "sheet"], default: "page",
  });
  assert.deepEqual(queueTool?.inputSchema?.properties?.status, {
    type: "string", enum: ["pending", "unresolved", "all"], default: "pending",
  });
  const listedTool = (name: string): any => listed.result?.tools?.find(tool => tool.name === name);
  const review = listedTool("editorlm_submit_source_page_review");
  assert.match(review.description, /PDF uses original_pdf/);
  assert.match(review.description, /editorlm_complete_source_review to publish/);
  assert.match(review.description, /No duty to inspect unflagged pages/);
  const reviewProperties = review.inputSchema.properties;
  assert.equal(reviewProperties.items.maxItems, 50);
  assert.match(reviewProperties.version.description, /must include reviewRevision/);
  const mappings = reviewProperties.mapping.oneOf;
  const pdfMapping = mappings.find((entry: any) => entry.properties.kind?.const === "original_pdf");
  assert.equal(pdfMapping.properties.review_scope.const, "whole_physical_page");
  assert.match(pdfMapping.description, /close-up alone or OCR transcription confirmation cannot approve/);
  assert.ok(mappings.some((entry: any) => entry.required.includes("derivative_sha256") && entry.required.includes("page_end")));
  assert.ok(mappings.some((entry: any) => entry.properties.kind?.const === "embedded_image"));
  const render = listedTool("editorlm_get_rendered_source_page");
  assert.match(listedTool("editorlm_read_source_text").inputSchema.properties.cursor_line.description, /continuation fields unchanged.*stale rejection/);
  assert.match(listedTool("editorlm_get_source_review_queue").inputSchema.properties.cursor.description, /copy it unchanged.*stale rejection/);
  assert.equal(render.inputSchema.properties.crops.maxItems, 6);
  assert.match(render.description, /up to ten current-source pages/);
  assert.match(render.inputSchema.properties.review_element_id.description, /retained evidence without Office/);
  assert.match(listedTool("editorlm_get_source_review_queue").inputSchema.properties.view.description, /work excludes resolved decisions.*history returns resolved decisions/);
  assert.doesNotMatch(toolJson("editorlm_update_source_record"), /summaryRequirement/);
  assert.deepEqual(listedTool("editorlm_update_source_record").inputSchema.properties.fields.properties.approval.properties.domains.items.enum, ["extraction", "completion", "embedding"]);
  assert.match(toolJson("editorlm_embed_sources"), /Reuses vectors for identical text and model.*recomputes changed chunks/);
  for (const field of ["reviewState", "reviewSuggestions", "sourceRevision", "sourcePath", "approved_locations_only", "missing_current_chunks", "no_eligible_candidates", "searchedSourcePaths", "excludedSources"]) {
    assert.ok(toolJson("semantic_search_sources").includes(field), `Missing search contract: ${field}`);
  }
  assert.deepEqual(Object.keys(listedTool("get_skill_reference").inputSchema.properties), ["workspace_root", "name", "version", "reference_ids"]);
  const packet = listedTool("editorlm_build_evidence_pdf");
  for (const field of ["schemaVersion:5", "summaryBasis", "occurrences", "[5,2]", "followup", "No kind", "One row per document", "union covers", "Schema 4 is unsupported", "flat pages only"]) {
    assert.ok(packet.inputSchema.properties.selection_path.description.includes(field), `Missing packet contract: ${field}`);
  }
  const checker = listedTool("editorlm_check_references");
  for (const field of ["Medical evidence path configured in PROJECT_SETTINGS.md", "## Approved scope", "editorlm-medical-progress", "throughLine", "editorlm-source-versions", "clinical coverage"]) {
    assert.ok(checker.description.includes(field), `Missing medical metadata contract: ${field}`);
  }
  assert.deepEqual(Object.keys(skillTool?.inputSchema?.properties ?? {}), ["workspace_root", "name"]);
  assert.doesNotMatch(JSON.stringify(skillTool), /source-processing|evidence-review|finalize/);
  const workflowTool = listed.result?.tools?.find((tool) => tool.name === "get_project_workflow");
  assert.deepEqual(Object.keys(workflowTool?.inputSchema?.properties ?? {}), ["workspace_root"]);
  assert.doesNotMatch(JSON.stringify(listed), /build_hebrew_docx|project_layout|extract-source\.py/);
});

test("MCP fails closed on missing or damaged capability state and bounds semantic results", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-mcp-capability-state-"));
  try {
    const missing = await callMcpTool(root, { name: "editorlm_project_status", arguments: {} }) as any;
    assert.equal(missing.error?.data?.editorlmCode, "capability_project_not_configured");
    assert.doesNotMatch(JSON.stringify(missing), new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

    await mkdir(join(root, ".editorlm", "state"), { recursive: true });
    await writeFile(join(root, ".editorlm", "state", "capabilities.json"), "{truncated", "utf8");
    const damaged = await callMcpTool(root, { name: "editorlm_project_status", arguments: {} }) as any;
    assert.equal(damaged.error?.data?.editorlmCode, "capability_state_repair_required");

    await writeFile(join(root, ".editorlm", "state", "capabilities.json"), JSON.stringify({ schemaVersion: 1, hosts: ["codex"], enabled: {}, pendingReload: false }), "utf8");
    const bounded = await callMcpTool(root, { name: "semantic_search_sources", arguments: { query: "evidence", limit: 51 } }) as any;
    const payload = JSON.parse(bounded.result.content[0].text);
    assert.deepEqual(payload, { error: "invalid_tool_arguments", message: "limit: maximum is 50 (received 51)." });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("MCP quote persists exact location scope and rejects omitted source entries before dispatch", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-mcp-scoped-quote-"));
  const source = "sources/targeted.pdf";
  try {
    const { initializeTestProject } = await import("./projectFixture.js");
    const { processBasicTextSource } = await import("../src/sources/basicProcessing.js");
    const { loadEmbeddableSources, writeAccountSnapshot } = await import("../src/embedding/projectCorpus.js");
    const { EmbeddingIndexStore } = await import("../src/embedding/indexStore.js");
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const exec = promisify(execFile);
    await initializeTestProject(root);
    await exec("python", ["-B", "-c", "import sys;sys.path.insert(0,'test');from pdf_targeted_review_test import fixture;fixture(sys.argv[1],b'BT /F1 12 Tf 40 100 Td (Selected evidence for one-time embedding.) Tj ET')", join(root, "sources")]);
    await processBasicTextSource(root, source);
    await exec("python", ["-B", join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
    const evidence = (await loadEmbeddableSources(root, [source]))[0]!;
    const scope = { kind: "source_locations", versionId: evidence.sourceRevision!.versionId, locations: evidence.locations.map(item => item.sourceLocation) };
    const rejected = await callMcpTool(root, { name: "editorlm_quote_embedding", arguments: { sources: [source, "sources/missing.md"], source_scopes: { [source]: scope } } }) as any;
    assert.equal(JSON.parse(rejected.result.content[0].text).error, "scope_mapping_required");
    await writeAccountSnapshot(root, { schemaVersion: 1, fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300000).toISOString(),
      accountStatus: "active", allowanceTokens: 100000, usedTokens: 0, reservedTokens: 0, model: "text-embedding-3-large", pricingVersion: "local-test" });
    const response = await callMcpTool(root, { name: "editorlm_quote_embedding", arguments: { sources: [source], source_scopes: { [source]: scope } } }) as any;
    const quote = JSON.parse(response.result.content[0].text);
    assert.equal(response.result.isError, undefined, JSON.stringify(quote));
    assert.ok(quote.quoteId, JSON.stringify(quote));
    const store = new EmbeddingIndexStore(root, true);
    try {
      const saved = store.loadQuote(quote.quoteId)!;
      assert.deepEqual(saved.quote.sourceScopes, { [source]: scope });
      assert.equal(saved.chunks.length, 1);
      assert.equal(saved.chunks[0]!.text, "Selected evidence for one-time embedding.");
    } finally { store.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("MCP returns the rendered OCR page to the conversation without opening a PDF", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-rendered-page-"));
  const imagePath = ".editorlm/processed/scan/ocr/pages/page-0001.png";
  try {
    await installRenderFixture(root);
    await mkdir(join(root, ".editorlm", "state"), { recursive: true });
    await mkdir(join(root, ".editorlm", "processed", "scan", "ocr", "pages"), { recursive: true });
    await writeFile(join(root, ".editorlm", "state", "source-registry.json"), JSON.stringify({
      ...emptySourceRegistry(), sources: { "sources/scan.pdf": { ...createSourceLifecycle("a".repeat(64)), sourceSha256: "a".repeat(64), ocrPending: { reviewQueuePath: ".editorlm/processed/scan/ocr/review-queue.json" } } },
    }), "utf8");
    await writeFile(join(root, ".editorlm", "processed", "scan", "ocr", "manifest.json"), JSON.stringify({ sourceBinding: await fixtureSourceBinding(root, "sources/scan.pdf"), sourcePath: "sources/scan.pdf", sourceFingerprint: "a".repeat(64), pages: [{ page: 1, imagePath }] }), "utf8");
    await writeFile(join(root, ...imagePath.split("/")), tinyPng);
    const service = new ManagedToolService(root, async () => { throw new Error("The PDF viewer must not open for a rendered-page request."); });
    const result = await service.getRenderedPage("sources/scan.pdf", 1);
    assert.equal(result.images[0].source, "sources/scan.pdf");
    assert.equal(result.images[0].page, 1);
    assert.equal(result.images[0].origin, "ocr_snapshot");
    assert.equal(result.images[0].mimeType, "image/png");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("MCP filters submitted pages from the review queue and retains completed unresolved pages", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-ocr-state-"));
  const ocrRoot = join(root, ".editorlm", "processed", "scan", "ocr");
  try {
    await mkdir(join(root, ".editorlm", "state"), { recursive: true });
    await mkdir(ocrRoot, { recursive: true });
    await mkdir(join(root, "sources"), { recursive: true });
    await writeFile(join(root, "sources/scan.pdf"), "original scan");
    await writeFile(join(root, ".editorlm", "state", "source-registry.json"), JSON.stringify({
      ...emptySourceRegistry(), sources: { "sources/scan.pdf": { ...createSourceLifecycle(createHash("sha256").update("original scan").digest("hex")), sourceSha256: createHash("sha256").update("original scan").digest("hex"), lastProcessed: { ocrManifestPath: ".editorlm/processed/scan/ocr/manifest.json" } } },
    }), "utf8");
    await writeFile(join(ocrRoot, "manifest.json"), JSON.stringify({ sourceBinding: await fixtureSourceBinding(root, "sources/scan.pdf"), sourcePath: "sources/scan.pdf", sourceFingerprint: createHash("sha256").update("original scan").digest("hex"), pages: [{ page: 1, mode: "ocr" }, { page: 2, mode: "agent-vision" }] }), "utf8");
    await writeFile(join(ocrRoot, "review-queue.json"), JSON.stringify({ sourceBinding: await fixtureSourceBinding(root, "sources/scan.pdf"), sourcePath: "sources/scan.pdf", items: [{ id: "page-0001", page: 1 }, { id: "page-0002", page: 2 }] }), "utf8");
    await writeFile(join(ocrRoot, "corrections.jsonl"), `${JSON.stringify({ sourceBinding: await fixtureSourceBinding(root, "sources/scan.pdf"), itemId: "page-0001", status: "confirmed" })}\n${JSON.stringify({ sourceBinding: await fixtureSourceBinding(root, "sources/scan.pdf"), itemId: "page-0002", status: "unresolved", note: "handwriting is illegible" })}\n`, "utf8");
    const service = new ManagedToolService(root, async () => undefined);
    assert.deepEqual((await service.getSourceReviewQueue("sources/scan.pdf")).items, []);
    assert.deepEqual(await service.getSourceUnresolvedPages("sources/scan.pdf"), {
      source: "sources/scan.pdf", items: [{ itemId: "page-0002", page: 2, note: "handwriting is illegible", hasReviewedText: false }],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("MCP refuses extraction that would overwrite verified canonical OCR state", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-complete-ocr-"));
  try {
    await mkdir(join(root, ".editorlm", "state"), { recursive: true });
    await mkdir(join(root, "sources"));
    await writeFile(join(root, "sources/scan.pdf"), "original scan");
    const { fileSha256 } = await import("../src/sources/sourceRegistry.js");
    const sourceSha256 = await fileSha256(join(root, "sources/scan.pdf"));
    await writeFile(join(root, ".editorlm", "state", "source-registry.json"), JSON.stringify({
      ...emptySourceRegistry(),
      sources: { "sources/scan.pdf": { ...createSourceLifecycle(sourceSha256), sourceSha256, lastProcessed: { sourceSha256, ocrReviewStatus: "complete" }, lastAttempt: { outcome: "processed" } } },
    }), "utf8");
    const service = new ManagedToolService(root, async () => undefined);
    await assert.rejects(
      () => service.extractSource("sources/scan.pdf"),
      (error: unknown) => (error as { code?: string }).code === "source_already_processed",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("completed OCR reads legacy location-map pointers without changing saved reviews", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-legacy-ocr-"));
  const source = "sources/scan.pdf";
  const artifact = ".editorlm/processed/scan";
  const ocrRoot = join(root, artifact, "ocr");
  try {
    await installRenderFixture(root);
    await mkdir(join(root, ".editorlm", "state"), { recursive: true });
    await mkdir(ocrRoot, { recursive: true });
    await mkdir(join(root, "sources"), { recursive: true });
    await writeFile(join(root, "sources/scan.pdf"), "original scan");
    const registryPath = join(root, ".editorlm", "state", "source-registry.json");
    const registry = JSON.stringify({ ...emptySourceRegistry(), sources: { [source]: { ...createSourceLifecycle(createHash("sha256").update("original scan").digest("hex")), sourceSha256: createHash("sha256").update("original scan").digest("hex"), lastProcessed: {
      locationMapPath: `${artifact}/location-map.json`, ocrReviewStatus: "complete-with-limitations", ocrUnresolvedCount: 1,
    } } } });
    await writeFile(registryPath, registry);
    const corrections = `${JSON.stringify({ sourceBinding: await fixtureSourceBinding(root, "sources/scan.pdf"), itemId: "page-0002", status: "unresolved", note: "Reversed text", reviewedText: "Readable portion" })}\n`;
    await writeFile(registryPath, registry);
    const mapPath = join(root, artifact, "location-map.json");
    await writeFile(mapPath, JSON.stringify({ sourcePath: source, ocrManifestPath: `${artifact}/ocr/manifest.json` }));
    await writeFile(join(ocrRoot, "manifest.json"), JSON.stringify({ sourceBinding: await fixtureSourceBinding(root, source), sourcePath: source, sourceFingerprint: createHash("sha256").update("original scan").digest("hex"), pages: [{ page: 2, mode: "ocr", imagePath: `${artifact}/ocr/page.png` }] }));
    await writeFile(join(ocrRoot, "page.png"), tinyPng);
    await writeFile(join(ocrRoot, "review-queue.json"), JSON.stringify({ sourceBinding: await fixtureSourceBinding(root, source), sourcePath: source, items: [{ id: "page-0002", page: 2 }] }));
    await writeFile(join(ocrRoot, "corrections.jsonl"), corrections);
    const service = new ManagedToolService(root, async () => undefined);
    assert.deepEqual(await service.getSourceUnresolvedPages(source), {
      source, items: [{ itemId: "page-0002", page: 2, note: "Reversed text", hasReviewedText: true }],
    });
    assert.deepEqual((await service.getSourceReviewQueue(source)).items, []);
    assert.equal((await service.getRenderedPage(source, 2)).images[0].origin, "ocr_snapshot");
    assert.equal(await readFile(registryPath, "utf8"), registry);
    assert.equal(await readFile(join(ocrRoot, "corrections.jsonl"), "utf8"), corrections);

    // Pending review state takes precedence over a damaged historical map.
    await writeFile(mapPath, "{broken");
    const pendingRegistry = JSON.parse(registry);
    pendingRegistry.sources[source].ocrPending = { reviewQueuePath: `${artifact}/ocr/review-queue.json` };
    pendingRegistry.sources[source].lastProcessed = { locationMapPath: `${artifact}/location-map.json` };
    await writeFile(registryPath, JSON.stringify(pendingRegistry));
    assert.equal((await service.getSourceUnresolvedPages(source)).items.length, 1);
    await writeFile(registryPath, registry);
    const rejectsState = () => assert.rejects(service.getSourceUnresolvedPages(source), (error: any) => error.code === "invalid_ocr_state");
    await writeFile(mapPath, JSON.stringify({ sourcePath: "sources/other.pdf", ocrManifestPath: `${artifact}/ocr/manifest.json` }));
    await rejectsState();
    await writeFile(mapPath, JSON.stringify({ sourcePath: source, ocrManifestPath: ".editorlm/processed/../../outside.json" }));
    await rejectsState();
    await writeFile(mapPath, JSON.stringify({ sourcePath: source, ocrManifestPath: `${artifact}/ocr/manifest.json` }));
    await writeFile(join(ocrRoot, "manifest.json"), JSON.stringify({ sourcePath: "sources/other.pdf" }));
    await rejectsState();
    await writeFile(mapPath, JSON.stringify({ sourcePath: source, entries: [] }));
    await assert.rejects(service.getSourceUnresolvedPages(source), (error: any) => error.code === "ocr_not_started");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("managed skills preserve the OCR recovery, later visual-review, and finalization contracts", async () => {
  const sourceProcessing = await readFile("gateway/skill-service/skills/source-processing/SKILL.md", "utf8");
  const resolveUnclear = await readFile("gateway/skill-service/shared-references/resolve-unclear-sources.md", "utf8");
  const finalize = await readFile("gateway/skill-service/skills/finalize/SKILL.md", "utf8");
  assert.match(sourceProcessing, /Do not resubmit a source that is queued or processing/);
  assert.match(sourceProcessing, /before proposing it, check whether a decision already exists/);
  assert.match(sourceProcessing, /Embedding and refresh run automatically for all usable canonical sources/);
  assert.doesNotMatch(resolveUnclear, /editorlm_get_source_unresolved_pages/);
  assert.match(resolveUnclear, /editorlm_get_source_review_queue/);
  assert.match(resolveUnclear, /unresolved/);
  assert.match(finalize, /editorlm_open_project_file/);
});

test("Stage 8 packaging includes explicit enable/remove commands without adding panel workflow controls", async () => {
  const manifest = JSON.parse(await readFile("package.json", "utf8")) as {
    contributes?: { commands?: Array<{ command?: string }>; menus?: { commandPalette?: Array<{ command?: string; when?: string }> } };
    scripts?: Record<string, string>;
  };
  const commands = manifest.contributes?.commands?.map((entry) => entry.command) ?? [];
  assert.ok(commands.includes("editorlm.enableCodexTools"));
  assert.ok(commands.includes("editorlm.disableCodexTools"));
  const palette = manifest.contributes?.menus?.commandPalette ?? [];
  assert.ok(palette.some(item => item.command === "editorlm.enableCodexTools" && item.when === "editorlm.codexAvailable"));
  assert.ok(palette.some(item => item.command === "editorlm.enableClaudeTools" && item.when === "editorlm.claudeAvailable"));
  assert.equal(manifest.scripts?.["vscode:uninstall"], "node ./out/src/integrations/uninstall.js");
  const panel = await readFile("src/ui/panel.ts", "utf8");
  assert.doesNotMatch(panel, /enableCodexTools|quote_embedding|embed_sources|semantic_search_sources/);
});

test("uninstall hook removes only receipted Codex leases without VS Code or account access", async () => {
  const codexHome = await mkdtemp(join(tmpdir(), "editorlm-uninstall-"));
  const configPath = join(codexHome, "config.toml");
  await mkdir(codexHome, { recursive: true });
  const original = "model = \"gpt-test\"\n\n[mcp_servers.other]\ncommand = \"other\"\n";
  await writeFile(configPath, original, "utf8");
  const { trackRegistration } = await import("../src/integrations/registrationInventory.js");
  const { updateOwnedCodexRegistration } = await import("../src/integrations/codexMcpOwnership.js");
  const { editorLmApplicationDataRoot } = await import("../src/core/usageConsent.js");
  const environment = { ...process.env, CODEX_HOME: codexHome, LOCALAPPDATA: codexHome, XDG_DATA_HOME: codexHome, HOME: codexHome };
  const inventory = join(editorLmApplicationDataRoot(process.platform, environment, codexHome), "EditorLM", "state", "registrations");
  await trackRegistration({ host: "codex", owner: "test-profile", extensionPath: process.cwd(), project: codexHome, configPath },
    () => updateOwnedCodexRegistration(configPath, "test-profile", { command: process.execPath, serverPath: join(codexHome, "server.js"), registryPath: join(codexHome, "bridges"), medical: false }), inventory);
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ["out/src/integrations/uninstall.js"], {
        cwd: process.cwd(), env: environment, stdio: "pipe",
      });
      child.once("error", reject);
      child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`Uninstall hook exited with ${code}.`)));
    });
    assert.equal((await readFile(configPath, "utf8")).trim(), original.trim());
  } finally {
    await rm(codexHome, { recursive: true, force: true });
  }
});

async function waitFor(predicate: () => boolean): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > 5_000) throw new Error("Timed out waiting for MCP server response.");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function callMcpTool(root: string, call: Record<string, unknown>): Promise<unknown> {
  const child = spawn(process.execPath, ["out/src/mcp/server.js", "--bridge", "unused-bridge.json", "--project-root", root, "--agent-host", "codex"], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
  let response: unknown;
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (data: string) => {
    buffer += data;
    const end = buffer.indexOf("\n");
    if (end >= 0) response = JSON.parse(buffer.slice(0, end));
  });
  try {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: call })}\n`);
    await waitFor(() => response !== undefined || child.exitCode !== null);
    return response;
  } finally {
    child.kill();
  }
}
