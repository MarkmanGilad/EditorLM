const sectionHeader = "[mcp_servers.editorlm]";
export const editorLmMcpTools = [
  "editorlm_manage_capabilities",
  "editorlm_add_ocr_language",
  "editorlm_project_status",
  "editorlm_quote_embedding",
  "editorlm_embed_sources",
  "editorlm_embedding_status",
  "semantic_search_sources",
  "editorlm_open_project_file",
  "editorlm_get_source_processing_status",
  "editorlm_extract_source",
  "editorlm_start_source_ocr",
  "editorlm_get_source_review_queue",
  "editorlm_get_source_unresolved_pages",
  "editorlm_open_source_page",
  "editorlm_get_rendered_source_page",
  "editorlm_submit_source_page_review",
  "editorlm_complete_source_review",
  "editorlm_update_corpus_map",
  "editorlm_estimate_embedding_tokens",
  "editorlm_build_evidence_pdf",
  "editorlm_finalize_document",
  "editorlm_finalize_word",
  "get_project_workflow",
  "get_project_tool_guide",
  "get_skill",
] as const;

export function addEditorLmMcpSection(content: string, command: string, serverPath: string, registryPath: string, medical = false): string {
  const base = removeEditorLmMcpSection(content).trimEnd();
  const trustedTools = [...editorLmMcpTools, ...(medical ? ["search_impairment_schedule"] : [])].map((tool) =>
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
  return content.includes(expected);
}
