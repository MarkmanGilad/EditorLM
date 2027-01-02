import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import * as messages from "../src/ui/officeMessages.js";
import { locales } from "../src/core/languages.js";

test("Office connects directly and resumes the selected file only after sign-in and copy consent", async () => {
  const source = await readFile(join(__dirname, "../src/ui/officeCommands.js"), "utf8");
  for (const cancel of [false, true]) {
    let command: any, checks = 0, copied = 0, snapshot = 0, consent = 0;
    const opened: string[] = [], events: string[] = [];
    const exports: any = {};
    class OfficeError extends Error {}
    class OfficeClient {
      async status() { checks++; return { connected: checks >= 3, label: "fixture" }; }
      async lookup() { return undefined; }
      async copy() { copied++; assert.equal(consent, 1); return "https://onedrive.live.com/fixture"; }
    }
    const file = { scheme: "file", fsPath: "/srv/editorlm/user/Documents/p/work/test.docx" };
    const vscode = {
      workspace: { isTrusted: true, getWorkspaceFolder: () => ({ uri: { scheme: "file", fsPath: "/srv/editorlm/user/Documents/p" } }) },
      commands: { executeCommand: async (name: string) => { assert.equal(name, "setContext"); },
        registerCommand: (_name: string, handler: any) => { command = handler; return { dispose() {} }; } },
      window: { withProgress: async (_options: any, action: any) => action({}, { isCancellationRequested: cancel }),
        showInformationMessage: async (_message: string, options: any, choice: string) => { assert.equal(options.modal, true); consent++; return choice; },
        showWarningMessage: async () => { assert.fail("unexpected warning"); } },
      ProgressLocation: { Notification: 1 }, Uri: { parse: (url: string) => url },
      env: { openExternal: async (url: string) => { opened.push(url); return true; } }
    };
    runInNewContext(source, { exports, process: { platform: "linux", env: {} }, Date, setTimeout: (fn: any) => fn(),
      require: (name: string) => name === "vscode" ? vscode : name === "node:os" ? { homedir: () => "/srv/editorlm/user" }
        : name.includes("localOffice") ? { openLocalOffice: () => assert.fail("cloud file opened locally") }
        : name.includes("officeClient") ? { OfficeClient, OfficeError, officeSnapshot: async () => { snapshot++; assert.ok(checks >= 3); return {}; } }
        : name.includes("setupFolder") ? { cloudDocumentsRoot: () => "/srv/editorlm/user/Documents" }
        : name.includes("officeMessages") ? messages
        : name.includes("interfaceLocale") ? { getInterfaceLocale: () => "en" } : assert.fail(name) });
    exports.registerOfficeCommands({ subscriptions: [] }, { getActiveAccessToken: async () => "fixture",
      onDidChangeAccount: () => ({ dispose() {} }), startBrowserLink: async (target: string) => { events.push(target); return "https://app.editorlm.com/auth/browser?fixture"; } });
    await command(file);
    assert.deepEqual(events, ["office"]);
    assert.equal(opened[0], "https://app.editorlm.com/auth/browser?fixture");
    assert.equal(copied, cancel ? 0 : 1);
    assert.equal(snapshot, cancel ? 0 : 2);
    if (!cancel) assert.equal(opened[1], "https://onedrive.live.com/fixture");
  }
});

test("the desktop Edit in Office command keeps local errors and concurrent opens in the current language", async () => {
  const source = await readFile(join(__dirname, "../src/ui/officeCommands.js"), "utf8");
  for (const platform of ["win32", "darwin"]) for (const locale of locales) {
    const calls: string[] = [];
    const exports: any = {};
    class OfficeError extends Error { constructor(readonly code: string) { super(code); } }
    let open!: (file: unknown) => Promise<void>;
    const file = { scheme: "file", fsPath: "/project/work/test.docx" };
    const vscode = {
      workspace: { isTrusted: true, getWorkspaceFolder: () => ({ uri: { scheme: "file", fsPath: "/project" } }) },
      commands: { executeCommand: async () => {}, registerCommand: (name: string, handler: typeof open) => {
        assert.equal(name, "editorlm.editInOffice");
        open = handler;
      } },
      window: { showInformationMessage: (s: string) => calls.push(s), showWarningMessage: (s: string) => calls.push(s) }
    };
    const local = { openLocalOffice: async () => { await open(file); throw new OfficeError("office_local_unavailable"); } };
    runInNewContext(source, { exports, process: { platform, env: { EDITORLM_DESKTOP_SESSION_FILE: "fixture" } },
      require: (name: string) => name === "vscode" ? vscode : name === "node:os" ? { homedir: () => "/fixture" }
        : name.includes("localOffice") ? local
        : name.includes("officeClient") ? { OfficeClient: class {}, OfficeError }
        : name.includes("setupFolder") ? { cloudDocumentsRoot: () => undefined }
        : name.includes("officeMessages") ? messages
        : name.includes("interfaceLocale") ? { getInterfaceLocale: () => locale } : assert.fail(name) });
    exports.registerOfficeCommands({ subscriptions: [] }, { onDidChangeAccount: () => ({ dispose() {} }) });
    await open(file);
    vscode.workspace.isTrusted = false;
    await open(file);
    assert.deepEqual(calls, [messages.officeText(locale, "alreadyOpening"), messages.officeText(locale, "office_local_unavailable"),
      messages.officeText(locale, "office_work_file_required")]);
  }
});
