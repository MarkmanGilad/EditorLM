import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test, { type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { ExternalPdfViewer } from "../src/integrations/externalPdf.js";

const contents = "%PDF-1.7\nsample\n%%EOF";
async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "elm-pdf-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const work = path.join(root, "work", "טיוטה #1 %.PDF");
  const source = path.join(root, "sources", "מסמכים", "מקור.pdf");
  for (const file of [work, source]) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents);
  }
  return { root, work, source };
}

test("PDF menus follow the desktop locale, trust and file selection", async () => {
  const { contributes } = JSON.parse(await fs.readFile("package.json", "utf8"));
  for (const suffix of ["", "He"]) {
    const id = "editorlm.openPdfExternally" + suffix;
    const title = contributes.commands.find((c: any) => c.command === id).title;
    assert.match(title, suffix ? /^\u202b.*PDF.*\u202c$/ : /External PDF Viewer/);
    for (const menu of ["explorer/context", "editor/title"]) {
      const entry = contributes.menus[menu].find((c: any) => c.command === id);
      assert.match(entry.when, /editorlm\.desktopPilot && isWorkspaceTrusted && resourceScheme == file/);
      assert.ok(entry.when.includes("resourceExtname =~ /^\\.pdf$/i"));
      assert.ok(entry.when.includes(suffix ? "interfaceLocale == he" : "interfaceLocale != he"));
      if (menu === "explorer/context") assert.match(entry.when, /!explorerResourceIsFolder/);
    }
  }
});

test("desktop commands open the clicked PDF or the active PDF tab and reject untrusted and remote files", async t => {
  const { root, work } = await fixture(t);
  class Uri {
    constructor(readonly fsPath: string, readonly scheme = "file") {}
    static file(file: string) { return new Uri(file); }
  }
  const opened: string[] = [];
  const commands = new Map<string, (uri?: Uri) => Promise<void>>();
  const api = {
    Uri, ProgressLocation: {Window: 10},
    commands: {
      executeCommand() {},
      registerCommand(id: string, handler: (uri?: Uri) => Promise<void>) { commands.set(id, handler); },
    },
    workspace: { isTrusted: true, getWorkspaceFolder: () => ({ uri: new Uri(root) }), onDidChangeConfiguration() {} },
    window: { withProgress: (_: unknown, action: () => Promise<void>) => action(), tabGroups: { activeTabGroup: { activeTab: { input: { uri: new Uri(work) } } } },
      registerCustomEditorProvider() {}, showWarningMessage() {} },
  };
  const file = require.resolve("../src/ui/officeDocuments.js");
  const localRequire = createRequire(file);
  const exports: any = {};
  const env: Record<string, string> = {};
  runInNewContext(await fs.readFile(file, "utf8"), { exports, process: { env },
    require: (id: string) => id === "vscode" ? api : id.endsWith("/externalPdf.js")
      ? { ExternalPdfViewer, openSystemPdf: async (file: string) => { opened.push(file); return true; } }
      : localRequire(id) });
  const subscriptions: Array<{ dispose(): void } | undefined> = [];
  t.after(() => { for (const item of subscriptions) item?.dispose(); });
  exports.registerOfficeDocumentCommands({ subscriptions });
  assert.ok(!commands.has("editorlm.openPdfExternally"));
  env.EDITORLM_DESKTOP_SESSION_FILE = "test";
  exports.registerOfficeDocumentCommands({ subscriptions });
  const other = path.join(root, "work", "other.pdf");
  await fs.writeFile(other, contents);
  await commands.get("editorlm.openPdfExternallyHe")!(new Uri(other));
  await commands.get("editorlm.openPdfExternally")!();
  await commands.get("editorlm.openPdfExternally")!(new Uri(work, "https"));
  api.workspace.isTrusted = false;
  await commands.get("editorlm.openPdfExternally")!(new Uri(work));
  assert.deepEqual(opened, [other, work]);
});

test("source viewing uses a private read-only copy and cleans it up", async t => {
  const { root, source } = await fixture(t);
  let copy = "";
  const viewer = new ExternalPdfViewer(async file => { copy = file; return true; }, async () => assert.fail());
  try {
    await viewer.open(root, source);
    assert.notEqual(copy, source);
    assert.equal(path.basename(copy), path.basename(source));
    assert.equal(await fs.readFile(copy, "utf8"), contents);
    assert.equal((await fs.stat(copy)).mode & 0o222, 0);
  } finally { await viewer.dispose(); }
  await assert.rejects(fs.stat(copy), { code: "ENOENT" });
  assert.equal(await fs.readFile(source, "utf8"), contents);
});

test("the native launchers receive a literal path and propagate file association errors", async () => {
  const modulePath = require.resolve("../src/integrations/externalPdf.js");
  const file = "דוח #1 & (draft) %.pdf";
  for (const platform of ["win32", "darwin"]) {
    const exports: any = {};
    const execFile = Object.assign(() => {}, {
      [promisify.custom]: async (executable: string, args: string[]) => {
        assert.equal(executable, platform === "win32" ? "bundled-python.exe" : "/usr/bin/open");
        assert.equal(args.at(-1), file);
        if (platform === "win32") assert.match(args.at(-2)!, /os\.startfile\(sys\.argv\[1\]\)/);
        throw new Error("No association");
      },
    });
    const localRequire = createRequire(modulePath);
    runInNewContext(await fs.readFile(modulePath, "utf8"), {
      exports, process: { platform, env: { EDITORLM_DESKTOP_PYTHON: "bundled-python.exe" } },
      require: (id: string) => id === "node:child_process" ? { execFile } : localRequire(id),
    });
    await assert.rejects(exports.openSystemPdf(file), /No association/);
  }
});

test("the browser can load a fallback PDF after the command returns, until disposal", async t => {
  const { root, work } = await fixture(t);
  let url = "";
  const viewer = new ExternalPdfViewer(async () => false, async value => { url = value; return true; });
  try {
    await viewer.open(root, work);
    assert.equal(await (await fetch(url)).text(), contents);
  } finally { await viewer.dispose(); }
  await assert.rejects(fetch(url));
});

test("a refused or failed file launch falls back to a browser snapshot and handles browser failure", async t => {
  const { root, source, work } = await fixture(t);
  for (const target of [source, work]) {
    let browserUrl = "";
    let viewerPath = "";
    const viewer = new ExternalPdfViewer(async file => {
      viewerPath = file;
      if (target === work) throw new Error("No association");
      return false;
    }, async url => {
      browserUrl = url;
      assert.equal(new URL(url).hostname, "127.0.0.1");
      const response = await fetch(url);
      assert.equal(await response.text(), contents);
      return false;
    });
    await assert.rejects(viewer.open(root, target), /Browser unavailable/);
    await assert.rejects(fetch(browserUrl));
    if (target === source) await assert.rejects(fs.stat(viewerPath), { code: "ENOENT" });
  }
});

test("external viewing rejects directories, links, non-PDF files and paths outside the project", async t => {
  const { root, work } = await fixture(t);
  const link = path.join(root, "work", "link");
  await fs.symlink(path.join(root, "sources"), link, "junction");
  const folder = path.join(root, "folder.pdf");
  await fs.mkdir(folder);
  const viewer = new ExternalPdfViewer(async () => assert.fail(), async () => assert.fail());
  for (const file of [folder, work + ".txt", path.resolve(root, "../outside.pdf"), path.join(link, "מסמכים", "מקור.pdf")]) {
    await assert.rejects(viewer.open(root, file), /Expected/);
  }
});

test("a double click opens once and a hard link in work cannot give a viewer the original source", async t => {
  const {root,source}=await fixture(t);
  const hardLink=path.join(root,"work","עותק.pdf");
  await fs.link(source,hardLink);
  const opened:string[]=[];
  const viewer=new ExternalPdfViewer(async file => {opened.push(file);return true;},async()=>assert.fail());
  t.after(()=>viewer.dispose());
  await Promise.all([viewer.open(root,hardLink),viewer.open(root,hardLink)]);
  assert.equal(opened.length,1);
  assert.notEqual(opened[0],hardLink);
  assert.notEqual((await fs.stat(opened[0]!)).ino,(await fs.stat(source)).ino);
  await viewer.dispose();
  await assert.rejects(fs.stat(opened[0]!),{code:"ENOENT"});
  await assert.rejects(viewer.open(root,source),/Viewer closed/);
  assert.equal(await fs.readFile(source,"utf8"),contents);
});

test("an invalid PDF never reaches a native app or a browser, and closing during launch cleans the copy", async t => {
  const {root,source,work}=await fixture(t);
  let target="";
  let finish!: () => void;
  const blocked=new Promise<void>(resolve=>{finish=resolve;});
  let ready!: () => void;
  const seen=new Promise<void>(resolve=>{ready=resolve;});
  const viewer=new ExternalPdfViewer(async file=>{target=file;ready();await blocked;return true;},async()=>assert.fail());
  t.after(()=>viewer.dispose());
  await fs.writeFile(work,"<html>Not a PDF</html>");
  await assert.rejects(viewer.open(root,work),/Expected PDF data/);
  assert.equal(target,"");
  const action=viewer.open(root,source);
  await seen;
  const cleanup=viewer.dispose();
  finish();
  await Promise.all([action,cleanup]);
  await assert.rejects(fs.stat(target),{code:"ENOENT"});
});
