import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const installer = "installer/macos/Install-EditorLM.command";

test("macOS Pandoc lookup handles architecture roots and rejects missing or ambiguous executables", async () => {
  const source = (await fs.readFile(installer, "utf8")).replace(/\r\n/g, "\n");
  const program = source.match(/<<'PANDOC_LAYOUT'\n([\s\S]*?)\nPANDOC_LAYOUT/)?.[1];
  assert.ok(program);
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm pandoc "));
  try {
    for (const layout of ["pandoc-3.10.2", "pandoc-3.10.2-arm64", "pandoc-3.10.2-x86_64", ""]) {
      const extracted = join(root, layout || "flat");
      const runtime = join(extracted, layout);
      await fs.mkdir(join(runtime, "bin"), { recursive: true });
      await fs.writeFile(join(runtime, "bin", "pandoc"), "fixture");
      const result: SpawnSyncReturns<string> = spawnSync("python", ["-c", program, extracted], { encoding: "utf8", windowsHide: true });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), resolve(runtime));
    }
    const invalid = join(root, "invalid");
    await fs.mkdir(join(invalid, "bin", "pandoc"), { recursive: true });
    let result = spawnSync("python", ["-c", program, invalid], { encoding: "utf8", windowsHide: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /found 0/);
    for (const name of ["one", "two"]) {
      await fs.mkdir(join(invalid, name, "bin"), { recursive: true });
      await fs.writeFile(join(invalid, name, "bin", "pandoc"), "fixture");
    }
    result = spawnSync("python", ["-c", program, invalid], { encoding: "utf8", windowsHide: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /found 2/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("macOS Python initializes a verified CA bundle before Node download without changing system trust", async () => {
  const source = (await fs.readFile(installer, "utf8")).replace(/\r\n/g, "\n");
  const bundleProgram = source.match(/-c '(from pip\._vendor import certifi;[^']+)'/)?.[1];
  const checkProgram = source.match(/-c '(import os, ssl;[^']+)'/)?.[1];
  assert.ok(bundleProgram && checkProgram);
  const bundle = spawnSync("python", ["-c", bundleProgram], { encoding: "utf8", windowsHide: true });
  assert.equal(bundle.status, 0, bundle.stderr);
  const trusted = spawnSync("python", ["-c", checkProgram], {
    encoding: "utf8", windowsHide: true, env: { ...process.env, SSL_CERT_FILE: bundle.stdout.trim() },
  });
  assert.equal(trusted.status, 0, trusted.stderr);
  const missing = spawnSync("python", ["-c", checkProgram], {
    encoding: "utf8", windowsHide: true, env: { ...process.env, SSL_CERT_FILE: join(tmpdir(), "editorlm-missing-ca.pem") },
  });
  assert.notEqual(missing.status, 0, "Missing CA store must fail closed");
  assert.match(source, /if \[\[ -z "\$\{SSL_CERT_FILE:-\}" \]\]/);
  assert.ok(source.indexOf(checkProgram) < source.indexOf('"$SCRIPT_DIR/install-node-runtime.py"'));
  assert.doesNotMatch(source, /CERT_NONE|_create_unverified_context|curl[^\n]*--insecure/);
});
