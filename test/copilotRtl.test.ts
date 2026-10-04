import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
const requireScript = createRequire(resolve("package.json"));
const { apply, inspect, checksum, block, bundleKey, hook } = requireScript("./vendor/copilot-rtl/patch.cjs");
const source = resolve("vendor/copilot-rtl");
function fixture(kind = "electron-browser", newline = "\n", bundle?: string) {
  const root = fs.mkdtempSync(join(tmpdir(), "editorlm-copilot-rtl-"));
  const key = "vs/code/" + kind + "/workbench/workbench.html";
  const file = join(root, "out", key);
  fs.mkdirSync(join(file, ".."), { recursive: true });
  const original = "<html>" + newline + "\t<head>" + newline + "\t</head>" + newline + "<body></body></html>" + newline;
  fs.writeFileSync(file, original);
  fs.writeFileSync(join(root, "out", "other.js"), "untouched");
  const product = { commit: "fixture-commit", nameShort: "Code", checksums: { [key]: checksum(Buffer.from(original)), "other.js": checksum(Buffer.from("untouched")) } } as { commit: string; nameShort: string; checksums: Record<string, string> };
  if (bundle !== undefined) {
    fs.mkdirSync(join(root, "out", bundleKey, ".."), { recursive: true });
    fs.writeFileSync(join(root, "out", bundleKey), bundle);
    product.checksums[bundleKey] = checksum(Buffer.from(bundle));
  }
  fs.writeFileSync(join(root, "product.json"), JSON.stringify(product));
  return { root, file, key, original, product, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
function verify(root: string) {
  const product = JSON.parse(fs.readFileSync(join(root, "product.json"), "utf8"));
  for (const [key, expected] of Object.entries(product.checksums)) assert.equal(checksum(fs.readFileSync(join(root, "out", key))), expected, key);
  return product;
}
test("RTL preparation preserves all integrity checks and is ready before VS Code caches product metadata", () => {
  const f = fixture();
  try {
    assert.equal(inspect(f.root).changed, true);
    assert.equal(apply(f.root, source), true);
    const product = verify(f.root);
    assert.deepEqual(Object.keys(product.checksums), Object.keys(f.product.checksums));
    assert.equal(product.checksums["other.js"], f.product.checksums["other.js"]);
    assert.equal(product.nameShort, "Code");
    assert.equal(inspect(f.root).changed, false);
    assert.equal(apply(f.root, source), false);
    assert.notEqual(product.checksums[f.key], f.product.checksums[f.key], "a running main process needs a full restart");
    assert.match(fs.readFileSync(f.file, "utf8"), /copilot-rtl-fix.js/);
    assert.equal(fs.readFileSync(join(f.file, "../vscode-copilot-rtl/copilot-rtl-fix.js"), "utf8"), fs.readFileSync(join(source, "rtl-fix.js"), "utf8"));
  } finally { f.cleanup(); }
});
test("Disable restores exact original bytes including indentation and CRLF on supported workbench layouts", () => {
  for (const kind of ["electron-browser", "electron-sandbox"]) for (const newline of ["\n", "\r\n"]) {
    const f = fixture(kind, newline);
    try {
      apply(f.root, source);
      assert.equal(apply(f.root, source, false), true);
      assert.equal(fs.readFileSync(f.file, "utf8"), f.original);
      assert.deepEqual(verify(f.root), f.product);
      assert.equal(apply(f.root, source, false), false);
    } finally { f.cleanup(); }
  }
});
test("Existing exact NabiKAZ block is repaired without reapplying or stacking the injection", () => {
  const f = fixture();
  try {
    const patched = f.original.replace("</head>", block + "</head>");
    fs.writeFileSync(f.file, patched);
    apply(f.root, source);
    assert.equal(fs.readFileSync(f.file, "utf8"), patched);
    verify(f.root);
    apply(f.root, source, false);
    assert.equal(fs.readFileSync(f.file, "utf8"), f.original);
  } finally { f.cleanup(); }
});
test("Unknown HTML changes, duplicate patches and unrelated damage never get accepted by updating checksums", () => {
  for (const damage of ["html", "other", "duplicate", "owned"]) {
    const f = fixture();
    try {
      if (damage === "owned") apply(f.root, source);
      const before = fs.readFileSync(join(f.root, "product.json"));
      if (damage === "other") fs.writeFileSync(join(f.root, "out/other.js"), "damaged");
      else if (damage === "duplicate") fs.writeFileSync(f.file, f.original.replace("</head>", block + block + "</head>"));
      else fs.appendFileSync(f.file, "foreign change");
      assert.throws(() => apply(f.root, source), /modification|failed integrity/);
      assert.deepEqual(fs.readFileSync(join(f.root, "product.json")), before);
    } finally { f.cleanup(); }
  }
});
test("Another active writer blocks patching without stealing its lock", () => {
  const f = fixture();
  try {
    const lock = join(f.root, "editorlm-copilot-rtl.lock");
    fs.writeFileSync(lock, "another process");
    assert.throws(() => apply(f.root, source), { code: "EEXIST" });
    assert.equal(fs.readFileSync(f.file, "utf8"), f.original);
    assert.equal(fs.readFileSync(lock, "utf8"), "another process");
  } finally { f.cleanup(); }
});
test("Product write failure rolls back HTML and product metadata", () => {
  const f = fixture();
  const writableFs = requireScript("node:fs");
  const originalRename = writableFs.renameSync;
  let failed = false;
  try {
    const productBefore = fs.readFileSync(join(f.root, "product.json"));
    writableFs.renameSync = (from: string, to: string) => {
      if (!failed && to === join(f.root, "product.json")) { failed = true; throw new Error("fixture write failure"); }
      return originalRename(from, to);
    };
    assert.throws(() => apply(f.root, source), /fixture write failure/);
    assert.equal(fs.readFileSync(f.file, "utf8"), f.original);
    assert.deepEqual(fs.readFileSync(join(f.root, "product.json")), productBefore);
    assert.equal(fs.existsSync(join(f.root, "editorlm-copilot-rtl.lock")), false);
  } finally { writableFs.renameSync = originalRename; f.cleanup(); }
});
test("Windows prepares RTL while Mac preserves the signed app and removes legacy patch extensions", () => {
  const windows = fs.readFileSync("installer/Install-EditorLM.ps1", "utf8").split("$codeCommand = $null")[1]!;
  assert.ok(windows.indexOf("Prepare-CopilotRtl $codeCommand") < windows.indexOf("Ensure-EditorLmProfile $codeCommand"));
  const mac = fs.readFileSync("installer/macos/Install-EditorLM.command", "utf8").split('echo "Step 6 of 12: VS Code profile"')[1]!;
  assert.ok(mac.indexOf("verify_vscode_signature\n") < mac.indexOf('ensure_profile "$VSCODE_APP"'));
  assert.doesNotMatch(mac, /--prepare/);
  assert.match(windows, /Assert-ProfileExtensionVersion \$codeCommand 'editorlm.copilot-rtl' '2.3.8'/);
  assert.match(mac, /remove_legacy_profile_extension "\$CODE_COMMAND" "editorlm.copilot-rtl"/);
  const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.ok(manifest.extensionPack.includes("editorlm.copilot-rtl"));
  assert.ok(!manifest.extensionPack.some((id: string) => /NabiKAZ|claude.*rtl/i.test(id)));
});


test("an RTL script upgrade requires reopening even when workbench HTML and checksums already match", () => {
  const f = fixture();
  try {
    apply(f.root, source);
    const productBefore = fs.readFileSync(join(f.root, "product.json"));
    const htmlBefore = fs.readFileSync(f.file);
    const script = join(f.file, "../vscode-copilot-rtl/copilot-rtl-fix.js");
    fs.writeFileSync(script, "// previous bundled RTL script");
    assert.equal(inspect(f.root).changed, true, "Existing windows must reload the new script");
    assert.equal(apply(f.root, source), true);
    assert.deepEqual(fs.readFileSync(f.file), htmlBefore);
    assert.deepEqual(fs.readFileSync(join(f.root, "product.json")), productBefore);
    assert.deepEqual(fs.readFileSync(script), fs.readFileSync(join(source, "rtl-fix.js")));
    verify(f.root);
    assert.equal(inspect(f.root).changed, false);
    assert.equal(apply(f.root, source), false);
  } finally { f.cleanup(); }
});

const monacoBundle = "class V{_getTextDirection(e,t){let i=0;for(let n of t)n===1?i++:i--;return i>0?1:0}getLineContent(e){return 'x'}}\nexport{V};\n";
test("prompt input direction hooks Monaco's line-direction resolver with integrity checks and exact removal", () => {
  const f = fixture("electron-browser", "\n", monacoBundle);
  const bundleFile = join(f.root, "out", bundleKey);
  try {
    assert.equal(inspect(f.root).inputDirection, true);
    assert.equal(apply(f.root, source), true);
    const patched = fs.readFileSync(bundleFile, "utf8");
    assert.equal(patched, monacoBundle.replace("_getTextDirection(e,t){", "_getTextDirection(e,t){" + hook("e")));
    verify(f.root);
    const receipt = JSON.parse(fs.readFileSync(join(f.root, "editorlm-copilot-rtl.json"), "utf8"));
    assert.deepEqual(Object.keys(receipt.files).sort(), [bundleKey, f.key].sort());
    assert.equal(apply(f.root, source), false, "an applied hook is stable");
    assert.equal(apply(f.root, source, false), true);
    assert.equal(fs.readFileSync(bundleFile, "utf8"), monacoBundle);
    assert.equal(fs.readFileSync(f.file, "utf8"), f.original);
    assert.deepEqual(verify(f.root), f.product);
  } finally { f.cleanup(); }
});
test("the injected hook overrides direction only for a valid answer and never breaks Monaco", () => {
  const patched = monacoBundle.replace("_getTextDirection(e,t){", "_getTextDirection(e,t){" + hook("e")).replace(/\nexport\{V\};\n$/, "");
  const View = new Function(patched + "; return V;")();
  const view = new View();
  const global = globalThis as { __editorlmLineDirection?: unknown };
  try {
    for (const [answer, expected] of [[1, 1], [0, 0], [undefined, 1], ["rtl", 1]] as const) {
      global.__editorlmLineDirection = (model: unknown, line: number) => { assert.equal(model, view); assert.equal(line, 7); return answer; };
      assert.equal(view._getTextDirection(7, [1]), expected);
    }
    global.__editorlmLineDirection = () => { throw new Error("hook failure"); };
    assert.equal(view._getTextDirection(7, [1]), 1);
    delete global.__editorlmLineDirection;
    assert.equal(view._getTextDirection(7, [0]), 0);
  } finally { delete global.__editorlmLineDirection; }
});
test("an unknown Monaco bundle keeps rendered-output RTL and leaves the bundle untouched", () => {
  for (const bundle of ["class V{other(){}}", monacoBundle + monacoBundle]) {
    const f = fixture("electron-browser", "\n", bundle);
    try {
      assert.equal(inspect(f.root).inputDirection, false);
      assert.equal(apply(f.root, source), true);
      assert.equal(fs.readFileSync(join(f.root, "out", bundleKey), "utf8"), bundle);
      assert.match(fs.readFileSync(f.file, "utf8"), /copilot-rtl-fix.js/);
      verify(f.root);
    } finally { f.cleanup(); }
  }
});
test("a 2.3.3 installation upgrades to the input hook without reapplying its owned HTML block", () => {
  const f = fixture("electron-browser", "\n", monacoBundle);
  try {
    const patchedHtml = f.original.replace("</head>", block + "</head>");
    fs.writeFileSync(f.file, patchedHtml);
    const product = { ...f.product, checksums: { ...f.product.checksums, [f.key]: checksum(Buffer.from(patchedHtml)) } };
    fs.writeFileSync(join(f.root, "product.json"), JSON.stringify(product));
    fs.writeFileSync(join(f.root, "editorlm-copilot-rtl.json"), JSON.stringify({ schemaVersion: 1, commit: f.product.commit, file: f.key,
      originalChecksum: f.product.checksums[f.key], patchedChecksum: checksum(Buffer.from(patchedHtml)) }));
    assert.equal(apply(f.root, source), true);
    assert.equal(fs.readFileSync(f.file, "utf8"), patchedHtml);
    assert.match(fs.readFileSync(join(f.root, "out", bundleKey), "utf8"), /EDITORLM-RTL-INPUT/);
    verify(f.root);
  } finally { f.cleanup(); }
});
test("a foreign or duplicated bundle hook is never blessed", () => {
  const f = fixture("electron-browser", "\n", monacoBundle);
  try {
    apply(f.root, source);
    const bundleFile = join(f.root, "out", bundleKey);
    fs.writeFileSync(bundleFile, fs.readFileSync(bundleFile, "utf8") + "/*EDITORLM-RTL-INPUT*/");
    const before = fs.readFileSync(join(f.root, "product.json"));
    assert.throws(() => apply(f.root, source), /modification/);
    assert.deepEqual(fs.readFileSync(join(f.root, "product.json")), before);
  } finally { f.cleanup(); }
});
