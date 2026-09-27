import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { agentHosts, agentHostIds } from "../src/core/agentHosts.js";

test("Python and unchanged operator scripts agree with the host/provider registry without executing scripts", async () => {
  const python = await readFile("gateway/skill-service/agent_hosts.py", "utf8");
  const values = [.../AgentHost = Literal\[([^\]]+)\]/.exec(python)![1].matchAll(/"([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(values, agentHostIds);
  for (const filename of ["app.py", "deployment_main.py", "smoke_service.py"]) {
    const text = await readFile(`gateway/skill-service/${filename}`, "utf8");
    assert.match(text, /from agent_hosts import/);
    assert.doesNotMatch(text, /["'](?:codex|claude-code)["']/);
  }
  assert.match(await readFile("gateway/skill-service/Dockerfile", "utf8"), /^COPY [^\n]*agent_hosts\.py[^\n]* \.\/$/m);
  const builder = await readFile("scripts/build-capability-packages.cjs", "utf8");
  const hosts = /\.\.\.\[([^\]]+)\]\.map\(host =>/.exec(builder)![1];
  assert.deepEqual([...hosts.matchAll(/"([^"]+)"/g)].map(match => match[1]), agentHostIds);
  assert.ok(builder.includes('id: `provider.${host}`'));
  assert.deepEqual(agentHostIds.map(host => `provider.${host}`), agentHostIds.map(host => agentHosts[host].providerId));
  for (const filename of ["scripts/promote-installers.cjs", "scripts/verify-capability-container.py"]) {
    const text = await readFile(filename, "utf8");
    const providers = [...new Set([...text.matchAll(/["'](provider\.[a-z-]+)["']/g)].map(match => match[1]))].sort();
    assert.deepEqual(providers, agentHostIds.map(host => agentHosts[host].providerId).sort(), filename);
  }
});
test("host literals outside the registry require a narrow documented exception", async () => {
  const exceptions = JSON.parse(await readFile("test/fixtures/agentHostLiteralExceptions.json", "utf8")) as { file: string; line: string; reason: string }[];
  const seen = new Set<string>();
  const identities = new Set<string>(agentHostIds.flatMap(host => [host, agentHosts[host].providerId]));
  async function visit(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = `${directory}/${entry.name}`;
      if (entry.name.includes("conflicted copy")) continue;
      if (entry.isDirectory()) { await visit(file); continue; }
      if (!file.endsWith(".ts") || file === "src/core/agentHosts.ts") continue;
      const text = await readFile(file, "utf8"), lines = text.split(/\r?\n/);
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      function walk(node: ts.Node) {
        // AST ignores comments and sees both quote styles and template literal parts.
        if ((ts.isStringLiteralLike(node) || node.kind === ts.SyntaxKind.TemplateHead || node.kind === ts.SyntaxKind.TemplateMiddle || node.kind === ts.SyntaxKind.TemplateTail) && identities.has((node as ts.StringLiteral).text)) {
          const line = lines[source.getLineAndCharacterOfPosition(node.getStart(source)).line].trim();
          assert.ok(exceptions.some(item => item.file === file && item.line === line && item.reason.length > 20), `${file}: undocumented host literal: ${line}`);
          seen.add(`${file}:${line}`);
        }
        ts.forEachChild(node, walk);
      }
      walk(source);
    }
  }
  await visit("src");
  for (const entry of exceptions) assert.ok(seen.has(`${entry.file}:${entry.line}`), `Remove obsolete exception: ${entry.file}:${entry.line}`);
});
