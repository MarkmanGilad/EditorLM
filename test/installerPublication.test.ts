import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";

const requireScript = createRequire(resolve("package.json"));
const { verifyLiveRelease, promote } = requireScript("./scripts/promote-installers.cjs");
const { installerNames, uploadInstallers, githubClient } = requireScript("./scripts/upload-installers.cjs");
const expected = [{ id: "editorlm.core", version: "2.2.0", components: [{ skills: ["new-core"] }] }];
const healthy = { status: "ok", skillCatalogRevision: "156", datasetVersion: "1.0.1" };

test("actual latest signed Windows packages resolve together, including optional OCR languages", async () => {
  const { verifyCapabilityRelease } = await import("../src/capabilities/signatures.js");
  const { compareVersions } = await import("../src/capabilities/contracts.js");
  const { resolveCapabilityReleases } = await import("../src/capabilities/resolver.js");
  const trust = JSON.parse(await fs.readFile("resources/capability-trust.json", "utf8"));
  const keys = new Map<string, string>(trust.keys.map((key: {id: string; publicKey: string}) => [key.id, key.publicKey]));
  const releaseRoot = "gateway/skill-service/capability-releases";
  const releases = [];
  for (const entry of await fs.readdir(releaseRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const versions = (await fs.readdir(join(releaseRoot, entry.name))).filter(version => /^\d+\.\d+\.\d+$/.test(version)).sort(compareVersions);
    const signed = await Promise.all(versions.map(async version => verifyCapabilityRelease(
      JSON.parse(await fs.readFile(join(releaseRoot, entry.name, version, "envelope.json"), "utf8")), keys)));
    const release = signed.filter(release => release.targets.some(target => target.os === "win32" && target.arch === "x64")).at(-1);
    if (release) releases.push(release);
  }
  const clientVersion = JSON.parse(await fs.readFile("package.json", "utf8")).version;
  const requested = releases.map(({id, version}) => ({id, version}));
  assert.ok(requested.some(release => release.id === "ocr.fra"));
  assert.equal(resolveCapabilityReleases(requested, releases, {clientVersion, os: "win32", arch: "x64"}).length, releases.length);
});

test("GitHub draft lookup finds the release before its tag exists and preserves real API errors", () => {
  const draft = { id: 10, tag_name: "v2.5.0", draft: true, assets: [] };
  const client = githubClient((_command: string, args: string[]) => args[1].includes('/tags/')
    ? { status: 1, stderr: "gh: Not Found (HTTP 404)", stdout: "" }
    : { status: 0, stdout: JSON.stringify([[draft]]) });
  assert.deepEqual(client.get("v2.5.0"), draft);
  assert.equal(client.get("v2.5.1"), null);
  const forbidden = githubClient(() => ({ status: 1, stderr: "HTTP 403", stdout: "" }));
  assert.throws(() => forbidden.get("v2.5.0"), /HTTP 403/);
});

test("installer publication refuses old services, missing releases, altered declarations and failed authenticated access", async () => {
  for (const failure of ["old-service", "old-dataset", "old-catalog", "altered", "unauthorized"] as const) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-publication-"));
    const candidate = join(root, "release", "candidates");
    const names = installerNames("2.5.0");
    try {
      await fs.mkdir(candidate, { recursive: true });
      for (const name of names) await fs.writeFile(join(candidate, name), `candidate ${name}`);
      const verify = () => verifyLiveRelease({ expected, catalogRevision: "156", datasetVersion: "1.0.1",
        readHealth: async () => ({ ...healthy, ...(failure === "old-service" ? { skillCatalogRevision: "149" } : {}),
          ...(failure === "old-dataset" ? { datasetVersion: "1.0.0" } : {}) }),
        readCatalog: async () => {
          if (failure === "unauthorized") throw Error("authentication required");
          if (failure === "old-catalog") return [{ ...expected[0], version: "2.1.0" }];
          if (failure === "altered") return [{ ...expected[0], components: [] }];
          return expected;
        } });
      await assert.rejects(promote({ root, version: "2.5.0", verify, validateArtifacts: async () => {} }));
      assert.deepEqual(await fs.readdir(join(root, "release")), ["candidates"]);
      for (const name of names) assert.equal(await fs.readFile(join(candidate, name), "utf8"), `candidate ${name}`);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});

test("installer publication rechecks live state on retry and preserves different bytes of an existing version", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-publication-pass-"));
  const candidate = join(root, "release", "candidates");
  let checks = 0;
  const verify = async () => { checks++; return verifyLiveRelease({ expected, catalogRevision: "156", datasetVersion: "1.0.1",
    readHealth: async () => healthy, readCatalog: async () => expected }); };
  try {
    await fs.mkdir(candidate, { recursive: true });
    await fs.writeFile(join(candidate, "editorlm-2.5.0.vsix"), "VSIX");
    await fs.writeFile(join(candidate, "EditorLM-Setup-2.5.0.exe"), "EXE");
    await fs.writeFile(join(candidate, "EditorLM-Setup-2.5.0-macOS.zip"), "MAC");
    for (let i = 0; i < 2; i++) {
      const receipt = await promote({ root, version: "2.5.0", verify, validateArtifacts: async () => {} });
      assert.equal(receipt.artifacts.length, 3);
      assert.equal(await fs.readFile(join(root, "release", "EditorLM-Setup-2.5.0.exe"), "utf8"), "EXE");
    }
    assert.equal(checks, 2);
    await fs.writeFile(join(candidate, "editorlm-2.5.0.vsix"), "different VSIX");
    await assert.rejects(promote({ root, version: "2.5.0", verify, validateArtifacts: async () => {} }), /different bytes/);
    assert.equal(await fs.readFile(join(root, "release", "editorlm-2.5.0.vsix"), "utf8"), "VSIX");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("GitHub upload allows only the exact verified set, publishes after all hashes match, and retries without replacement", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-downloads-"));
  const names = installerNames("2.5.0") as string[];
  let remote: any = null;
  let uploads = 0;
  let publications = 0;
  let rejectUpload = true;
  const { createHash } = await import("node:crypto");
  const client = {
    get: async () => remote,
    create: async (tag: string) => remote = { id: 1, tag_name: tag, draft: true, assets: [], html_url: "https://example.invalid/release" },
    upload: async (_tag: string, file: string) => {
      uploads++;
      if (rejectUpload && uploads === 2) throw Error("interrupted");
      const bytes = await fs.readFile(file);
      remote.assets.push({ name: file.split(/[\\/]/).at(-1), state: "uploaded", size: bytes.length,
        digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}` });
    },
    publish: async () => { assert.equal(remote.assets.length, 3); publications++; remote.draft = false; },
  };
  try {
    const candidate = join(root, "release", "candidates");
    await fs.mkdir(candidate, { recursive: true });
    for (const name of names) await fs.writeFile(join(candidate, name), name);
    await promote({ root, version: "2.5.0", verify: async () => ({}), validateArtifacts: async () => {} });
    await fs.writeFile(join(root, "release", "private-data.json"), "NEVER UPLOAD");
    await assert.rejects(uploadInstallers({ root, version: "2.5.0", client }), /interrupted/);
    assert.equal(remote.draft, true);
    assert.equal(publications, 0);
    rejectUpload = false;
    await uploadInstallers({ root, version: "2.5.0", client });
    assert.equal(publications, 1);
    assert.deepEqual(remote.assets.map((a: any) => a.name).sort(), [...names].sort());
    assert.equal((await uploadInstallers({ root, version: "2.5.0", client })).unchanged, true);
    assert.equal(uploads, 4);
    remote.assets[0].digest = `sha256:${"0".repeat(64)}`;
    await assert.rejects(uploadInstallers({ root, version: "2.5.0", client }), /SHA-256/);
    assert.equal(publications, 1);
    await fs.writeFile(join(root, "release", names[0]), "tampered");
    await assert.rejects(uploadInstallers({ root, version: "2.5.0", client }), /changed/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("installer publication rejects a missing Mac companion, an injected receipt path and unverified uploads", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-downloads-block-"));
  let networkCalls = 0;
  const client = { get: async () => { networkCalls++; throw Error("Network must not be reached"); } };
  try {
    const candidate = join(root, "release", "candidates");
    await fs.mkdir(candidate, { recursive: true });
    for (const name of installerNames("2.5.0").slice(0, 2)) await fs.writeFile(join(candidate, name), name);
    await assert.rejects(promote({ root, version: "2.5.0", verify: async () => { throw Error("not reached"); }, validateArtifacts: async () => {} }), /ENOENT/);
    await assert.rejects(uploadInstallers({ root, version: "2.5.0", client }), /ENOENT/);
    await fs.writeFile(join(root, "release", "verified-2.5.0.json"), JSON.stringify({ clientVersion: "2.5.0", verifiedAt: new Date().toISOString(), artifacts: [{ name: "../secret" }] }));
    await assert.rejects(uploadInstallers({ root, version: "2.5.0", client }), /verified Windows/);
    assert.equal(networkCalls, 0);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
