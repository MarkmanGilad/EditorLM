import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { withRegistryLock, RegistryBusyError, saveSourceRegistry, emptySourceRegistry, readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { publicError } from "../src/shared/publicError.js";
import { sourceProcessingDiagnostic, ManagedToolService } from "../src/tools/managedToolService.js";

test("registry readers survive a brief sharing violation and preserve the actual previous snapshot", async t => {
  const { root } = await fixture(t);
  const target = path.join(root, ".editorlm/state/source-registry.json");
  const snapshot = { ...emptySourceRegistry(), updatedAt: "published" };
  const previous = JSON.stringify(snapshot);
  await fs.writeFile(target, previous);
  const nodeFs = require("node:fs/promises"), original = nodeFs.readFile;
  let codes = ["EACCES", "EPERM", "EBUSY"];
  t.mock.method(nodeFs, "readFile", (file: string, encoding: string) => {
    const code = file === target && codes.shift();
    return code ? Promise.reject(Object.assign(new Error(code), { code })) : original(file, encoding);
  });
  assert.deepEqual(await readSourceRegistry(root), snapshot);
  codes = ["EACCES"];
  await saveSourceRegistry(root, emptySourceRegistry());
  assert.equal(await fs.readFile(target + ".bak", "utf8"), previous);
  codes = ["EIO", "EACCES", "ENOENT"];
  await assert.rejects(readSourceRegistry(root), { code: "EIO" });
  await assert.rejects(saveSourceRegistry(root, emptySourceRegistry()), { code: "ENOENT" });
  assert.equal(await fs.readFile(target + ".bak", "utf8"), previous);
  codes = Array(8).fill("EACCES");
  await assert.rejects(readSourceRegistry(root), { code: "EACCES" });
  assert.equal(codes.length, 0);
});

if (process.platform === "win32") test("Windows registry I/O outlasts a 1.4 second sharing violation on read and on replace", async t => {
  const { root } = await fixture(t);
  const target = path.join(root, ".editorlm/state/source-registry.json");
  const snapshot = { ...emptySourceRegistry(), updatedAt: "before" };
  const previous = JSON.stringify(snapshot);
  await fs.writeFile(target, previous);
  const nodeFs = require("node:fs/promises");
  const read = nodeFs.readFile, rename = nodeFs.rename;
  const readUntil = performance.now() + 1400;
  let replaceUntil = 0;
  let reads = 0, writes = 0;
  t.mock.method(nodeFs, "readFile", async (name: string, encoding: string) => {
    if (name === target && performance.now() < readUntil) {
      reads++;
      throw Object.assign(Error("busy"), { code: "EBUSY" });
    }
    return read(name, encoding);
  });
  assert.deepEqual(await readSourceRegistry(root), snapshot);
  assert.ok(reads > 0);
  const stages = new Set<string>();
  t.mock.method(nodeFs, "rename", async (from: string, to: string) => {
    if (to === target) {
      stages.add(from);
      if (!replaceUntil) replaceUntil = performance.now() + 1400;
      if (performance.now() < replaceUntil) {
        writes++;
        assert.equal(await read(target, "utf8"), previous);
        throw Object.assign(Error("busy"), { code: "EPERM" });
      }
    }
    return rename(from, to);
  });
  await saveSourceRegistry(root, emptySourceRegistry());
  assert.ok(writes > 0);
  assert.equal(stages.size, 1);
  assert.equal(await fs.readFile(target + ".bak", "utf8"), previous);
  assert.notEqual(await fs.readFile(target, "utf8"), previous);
});

for (const code of ["EPERM", "EACCES", "EBUSY", "ENOSPC"]) {
  test(`registry replacement handles ${code} without removing the previous registry`, async t => {
    const { root } = await fixture(t);
    const target = path.join(root, ".editorlm/state/source-registry.json");
    const previous = JSON.stringify({ ...emptySourceRegistry(), updatedAt: "previous" });
    await fs.writeFile(target, previous);
    const nodeFs = require("node:fs/promises");
    const original = nodeFs.rename;
    let calls = 0;
    t.mock.method(nodeFs, "rename", async (from: string, to: string) => {
      if (to === target && ++calls <= 2) {
        assert.equal(await fs.readFile(target, "utf8"), previous);
        throw Object.assign(new Error(code), { code });
      }
      return original(from, to);
    });
    const operation = saveSourceRegistry(root, emptySourceRegistry());
    if (code === "ENOSPC") {
      await assert.rejects(operation, { code });
      assert.equal(calls, 1);
      assert.equal(await fs.readFile(target, "utf8"), previous);
    } else {
      await operation;
      assert.equal(calls, 3);
      assert.notEqual(await fs.readFile(target, "utf8"), previous);
    }
    assert.equal(await fs.readFile(target + ".bak", "utf8"), previous);
    assert.equal((await fs.readdir(path.dirname(target))).some(name => name.endsWith(".tmp")), false);
  });
}

test("image extraction returns an actionable diagnostic before launching Python", async t => {
  const { root } = await fixture(t);
  await fs.mkdir(path.join(root, "sources"));
  await fs.writeFile(path.join(root, "sources/image.jpg"), "fixture");
  const service = new ManagedToolService(root, async () => {});
  await assert.rejects(service.extractSource("sources/image.jpg"), { code: "source_ocr_required" });
  const status = await service.sourceProcessingStatus("sources/image.jpg");
  assert.equal(status.sources[0].nextAction, "editorlm_start_source_ocr");
  const diagnostic = sourceProcessingDiagnostic("PermissionError: [WinError 5] private path");
  assert.equal(diagnostic?.code, "source_file_access_failed");
  assert.doesNotMatch(diagnostic!.message, /private path/);
});

async function fixture(t: any) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-lock-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const lock = path.join(root, ".editorlm/state/source-registry.lock");
  await fs.mkdir(lock, { recursive: true });
  return { root, lock };
}

test("old empty lock recovers, fresh empty lock allows owner publication", async t => {
  const { root, lock } = await fixture(t);
  const pending = withRegistryLock(root, async () => "entered");
  let entered = false;
  void pending.then(() => { entered = true; });
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(entered, false);
  await fs.writeFile(path.join(lock, "owner"), String(process.pid));
  const old = new Date(Date.now() - 60_000);
  await fs.utimes(lock, old, old);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(entered, false, "an old directory with a live owner must remain locked");
  await fs.unlink(path.join(lock, "owner"));
  await fs.utimes(lock, old, old);
  assert.equal(await pending, "entered");
});

for (const code of ["EBUSY", "ENOTEMPTY", "EPERM"]) {
  test(`cleanup retries ${code} without losing action result`, async t => {
    const { root, lock } = await fixture(t);
    await fs.rmdir(lock);
    const nodeFs = require("node:fs/promises");
    const original = nodeFs.rmdir;
    let calls = 0;
    t.mock.method(nodeFs, "rmdir", (target: string) => {
      if (target === lock && ++calls <= 2) return Promise.reject(Object.assign(new Error(code), { code }));
      return original(target);
    });
    assert.equal(await withRegistryLock(root, async () => 42), 42);
    assert.equal(calls, 3);
  });
}

test("exhausted cleanup preserves action error and leaves recoverable empty lock", async t => {
  const { root, lock } = await fixture(t);
  await fs.rmdir(lock);
  const nodeFs = require("node:fs/promises");
  const original = nodeFs.rmdir;
  const mock = t.mock.method(nodeFs, "rmdir", (target: string) => target === lock
    ? Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" })) : original(target));
  const failure = new Error("action failed");
  await assert.rejects(withRegistryLock(root, async () => { throw failure; }), error => error === failure);
  assert.deepEqual(await fs.readdir(lock), []);
  mock.mock.restore();
  const old = new Date(Date.now() - 60_000);
  await fs.utimes(lock, old, old);
  assert.equal(await withRegistryLock(root, async () => 7), 7);
});

test("registry contention and filesystem errors have truthful public guidance", () => {
  assert.equal(publicError(new RegistryBusyError(), "bridge_error").code, "registry_busy");
  assert.equal(sourceProcessingDiagnostic("RegistryBusyError: registry_busy: Source registry is busy;")?.code, "registry_busy");
  const result = publicError(Object.assign(new Error("private path"), { code: "EBUSY" }), "bridge_error");
  assert.equal(result.code, "bridge_error");
  assert.doesNotMatch(result.message, /Reopen|unavailable|private/);
});

test("live owner timeout reports registry_busy without stealing the lock", async t => {
  const { root, lock } = await fixture(t);
  await fs.writeFile(path.join(lock, "owner"), String(process.pid));
  const now = Date.now();
  let calls = 0;
  t.mock.method(Date, "now", () => now + (calls++ ? 31_000 : 0));
  await assert.rejects(withRegistryLock(root, async () => assert.fail("lock stolen")), { code: "registry_busy" });
  assert.equal(await fs.readFile(path.join(lock, "owner"), "utf8"), String(process.pid));
});

test("Node and Python writers serialize against the same registry lock", async t => {
  const { root, lock } = await fixture(t);
  await fs.rmdir(lock);
  const counter = path.join(root, "counter");
  await fs.writeFile(counter, "0");
  const python = promisify(execFile)("python", ["-c", `import sys,time
from pathlib import Path
sys.path.insert(0,sys.argv[2])
from registry_state import registry_lock
root=Path(sys.argv[1]); counter=root/'counter'
for i in range(60):
    with registry_lock(root):
        n=int(counter.read_text()); time.sleep(0.003); counter.write_text(str(n+1))
`, root, path.resolve("resources/project-shell/tools")]);
  const node = (async () => {
    for (let i = 0; i < 60; i++) await withRegistryLock(root, async () => {
      const n = Number(await fs.readFile(counter, "utf8"));
      await new Promise(resolve => setTimeout(resolve, 3));
      await fs.writeFile(counter, String(n + 1));
    });
  })();
  await Promise.all([python, node]);
  assert.equal(await fs.readFile(counter, "utf8"), "120");
});

test("Python lock has matching grace, timeout code, retry and cleanup behavior", async t => {
  const { root } = await fixture(t);
  const script = `import sys, os, time, errno
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, sys.argv[2])
import registry_state as r
root = Path(sys.argv[1]); lock = root/'.editorlm/state/source-registry.lock'
assert r.OWNERLESS_GRACE_SECONDS == 10
# Windows pending-delete mkdir denial is retried without reclaiming any lock.
denied = PermissionError(errno.EACCES, 'pending delete'); denied.winerror = 5
with patch.object(Path, 'mkdir', side_effect=[denied, None]) as mkdir, patch.object(r.time, 'sleep'):
    r.create_lock_directory(lock)
    assert mkdir.call_count == 2
with patch.object(Path, 'mkdir', side_effect=denied) as mkdir, patch.object(r.time, 'sleep'):
    try: r.create_lock_directory(lock); raise AssertionError('persistent denial hidden')
    except PermissionError: pass
    assert mkdir.call_count == 5
with patch.object(Path, 'mkdir', side_effect=PermissionError(errno.EACCES, 'permission')) as mkdir:
    try: r.create_lock_directory(lock); raise AssertionError('permission hidden')
    except PermissionError: pass
    assert mkdir.call_count == 1
# Fresh directory cannot be reclaimed, including after the wait deadline.
with patch.object(r.time, 'monotonic', side_effect=[0, 31]):
    try:
        with r.registry_lock(root): raise AssertionError('fresh lock stolen')
    except r.RegistryBusyError as e: assert e.code == 'registry_busy'
os.utime(lock, (time.time()-60, time.time()-60))
with r.registry_lock(root): assert (lock/'owner').exists()
original = Path.rmdir
for code in [errno.EBUSY, errno.ENOTEMPTY, errno.EPERM]:
    calls = [0]
    def transient(p):
        calls[0] += 1
        if calls[0] <= 2: raise OSError(code, 'transient')
        return original(p)
    with patch.object(Path, 'rmdir', transient):
        with r.registry_lock(root): pass
    assert calls[0] == 3
with patch.object(Path, 'rmdir', side_effect=OSError(errno.EBUSY, 'busy')), patch.object(r.time, 'sleep'):
    try:
        with r.registry_lock(root): raise ValueError('original failure')
    except ValueError as e: assert str(e) == 'original failure'
assert list(lock.iterdir()) == []
os.utime(lock, (time.time()-60, time.time()-60))
with r.registry_lock(root): pass
print('python lock checks passed')`;
  const result = await promisify(execFile)("python", ["-c", script, root, path.resolve("resources/project-shell/tools")]);
  assert.match(result.stdout, /python lock checks passed/);
});
