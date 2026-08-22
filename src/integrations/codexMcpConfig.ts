const sectionHeader = "[mcp_servers.editorlm]";

export function addEditorLmMcpSection(content: string, command: string, serverPath: string, descriptorPath: string): string {
  const base = removeEditorLmMcpSection(content).trimEnd();
  const section = `${sectionHeader}\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify([serverPath, "--bridge", descriptorPath])}\nstartup_timeout_sec = 30\n`;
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

export function shouldOfferEditorLmMcpRegistration(registered: boolean, alreadyOffered: boolean): boolean {
  return !registered && !alreadyOffered;
}
