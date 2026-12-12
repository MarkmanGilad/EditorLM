import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import * as path from "node:path";
import test from "node:test";
import { ManagedToolError, ManagedToolService } from "../src/tools/managedToolService.js";

const repository = path.join(__dirname, "..", "..");

test("Office documents are read and edited in place by the managed Python engines", async () => {
  const result = await promisify(execFile)("python", ["-B", "test/office_live_test.py"], { cwd: repository });
  assert.match(result.stderr, /Ran 11 tests/);
  assert.match(result.stderr, /OK/);
});

test("Office embedded pictures are independently editable in the existing file", async () => {
  const result = await promisify(execFile)("python", ["-B", "test/office_images_test.py"], { cwd: repository });
  assert.match(result.stderr, /Ran \d+ tests/);
  assert.match(result.stderr, /OK/);
});

test("office requests pass through a private request file and surface refusals as tool errors", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "editorlm-office-"));
  const service = new ManagedToolService(root, async () => {});
  const seen: string[] = [];
  let reply = JSON.stringify({ ok: true, result: { applied: ["replace_text"], route: "file" } });
  Object.assign(service, { run: async (script: string, args: string[]) => {
    assert.equal(script, "office-live.py");
    assert.equal(args[0], "--request-file");
    const file = args[1];
    assert.ok(file.startsWith(path.join(root, ".editorlm", "tmp", "office") + path.sep));
    seen.push(readFileSync(file, "utf8"));
    return { stdout: reply };
  } });
  const request = { operation: "word_edit", path: "work/brief.docx", operations: [{ type: "replace_text", paragraph: 1, expected_text: "א", text: "ב" }] };
  assert.deepEqual(await service.officeLive(request), { applied: ["replace_text"], route: "file" });
  assert.deepEqual(JSON.parse(seen[0]), request);
  reply = JSON.stringify({ ok: false, error: { code: "office_text_changed", message: "Paragraph 1 changed since it was read." } });
  await assert.rejects(service.officeLive(request), (error: unknown) => error instanceof ManagedToolError && error.code === "office_text_changed");
  await assert.rejects(service.officeLive([]), (error: unknown) => error instanceof ManagedToolError && error.code === "invalid_office_request");
  // Request files are removed after each call.
  assert.deepEqual(readdirSync(path.join(root, ".editorlm", "tmp", "office")), []);
  rmSync(root, { recursive: true, force: true });
});

test("every Office Explorer action has an English and a Hebrew entry and desktop hides the OneDrive route", () => {
  const manifest = JSON.parse(readFileSync(path.join(repository, "package.json"), "utf8"));
  const commands = new Set(manifest.contributes.commands.map((command: { command: string }) => command.command));
  for (const base of ["openInWord", "openInExcel", "openInPowerPoint", "openReadOnlyInOffice", "newWordDocument", "newExcelWorkbook", "newPowerPointPresentation"]) {
    assert.ok(commands.has(`editorlm.${base}`), base);
    assert.ok(commands.has(`editorlm.${base}He`), base + "He");
  }
  const context = manifest.contributes.menus["explorer/context"] as Array<{ command?: string; submenu?: string; when: string }>;
  assert.match(context.find(item => item.command === "editorlm.editInOffice")!.when, /!editorlm\.desktopPilot/);
  assert.match(context.find(item => item.command === "editorlm.openReadOnlyInOffice")!.when, /sources/);
  assert.ok(context.some(item => item.submenu === "editorlm.newOfficeHe" && /interfaceLocale == he/.test(item.when)));
  assert.equal(manifest.contributes.configuration.properties["editorlm.office.doubleClickOpens"].default, "viewer");
  // VS Code menus are left-to-right: every Hebrew title is an explicit right-to-left embedding.
  const titles = [...manifest.contributes.commands.map((command: { title: string }) => command.title), ...(manifest.contributes.submenus ?? []).map((menu: { label: string }) => menu.label)];
  for (const title of titles.filter((value: string) => /[\u0590-\u05FF]/.test(value))) {
    assert.ok(title.startsWith("\u202b") && title.endsWith("\u202c"), title);
  }
  const assets = readFileSync(path.join(repository, "src", "project", "projectAssets.ts"), "utf8");
  for (const tool of ["office-live.py", "office-live-com.ps1", "office_word_ooxml.py", "office_pptx_xlsx_ooxml.py", "office_images.py"]) {
    assert.match(assets, new RegExp(`"${tool.replace(/[.]/g, "\\.")}"`));
    assert.ok(existsSync(path.join(repository, "resources", "project-shell", "tools", tool)), tool);
  }
});

test("desktop tools run on the bundled Python whatever its version (no wrong_runtime)", async () => {
  const { execFileSync } = await import("node:child_process");
  const { cpSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { privatePythonVersion } = await import("../src/tools/managedToolService.js");
  const python = execFileSync("python", ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim();
  const actual = execFileSync(python, ["-c", "import sys; print(sys.version.split()[0])"], { encoding: "utf8" }).trim();
  const saved = { session: process.env.EDITORLM_DESKTOP_SESSION_FILE, python: process.env.EDITORLM_DESKTOP_PYTHON, runtime: process.env.EDITORLM_DESKTOP_RUNTIME };
  const root = mkdtempSync(path.join(tmpdir(), "editorlm-desktop-python-"));
  try {
    process.env.EDITORLM_DESKTOP_SESSION_FILE = path.join(root, "session.json");
    process.env.EDITORLM_DESKTOP_PYTHON = python;
    process.env.EDITORLM_DESKTOP_RUNTIME = path.join(root, "runtime-without-receipt");
    // An older desktop base has no receipt: the bundled interpreter reports its own version.
    assert.equal(await privatePythonVersion(python), actual);
    assert.equal(await privatePythonVersion("/elsewhere/python3"), "3.12.10");
    const project = path.join(root, "project");
    mkdirSync(path.join(project, "work"), { recursive: true });
    cpSync(path.join(repository, "resources", "project-shell", "tools"), path.join(project, ".editorlm", "tools"), { recursive: true });
    execFileSync(python, ["-c", "import docx,sys; d=docx.Document(); d.add_paragraph('הצעה ראשונית'); d.save(sys.argv[1])", path.join(project, "work", "proposal.docx")]);
    const service = new ManagedToolService(project, async () => {});
    const read = await service.officeLive({ operation: "word_read", path: "work/proposal.docx" }) as { paragraphs: Array<{ text: string }> };
    assert.equal(read.paragraphs[0].text, "הצעה ראשונית");
    // A receipt written by the installer build is used when present.
    const receiptRoot = path.join(root, "runtime");
    mkdirSync(path.join(receiptRoot, "python"), { recursive: true });
    writeFileSync(path.join(receiptRoot, "python", "editorlm-python.json"), JSON.stringify({ schemaVersion: 1, version: "3.12.16" }));
    process.env.EDITORLM_DESKTOP_RUNTIME = receiptRoot;
    const other = path.join(root, process.platform === "win32" ? "python-link.exe" : "python-link");
    (await import("node:fs")).symlinkSync(python, other);
    process.env.EDITORLM_DESKTOP_PYTHON = other;
    assert.equal(await privatePythonVersion(other), "3.12.16");
  } finally {
    for (const [key, value] of Object.entries({ EDITORLM_DESKTOP_SESSION_FILE: saved.session, EDITORLM_DESKTOP_PYTHON: saved.python, EDITORLM_DESKTOP_RUNTIME: saved.runtime })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
