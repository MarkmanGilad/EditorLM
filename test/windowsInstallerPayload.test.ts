import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const { verifyWindowsInstallerInputs } = require(resolve("scripts/verify-windows-installer-inputs.cjs"));

function fixture(run: (root: string, definition: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "editorlm-payload-"));
  try {
    mkdirSync(join(root, "installer"));
    mkdirSync(join(root, "release"));
    for (const name of ["editorlm-1.0.0", "editorlm-copilot-rtl-2.3.7", "editorlm-copilot-rtl-2.3.8", "print-1.6.0"]) {
      writeFileSync(join(root, "release", `${name}.vsix`), "fixture");
    }
    writeFileSync(join(root, "installer/Install-EditorLM.ps1"), String.raw`
Install-ProfileExtension $codeCommand (Join-Path $PSScriptRoot 'editorlm-copilot-rtl-2.3.8.vsix')
$print = Join-Path $PSScriptRoot "third-party\print-1.6.0.vsix"
`);
    const definition = String.raw`[Files]
Source: "{#RepositoryRoot}\release\editorlm-{#Version}.vsix"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\release\editorlm-copilot-rtl-2.3.8.vsix"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\release\print-1.6.0.vsix"; DestDir: "{tmp}\third-party"; Flags: deleteafterinstall
[Code]
`;
    writeFileSync(join(root, "installer/EditorLM.iss"), definition);
    run(root, definition);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("Windows payload gate accepts required files in their extraction directories", () => fixture(root => {
  assert.equal(verifyWindowsInstallerInputs(root, "1.0.0").length, 3);
}));

test("Windows payload gate rejects the shipped RTL mismatch even when the stale archive exists", () => fixture((root, definition) => {
  writeFileSync(join(root, "installer/EditorLM.iss"), definition.replace("rtl-2.3.8", "rtl-2.3.7"));
  assert.throws(() => verifyWindowsInstallerInputs(root, "1.0.0"), /absent.*editorlm-copilot-rtl-2.3.8/);
}));

test("Windows payload gate rejects the correct file extracted into the wrong folder", () => fixture((root, definition) => {
  writeFileSync(join(root, "installer/EditorLM.iss"), definition.replace('DestDir: "{tmp}\\third-party"', 'DestDir: "{tmp}"'));
  assert.throws(() => verifyWindowsInstallerInputs(root, "1.0.0"), /absent.*third-party/);
}));

test("Windows payload gate rejects a missing source archive", () => fixture(root => {
  rmSync(join(root, "release/editorlm-copilot-rtl-2.3.8.vsix"));
  assert.throws(() => verifyWindowsInstallerInputs(root, "1.0.0"), /file is missing/);
}));

test("Windows build runs the payload gate before compiling Inno Setup", () => {
  const build = readFileSync("scripts/build-installer.ps1", "utf8");
  assert.ok(build.indexOf("verify-windows-installer-inputs.cjs") < build.indexOf("& $compiler @compilerArguments"));
  assert.ok(build.includes('if ($LASTEXITCODE -ne 0) { throw "Windows installer payload does not match setup requirements." }'));
});
