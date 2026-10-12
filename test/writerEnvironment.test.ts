import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import test from "node:test";
import { createWriterEnvironmentValidator, probeWriterEnvironment, writerEnvironmentPlatformIssue, writerProbeExecutable } from "../src/shared/writerEnvironment.js";
import { writerEnvironmentProbe } from "../src/shared/writerEnvironmentProbe.js";
const exec = promisify(execFile);

test("unsupported rendering platforms report a distinct diagnostic before launching a probe", async () => {
  for (const platform of ["freebsd", "openbsd"] as const) {
    assert.equal(writerEnvironmentPlatformIssue(platform)?.code, "writer_environment_unsupported_platform");
    await assert.rejects(probeWriterEnvironment(platform), { code: "writer_environment_unsupported_platform", message: /only on Linux, Windows and macOS/ });
  }
  for (const platform of ["win32", "darwin", "linux"] as const) assert.equal(writerEnvironmentPlatformIssue(platform), undefined);
});

test("Linux Writer probes resolve the installed cloud Python alias and fail closed without an absolute runtime root", () => {
  assert.equal(writerProbeExecutable("linux", { HOME: "/home/editorlm" }), "/home/editorlm/.local/share/EditorLM/runtime/python-3.12.10/bin/python3");
  assert.equal(writerProbeExecutable("linux", { HOME: "/home/editorlm", XDG_DATA_HOME: "/srv/user-data" }), "/srv/user-data/EditorLM/runtime/python-3.12.10/bin/python3");
  assert.equal(writerProbeExecutable("linux", { HOME: "/home/editorlm", XDG_DATA_HOME: "" }), "/home/editorlm/.local/share/EditorLM/runtime/python-3.12.10/bin/python3");
  for (const environment of [{}, { HOME: "relative" }, { HOME: "/home/editorlm", XDG_DATA_HOME: "relative" }]) {
    assert.equal(writerProbeExecutable("linux", environment), undefined);
  }
  assert.equal(writerProbeExecutable("freebsd", { HOME: "/home/editorlm" }), undefined);
});

test("Linux runs the read-only environment probe through its private runtime alias", { skip: process.platform !== "linux" }, async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-linux-writer-"));
  const previous = process.env.XDG_DATA_HOME;
  try {
    const python = (await exec("python", ["-I", "-B", "-c", "import sys; print(sys.executable)"])).stdout.trim();
    const executable = writerProbeExecutable("linux", { XDG_DATA_HOME: root })!;
    await fs.mkdir(path.dirname(executable), { recursive: true });
    await fs.symlink(python, executable);
    process.env.XDG_DATA_HOME = root;
    try {
      const observed: any = await probeWriterEnvironment();
      assert.ok(observed === null || observed.rendererEnvironment.basis === "file-metadata-v1");
      if (observed) assert.ok(Array.isArray(observed.fontEnvironment.files));
    } catch (error) {
      // The probe must still reject an unsupported renderer directory alias.
      assert.match(String((error as { stderr?: string }).stderr), /ValueError: writer_environment_directory_link/);
    }
    assert.deepEqual(await fs.readdir(path.dirname(executable)), ["python3"]);
  } finally {
    if (previous === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = previous;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("Writer environment checks reject changed/unknown inputs and probe only once per check scope", async () => {
  const environment = { rendererEnvironment: { schemaVersion: 1, basis: "file-metadata-v1", sha256: "a".repeat(64) },
    fontEnvironment: { files: [{ path: "fixture", sha256: "b".repeat(64) }], unavailableRoots: [], platform: "fixture" } };
  const options = { ExportNotes: { type: "boolean", value: "false" } };
  const state = { ...environment, rendererVersion: "1.2.3", options,
    identity: { kind: "writer-pdf", version: 6, renderer: "1.2.3", options, ...environment } };
  let calls = 0;
  const valid = createWriterEnvironmentValidator(async () => { calls++; return structuredClone(environment); });
  assert.equal(await valid(state), true); assert.equal(await valid(state), true); assert.equal(calls, 1);
  const calcOptions = { SinglePageSheets: { type: 'boolean', value: 'true' } };
  const calc = { ...structuredClone(state), options: calcOptions,
    identity: { ...structuredClone(state.identity), kind: 'calc-pdf', version: 2, options: calcOptions } };
  assert.equal(await valid(calc), true);
  assert.equal(await valid({ ...calc, identity: { ...calc.identity, version: 1 } }), false);
  assert.equal(await valid({ ...calc, identity: { ...calc.identity, version: 6 } }), false);
  assert.equal(await valid({ ...calc, options: state.options }), false);
  for (const change of [
    (s: any) => { s.identity.version = 4; },
    (s: any) => { s.identity.version = 5; },
    (s: any) => { delete s.rendererEnvironment; },
    (s: any) => { s.rendererVersion = "changed"; },
    (s: any) => { s.fontEnvironment.unavailableRoots.push("unreadable"); },
    (s: any) => { s.options = {}; },
  ]) {
    const copy = structuredClone(state); change(copy);
    assert.equal(await valid(copy), false);
  }
  for (const change of [
    (e: any) => { e.rendererEnvironment.sha256 = "c".repeat(64); },
    (e: any) => { e.fontEnvironment.files[0].sha256 = "d".repeat(64); },
    (e: any) => { e.fontEnvironment.files = []; },
    (e: any) => { e.fontEnvironment.unavailableRoots = ["unreadable-font-directory"]; },
    (e: any) => { e.fontEnvironment.files.push({ path: "new-font", sha256: "e".repeat(64) }); },
  ]) {
    const changed = structuredClone(environment); change(changed);
    assert.equal(await createWriterEnvironmentValidator(async () => changed)(state), false);
  }
  assert.equal(await createWriterEnvironmentValidator(async () => null)(state), false);
  assert.equal(await createWriterEnvironmentValidator(async () => { throw new Error("unavailable"); })(state), false);
});

test("The isolated probe matches canonical helpers and does not import or write project Python files", async () => {
  const generated = await exec("python", ["-I", "-B", "-c", "import runpy,sys;sys.stdout.buffer.write(runpy.run_path('scripts/generate-writer-probe.py')['generated_source']().encode('utf-8'))"]);
  assert.equal(await fs.readFile("src/shared/writerEnvironmentProbe.ts", "utf8"), generated.stdout);
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-readonly-probe-"));
  try {
    await fs.writeFile(path.join(root, "platform.py"), "raise RuntimeError('project import forbidden')\n");
    await fs.writeFile(path.join(root, "json.py"), "raise RuntimeError('project import forbidden')\n");
    try {
      const result = await exec("python", ["-I", "-B", "-c", writerEnvironmentProbe], { cwd: root, timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
      const state = JSON.parse(result.stdout);
      assert.ok(state === null || state.rendererEnvironment.basis === "file-metadata-v1");
    } catch (error) {
      // Directory aliases are explicitly unsupported; still verify no project files changed.
      assert.match(String((error as { stderr?: string }).stderr), /ValueError: writer_environment_directory_link/);
    }
    assert.deepEqual((await fs.readdir(root)).sort(), ["json.py", "platform.py"]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
