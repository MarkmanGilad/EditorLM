import assert from "node:assert/strict";
import test from "node:test";
import { StorageWarningMonitor, storageWarningLevel } from "../src/ui/cloudStorageWarnings.js";
import type { CloudStorageState } from "../src/gateway/cloudStorage.js";

const policy = { revision: 7, firstPercent: 63, finalPercent: 87 };
const value = (used: string, quota = "100"): CloudStorageState => ({ state: BigInt(used) < BigInt(quota) ? "available" : "full",
  usedBytes: used, quotaBytes: quota, warningPolicy: policy, warningScope: "deployment/owner/workspace/disk" });

test("thresholds are configurable and exact even above the safe integer range", () => {
  for (const [used, level] of [[0, 0], [62, 0], [63, 1], [86, 1], [87, 2], [99, 2], [100, 3], [101, 3]])
    assert.equal(storageWarningLevel(value(String(used))), level);
  const quota = 100n * 2n ** 60n, boundary = quota * 87n / 100n;
  assert.equal(storageWarningLevel(value(String(boundary - 1n), String(quota))), 1);
  assert.equal(storageWarningLevel(value(String(boundary), String(quota))), 2);
  for (const warningPolicy of [undefined, {}, { ...policy, firstPercent: true }, { ...policy, finalPercent: 100 },
    { ...policy, firstPercent: 87 }, { ...policy, revision: 0 }, { ...policy, revision: 1.5 }, { ...policy, extra: 1 }])
    assert.equal(storageWarningLevel({ ...value("90"), warningPolicy }), undefined);
});

test("warnings survive reopen, distinguish scope and reset only on fresh lower usage or a changed policy/quota", async () => {
  let current = value("63");
  const saved = new Map<string, unknown>(), notices: number[] = [];
  const create = () => new StorageWarningMonitor({ read: () => current, load: key => saved.get(key),
    save: async (key, next) => { saved.set(key, next); }, notify: level => { notices.push(level); } });
  let monitor = create();
  await monitor.check(); await monitor.check(); assert.deepEqual(notices, [1]);
  monitor.dispose(); monitor = create(); await monitor.check(); assert.deepEqual(notices, [1]);
  current = { state: "unknown" }; await monitor.check();
  current = value("64"); await monitor.check(); assert.deepEqual(notices, [1]);
  current = value("87"); await monitor.check(); current = value("100"); await monitor.check();
  assert.deepEqual(notices, [1, 2, 3]);
  current = value("0"); await monitor.check(); current = value("63"); await monitor.check();
  assert.deepEqual(notices, [1, 2, 3, 1]);
  current = { ...value("63"), warningPolicy: { ...policy, revision: 8 } }; await monitor.check();
  assert.equal(notices.length, 5);
  current = { ...current, quotaBytes: "200" }; await monitor.check(); assert.equal(notices.length, 5);
  current = { ...current, usedBytes: "126" }; await monitor.check(); assert.equal(notices.length, 6);
  current = { ...current, warningScope: "another-owner" }; await monitor.check(); assert.equal(notices.length, 7);
  monitor.dispose(); current = value("100"); await monitor.check(); assert.equal(notices.length, 7);
});

test("slow persistence never overlaps checks or notifies after disposal; persistence failure still warns once", async () => {
  let release!: () => void, reads = 0, notices = 0;
  const monitor = new StorageWarningMonitor({ read: () => { reads++; return value("90"); }, load: () => undefined,
    save: () => new Promise<void>(resolve => { release = resolve; }), notify: () => { notices++; } });
  const pending = monitor.check(); await monitor.check(); assert.equal(reads, 1);
  monitor.dispose(); release(); await pending; assert.equal(notices, 0);
  const failed = new StorageWarningMonitor({ read: () => value("90"), load: () => undefined,
    save: async () => { throw Error("disk unavailable"); }, notify: () => { notices++; } });
  await failed.check(); await failed.check(); assert.equal(notices, 1);
});
