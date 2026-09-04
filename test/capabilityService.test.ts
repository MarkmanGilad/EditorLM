import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { CapabilityService } from "../src/capabilities/service.js";
import { commitInstalledState } from "../src/capabilities/state.js";
import { readProjectCapabilities, writeProjectCapabilities } from "../src/capabilities/projectState.js";
import { initializeProject } from "../src/project/projectInitializer.js";
import { readProjectSettings, updateProjectLanguageSettings, buildProjectSettingsMarkdown } from "../src/core/projectSettings.js";
import type { CapabilityRelease } from "../src/capabilities/contracts.js";
import { setupOcrLanguages } from "../src/core/languages.js";

test("adding French OCR or changing output language preserves existing source defaults", () => {
  assert.deepEqual(setupOcrLanguages(["heb"], ["fra"]), ["heb"]);
  assert.deepEqual(setupOcrLanguages(["fra"], []), ["fra"]);
  assert.deepEqual(setupOcrLanguages(undefined, ["fra"]), ["fra"]);
  assert.deepEqual(setupOcrLanguages(undefined, []), ["eng", "heb"]);
});

const base: CapabilityRelease = { schemaVersion: 1, keyId: "test", id: "provider.claude-code", version: "1.0.0", category: "provider",
  minimumClientVersion: "1.4.0", defaultLocale: "en", locales: { en: { title: "Claude", description: "Test" } },
  targets: [{ os: "win32", arch: "x64" }], dependencies: [], components: [{ type: "provider", handlerVersion: 1, config: { host: "claude-code" } }], assets: [] };

async function settle(service: CapabilityService, operationId: string): Promise<any> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const operation = await service.dispatch({ action: "status", operation_id: operationId }) as any;
    if (["completed", "awaiting_host_reload", "cancelled", "failed"].includes(operation.state)) return operation;
    await pause(100);
  }
  assert.fail("Installation did not settle");
}

test("trusted setup has no project effects on cancellation and initializes only selected hosts after approval", async () => {
  for (const approved of [false, true]) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-setup-"));
    const project = join(root, "project");
    await fs.mkdir(project);
    let hostInstalls = 0;
    let authorized = false;
    const service = new CapabilityService({ root: join(root, "cache"), project, scope: "account/project", keys: new Map(), tessdata: join(root, "tessdata"),
      confirm: async () => { assert.deepEqual(await fs.readdir(project), []); return approved; }, confirmChange: async () => false,
      installHost: async () => { assert.equal(authorized, true); hostInstalls++; },
      gateway: { catalog: async () => [base], resolve: async () => ({ releases: [base], totalBytes: 0 }), authorize: async () => { authorized = true; }, asset: async () => new Response() },
    });
    try {
      const operation = await service.installSetup([base.id], { hosts: ["claude-code"], settings: { conversation: "Hebrew", artifact: "French", ocrLanguages: ["eng", "heb"] } }, "setup-key");
      const result = await settle(service, operation.operationId);
      assert.equal(result.state, approved ? "awaiting_host_reload" : "cancelled", result.error);
      assert.equal(hostInstalls, approved ? 1 : 0);
      if (!approved) assert.deepEqual(await fs.readdir(project), []);
      else {
        assert.deepEqual((await readProjectCapabilities(project)).hosts, ["claude-code"]);
        assert.equal((await readProjectSettings(project))?.artifact, "French");
        await fs.access(join(project, "CLAUDE.md"));
        await assert.rejects(fs.access(join(project, "AGENTS.md")));
      }
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});

test("existing-project setup changes language defaults transactionally and preserves user notes", async () => {
  for (const outcome of ["success", "cancel", "failure"] as const) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-language-update-"));
    const project = join(root, "project");
    try {
      await initializeProject(project, { conversation: "Hebrew", artifact: "Hebrew" });
      const target = join(project, ".editorlm", "PROJECT_SETTINGS.md");
      await fs.appendFile(target, "\nUser note: preserve this exactly.\n");
      const before = await fs.readFile(target, "utf8");
      const service = new CapabilityService({ root: join(root, "cache"), project, scope: "language-update", keys: new Map(), tessdata: join(root, "tessdata"),
        confirm: async () => outcome !== "cancel", confirmChange: async () => false,
        installHost: async () => { if (outcome === "failure") throw Error("provider failure"); },
        gateway: { catalog: async () => [base], resolve: async () => ({ releases: [base], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
      });
      const operation = await service.installSetup([base.id], { hosts: ["claude-code"], settings: { conversation: "English", artifact: "French", ocrLanguages: ["eng", "heb"] } }, "language-update");
      const result = await settle(service, operation.operationId);
      assert.equal(result.state, outcome === "success" ? "awaiting_host_reload" : outcome === "cancel" ? "cancelled" : "failed");
      if (outcome === "success") {
        assert.equal((await readProjectSettings(project))?.artifact, "French");
        assert.deepEqual((await readProjectSettings(project))?.ocrLanguages, ["eng", "heb"]);
        assert.match(await fs.readFile(target, "utf8"), /User note: preserve this exactly\.\n$/);
      } else assert.equal(await fs.readFile(target, "utf8"), before);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});

test("language changes reject customized managed rules rather than overwriting them", () => {
  const settings = buildProjectSettingsMarkdown({ conversation: "Hebrew", artifact: "Hebrew", layoutVersion: 2 });
  const edited = settings.replace("Write every response", "User custom rule: write every response");
  assert.throws(() => updateProjectLanguageSettings(edited, { conversation: "English", artifact: "Hebrew" }), /language_rule_conflict/);
});

test("already installed OCR language verifies signed local metadata and bytes without network or confirmation", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-offline-language-"));
  const keys = generateKeyPairSync("ed25519");
  const bytes = Buffer.from("test French data");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const release: CapabilityRelease = { ...base, id: "ocr.fr", category: "ocr-language", components: [{ type: "ocr-language", handlerVersion: 1, config: { locale: "fr", language: "fra", asset: "fra.traineddata" } }], assets: [{ path: "fra.traineddata", size: bytes.length, sha256: hash }] };
  const payload = Buffer.from(JSON.stringify(release));
  const envelope = { schemaVersion: 1, keyId: "test", payloadBase64: payload.toString("base64"), sha256: createHash("sha256").update(payload).digest("hex"), signatureBase64: sign(null, payload, keys.privateKey).toString("base64") };
  const unexpected = async (): Promise<never> => { throw Error("Network or confirmation called while offline"); };
  const service = new CapabilityService({ root, project: join(root, "project"), scope: "offline", keys: new Map([["test", keys.publicKey.export({ type: "spki", format: "pem" }).toString()]]), tessdata: join(root, "tessdata"), confirm: unexpected, confirmChange: unexpected, installHost: unexpected,
    gateway: { catalog: unexpected, resolve: unexpected, authorize: unexpected, asset: unexpected } });
  try {
    await fs.mkdir(join(root, release.id, release.version), { recursive: true });
    await fs.mkdir(join(root, "envelopes"));
    await fs.mkdir(join(root, "tessdata"));
    await fs.writeFile(join(root, release.id, release.version, "fra.traineddata"), bytes);
    await fs.writeFile(join(root, "tessdata", "fra.traineddata"), bytes);
    await fs.writeFile(join(root, "envelopes", `${release.id}@${release.version}.json`), JSON.stringify(envelope));
    await commitInstalledState(root, "offline", [release], false);
    assert.deepEqual(await service.dispatch({ action: "add_ocr_language", language: "fr" }), { status: "already_installed", language: "fra", version: "1.0.0" });
    await fs.writeFile(join(root, "tessdata", "fra.traineddata"), "corrupt");
    await assert.rejects(service.dispatch({ action: "add_ocr_language", language: "fr" }), /ocr_language_invalid/);
    await assert.rejects(service.dispatch({ action: "install", ids: [base.id], confirmed: true }), /capability_request_invalid/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("provider deactivation requires another ready host and never removes installed extensions", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-disable-host-"));
  let ready = false;
  let disabled = 0;
  let confirmations = 0;
  const project = join(root, "project");
  const service = new CapabilityService({ root: join(root, "cache"), project, scope: "hosts", keys: new Map(), tessdata: join(root, "tessdata"),
    confirm: async () => false, confirmChange: async () => { confirmations++; return true; }, installHost: async () => assert.fail("Must not install"),
    isHostReady: async () => ready, disableHost: async () => { disabled++; },
    gateway: { catalog: async () => [], resolve: async () => assert.fail("Disable must not resolve or download"), authorize: async () => {}, asset: async () => assert.fail("Must not download") } });
  try {
    const state = await readProjectCapabilities(project);
    state.hosts = ["codex", "claude-code"];
    state.enabled = { "provider.codex": { version: "1.0.0", enabledAt: new Date().toISOString() }, "provider.claude-code": { version: "1.0.0", enabledAt: new Date().toISOString() } };
    await writeProjectCapabilities(project, state);
    await initializeProject(project, { conversation: "Hebrew", artifact: "Hebrew" });
    const blocked = await service.dispatch({ action: "disable", ids: ["provider.claude-code"], idempotency_key: "blocked-key" }) as any;
    assert.equal((await settle(service, blocked.operationId)).error, "capability_ready_provider_required");
    assert.equal(confirmations, 0);
    ready = true;
    const removed = await service.dispatch({ action: "disable", ids: ["provider.claude-code"], idempotency_key: "remove-key" }) as any;
    assert.equal((await settle(service, removed.operationId)).state, "awaiting_host_reload");
    assert.deepEqual((await readProjectCapabilities(project)).hosts, ["codex"]);
    assert.equal(disabled, 1);
    assert.equal(confirmations, 1);
    const last = await service.dispatch({ action: "disable", ids: ["provider.codex"], idempotency_key: "last-host-key" }) as any;
    assert.equal((await settle(service, last.operationId)).error, "capability_provider_required");
    assert.equal(disabled, 1);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
