import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
const requireScript = createRequire(resolve("package.json"));
const { apply, inspect, checksum, block } = requireScript("./vendor/copilot-rtl/patch.cjs");
const source = resolve("vendor/copilot-rtl");
function fixture(kind = "electron-browser", newline = "\n") {
  const root = fs.mkdtempSync(join(tmpdir(), "editorlm-copilot-rtl-"));
  const key = "vs/code/" + kind + "/workbench/workbench.html";
  const file = join(root, "out", key);
  fs.mkdirSync(join(file, ".."), { recursive: true });
  const original = "<html>" + newline + "\t<head>" + newline + "\t</head>" + newline + "<body></body></html>" + newline;
  fs.writeFileSync(file, original);
  fs.writeFileSync(join(root, "out", "other.js"), "untouched");
  const product = { commit: "fixture-commit", nameShort: "Code", checksums: { [key]: checksum(Buffer.from(original)), "other.js": checksum(Buffer.from("untouched")) } };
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
test("Windows and Mac prepare RTL before the first profile window and install the maintained VSIX", () => {
  const windows = fs.readFileSync("installer/Install-EditorLM.ps1", "utf8").split("$codeCommand = $null")[1]!;
  assert.ok(windows.indexOf("Prepare-CopilotRtl $codeCommand") < windows.indexOf("Ensure-EditorLmProfile $codeCommand"));
  const mac = fs.readFileSync("installer/macos/Install-EditorLM.command", "utf8").split('echo "Step 6 of 12: VS Code profile"')[1]!;
  assert.ok(mac.indexOf("prepare_copilot_rtl\n") < mac.indexOf('ensure_profile "$VSCODE_APP"'));
  assert.match(windows, /Assert-ProfileExtensionVersion \$codeCommand 'editorlm.copilot-rtl' '2.3.3'/);
  assert.match(mac, /verify_profile_extension_version "\$CODE_COMMAND" "editorlm.copilot-rtl" "2.3.3"/);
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
