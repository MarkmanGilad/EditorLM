import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { hasEditorLmMcpSection, removeEditorLmMcpSection } from "./codexMcpConfig.js";

async function cleanupEditorLmMcpRegistration(): Promise<void> {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const configPath = path.join(codexHome, "config.toml");
  const current = await fs.readFile(configPath, "utf8").catch(() => "");
  if (!hasEditorLmMcpSection(current)) return;

  const temporary = `${configPath}.${process.pid}.editorlm-uninstall.tmp`;
  await fs.writeFile(temporary, removeEditorLmMcpSection(current), "utf8");
  await fs.rename(temporary, configPath).catch(async () => {
    await fs.copyFile(temporary, configPath);
    await fs.unlink(temporary).catch(() => {});
  });
}

void cleanupEditorLmMcpRegistration().catch((error: unknown) => {
  // Do not block VS Code from completing an uninstall. The explicit
  // "EditorLM: Remove Tools from Codex" command remains available before removal.
  console.error("EditorLM could not remove its Codex MCP registration during uninstall:", error);
});
