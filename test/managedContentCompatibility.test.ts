import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { managedContentMinimumVersions, requireCompatibleManagedContent } from "../src/gateway/managedContentCompatibility.js";
import { SkillGatewayClient } from "../src/gateway/skillGatewayClient.js";
import { ProjectWorkflowGatewayClient } from "../src/gateway/projectWorkflowGatewayClient.js";
import { publicError } from "../src/shared/publicError.js";

test("managed compatibility floors accept the assembled release and newer bodies without pinning a catalog", () => {
  const manifest = JSON.parse(readFileSync("gateway/skill-service/manifest.json", "utf8"));
  const versions: Record<string, string> = { workflow: manifest.projectWorkflow.version,
    ...Object.fromEntries(Object.entries(manifest.skills).map(([name, entry]: [string, any]) => [name, entry.version])) };
  for (const name of Object.keys(manifest.skills)) assert.ok(managedContentMinimumVersions[name], `${name} must have an explicit floor`);
  for (const name of ['editorlm-document-review', 'editorlm-evidence-assessment', 'editorlm-source-acquisition', 'editorlm-source-summary']) assert.ok(managedContentMinimumVersions[name], name);
  for (const [name, floor] of Object.entries(managedContentMinimumVersions)) {
    assert.ok(versions[name], name);
    assert.doesNotThrow(() => requireCompatibleManagedContent(name, versions[name]));
    assert.doesNotThrow(() => requireCompatibleManagedContent(name, "9.0.0"));
    assert.throws(() => requireCompatibleManagedContent(name, "0.0.0"), /managed_service_update_required/);
    assert.throws(() => requireCompatibleManagedContent(name, floor + "-rc.1"), /managed_service_update_required/);
  }
});

for (const kind of ["workflow", "editorlm-source-processing", "editorlm-medical-committee-argument", "editorlm-document-review", "editorlm-evidence-assessment", "editorlm-source-acquisition", "editorlm-source-summary"]) {
  test(`managed ${kind} rejects obsolete authenticated content but accepts matching and future compatible bodies`, async () => {
    const request = { name: kind, clientVersion: "2.2.48", platform: "windows" as const, requestId: randomUUID(),
      host: "claude-code" as const, capabilities: [] };
    const body = "# Complete controlled managed body\n";
    let version = "0.0.0", minimumClientVersion = "2.2.47", calls = 0;
    const options = { serviceUrl: "https://skills.editorlm.example", sessionProvider: { getActiveAccessToken: async () => "fixture-token" },
      fetchImplementation: async () => {
        calls++;
        return new Response(JSON.stringify({ name: kind, version, minimumClientVersion, body,
          sha256: createHash("sha256").update(body).digest("hex"), requestId: request.requestId,
          expiresAt: new Date(Date.now() + 60000).toISOString(), context: { host: request.host, capabilities: [] }, droppedCapabilities: [] }),
          { headers: { "Content-Type": "application/json" } });
      } };
    const invoke = kind === "workflow" ? () => new ProjectWorkflowGatewayClient(options).getProjectWorkflow(request)
      : () => new SkillGatewayClient(options).getSkill(request);
    await assert.rejects(invoke, error => {
      const response = publicError(error, "internal_error");
      assert.equal(response.code, "managed_service_update_required");
      assert.match(response.message, /update the matching guidance/);
      assert.ok(!response.message.includes(body));
      return true;
    });
    assert.equal(calls, 1, "An obsolete body is not a transient transport failure to retry");
    version = managedContentMinimumVersions[kind]!;
    assert.equal((await invoke()).body, body);
    version = "9.0.0";
    assert.equal((await invoke()).body, body);
    minimumClientVersion = "9.0.0";
    await assert.rejects(invoke, /incompatible/);
  });
}
