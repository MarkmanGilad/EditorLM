import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { projectNames } from "../src/core/languages.js";
import { buildProjectSettingsMarkdown, projectSettingsRelativePath } from "../src/core/projectSettings.js";
import { OfficeError } from "../src/gateway/officeClient.js";
import { direction, getInterfaceLocale, locales, nativeNames, setInterfaceLocale, type InterfaceLocale } from "../src/ui/interfaceLocale.js";
import { officeLauncherHtml, officeMessages, officeText } from "../src/ui/officeMessages.js";
import { officeSettingsHtml } from "../src/ui/officeSettings.js";
import { setupText } from "../src/ui/setupMessages.js";

const products = [
  ["word", "Word", "newWordDocument", "docx", "dotx", "newWord"],
  ["excel", "Excel", "newExcelWorkbook", "xlsx", "xltx", "newExcel"],
  ["powerpoint", "PowerPoint", "newPowerPointPresentation", "pptx", "potx", "newPowerPoint"],
] as const;
const preferences = "editorlm.office.doubleClickOpens";

test("blank Office packages and original templates pass the local language checks without launching Office", async () => {
  const result = await promisify(execFile)("python", ["-B", "test/office_languages_test.py"], { windowsHide: true });
  assert.match(result.stderr, /Ran [1-9]\d* tests/);
  assert.match(result.stderr, /OK/);
});

test("Office settings describe exactly the native values in five languages without managing a second preference", async () => {
  const settings = JSON.parse(await fs.readFile("package.json", "utf8")).contributes.configuration.properties[preferences];
  assert.equal(settings.scope, "window");
  assert.equal(settings.default, "viewer");
  assert.deepEqual(settings.enum, ["viewer", "office"]);
  const keys = ["description", ...settings.enum].map(key => preferences + "." + key);
  assert.deepEqual([settings.description, ...settings.enumDescriptions], keys.map(key => "%" + key + "%"));
  const defaults = JSON.parse(await fs.readFile("package.nls.json", "utf8"));
  for (const locale of locales) {
    const labels = JSON.parse(await fs.readFile("package.nls." + locale + ".json", "utf8"));
    for (const key of keys) {
      assert.ok(labels[key]?.trim(), key);
      if (locale === "en") assert.equal(labels[key], defaults[key]);
      else assert.notEqual(labels[key], defaults[key]);
    }
    assert.match(labels[keys[0]], /work\//);
    for (const [, app] of products) assert.ok(labels[keys[0]].includes(app));
    const html = officeSettingsHtml(locale);
    assert.ok(html.includes('lang="' + locale + '" dir="' + direction(locale) + '"'));
    assert.ok(html.includes(setupText(locale, "officeSettings")));
    assert.equal(html.match(/id="office-settings-button"/g)?.length, 1);
    for (const value of ["work/", ".docx, .xlsx, .pptx", ...settings.enum]) assert.ok(html.includes('<code dir="ltr">' + value + '</code>'));
    assert.doesNotMatch(html, /<input|<select|<script|vscode|localStorage/i);
    for (const [app, name] of products) {
      const launch = officeLauncherHtml(locale, app);
      assert.ok(launch.includes('lang="' + locale + '" dir="' + direction(locale) + '"'));
      assert.ok(launch.includes('<bdi dir="ltr">' + name + '</bdi>'));
      assert.match(launch, /default-src 'none'/);
      assert.doesNotMatch(launch, /<script/);
    }
    for (const row of Object.values(officeMessages)) {
      assert.ok(row[locale].trim());
      assert.deepEqual((row[locale].match(/\{\w+\}/g) ?? []).sort(), (row.en.match(/\{\w+\}/g) ?? []).sort());
    }
  }
  assert.equal(officeSettingsHtml("invalid"), officeSettingsHtml("en"));
});

class Uri {
  constructor(readonly fsPath: string, readonly scheme = "file") {}
  static file(file: string) { return new Uri(file); }
}
type CreateRequest = {operation: string; kind: string; language: string; output: string; template?: string; template_label: string};
type TemplateChoice = {label: string; description?: string; templateLabel?: string; kind?: number};
type Input = { title: string; prompt: string; value: string; validateInput(value: string): string | undefined };

async function fixture(t: TestContext, preference = "viewer") {
  const root = await fs.mkdtemp(path.join(tmpdir(), "office-languages-"));
  const subscriptions: Array<{ dispose(): void } | undefined> = [];
  const originalLocale = getInterfaceLocale();
  t.after(async () => {
    for (const subscription of subscriptions) subscription?.dispose();
    setInterfaceLocale(originalLocale);
    await fs.rm(root, { recursive: true, force: true });
  });
  const managed = path.join(root, ".editorlm", "templates", "defaults");
  const templates = path.join(root, "sources", "templates");
  const personal = path.join(root, "fixture-personal");
  const work = path.join(root, "work", "قسم 2 א");
  for (const folder of [managed, templates, personal, work]) await fs.mkdir(folder, { recursive: true });
  const hebrew = path.join(managed, "Hebrew-Template.dotx");
  await fs.writeFile(hebrew, "fixture");
  for (const [, , , file, template] of products) {
    await fs.writeFile(path.join(templates, "مشروع א." + file), "fixture");
    await fs.writeFile(path.join(personal, "Modelo." + template), "fixture");
    await fs.writeFile(path.join(managed, "Sample." + template), "fixture");
  }
  const actions = new Map<string, (uri?: Uri) => Promise<void>>();
  const invoked: unknown[][] = [], updates: unknown[][] = [], requests: CreateRequest[] = [], opened: unknown[][] = [];
  const warnings: string[] = [], messages: string[] = [], progress: string[] = [];
  const model = {
    template: "blank", name: "Informe (تقرير) 2027 ב {file}" as string | undefined, fail: "", failOpen: false, pdfFailure: false,
    picker: {} as { title: string; placeHolder: string }, choices: [] as TemplateChoice[], input: {} as Input,
  };
  class ManagedToolError extends Error { constructor(readonly code: string) { super("private diagnostic"); } }
  class Service {
    async officeLive(request: CreateRequest) {
      requests.push({ ...request });
      if (model.fail) throw new ManagedToolError(model.fail);
    }
  }
  const associations: Record<string, string> = { "**/*.odt": "user.preference" };
  if (preference === "office") for (const [, , , ext] of products) associations["**/work/**/*." + ext] = "editorlm.officeLauncher";
  const workspace = {
    workspaceFolders: [{ uri: new Uri(root) }], isTrusted: true, getWorkspaceFolder: () => ({ uri: new Uri(root) }),
    getConfiguration: (name: string) => name === "editorlm" ? {get: () => preference}
      : {inspect: () => ({workspaceValue: associations}), update: (...args: unknown[]) => updates.push(args)},
    onDidChangeConfiguration: () => undefined,
  };
  const vscode = {
    Uri, workspace, QuickPickItemKind: { Separator: -1 }, ConfigurationTarget: {Workspace: 2}, ProgressLocation: {Window: 1},
    commands: {
      executeCommand: (...args: unknown[]) => invoked.push(args),
      registerCommand: (id: string, fn: (uri?: Uri) => Promise<void>) => { actions.set(id, fn); },
    },
    window: {
      registerCustomEditorProvider: () => undefined,
      showQuickPick: (choices: TemplateChoice[], opts: typeof model.picker) => {
        model.choices = choices;
        model.picker = opts;
        return choices.find(row => row.templateLabel === model.template);
      },
      showInputBox: (opts: Input) => { model.input = opts; return model.name; },
      setStatusBarMessage: (message: string) => { messages.push(message); },
      showWarningMessage: (message: string) => { warnings.push(message); },
      withProgress: (opts: {title: string}, run: () => Promise<void>) => { progress.push(opts.title); return run(); },
    },
  };
  const filename = require.resolve("../src/ui/officeDocuments.js");
  const local = createRequire(filename);
  const api: any = {};
  runInNewContext(await fs.readFile(filename, "utf8"), {
    exports: api, process: { env: { EDITORLM_DESKTOP_SESSION_FILE: "fixture" }, platform: "win32" },
    require: (id: string) => id === "vscode" ? vscode
      : id.endsWith("/managedToolService.js") ? { ManagedToolError, ManagedToolService: Service }
      : id.endsWith("/externalPdf.js") ? {ExternalPdfViewer: class {
        async open() { if (model.pdfFailure) throw Error("private"); }
        dispose() {}
      }}
      : id.endsWith("/localOffice.js") ? { ...local(id), personalTemplateFolders: async () => [personal],
        async openOfficeFile(...args: unknown[]) {
          if (model.failOpen) throw new OfficeError("office_local_unavailable");
          opened.push(args);
        } }
      : local(id),
  });
  api.registerOfficeDocumentCommands({ subscriptions });
  const select = async (artifact: InterfaceLocale) => {
    const settings = buildProjectSettingsMarkdown({ conversation: artifact === "ar" ? "French" : "Arabic",
      artifact: projectNames[artifact], ocrLanguages: ["eng", "fra"], layoutVersion: 2 });
    await fs.writeFile(path.join(root, projectSettingsRelativePath), settings);
    return settings;
  };
  return { root, templates, personal, work, hebrew, model, opened, warnings, messages, invoked, updates, requests, progress, workspace,
    select, command: (id: string, file = work) => actions.get("editorlm." + id)!(new Uri(file)) };
}

test("new Word, Excel and PowerPoint documents follow the artifact language independently of all five UI choices", async t => {
  const f = await fixture(t, "office");
  for (const artifact of locales) {
    const settings = await f.select(artifact);
    for (const locale of locales) {
      setInterfaceLocale(locale);
      for (const [kind, , command, extension, , key] of products) {
        await f.command(command + (locale === "he" ? "He" : ""));
        assert.deepEqual(f.warnings, []);
        assert.equal(f.model.picker.title, officeText(locale, key));
        assert.equal(f.model.picker.placeHolder, officeText(locale, "chooseTemplate"));
        assert.equal(f.model.input.title, officeText(locale, key));
        assert.equal(f.model.input.value, officeText(artifact, "newName"));
        assert.ok(f.model.input.prompt.includes("\u2066work/قسم 2 א/\u2069"));
        assert.ok(f.model.input.validateInput(".."));
        assert.ok(f.model.input.validateInput("folder/file"));
        assert.equal(f.model.input.validateInput("تقرير אבג"), undefined);
        assert.equal(f.model.choices[0].label, officeText(locale, "blank"));
        assert.ok(f.model.choices[0].description?.includes(nativeNames[artifact]));
        assert.deepEqual(f.model.choices.filter(row => row.kind === -1).map(row => row.label).join("\n"),
          [officeText(locale, "editorTemplates"), officeText(locale, "projectTemplates", {folder: "\u2066sources/templates\u2069"}),
            officeText(locale, "personalTemplates")].join("\n"));
        const output = "work/قسم 2 א/" + f.model.name + "." + extension;
        assert.deepEqual(f.requests.at(-1), { operation: "create_document", kind, language: artifact, output,
          template: artifact === "he" && kind === "word" ? f.hebrew : undefined, template_label: "blank" });
        assert.equal(f.messages.at(-1), officeText(locale, "created", { file: "\u2066" + output + "\u2069" }));
      }
    }
    assert.equal(await fs.readFile(path.join(f.root, projectSettingsRelativePath), "utf8"), settings);
  }
  assert.equal(f.requests.length, 75);
  assert.equal(f.opened.length, 75);
  assert.equal(f.updates.length, 0);
  assert.ok(f.invoked.every(args => args[0] === "setContext"));
});

test("explicit project and personal templates override blank defaults and cancellation never creates a document", async t => {
  const f = await fixture(t);
  await f.select("he");
  setInterfaceLocale("es");
  for (const [, , command, extension, template] of products) {
    for (const [name, folder, ext] of [["مشروع א", f.templates, extension], ["Modelo", f.personal, template]]) {
      f.model.template = name;
      await f.command(command, f.templates);
      assert.equal(f.requests.at(-1)?.template, path.join(folder, name + "." + ext));
      assert.equal(f.requests.at(-1)?.template_label, name);
      assert.equal(f.requests.at(-1)?.output, "work/" + f.model.name + "." + extension);
    }
  }
  f.model.template = "cancel";
  await f.command("newWordDocument");
  f.model.template = "blank";
  f.model.name = undefined;
  await f.command("newWordDocument");
  assert.equal(f.requests.length, 6);
  assert.equal(f.updates.length, 0);
});

test("localized opening retains work and read-only source boundaries, trust and safe error handling", async t => {
  const f = await fixture(t);
  await f.select("fr");
  for (const locale of locales) {
    setInterfaceLocale(locale);
    const suffix = locale === "he" ? "He" : "";
    for (const [kind, name, , extension] of products) {
      const source = path.join(f.templates, "مشروع א." + extension);
      const work = path.join(f.work, "Review 25." + extension);
      await fs.writeFile(work, "synthetic");
      await f.command("openIn" + name + suffix, work);
      assert.deepEqual(f.opened.at(-1), [work, kind, false]);
      await f.command("openReadOnlyInOffice" + suffix, source);
      assert.deepEqual(f.opened.at(-1), [source, kind, true]);
      const count = f.opened.length;
      await f.command("openIn" + name + suffix, source);
      assert.equal(f.warnings.at(-1), officeText(locale, "office_work_file_required"));
      await f.command("openReadOnlyInOffice" + suffix, work);
      assert.equal(f.warnings.at(-1), officeText(locale, "office_source_file_required"));
      f.workspace.isTrusted = false;
      await f.command("openIn" + name + suffix, work);
      f.workspace.isTrusted = true;
      assert.equal(f.opened.length, count);
    }
    f.model.pdfFailure = true;
    await f.command("openPdfExternally" + suffix, path.join(f.work, "fixture.pdf"));
    assert.equal(f.progress.at(-1), officeText(locale, "openingPdf"));
    assert.equal(f.warnings.at(-1), officeText(locale, "pdfFailed"));
    for (const code of ["office_file_exists", "office_template_invalid", "__proto__"] as const) {
      f.model.fail = code;
      await f.command("newWordDocument");
      assert.equal(f.warnings.at(-1), officeText(locale, code === "__proto__" ? "createFailed" : code));
    }
    f.model.fail = "";
    f.model.failOpen = true;
    await f.command("openInWord", path.join(f.work, "Review 25.docx"));
    assert.equal(f.warnings.at(-1), officeText(locale, "office_local_unavailable"));
    await f.command("newWordDocument");
    assert.equal(f.invoked.at(-1)?.[0], "revealInExplorer");
    f.model.failOpen = false;
  }
  assert.equal(f.updates.length, 0);
});
