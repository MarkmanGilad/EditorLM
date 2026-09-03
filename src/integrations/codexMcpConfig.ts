const sectionHeader = "[mcp_servers.editorlm]";
export const editorLmMcpTools = [
  "editorlm_project_status",
  "editorlm_quote_embedding",
  "editorlm_embed_sources",
  "editorlm_embedding_status",
  "semantic_search_sources",
  "search_impairment_schedule",
  "editorlm_open_project_file",
  "get_project_workflow",
  "get_project_tool_guide",
  "get_skill",
] as const;

export function addEditorLmMcpSection(content: string, command: string, serverPath: string, registryPath: string): string {
  const base = removeEditorLmMcpSection(content).trimEnd();
  const trustedTools = editorLmMcpTools.map((tool) =>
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
