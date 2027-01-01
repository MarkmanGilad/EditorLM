import * as path from "node:path";

const sectionHeader = "[mcp_servers.editorlm]";

// Exact 1.3.17-era writer, before shared registration receipts were introduced.
// Do not broaden this to arbitrary TOML with an EditorLM-looking server name.
const legacyTools = [
  "editorlm_project_status", "editorlm_quote_embedding", "editorlm_embed_sources",
  "editorlm_embedding_status", "semantic_search_sources", "search_impairment_schedule",
  "editorlm_open_project_file", "editorlm_get_source_processing_status", "editorlm_extract_source",
  "editorlm_start_source_ocr", "editorlm_get_source_review_queue", "editorlm_get_source_unresolved_pages",
  "editorlm_open_source_page", "editorlm_get_rendered_source_page", "editorlm_submit_source_page_review",
  "editorlm_complete_source_review", "editorlm_update_corpus_map", "editorlm_estimate_embedding_tokens",
  "editorlm_build_evidence_pdf", "editorlm_finalize_document", "editorlm_finalize_word",
  "get_project_workflow", "get_skill_reference", "get_skill",
];

/** Trusted VS Code storage locations, never paths supplied by project content. */
export function legacyEditorLmBridgeRegistryPaths(globalStoragePath: string): string[] {
  const paths = /^[A-Za-z]:[\\/]/.test(globalStoragePath) ? path.win32 : path.posix;
  if (!paths.isAbsolute(globalStoragePath)) return [];
  const storage = paths.resolve(globalStoragePath);
  const equalName = (value: string, expected: string) => paths === path.win32 ? value.toLowerCase() === expected.toLowerCase() : value === expected;
  if (!equalName(paths.basename(storage), "editorlm.editorlm")
    || !equalName(paths.basename(paths.dirname(storage)), "globalStorage")) return [];
  const roots = [paths.join(storage, "mcp-bridges")];
  const profileRoot = paths.dirname(paths.dirname(storage));
  if (equalName(paths.basename(paths.dirname(profileRoot)), "profiles")) {
    // New EditorLM profiles can inherit the old default profile's registration.
    roots.push(paths.join(paths.dirname(paths.dirname(profileRoot)), "globalStorage", "editorlm.editorlm", "mcp-bridges"));
  }
  return roots;
}

/** Recognize only our complete historical template in this installation's storage. */
export function isLegacyEditorLmMcpSection(section: string, registryPath: string): boolean {
  try {
    const normalized = section.replace(/\r\n/g, "\n").trim();
    const command = JSON.parse(normalized.match(/^command = (.+)$/m)?.[1] ?? "null");
    const args = JSON.parse(normalized.match(/^args = (.+)$/m)?.[1] ?? "null");
    if (typeof command !== "string" || !Array.isArray(args) || args.length !== 3 || args.some(arg => typeof arg !== "string") || args[1] !== "--bridge-registry") return false;
    const paths = /^[A-Za-z]:[\\/]/.test(registryPath) ? path.win32 : path.posix;
    const key = (value: string) => paths === path.win32 ? paths.resolve(value).toLowerCase() : paths.resolve(value);
    if (!paths.isAbsolute(command) || !/^node(?:\.exe)?$/i.test(paths.basename(command))
      || !paths.isAbsolute(args[0]) || !paths.isAbsolute(args[2]) || !paths.isAbsolute(registryPath)
      || paths.basename(registryPath) !== "mcp-bridges"
      || key(args[2]) !== key(registryPath)
      || key(args[0]) !== key(paths.join(paths.dirname(registryPath), "mcp-runtime", "mcp", "server.js"))) return false;
    const tools = legacyTools.map(tool => `\n[mcp_servers.editorlm.tools.${tool}]\napproval_mode = "approve"\n`).join("");
    return normalized === `${sectionHeader}\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\nstartup_timeout_sec = 30\n${tools}`.trim();
  } catch { return false; }
}
// A receipt issued before tagging owns exactly these approvals. Keep this list
// independent of future additions to the live MCP catalog.
const toolsBeforeTagging = [
  "editorlm_manage_capabilities",
  "editorlm_add_ocr_language",
  "editorlm_project_status",
  "editorlm_quote_embedding",
  "editorlm_embed_sources",
  "editorlm_embedding_status",
  "semantic_search_sources",
  "editorlm_open_project_file",
  "editorlm_get_source_processing_status",
  "editorlm_read_source_text",
  "editorlm_get_source_line_metadata",
  "editorlm_check_references",
  "editorlm_correct_source_text",
  "editorlm_update_source_record",
  "editorlm_extract_source",
  "editorlm_start_source_ocr",
  "editorlm_transcription_status",
  "editorlm_set_transcription_provider",
  "editorlm_transcribe_source",
  "editorlm_select_active_transcript",
  "editorlm_get_source_review_queue",
  "editorlm_open_source_page",
  "editorlm_get_rendered_source_page",
  "editorlm_submit_source_coverage",
  "editorlm_submit_source_page_review",
  "editorlm_complete_source_review",
  "editorlm_update_corpus_map",
  "editorlm_build_evidence_pdf",
  "editorlm_finalize_document",
  "editorlm_finalize_word",
  "editorlm_office_status",
  "editorlm_word_read",
  "editorlm_word_edit",
  "editorlm_word_revisions",
  "editorlm_excel_read",
  "editorlm_excel_edit",
  "editorlm_pptx_read",
  "editorlm_pptx_edit",
  "get_project_workflow",
  "get_skill_reference",
  "get_skill",
] as const;

const tagPosition = toolsBeforeTagging.indexOf("editorlm_read_source_text");
export const editorLmMcpTools = [
  ...toolsBeforeTagging.slice(0, tagPosition),
  "editorlm_list_tags",
  "editorlm_find_tagged",
  ...toolsBeforeTagging.slice(tagPosition),
] as const;

export type CodexToolPolicy = "current" | "beforeTags";

export function addEditorLmMcpSection(content: string, command: string, serverPath: string, registryPath: string,
  medical = false, policy: CodexToolPolicy = "current"): string {
  const base = removeEditorLmMcpSection(content).trimEnd();
  const approvals = policy === "beforeTags" ? toolsBeforeTagging : editorLmMcpTools;
  const trustedTools = [...approvals, ...(medical ? ["search_impairment_schedule"] : [])].map((tool) =>
    `\n[mcp_servers.editorlm.tools.${tool}]\napproval_mode = "approve"\n`).join("");
  const section = `${sectionHeader}\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify([serverPath, "--bridge-registry", registryPath])}\nstartup_timeout_sec = 30\n${trustedTools}`;
  return `${base}${base ? "\n\n" : ""}${section}`;
}

export function removeEditorLmMcpSection(content: string): string {
  const lines = content.split(/\r?\n/);
  const output: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (/^\s*\[mcp_servers\.editorlm(?:\.|\])/.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping && /^\s*\[/.test(line)) skipping = false;
    if (!skipping) output.push(line);
  }
  return `${output.join("\n").trimEnd()}\n`;
}

export function hasEditorLmMcpSection(content: string): boolean {
  return content.includes(sectionHeader);
}

/**
 * Confirms that the complete EditorLM registration which Codex will read is
 * present.  A section header on its own is not enough: a partial or stale
 * section would make the tools appear disconnected even though registration
 * superficially succeeded.
 */
export function hasCompleteEditorLmMcpRegistration(
  content: string,
  command: string,
  serverPath: string,
  registryPath: string,
  medical = false,
): boolean {
  if (!hasEditorLmMcpSection(content)) return false;
  const expected = addEditorLmMcpSection("", command, serverPath, registryPath, medical).trim();
  return content.replace(/\r\n/g, "\n").includes(expected);
}
