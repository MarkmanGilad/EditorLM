import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { openProjectAgentExtension } from "../src/integrations/projectAgentExtension.js";

test("project agent navigation allows only the two known extension IDs", async () => {
  const opened: string[] = [];
  const open = async (id: string) => { opened.push(id); };
  await openProjectAgentExtension("codex", "project-a", "project-a", open);
  await openProjectAgentExtension("claude-code", "project-a", "project-a", open);
  assert.deepEqual(opened, ["openai.chatgpt", "anthropic.claude-code"]);
  for (const host of [undefined, null, {}, "github.copilot", "other.extension", "__proto__"]) {
    await assert.rejects(openProjectAgentExtension(host, "project-a", "project-a", open), /capability_request_invalid/);
  }
  for (const [project, current] of [[undefined, undefined], ["project-a", undefined], ["project-a", "project-b"]]) {
    await assert.rejects(openProjectAgentExtension("claude-code", project, current, open), /capability_local_folder_required/);
  }
  assert.equal(opened.length, 2);
});

test("navigation failure is surfaced and never retries with an enablement or install action", async () => {
  let calls = 0;
  await assert.rejects(openProjectAgentExtension("codex", "a", "a", async () => { calls++; throw Error("unavailable"); }), /unavailable/);
  assert.equal(calls, 1);
});

test("settings routes agent navigation to the native details page without mutating any project", async () => {
  const source = await readFile("src/integrations/capabilityIntegration.ts", "utf8");
  const start = source.indexOf('if (message.action === "openAgentExtension")');
  const block = source.slice(start, source.indexOf('if (message.action === "configureCopilot")', start));
  assert.ok(start > 0);
  assert.match(block, /currentRoots\?\.length === 1/);
  assert.match(block, /uri.scheme === "file"/);
  assert.match(block, /openProjectAgentExtension\(message.host, project, currentProject/);
  assert.match(block, /executeCommand\("extension.open", extensionId\)/);
  assert.doesNotMatch(block, /installExtension|disable|enablement|\.update\(|dispatch|writeFile|reloadWindow/);
});
