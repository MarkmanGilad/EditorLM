import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import { runInNewContext } from "node:vm";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
const { guardSettingsWrite, preparePrint, locateProfilePrint } = createRequire(__filename)(resolve("installer/prepare-print.cjs"));

test("Print startup skips the unregistered destination of its namespace object", async () => {
  // The current Print namespace is returned even when a profile has no saved settings.
  const original = 'async function run(){for(const [s,r] of Object.entries(c)){const a=e.get(s);void 0===a?l.logger.debug(`Settings migration: ${s} was not set`):await e.update(r,a)}};run()';
  const writes: unknown[] = [];
  const context = { c: { "print.alternateBrowser": "print.browser.useAlternate", "print.folder.fileNames": "print.folder.fileNames" },
    e: { get: (key: string) => key === "print.alternateBrowser" ? { path: "", enable: false } : true,
      inspect: (key: string) => key === "print.folder.fileNames" ? { defaultValue: true } : { key },
      update: async (key: string, value: unknown) => { if (key === "print.browser.useAlternate") throw Error("unregistered"); writes.push([key, value]); } },
    l: { logger: { debug() {} } } };
  await assert.rejects(runInNewContext(original, context), /unregistered/);
  await runInNewContext(guardSettingsWrite(original), context);
  assert.deepEqual(writes, [["print.folder.fileNames", true]]);
});

test("Print preparation refuses modified code and unrelated extensions without writing", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-print-"));
  try {
    await mkdir(join(root, "dist"));
    const target = join(root, "dist/extension.js");
    await writeFile(target, "user changes");
    await writeFile(join(root, "package.json"), JSON.stringify({ publisher: "pdconsec", name: "vscode-print", version: "1.6.0", main: "./dist/extension.js" }));
    assert.throws(() => preparePrint(root), /integrity_mismatch/);
    await writeFile(join(root, "package.json"), JSON.stringify({ publisher: "other", name: "vscode-print" }));
    assert.throws(() => preparePrint(root), /identity_mismatch/);
    assert.equal(await readFile(target, "utf8"), "user changes");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Print resolves the named profile with an empty default profile and ignores other installed versions", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-print-profile-"));
  const userRoot = join(root, "user data", "User"), extensions = join(root, "extensions בעברית");
  const selected = join(extensions, "pdconsec.vscode-print-1.6.0");
  const profileRoot = join(userRoot, "profiles", "editorlm-id");
  const registry = join(userRoot, "globalStorage", "storage.json");
  const inventory = join(profileRoot, "extensions.json");
  const entry = { identifier: { id: "pdconsec.vscode-print" }, version: "1.6.0",
    relativeLocation: "pdconsec.vscode-print-1.6.0",
    location: { scheme: "file", path: "/old-portable-drive/print" } };
  try {
    await mkdir(profileRoot, { recursive: true });
    await mkdir(join(userRoot, "globalStorage"), { recursive: true });
    await mkdir(selected, { recursive: true });
    await writeFile(registry, JSON.stringify({ userDataProfiles: [{ name: "EditorLM", location: "editorlm-id" }] }));
    await writeFile(join(extensions, "extensions.json"), "[]");
    await writeFile(inventory, JSON.stringify([entry]));
    await writeFile(join(selected, "package.json"), JSON.stringify({ publisher: "pdconsec", name: "vscode-print", version: "1.6.0" }));
    await mkdir(join(extensions, "pdconsec.vscode-print-9.0.0"));
    assert.equal(locateProfilePrint(userRoot, "EditorLM", extensions), selected);
    // Removing the selected registration must not fall back to another profile.
    await writeFile(join(extensions, "extensions.json"), JSON.stringify([entry]));
    await writeFile(inventory, "[]");
    assert.throws(() => locateProfilePrint(userRoot, "EditorLM", extensions), /extension_missing_or_ambiguous/);
    // An explicitly shared extensions profile does use the default inventory.
    await writeFile(registry, JSON.stringify({ userDataProfiles: [{ name: "EditorLM", location: "editorlm-id", useDefaultFlags: { extensions: true } }] }));
    assert.equal(locateProfilePrint(userRoot, "EditorLM", extensions), selected);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Print profile lookup refuses ambiguous registrations, unsafe paths and mismatched versions", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-print-invalid-"));
  const userRoot = join(root, "User"), extensions = join(root, "extensions");
  const selected = join(extensions, "pdconsec.vscode-print-1.6.0");
  const registry = join(userRoot, "globalStorage", "storage.json");
  const inventory = join(userRoot, "profiles", "editorlm-id", "extensions.json");
  const profile = { name: "EditorLM", location: "editorlm-id" };
  const entry = { identifier: { id: "pdconsec.vscode-print" }, version: "1.6.0", relativeLocation: "pdconsec.vscode-print-1.6.0" };
  try {
    await mkdir(join(userRoot, "profiles", "editorlm-id"), { recursive: true });
    await mkdir(join(userRoot, "globalStorage"), { recursive: true });
    await mkdir(selected, { recursive: true });
    const manifest = JSON.stringify({ publisher: "pdconsec", name: "vscode-print", version: "1.6.0" });
    await writeFile(join(selected, "package.json"), manifest);
    for (const profiles of [[], [profile, profile], [{ ...profile, location: "../outside" }]]) {
      await writeFile(registry, JSON.stringify({ userDataProfiles: profiles }));
      assert.throws(() => locateProfilePrint(userRoot, "EditorLM", extensions), /identity_ambiguous/);
    }
    await writeFile(registry, JSON.stringify({ userDataProfiles: [profile] }));
    for (const [entries, expected] of [
      [[entry, entry], /extension_missing_or_ambiguous/],
      [[{ ...entry, relativeLocation: "../outside" }], /unsafe_location/],
      [[{ ...entry, version: "9.0.0" }], /manifest_mismatch/],
      [[{ ...entry, relativeLocation: undefined, location: { scheme: "https", path: "/remote" } }], /unsafe_location/]
    ] as const) {
      await writeFile(inventory, JSON.stringify(entries));
      assert.throws(() => locateProfilePrint(userRoot, "EditorLM", extensions), expected);
    }
    const locationPath = process.platform === "win32" ? "/" + selected.replace(/\\/g, "/") : selected;
    await writeFile(inventory, JSON.stringify([{ ...entry, relativeLocation: undefined, location: { scheme: "file", path: locationPath } }]));
    assert.equal(locateProfilePrint(userRoot, "EditorLM", extensions), selected);
    assert.equal(await readFile(join(selected, "package.json"), "utf8"), manifest);
  } finally { await rm(root, { recursive: true, force: true }); }
});
