import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { initializeTestProject } from "./projectFixture.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";

test("unregistered, unsupported and misplaced sources return a bounded next action without guidance files", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-status-actions-"));
  try {
    await initializeTestProject(root);
    await mkdir(join(root, ".claude/skills/user-note"), { recursive: true });
    await writeFile(join(root, ".claude/skills/user-note/SKILL.md"), "A host instruction, not source material.");
    await writeFile(join(root, "sources/pending.txt"), "Awaiting watcher registration");
    await writeFile(join(root, "sources/unsupported.customformat"), "Unsupported input");
    await writeFile(join(root, "misplaced.pdf"), "%PDF-1.4");
    await writeFile(join(root, ".mcp.json"), JSON.stringify({ mcpServers: { editorlm: { command: "test-only" } } }));
    await writeFile(join(root, "sources/.mcp.json"), "{}");
    const service = new ManagedToolService(root, async () => { throw Error("Read-only status must not launch work"); });
    const result = await service.sourceProcessingStatus();
    const byPath = new Map(result.sources.map(source => [source.path, source]));
    assert.ok(result.sources.every(source => !source.path.startsWith(".agents/") && !source.path.startsWith(".claude/")), "Neither host's native guidance is a misplaced evidence source.");
    assert.equal(byPath.get("sources/pending.txt")?.state, "automatic_processing_pending");
    assert.match(byPath.get("sources/pending.txt")!.nextAction!, /check status once more.*do not poll repeatedly/);
    assert.equal(byPath.get("sources/unsupported.customformat")?.state, "unsupported");
    assert.match(byPath.get("sources/unsupported.customformat")!.nextAction!, /approved scope.*verified coverage.*focused input/);
    assert.equal(byPath.has(".mcp.json"), false, "Root Claude configuration is not evidence.");
    assert.ok(byPath.has("sources/.mcp.json"), "The exemption is limited to root configuration.");
    assert.equal(byPath.get("misplaced.pdf")?.state, "incorrectly_placed");
    assert.match(byPath.get("misplaced.pdf")!.nextAction!, /regular evidence folder under sources/);
    await processBasicTextSource(root, "sources/pending.txt");
    const registered = (await service.sourceProcessingStatus("sources/pending.txt")).sources[0]!;
    assert.ok(registered.nextAction);
    assert.match(registered.nextAction, /record a source description/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
