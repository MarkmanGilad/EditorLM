import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capabilityLabel, validateAssetPath, validateRelease, type CapabilityRelease } from "../src/capabilities/contracts.js";
import { resolveCapabilityReleases } from "../src/capabilities/resolver.js";
import { verifyCapabilityRelease } from "../src/capabilities/signatures.js";

const keys = generateKeyPairSync("ed25519");
const trustedKeys = new Map([["test-key", keys.publicKey]]);
const target = { clientVersion: "1.4.0", os: "win32", arch: "x64" } as const;

test("Docker staging copies only signed assets and refuses replacement or corrupt inputs", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-stage-"));
  try {
    const requireScript = createRequire(resolve("package.json"));
    const { stageAssets } = requireScript("./scripts/stage-capability-assets.cjs");
    const { signRelease } = requireScript("./scripts/sign-capability-release.cjs");
    const bytes = Buffer.from("verified data");
    const payload = release({ assets: [{ path: "data.txt", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }] });
    const signed = signRelease(Buffer.from(JSON.stringify(payload)), keys.privateKey.export({ type: "pkcs8", format: "pem" }));
    await fs.writeFile(join(root, "data.txt"), bytes);
    await fs.writeFile(join(root, "unlisted.txt"), "must not be copied");
    await fs.writeFile(join(root, "envelope.json"), JSON.stringify(signed.envelope));
    const input = join(root, "inputs.json");
    const trust = join(root, "trust.json");
    await fs.writeFile(input, JSON.stringify([{ envelopePath: "envelope.json", assetDirectory: "." }]));
    await fs.writeFile(trust, JSON.stringify({ schemaVersion: 1, keys: [{ id: "test-key", publicKey: signed.publicKey }] }));
    const output = join(root, "staged");
    await stageAssets(input, trust, output);
    const destination = join(output, payload.id, payload.version);
    assert.deepEqual((await fs.readdir(destination)).sort(), ["data.txt", "envelope.json"]);
    assert.deepEqual(await fs.readFile(join(destination, "data.txt")), bytes);
    await assert.rejects(stageAssets(input, trust, output), { code: "EEXIST" });
    await fs.writeFile(join(root, "data.txt"), "tampered");
    await assert.rejects(stageAssets(input, trust, join(root, "bad")));
    await assert.rejects(fs.stat(join(root, "bad")), { code: "ENOENT" });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("publication handoff verifies signatures and asset bytes before generating immutable SQL", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-publication-"));
  try {
    const requireScript = createRequire(resolve("package.json"));
    const { preparePublication } = requireScript("./scripts/prepare-capability-publication.cjs");
    const { signRelease } = requireScript("./scripts/sign-capability-release.cjs");
    const bytes = Buffer.from("verified data");
    const payload = release({ assets: [{ path: "data.txt", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }] });
    await fs.writeFile(join(root, "data.txt"), bytes);
    const signed = signRelease(Buffer.from(JSON.stringify(payload)), keys.privateKey.export({ type: "pkcs8", format: "pem" }));
    const inputs = [{ envelope: signed.envelope, assetDirectory: root }];
    const sql = await preparePublication(inputs, trustedKeys);
    assert.match(sql, /^begin;/);
    assert.match(sql, /on conflict \(capability_id, version\) do nothing/);
    assert.doesNotMatch(sql, /do update set status/);
    await assert.rejects(preparePublication(inputs, new Map()), /signing_key_unknown/);
    await fs.writeFile(join(root, "data.txt"), "tampered data");
    await assert.rejects(preparePublication(inputs, trustedKeys), /cache_integrity_invalid/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("capability status handoff verifies identity and emits one-way guarded SQL", () => {
  const requireScript = createRequire(resolve("package.json"));
  const { prepareStatusSql } = requireScript("./scripts/prepare-capability-status.cjs");
  const { signRelease } = requireScript("./scripts/sign-capability-release.cjs");
  const signed = signRelease(Buffer.from(JSON.stringify(release())), keys.privateKey.export({ type: "pkcs8", format: "pem" }));
  const revoke = prepareStatusSql("revoke", signed.envelope, trustedKeys);
  assert.match(revoke, /status = 'revoked', revoked_at = now\(\)/);
  assert.match(revoke, /if not found then raise exception/);
  assert.match(prepareStatusSql("supersede", signed.envelope, trustedKeys), /status = 'superseded', revoked_at = null/);
  assert.throws(() => prepareStatusSql("restore", signed.envelope, trustedKeys), /action_invalid/);
  assert.throws(() => prepareStatusSql("revoke", signed.envelope, new Map()), /signing_key_unknown/);
});

test("OCR publisher verifies inputs, retains license and emits a language-only package", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-ocr-publisher-"));
  try {
    const { buildOcrLanguagePackage } = createRequire(resolve("package.json"))("./scripts/build-ocr-language-package.cjs");
    const data = Buffer.from("test language data");
    const license = Buffer.from("test license");
    const metadata = (bytes: Buffer) => ({ size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    const sources = { schemaVersion: 1, languages: { fra: { ...metadata(data), locale: "fr", title: "French OCR" } }, license: metadata(license) };
    await fs.writeFile(join(root, "fra.traineddata"), data);
    await fs.writeFile(join(root, "tessdata-LICENSE"), license);
    const output = join(root, "release");
    const result = buildOcrLanguagePackage(root, output, "fra", "test-key", "1.0.0", sources) as CapabilityRelease;
    validateRelease(result);
    assert.equal(result.category, "ocr-language");
    assert.equal(result.components[0].config?.locale, "fr");
    assert.deepEqual(await fs.readFile(join(output, "tessdata-LICENSE")), license);
    const current = buildOcrLanguagePackage(root, join(root, "new-core"), "fra", "test-key", "2.3.1", sources, "2.5.4") as CapabilityRelease;
    assert.equal(current.minimumClientVersion, "2.5.4");
    assert.deepEqual(current.dependencies, [{ id: "editorlm.core", version: "2.3.1" }]);
    assert.deepEqual(current.targets, [{ os: "win32", arch: "x64" }]);
    assert.throws(() => buildOcrLanguagePackage(root, join(root, "bad-floor"), "fra", "test-key", "2.3.1", sources, "invalid"));
    assert.throws(() => buildOcrLanguagePackage(root, output, "fra", "test-key", "1.0.0", sources), /new directory/);
    await fs.writeFile(join(root, "fra.traineddata"), "tampered");
    assert.throws(() => buildOcrLanguagePackage(root, join(root, "bad"), "fra", "test-key", "1.0.0", sources), /integrity mismatch/);
    await assert.rejects(fs.stat(join(root, "bad")), { code: "ENOENT" });
    assert.throws(() => buildOcrLanguagePackage(root, join(root, "bad"), "..", "test-key", "1.0.0", sources), /Unknown pinned/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("package builder keeps optional law and executable code out of core and provider releases", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-package-builder-"));
  try {
    const requireScript = createRequire(resolve("package.json"));
    const { buildPackages } = requireScript("./scripts/build-capability-packages.cjs");
    const releases = buildPackages(process.cwd(), join(root, "packages"), "test-key", "1.0.0", { legacyPlatformCore: true }) as CapabilityRelease[];
    assert.equal(releases.length, 5);
    const core = releases.find(release => release.id === "editorlm.core")!;
    assert.equal(core.assets.length, 0);
    assert.equal(core.components[0].config?.skills?.length, 10);
    assert.ok(core.components[0].config?.skills?.some(skill => skill.name === "editorlm-source-acquisition"));
    assert.equal(core.minimumClientVersion, "2.6.14");
    assert.ok(core.components[0].config?.skills?.every(skill => !skill.name.startsWith("editorlm-medical-")));
    const medical = releases.find(release => release.id === "medical.il-disability")!;
    assert.equal(medical.minimumClientVersion, "2.6.14", "The shared Workflow 15 contract requires automatic embedding in the client");
    assert.equal(medical.components[0].config?.skills?.length, 2);
    assert.equal(medical.assets.length, 5);
    for (const name of ["Claim-Template.dotx", "Hebrew-Template.dotx"]) {
      assert.ok(medical.assets.some(asset => asset.path === name));
      assert.ok(medical.components.some(component => component.type === "project-assets" && component.config?.asset === name && component.config.destination === "law/templates/" + name));
    }
    for (const asset of medical.assets) {
      const bytes = await fs.readFile(join(root, "packages", medical.id, medical.version, asset.path));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), asset.sha256);
    }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("Source Acquisition packaging requires its service body and all consumers respect their client floors", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-github-package-"));
  try {
    const fixture = join(root, "repository");
    for (const relative of ["resources/project-shell/skills/stubs", "resources/Law", "resources/templates", "out/src/impairmentSchedule"]) {
      await fs.cp(resolve(relative), join(fixture, relative), { recursive: true });
    }
    const serviceRoot = join(fixture, "gateway/skill-service");
    await fs.mkdir(serviceRoot, { recursive: true });
    const manifest = { skills: { "editorlm-source-acquisition": { directory: "source-acquisition", capability: "editorlm.core", minimumClientVersion: "2.2.8" } } };
    await fs.writeFile(join(serviceRoot, "manifest.json"), JSON.stringify(manifest));
    const { buildPackages } = createRequire(resolve("package.json"))("./scripts/build-capability-packages.cjs");
    assert.throws(() => buildPackages(fixture, join(root, "missing"), "test-key", "3.0.0", { legacyPlatformCore: true }), /service body before activation/);
    await fs.mkdir(join(serviceRoot, "skills/source-acquisition"), { recursive: true });
    await fs.writeFile(join(serviceRoot, "skills/source-acquisition/SKILL.md"), "Test service body only.");
    for (const minimum of ["2.1.11", "2.3.0"]) {
      manifest.skills["editorlm-source-acquisition"].minimumClientVersion = minimum;
      await fs.writeFile(join(serviceRoot, "manifest.json"), JSON.stringify(manifest));
      const releases = buildPackages(fixture, join(root, minimum), "test-key", "3.0.0", { legacyPlatformCore: true }) as CapabilityRelease[];
      const core = releases.find(item => item.id === "editorlm.core")!;
      assert.equal(core.minimumClientVersion, minimum === "2.1.11" ? "2.2.8" : minimum);
      assert.equal(core.components[0].config?.skills?.length, 10);
      assert.ok(core.components[0].config?.skills?.some(skill => skill.name === "editorlm-source-acquisition"));
    }
    Object.assign(manifest, { minimumClientVersion: "4.0.0", projectWorkflow: { minimumClientVersion: "7.0.0" } });
    Object.assign(manifest.skills, {
      "editorlm-medical-evidence-classification": { capability: "medical.il-disability", minimumClientVersion: "5.0.0" },
      "editorlm-draft": { capability: "editorlm.core", minimumClientVersion: "6.0.0" },
    });
    await fs.writeFile(join(serviceRoot, "manifest.json"), JSON.stringify(manifest));
    const gated = buildPackages(fixture, join(root, "all-floors"), "test-key", "3.0.0", { legacyPlatformCore: true }) as CapabilityRelease[];
    assert.equal(gated.find(item => item.id === "editorlm.core")!.minimumClientVersion, "7.0.0");
    assert.equal(gated.find(item => item.id === "medical.il-disability")!.minimumClientVersion, "5.0.0");
    assert.equal(gated.find(item => item.id === "provider.codex")!.minimumClientVersion, "4.0.0");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

function release(overrides: Partial<CapabilityRelease> = {}): CapabilityRelease {
  return {
    schemaVersion: 1,
    keyId: "test-key",
    id: "medical.il-disability",
    version: "1.0.0",
    category: "expertise",
    minimumClientVersion: "1.4.0",
    defaultLocale: "en",
    locales: {
      en: { title: "Disability", description: "Medical committees" },
      he: { title: "נכות", description: "ועדות רפואיות" },
    },
    targets: [{ os: "win32", arch: "x64" }, { os: "darwin", arch: "arm64" }],
    dependencies: [],
    components: [{ type: "managed-data", handlerVersion: 1 }],
    assets: [{ path: "law/schedule.json", size: 2, sha256: createHash("sha256").update("{}").digest("hex") }],
    ...overrides,
  };
}

function envelope(payload = Buffer.from(JSON.stringify(release()))) {
  return {
    schemaVersion: 1 as const,
    keyId: "test-key",
    payloadBase64: payload.toString("base64"),
    sha256: createHash("sha256").update(payload).digest("hex"),
    signatureBase64: sign(null, payload, keys.privateKey).toString("base64"),
  };
}

test("capability signatures authenticate exact bytes, including whitespace and localized labels", () => {
  const signed = envelope(Buffer.from(JSON.stringify(release(), null, 2)));
  const verified = verifyCapabilityRelease(signed, trustedKeys);
  assert.deepEqual(verified, release());
  assert.equal(capabilityLabel(verified, "he-IL").title, "נכות");
  assert.equal(capabilityLabel(verified, "fr").title, "Disability");
  assert.equal(capabilityLabel(verified, "HE").title, "נכות");
});

test("release signing tool produces envelopes accepted by the client without rewriting bytes", () => {
  const requireScript = createRequire(resolve("package.json"));
  const { signRelease } = requireScript("./scripts/sign-capability-release.cjs");
  const bytes = Buffer.from(JSON.stringify(release(), null, 2) + "\n");
  const result = signRelease(bytes, keys.privateKey.export({ format: "pem", type: "pkcs8" }));
  assert.equal(result.envelope.payloadBase64, bytes.toString("base64"));
  assert.deepEqual(verifyCapabilityRelease(result.envelope, new Map([["test-key", result.publicKey]])), release());
});

test("capability signatures reject unknown keys, tampering, forged signatures and mismatched key identities", () => {
  assert.throws(() => verifyCapabilityRelease(envelope(), new Map()), /capability_signing_key_unknown/);
  const signed = envelope();
  const altered = Buffer.from(JSON.stringify(release({ version: "2.0.0" })));
  assert.throws(() => verifyCapabilityRelease({ ...signed, payloadBase64: altered.toString("base64") }, trustedKeys), /capability_hash_invalid/);
  assert.throws(() => verifyCapabilityRelease({ ...signed, payloadBase64: altered.toString("base64"), sha256: createHash("sha256").update(altered).digest("hex") }, trustedKeys), /capability_signature_invalid/);
  assert.throws(() => verifyCapabilityRelease({ ...signed, signatureBase64: Buffer.alloc(64).toString("base64") }, trustedKeys), /capability_signature_invalid/);
  const mismatched = envelope(Buffer.from(JSON.stringify(release({ keyId: "different-key" }))));
  assert.throws(() => verifyCapabilityRelease(mismatched, trustedKeys), /capability_signing_key_mismatch/);
});

test("capability parser rejects malformed encoding, oversized payload, invalid UTF-8 and unsupported schemas", () => {
  const signed = envelope();
  assert.throws(() => verifyCapabilityRelease({ ...signed, payloadBase64: signed.payloadBase64 + "\n" }, trustedKeys));
  assert.throws(() => verifyCapabilityRelease({ ...signed, payloadBase64: "A".repeat(3 * 1024 * 1024) }, trustedKeys));
  assert.throws(() => verifyCapabilityRelease(envelope(Buffer.from([0xff])), trustedKeys), /capability_manifest_invalid/);
  assert.throws(() => verifyCapabilityRelease(envelope(Buffer.from("not JSON")), trustedKeys), /capability_manifest_invalid/);
  assert.throws(() => verifyCapabilityRelease({ ...signed, schemaVersion: 2 }, trustedKeys), /capability_schema_unsupported/);
  assert.throws(() => validateRelease({ ...release(), schemaVersion: 2 }), /capability_schema_unsupported/);
});

test("capability paths reject traversal and Windows aliases on every host", () => {
  for (const path of ["../law", "/tmp/law", "C:/law", "\\\\server\\law", "a\\b", "a//b", "a/./b", "CON.txt", "a/nul", "a/lpt1.json", "a. /file", "a./file", "a /file", "a/%2e%2e/file", "a/file:stream"]) {
    assert.throws(() => validateAssetPath(path), { name: "CapabilityContractError" }, path);
  }
  validateAssetPath("law/תקנות.json");
  validateAssetPath("tessdata/fra.traineddata");
});

test("capability assets reject duplicate, case, Unicode and file-directory collisions", () => {
  const asset = release().assets[0];
  for (const paths of [["law/data", "LAW/DATA"], ["law/data", "law/data/child"], ["law/é", "law/e\u0301"]]) {
    assert.throws(() => validateRelease(release({ assets: paths.map(path => ({ ...asset, path })) })), /capability_asset_path_collision/);
  }
  assert.throws(() => validateRelease(release({ assets: [{ ...asset, size: -1 }] })));
  assert.throws(() => validateRelease(release({ assets: [{ ...asset, sha256: "invalid" }] })));
});

test("capability schema requires localized fallback, known handlers and exact versions", () => {
  assert.throws(() => validateRelease(release({ defaultLocale: "fr" })));
  assert.throws(() => validateRelease({ ...release(), components: [{ type: "shell", handlerVersion: 1 }] }), /capability_handler_unsupported/);
  assert.throws(() => validateRelease({ ...release(), components: [{ type: "managed-data", handlerVersion: 2 }] }), /capability_handler_unsupported/);
  for (const version of ["latest", "^1.0.0", "01.0.0", "1.0", "1.0.0-beta", "999999999999999999999.0.0"]) {
    assert.throws(() => validateRelease(release({ version })));
  }
});

test("capability dependency resolution is exact, dependency-first and independent of host OS", () => {
  const core = release({ id: "editorlm.core", category: "core", assets: [], components: [] });
  const medical = release({ dependencies: [{ id: core.id, version: core.version }] });
  const provider = release({ id: "provider.codex", category: "provider", dependencies: medical.dependencies });
  const requested = [medical, provider].map(({ id, version }) => ({ id, version }));
  const expected = [core, medical, provider];
  assert.deepEqual(resolveCapabilityReleases(requested, [provider, medical, core], target), expected);
  assert.deepEqual(resolveCapabilityReleases(requested, [provider, medical, core], { ...target, os: "darwin", arch: "arm64" }), expected);
  assert.throws(() => resolveCapabilityReleases(requested, [provider, medical, core], { ...target, os: "darwin", arch: "x64" }), /capability_platform_incompatible/);
  assert.throws(() => resolveCapabilityReleases(requested, [provider, medical, core], { ...target, clientVersion: "1.3.21" }), /capability_client_incompatible/);
});

test("capability dependency resolution rejects cycles, missing versions, duplicates and conflicts", () => {
  const a = release({ id: "package.a", dependencies: [{ id: "package.b", version: "1.0.0" }] });
  const b = release({ id: "package.b", dependencies: [{ id: "package.a", version: "1.0.0" }] });
  const requested = [{ id: a.id, version: a.version }];
  assert.throws(() => resolveCapabilityReleases(requested, [a, b], target), /capability_dependency_cycle/);
  assert.throws(() => resolveCapabilityReleases(requested, [a], target), /capability_dependency_missing/);
  assert.throws(() => resolveCapabilityReleases(requested, [a, a], target), /capability_release_duplicate/);
  const b1 = release({ id: "package.b" });
  const b2 = release({ id: "package.b", version: "2.0.0" });
  assert.throws(() => resolveCapabilityReleases([...requested, { id: b2.id, version: b2.version }], [a, b1, b2], target), /capability_dependency_conflict/);
});

test("signed project assets can declare generic system-source paths without allowing traversal", () => {
  const asset = {path: "law.html", size: 10, sha256: "a".repeat(64)};
  const candidate = release({assets: [asset], components: [{type: "project-assets", handlerVersion: 1,
    config: {asset: asset.path, destination: "law/other/law.html", sourcePath: "sources/laws/other.html"}}]});
  assert.doesNotThrow(() => validateRelease(candidate));
  for (const invalid of ["work/law.html", "sources/../work/law.html", "sources/", "/sources/law.html"])
    assert.throws(() => validateRelease({...candidate, components: [{...candidate.components[0], config: {...candidate.components[0]!.config, sourcePath: invalid}}]}));
});
