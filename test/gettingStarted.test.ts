import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { gettingStartedHtml, helpPanelTitle, helpReportFallback } from "../src/ui/gettingStarted.js";
import { userGuideTopicsHtml } from "../src/ui/userGuide.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";
import * as interfaceLocale from "../src/ui/interfaceLocale.js";

test("Word help describes the supported editing route on each desktop OS", () => {
  const windows = userGuideTopicsHtml("en", undefined, "win32").panels;
  const mac = userGuideTopicsHtml("en", undefined, "darwin").panels;
  assert.match(windows, /edits that open document directly/);
  assert.match(mac, /Save and close the DOCX/);
  assert.doesNotMatch(mac, /Open read-only in Office|edits that open document directly/);
});

test("Help dispatches one command and the localized guide closes without other actions", () => {
  for (const locale of ["en", "he"]) {
    const messages: { command: string }[] = [];
    let click!: () => void;
    const button = { dataset: { command: "help" }, addEventListener: (_: string, cb: () => void) => { click = cb; } };
    const panel = getEditorLmPanelHtml({ initialized: true, accountState: "active", interfaceLocale: locale });
    assert.match(panel, /data-command="help"/);
    assert.match(panel, locale === "he" ? /עזרה/ : /Help/);
    const api = { getState: () => undefined, postMessage: (value: { command: string }) => messages.push(value) };
    runInNewContext(panel.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1], {
      acquireVsCodeApi: () => api,
      document: { querySelectorAll: (s: string) => s === "button[data-command]" ? [button] : [] },
    });
    click();
    assert.deepEqual(messages.map(m => m.command), ["help"]);
    const html = gettingStartedHtml(locale);
    assert.ok(html.includes(`lang="${locale}" dir="${locale === "he" ? "rtl" : "ltr"}"`));
    const opening = locale === "he"
      ? "ניתן לשאול את הסוכן כיצד להמשיך ולקבל ממנו הנחיות."
      : "You can ask the assistant how to continue and get guidance.";
    const noticeStart = html.indexOf('<aside class="setup-notice">');
    const noticeEnd = html.indexOf('</aside>', noticeStart);
    assert.ok(noticeStart > html.indexOf('</h1>') && noticeEnd < html.indexOf(opening), "Setup notice precedes assistant guidance");
    const notice = html.slice(noticeStart, noticeEnd);
    assert.match(notice, locale === "he" ? /המתן לסיום ההגדרה/ : /wait for setup to finish/);
    assert.match(notice, /Codex.*Claude Code/);
    assert.match(notice, locale === "he" ? /פתח את ההגדרות/ : /Open Settings/);
    assert.ok(html.includes(`<p>${opening}</p><p>`));
    assert.match(html, locale === "he" ? /לכל שאלה נוספת, אפשר לשאול את הסוכן/ : /For any other question, just ask your assistant/);
    for (const folder of ["sources/", "sources/excluded/", "sources/starter/", "sources/examples/", "sources/templates/", "work/", "user Skills/"]) {
      assert.ok(html.includes(`<code>${folder}</code>`), folder);
    }
    assert.doesNotMatch(html, /https?:\/\//);
    assert.match(html, locale === "he" ? /צור את excluded, starter, examples ו־templates רק אם אתה צריך/ : /Create excluded, starter, examples and templates only if you need/);
    const close = { onclick: () => {} };
    runInNewContext(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1], {
      acquireVsCodeApi: () => api, document: { getElementById: () => close, querySelectorAll: () => [] },
    });
    close.onclick();
    assert.deepEqual(messages.map(m => m.command), ["help", "close"]);
  }
});

test("desktop guide changes language for this tab only, reuses it and resets the choice after disposal", async t => {
  const session = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  t.after(() => {
    if (session === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
    else process.env.EDITORLM_DESKTOP_SESSION_FILE = session;
    interfaceLocale.setInterfaceLocale("en");
  });
  process.env.EDITORLM_DESKTOP_SESSION_FILE = "test";
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf('vscode.commands.registerCommand("editorlm.gettingStarted",');
  const end = source.indexOf('vscode.commands.registerCommand("editorlm.signOut",', start);
  assert.ok(start >= 0 && end > start);
  let open!: (reason?: string) => Promise<void>;
  let reveals = 0;
  const panels: any[] = [];
  const urls: string[] = [], warnings: string[] = [];
  interfaceLocale.setInterfaceLocale("en");
  const globals = { activeGettingStartedPanel: undefined, interfaceLocale_js_1: interfaceLocale, context: { subscriptions: [], extensionUri: "/extension" },
    process: {env:{EDITORLM_DESKTOP_SESSION_FILE:"test"}}, issueReport_js_1: {supportOrigin: () => "https://example.invalid"},
    handleEditorGuideCommand: async () => false,
    gettingStarted_js_1: { gettingStartedHtml, helpPanelTitle, helpReportFallback }, agentNavigation_js_1: { selectedProjectAgents: async () => ["codex"] },
    vscode: { ViewColumn: { Active: 1 }, Uri: { joinPath: (...parts: string[]) => parts.join("/"), parse: (url: string) => url },
      env: {openExternal: async (url: string) => {urls.push(url); return false;}},
      commands: { registerCommand: (_: string, cb: () => Promise<void>) => { open = cb; } },
      workspace: { createFileSystemWatcher: () => ({ onDidChange: () => ({ dispose() {} }), onDidCreate: () => ({ dispose() {} }), onDidDelete: () => ({ dispose() {} }), dispose() {} }) },
      window: { showWarningMessage: (warning: string) => warnings.push(warning), createWebviewPanel: (_view: string, _title: string, position: unknown) => {
        const panel = { webview: { html: "", cspSource: "vscode-resource:", asWebviewUri: (uri: string) => "vscode-resource:" + uri, onDidReceiveMessage: (cb: any) => { panel.message = cb; } }, message: (_: any) => {},
          reveal: () => { reveals++; }, onDidDispose: (cb: any) => { panel.dispose = cb; }, dispose: () => {} };
        panels.push(Object.assign(panel, {position})); return panel;
      } } } };
  runInNewContext(source.slice(start, end).trim().replace(/,$/, ";"), globals);
  await open("first-desktop-chat"); await open("first-desktop-chat");
  assert.equal(panels[0].position.preserveFocus, true);
  assert.equal(reveals, 0);
  await open();
  assert.equal(panels.length, 1);
  assert.equal(reveals, 1);
  const expectedUrls: string[] = [], expectedWarnings: string[] = [];
  for (const locale of ["en", "fr", "he", "es", "ar"] as const) {
    await panels[0].message({command:"help-language", locale});
    assert.ok(panels[0].webview.html.includes(`<html lang="${locale}" dir="${interfaceLocale.direction(locale)}">`));
    assert.equal(panels[0].title, helpPanelTitle(locale));
    assert.equal(interfaceLocale.getInterfaceLocale(), "en", "Changing the guide language leaves the interface intact");
    assert.deepEqual(urls, expectedUrls, "Changing the guide language never opens a URL");
    await panels[0].message({ command: "report-issue", locale: "en&extra=value", source: "synthetic", url: "https://ignored.invalid" });
    const expected = "https://example.invalid/support/report?lang=" + locale;
    expectedUrls.push(expected);
    expectedWarnings.push(helpReportFallback(locale, expected));
    assert.deepEqual(urls, expectedUrls, "Only the current help language reaches the public report form");
    assert.deepEqual(warnings, expectedWarnings);
    assert.equal(interfaceLocale.websiteLocale(locale), locale === "he" ? "he" : "en");
  }
  const current = panels[0].webview.html;
  for (const locale of [undefined, null, "", "xx", "fr-CA", "fr&extra=value", ["en"], "ar"]) {
    await panels[0].message({command:"help-language", locale});
    assert.equal(panels[0].webview.html, current, "No reload for an invalid or repeated language");
  }
  assert.deepEqual(urls, expectedUrls);
  await panels[0].message({command:"report-issue"});
  assert.deepEqual(urls, [...expectedUrls, "https://example.invalid/support/report?lang=ar"]);
  assert.equal(warnings.at(-1), helpReportFallback("ar", urls.at(-1)!));
  interfaceLocale.setInterfaceLocale("he");
  await new Promise(resolve => setImmediate(resolve));
  assert.match(panels[0].webview.html, /lang="he" dir="rtl"/);
  assert.equal(panels[0].title, "EditorLM · עזרה");
  assert.match(panels[0].webview.html, /img-src vscode-resource:;/);
  assert.match(panels[0].webview.html, /<img src="vscode-resource:\/extension\/resources\/guide\/workspace\.png"/);
  interfaceLocale.setInterfaceLocale("en");
  await new Promise(resolve => setImmediate(resolve));
  assert.match(panels[0].webview.html, /lang="en" dir="ltr"/);
  assert.equal(panels[0].title, "EditorLM · Help");
  await panels[0].message({command:"help-language",locale:"es"});
  assert.equal(panels[0].title, "EditorLM · Ayuda");
  panels[0].message({ command: "close" });
  const closedHtml = panels[0].webview.html;
  interfaceLocale.setInterfaceLocale("he");
  assert.equal(panels[0].webview.html, closedHtml, "Closed guide detaches language listener");
  await open();
  assert.equal(panels.length, 2);
  assert.equal(panels[1].position, 1);
  assert.match(panels[1].webview.html, /lang="he"/);
  panels[1].dispose();
  interfaceLocale.setInterfaceLocale("en");
});

test("Done preserves the sidebar and opens the guide for initial setup only", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const start = source.indexOf('if (message.action === "close")');
  const end = source.indexOf('if (message.action === "ready")', start);
  assert.ok(start >= 0 && end > start);
  for (const showGuide of [true, false]) {
    const actions: string[] = [];
    await runInNewContext(`(async () => { ${source.slice(start, end)} })()`, {
      message: { action: "close" }, showGettingStartedOnDone: showGuide,
      lastObservedState: undefined,
      panel: { dispose: () => actions.push("close setup") },
      revealEditorLmSidebar: async () => { actions.push("show sidebar"); },
      vscode: { commands: { executeCommand: async (id: string) => { actions.push(id); } } },
    });
    assert.deepEqual(actions, ["close setup", "show sidebar", ...(showGuide ? ["editorlm.gettingStarted"] : [])]);
  }
});

test("dismissing settings closes only its tab and restores the sidebar without opening the guide", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const start = source.indexOf('if (message.action === "dismiss")');
  const end = source.indexOf('if (message.action === "close")', start);
  assert.ok(start >= 0 && end > start);
  const actions: string[] = [];
  await runInNewContext(`(async () => { ${source.slice(start, end)} })()`, {
    message: { action: "dismiss" }, showGettingStartedOnDone: true,
    panel: { dispose: () => actions.push("close settings") },
    revealEditorLmSidebar: async () => { actions.push("show sidebar"); },
    vscode: { commands: { executeCommand: async (id: string) => { actions.push(id); } } },
  });
  assert.deepEqual(actions, ["close settings", "show sidebar"]);
});


test("guide opens only the requested native surface, never executes an arbitrary webview command", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async function handleEditorGuideCommand(");
  const end = source.indexOf("async function refreshWelcomePanel(", start);
  const actions: string[] = [];
  const handler = runInNewContext(source.slice(start, end) + "; handleEditorGuideCommand", {
    vscode: { commands: { executeCommand: async (name: string) => actions.push(name) }, window: { showInformationMessage: () => {} } },
    setupFolder_js_1: { cloudDocumentsRoot: () => undefined }, node_os_1: { homedir: () => "/fixture" }, process: { platform: "win32" },
    agentHosts_js_1: await import("../src/core/agentHosts.js"),
    agentNavigation_js_1: { focusSelectedAgent: async (host: string) => { actions.push(host); return true; } },
  });
  assert.equal(await handler("workbench.action.terminal.new"), false);
  assert.deepEqual(actions, []);
  for (const command of ["guide-open-folder", "guide-editor-settings", "guide-codex", "guide-claude", "guide-copilot"]) assert.equal(await handler(command), true);
  assert.deepEqual(actions, ["workbench.action.files.openFolder", "workbench.action.openSettings", "codex", "claude-code", "github-copilot"]);
});

test("completed cloud setup restores the chosen-agent handoff after Done reveals the guide", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const start = source.indexOf('if (message.action === "close")'), end = source.indexOf('if (message.action === "ready")', start);
  const actions: string[] = [];
  await runInNewContext(`(async () => { ${source.slice(start, end)} })()`, {
    message: { action: "close" }, showGettingStartedOnDone: true, lastObservedState: "completed",
    panel: { dispose() {} }, revealEditorLmSidebar: async () => {},
    process: { platform: "linux" }, node_os_1: { homedir: () => "/srv/editorlm/user" }, setupFolder_js_1: { cloudDocumentsRoot: () => "/srv/editorlm/user/Documents" },
    vscode: { commands: { executeCommand: async (id: string) => { actions.push(id); } } },
  });
  assert.deepEqual(actions, ["editorlm.gettingStarted", "editorlm.setupAgentsReady"]);
});

test("guide exposes selected agents beside Explorer and sends only the selected host identity", () => {
  const html = gettingStartedHtml("he", ["claude-code", "codex"]);
  assert.match(html, /עם איזה סוכן תרצה להתחיל/);
  assert.ok(html.indexOf('data-host="codex"') < html.indexOf('class="shortcuts"'));
  assert.doesNotMatch(html, /data-host="github-copilot"|data-command="guide-copilot"/);
  const messages: any[] = [], button = { dataset: { command: "focus-agent", host: "codex" }, onclick: () => {} };
  runInNewContext(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1], {
    acquireVsCodeApi: () => ({ postMessage: (value: unknown) => messages.push(value) }),
    document: { querySelectorAll: () => [button], getElementById: () => ({ onclick() {} }) },
  });
  button.onclick();assert.equal(messages[0].command, "focus-agent");assert.equal(messages[0].host, "codex");
  assert.doesNotMatch(gettingStartedHtml("en", []), /data-host=/);
  assert.doesNotMatch(gettingStartedHtml("en", ["codex"]), /Which assistant would you like to start with/);
});

test("Help shows illustrated topics whose markers and images exist, with no inline styles", async () => {
  const { existsSync } = await import("node:fs");
  const { guideImages } = await import("../src/ui/guideMarkers.js");
  for (const locale of ["en", "he"]) {
    const html = gettingStartedHtml(locale, [], { base: "https://file+.vscode-resource/guide", csp: "https://file+.vscode-resource" });
    assert.match(html, locale === "he" ? /<h1>עזרה<\/h1>/ : /<h1>Help<\/h1>/);
    for (const topic of ["start", "workspace", "sources", "agent", "word", "template", "account"]) assert.match(html, new RegExp(`data-topic="${topic}"`));
    assert.doesNotMatch(html, / style="/, "the webview policy blocks inline styles");
    for (const image of html.matchAll(/guide\/([a-z-]+)\.png/g)) {
      assert.ok(guideImages[image[1]], image[1]);
      assert.ok(existsSync(`resources/guide/${image[1]}.png`), image[1]);
    }
    assert.match(html, /<span class="box m-workspace-0-0"><\/span>/);
    const plain = gettingStartedHtml(locale);
    assert.doesNotMatch(plain, /<img|img-src/);
  }
});
