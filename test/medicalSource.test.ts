import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { registerMedicalSource } from "../src/capabilities/medicalSource.js";
import { writeProjectCapabilities } from "../src/capabilities/projectState.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";

async function fixture() {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-medical-source-"));
  const options = { capabilityCacheRoot: join(root, "cache"), extensionRoot: join(root, "extension") };
  const installed = join(root, ".editorlm/law/impairment-schedule/DisabilityStatue.html");
  const bytes = Buffer.from("<html><body><p id='s1'>Test regulation</p></body></html>");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await fs.mkdir(join(options.capabilityCacheRoot, "envelopes"), { recursive: true });
  await fs.mkdir(join(options.extensionRoot, "resources"), { recursive: true });
  await fs.mkdir(join(root, ".editorlm/law/impairment-schedule"), { recursive: true });
  await fs.writeFile(installed, bytes);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  await fs.writeFile(join(options.extensionRoot, "resources/capability-trust.json"), JSON.stringify({ schemaVersion: 1, keys: [{ id: "test", publicKey: publicKey.export({ format: "pem", type: "spki" }) }] }));
  const payload = Buffer.from(JSON.stringify({ schemaVersion: 1, keyId: "test", id: "medical.il-disability", version: "1.0.0", category: "expertise", minimumClientVersion: "1.0.0", defaultLocale: "en",
    locales: { en: { title: "Regulations", description: "Test" } }, targets: [{ os: "win32", arch: "x64" }], dependencies: [],
    components: [{ type: "project-assets", handlerVersion: 1, config: { asset: "law.html", destination: "law/impairment-schedule/DisabilityStatue.html" } }], assets: [{ path: "law.html", size: bytes.length, sha256 }] }));
  await fs.writeFile(join(options.capabilityCacheRoot, "envelopes/medical.il-disability@1.0.0.json"), JSON.stringify({ schemaVersion: 1, keyId: "test", payloadBase64: payload.toString("base64"), sha256: createHash("sha256").update(payload).digest("hex"), signatureBase64: sign(null, payload, privateKey).toString("base64") }));
  await writeProjectCapabilities(root, { schemaVersion: 1, hosts: ["codex"], enabled: { "medical.il-disability": { version: "1.0.0", enabledAt: new Date().toISOString() } }, pendingReload: false });
  return { root, options, installed, bytes, sha256 };
}

test("new and upgraded projects publish and register the schedule once without processing or embedding", async () => {
  const { root, options, bytes } = await fixture();
  try {
    const paths = await Promise.all([registerMedicalSource(root, options), registerMedicalSource(root, options)]);
    assert.deepEqual(paths, ["sources/regulations/DisabilityStatue.html", "sources/regulations/DisabilityStatue.html"]);
    assert.deepEqual(await fs.readFile(join(root, paths[0]!)), bytes);
    const registryPath = join(root, ".editorlm/state/source-registry.json");
    const before = await fs.readFile(registryPath, "utf8");
    await registerMedicalSource(root, options);
    assert.equal(await fs.readFile(registryPath, "utf8"), before);
    const record = (await readSourceRegistry(root)).sources[paths[0]!]!;
    assert.equal(record.lastProcessed.kind, "metadata-recorded");
    assert.equal(record.lastProcessed.parsedTextPath, undefined);
    assert.equal(record.navigation?.summaryRequirement?.status, "waived");
    assert.equal(record.navigation?.complete, false);
    assert.match(await fs.readFile(join(root, ".editorlm/knowledge/corpus/CORPUS_MAP.md"), "utf8"), /DisabilityStatue/);
    await assert.rejects(fs.access(join(root, ".editorlm/index.sqlite")), { code: "ENOENT" });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("existing different sources survive and digest-qualified collisions are never overwritten", async () => {
  const { root, options, bytes, sha256 } = await fixture();
  try {
    await fs.mkdir(join(root, "sources/regulations"), { recursive: true });
    const original = join(root, "sources/regulations/DisabilityStatue.html");
    await fs.writeFile(original, "user source");
    const relative = await registerMedicalSource(root, options);
    assert.equal(relative, `sources/regulations/DisabilityStatue-${sha256}.html`);
    assert.equal(await fs.readFile(original, "utf8"), "user source");
    assert.deepEqual(await fs.readFile(join(root, relative!)), bytes);
    await fs.writeFile(join(root, relative!), "edited source");
    await assert.rejects(registerMedicalSource(root, options), /medical_source_collision/);
    assert.equal(await fs.readFile(join(root, relative!), "utf8"), "edited source");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("disabled, untrusted and modified installations cannot publish a source", async () => {
  const { root, options, installed } = await fixture();
  try {
    await fs.writeFile(installed, "modified");
    await assert.rejects(registerMedicalSource(root, options), /medical_source_integrity_invalid/);
    await fs.writeFile(join(options.capabilityCacheRoot, "envelopes/medical.il-disability@1.0.0.json"), "{}");
    await assert.rejects(registerMedicalSource(root, options), /medical_source_identity_unavailable/);
    await writeProjectCapabilities(root, { schemaVersion: 1, hosts: ["codex"], enabled: {}, pendingReload: false });
    assert.equal(await registerMedicalSource(root, options), undefined);
    await assert.rejects(fs.access(join(root, "sources")), { code: "ENOENT" });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
