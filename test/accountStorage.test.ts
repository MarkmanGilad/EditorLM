import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { accountStorageHtml, accountStorageScript } from "../src/ui/accountStorage.js";
import * as warnings from "../src/ui/cloudStorageWarnings.js";

const warningPolicy = { revision: 1, firstPercent: 80, finalPercent: 95 };

function surface(he: boolean) {
  const nodes = new Map<string, any>(), messages: any[] = [];
  let listener: (event: any) => void = () => {};
  for (const id of ["cloud-storage", "cloud-storage-amount", "cloud-storage-status", "refresh-storage"]) {
    const node = { textContent: "", title: "", hidden: true, disabled: false, onclick() {} };
    Object.defineProperty(node, "innerHTML", { set() { throw Error("Quota data must be text only"); } });
    nodes.set(id, node);
  }
  runInNewContext(accountStorageScript(he), {
    api: { postMessage: (message: any) => messages.push(message) },
    document: { getElementById: (id: string) => nodes.get(id) },
    window: { addEventListener: (_name: string, callback: typeof listener) => { listener = callback; } },
  });
  return { nodes, messages, receive: (storage: unknown) => listener({ data: { type: "cloud-storage", storage } }) };
}

test("account storage renders exact large byte counts in both languages and refreshes independently", () => {
  for (const he of [false, true]) {
    const f = surface(he);
    assert.equal(f.messages[0].command, "storage-ready");
    assert.match(accountStorageHtml(he), /id="cloud-storage" hidden/);
    const quota = 2147483647n * 1073741824n;
    f.receive({ enabled: true, state: "available", usedBytes: (quota - 1n).toString(), quotaBytes: quota.toString(), warningPolicy });
    assert.equal(f.nodes.get("cloud-storage").hidden, false);
    assert.equal(f.nodes.get("cloud-storage-amount").textContent, "2,147,483,646.99 / 2,147,483,647.00 GiB");
    assert.equal(f.nodes.get("cloud-storage-amount").title, `${quota - 1n} / ${quota} bytes`);
    assert.match(f.nodes.get("cloud-storage-status").textContent, he ? /כמעט מלאה/ : /nearly full/);
    assert.match(accountStorageHtml(he), /data-action="my-account"/);
    f.nodes.get("refresh-storage").onclick();
    assert.equal(f.messages[1].command, "refresh-storage");
    assert.equal(f.nodes.get("refresh-storage").disabled, true);
    f.receive({ enabled: true, state: "full", usedBytes: quota.toString(), quotaBytes: quota.toString(), warningPolicy });
    assert.equal(f.nodes.get("refresh-storage").disabled, false);
    assert.match(f.nodes.get("cloud-storage-status").textContent, he ? /מלאה/ : /at its limit/);
    f.receive({ enabled: false });
    assert.equal(f.nodes.get("cloud-storage").hidden, true);
    assert.equal(f.nodes.get("cloud-storage-amount").textContent, "");
  }
});

test("unknown, malformed and inconsistent quota messages clear stale amounts without injecting content", () => {
  const f = surface(false);
  const valid = { enabled: true, state: "available", usedBytes: "1", quotaBytes: "2", warningPolicy };
  for (const invalid of [undefined, {}, { enabled: true, state: "unknown" },
    { ...valid, usedBytes: "<img onerror=evil>" }, { ...valid, quotaBytes: "0" },
    { ...valid, usedBytes: "02" }, { ...valid, usedBytes: 1 }, { ...valid, usedBytes: "-1" },
    { ...valid, quotaBytes: "9".repeat(31) }, { ...valid, usedBytes: "2" }, { ...valid, state: "full" },
    { ...valid, warningPolicy: undefined }, { ...valid, warningPolicy: { ...warningPolicy, firstPercent: 95 } }]) {
    f.receive(valid);
    assert.notEqual(f.nodes.get("cloud-storage-amount").title, "");
    f.receive(invalid);
    assert.equal(f.nodes.get("cloud-storage-amount").textContent, "");
    assert.equal(f.nodes.get("cloud-storage-amount").title, "");
    assert.match(f.nodes.get("cloud-storage-status").textContent, /cannot be verified/);
    assert.doesNotMatch(f.nodes.get("cloud-storage-status").textContent, /onerror/);
  }
});

test("account storage publishes only quota metadata and keeps deployment failures unknown", () => {
  const exports: Record<string, any> = {};
  let target = "credits-new-azure", reads = 0, fail = false;
  runInNewContext(readFileSync(path.resolve(__dirname, "../src/ui/accountStorage.js"), "utf8"), {
    exports, require: (name: string) => {
      if (name === "./cloudStorageWarnings.js") return warnings;
      if (name === "../gateway/serviceDeployment.js") return { serviceDeployment: () => {
        if (fail) throw Error("private configuration");
        return { name: target };
      } };
      assert.equal(name, "../gateway/cloudStorage.js");
      return { cloudStorageState: () => { reads++; return { state: "available", usedBytes: "1", quotaBytes: "2", warningPolicy,
        warningScope: "internal-only", privatePath: "secret" }; } };
    },
  });
  const read = () => JSON.parse(JSON.stringify(exports.accountStorageData()));
  assert.deepEqual(read(), { enabled: true, state: "available", usedBytes: "1", quotaBytes: "2", warningPolicy });
  target = "legacy";
  assert.deepEqual(read(), { enabled: false }); assert.equal(reads, 1);
  fail = true;
  assert.deepEqual(read(), { enabled: true, state: "unknown" }); assert.equal(reads, 1);
});

test("storage refresh works during a pending project scan and stops after account page disposal", async () => {
  const filename = path.resolve(__dirname, "../src/usage/usageService.js");
  const nativeRequire = createRequire(filename), exports: Record<string, any> = {};
  let listener: (message: any) => void = () => {}, timer: () => void = () => {};
  let reads = 0, detached = false, cleared = false;
  runInNewContext(readFileSync(filename, "utf8"), {
    exports, __dirname: path.dirname(filename), process,
    require: (name: string) => {
      if (name === "../ui/accountStorage.js") return { accountStorageData: () => { reads++; return { enabled: true, state: "full", usedBytes: "2", quotaBytes: "1" }; } };
      if (name === "../project/projectMigrationGate.js") return { projectMigrationReady: () => new Promise(() => {}) };
      return nativeRequire(name);
    },
    setInterval: (cb: () => void) => { timer = cb; return { unref() {} }; },
    clearInterval: () => { cleared = true; },
  });
  const messages: any[] = [];
  const page = { visible: true, webview: {
    onDidReceiveMessage(cb: typeof listener) { listener = cb; return { dispose() { detached = true; } }; },
    postMessage(message: any) { messages.push(message); },
  } };
  const attachment = exports.attachAccountUsage(page, () => path.resolve("synthetic-pending-project"));
  listener({ command: "usage-ready" }); await Promise.resolve();
  listener({ command: "storage-ready" });
  assert.equal(messages.length, 1); assert.equal(messages[0].type, "cloud-storage");
  assert.equal(messages[0].storage.state, "full");
  listener({ command: "refresh-storage" }); assert.equal(reads, 2);
  page.visible = false; timer(); assert.equal(reads, 2);
  page.visible = true; timer(); assert.equal(reads, 3);
  attachment.dispose(); assert.equal(detached, true); assert.equal(cleared, true);
  listener({ command: "refresh-storage" }); timer(); assert.equal(reads, 3);
});
