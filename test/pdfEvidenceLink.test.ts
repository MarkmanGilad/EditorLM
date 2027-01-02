import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { buildPdfPageLink, parsePdfEvidenceQuery } from "../src/integrations/pdfPageNavigation.js";
import { PdfEvidenceError, resolvePdfEvidenceLink } from "../src/sources/pdfEvidenceLink.js";
import { buildSlideLink, parseSlideQuery } from "../src/sources/slideEvidenceLink.js";
import { buildMediaRangeLink, parseMediaRangeQuery } from "../src/transcription/mediaLink.js";
import { processBasicTextSource, processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { getInterfaceLocale, setInterfaceLocale, locales } from "../src/ui/interfaceLocale.js";
import * as pdfLinkMessages from "../src/ui/pdfLinkMessages.js";

async function fixture(t: any, source = "sources/דו״ח #1.pdf") {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-pdf-link-"));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-pdf-link-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, "sources"));
  await fs.mkdir(path.join(root, ".editorlm/state"), { recursive: true });
  await fs.writeFile(path.join(root, "AGENTS.md"), "Fixture\n");
  await fs.writeFile(path.join(root, ".editorlm/PROJECT_MAP.md"), "Fixture\n");
  await fs.mkdir(path.join(root, ".editorlm/state"), { recursive: true });
  await fs.writeFile(path.join(root, ".editorlm/state/source-registry.json"), JSON.stringify({ schemaVersion: 2, sources: {}, deletedSources: {}, approvals: {}, unresolvedIdentities: {} }));
  await writeProjectSettings(root, { layoutVersion: 2, conversation: "English", artifact: "English" });
  await fs.writeFile(path.join(root, source), "PDF link fixture; no PDF parsing.");
  await processBasicTextSource(root, source);
  const record = (await readSourceRegistry(root)).sources[source]!;
  const identity = { sourceId: record.sourceId, versionId: record.currentVersion };
  const query = new URL(buildPdfPageLink(source, 7, identity)).search;
  return { root, source, identity, query };
}

test("evidence links follow an unchanged renamed identity, ignoring another file at the path hint", async t => {
  const { root, source, query, identity } = await fixture(t);
  const moved = "sources/renamed.pdf";
  await fs.rename(path.join(root, source), path.join(root, moved));
  await processExistingBasicTextSources(root);
  await fs.writeFile(path.join(root, source), "Different original at the old path.");
  await processBasicTextSource(root, source);
  const resolved = await resolvePdfEvidenceLink(root, query);
  assert.equal(resolved.status, "current");
  if (resolved.status !== "current") throw new Error("Expected current identity");
  assert.equal(resolved.target.relativePath, moved);
  assert.equal(resolved.target.page, 7);
  assert.notEqual((await readSourceRegistry(root)).sources[source]!.sourceId, identity.sourceId);
  const withoutHint = new URLSearchParams(query); withoutHint.delete("path");
  assert.deepEqual(await resolvePdfEvidenceLink(root, withoutHint.toString()), resolved);
});

test("deleted or unknown identity never opens a replacement or a path fallback", async t => {
  const { root, source, query } = await fixture(t);
  await fs.unlink(path.join(root, source));
  await processExistingBasicTextSources(root);
  await assert.rejects(resolvePdfEvidenceLink(root, query), /was deleted/);
  const unknown = new URLSearchParams(query); unknown.set("sourceId", "source-unknown");
  await fs.writeFile(path.join(root, source), "Replacement awaiting identity decision");
  await assert.rejects(resolvePdfEvidenceLink(root, unknown.toString()), /not registered/);
  await processExistingBasicTextSources(root);
  await assert.rejects(resolvePdfEvidenceLink(root, query), /unresolved identity/);
});

test("changed content and canonical revisions do not silently reuse an old citation page", async t => {
  const { root, source, query } = await fixture(t);
  const revision = new URLSearchParams(query); revision.set("canonicalRevision", "1");
  const staleText = await resolvePdfEvidenceLink(root, revision.toString());
  assert.equal(staleText.status, "version_changed");
  if (staleText.status !== "version_changed") throw new Error("Expected changed revision");
  assert.equal(staleText.currentTarget.page, 7);
  await fs.writeFile(path.join(root, source), "New PDF content");
  await assert.rejects(resolvePdfEvidenceLink(root, query), /changed since registration/);
  await processBasicTextSource(root, source);
  const stale = await resolvePdfEvidenceLink(root, query);
  assert.equal(stale.status, "version_changed");
  if (stale.status !== "version_changed") throw new Error("Expected changed version");
  assert.equal(stale.currentTarget.page, 7);
  const future = new URLSearchParams(query); future.set("versionId", "v99");
  await assert.rejects(resolvePdfEvidenceLink(root, future.toString()), /version.*not registered/);
});

test("path-only evidence is explicitly unverified without allocating identities or rewriting files", async t => {
  const { root, source } = await fixture(t);
  const registryPath = path.join(root, ".editorlm/state/source-registry.json");
  const before = await fs.readFile(registryPath);
  const result = await resolvePdfEvidenceLink(root, new URL(buildPdfPageLink(source, 2)).search);
  assert.equal(result.status, "path_only");
  assert.deepEqual(await fs.readFile(registryPath), before);
});

test("evidence query decoding rejects malformed, duplicated, incomplete and escaping targets", () => {
  const root = path.resolve("project");
  for (const query of [
    "sourceId=a&versionId=v1&page=1&page=2", "sourceId=a&page=1", "versionId=v1&page=1",
    "sourceId=a&versionId=v0&page=1", "sourceId=a&versionId=v1&page=1&canonicalRevision=-1",
    "sourceId=a&versionId=v1&page=1&path=../secret.pdf", "path=sources/a.pdf&page=1&unknown=1",
    "path=sources/%FF.pdf&page=1", "path=sources/%xx.pdf&page=1", "path=C:%5Csecret.pdf&page=1",
    "sourceId=%00&versionId=v1&page=1", "path=sources/a.pdf&page=1e2",
  ]) assert.throws(() => parsePdfEvidenceQuery(root, query), Error, query);
});

// Exercise the maintained editor code and the registered host callback together.
// Isolate only VS Code UI APIs; identity resolution uses the real local registry.
async function editorEvidenceHarness(root: string) {
  const opened: Array<{ relativePath: string; page: number }> = [];
  const warnings: string[] = [];
  const actions: string[] = [];
  const errors: string[] = [];
  let choice: string | undefined;
  let command: (link: string) => Promise<void>;
  const vscode = {
    commands: {
      registerCommand: (id: string, callback: typeof command) => {
        assert.equal(id, "editorlm.openPdfEvidenceLink"); command = callback;
      },
      executeCommand: async (id: string, link: string) => {
        assert.equal(id, "editorlm.openPdfEvidenceLink"); await command(link);
      },
    },
    window: {
      showWarningMessage: async (message: string, action: string) => {
        warnings.push(message); actions.push(action); return choice;
      },
      showErrorMessage: (message: string) => { errors.push(message); },
    },
  };
  const extension = await fs.readFile("out/src/extension.js", "utf8");
  const start = extension.indexOf('vscode.commands.registerCommand("editorlm.openPdfEvidenceLink",');
  const end = extension.indexOf('vscode.commands.registerCommand("editorlm.openPdfAtPage",', start);
  assert.ok(start >= 0 && end > start);
  const handlerStart = extension.indexOf("async function handlePdfPageUri(");
  const handlerEnd = extension.indexOf("async function openPdfAtPage(", handlerStart);
  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart);
  runInNewContext(extension.slice(handlerStart, handlerEnd) + "\n" + extension.slice(start, end).trim().replace(/,$/, ";"), {
    vscode, URL, Error, pdfViewerProvider: {}, requireWorkspaceRoot: () => ({ fsPath: root }),
    pdfEvidenceLink_js_1: { resolvePdfEvidenceLink },
    pdfLinkMessages_js_1: pdfLinkMessages,
    openPdfAtPage: async (target: { relativePath: string; page: number }) => { opened.push(target); },
  });
  async function loadVendor(name: string, requireModule: (id: string) => unknown) {
    const source = await fs.readFile(`vendor/rtf-markdown-editor/src/utils/${name}.ts`, "utf8");
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const module = { exports: {} as any };
    runInNewContext(compiled, { module, exports: module.exports, URL, Error, require: requireModule });
    return module.exports;
  }
  const policy = await loadVendor("linkPolicy", () => { throw new Error("Unexpected import"); });
  const editor = await loadVendor("openLink", id => {
    if (id === "vscode") return vscode;
    if (id === "path") return path;
    if (id === "./linkPolicy") return policy;
    throw new Error(`Unexpected import: ${id}`);
  });
  return { opened, warnings, actions, errors, choose: (value?: string) => { choice = value; },
    click: (link: string) => editor.openDocumentLink(link, {}),
    open: (query: string, scheme = "vscode") => editor.openDocumentLink(`${scheme}://editorlm.editorlm/open-pdf?${query.replace(/^\?/, "")}`, {}),
  };
}

test("localized Markdown labels and filenames leave evidence identity and physical page intact", async t => {
  const original = getInterfaceLocale();
  t.after(() => setInterfaceLocale(original));
  const labels = {
    ar: "تقرير الفحص، الصفحة ٧", en: "Review report, page 7", es: "Informe de revisión, página 7",
    fr: "Compte rendu, page 7", he: "דוח הבדיקה, עמוד 7",
  };
  const { root, source, identity } = await fixture(t, "sources/نتائج ٢٠٢٧ #1 – א + données 50%.pdf");
  const editor = await editorEvidenceHarness(root);
  const link = buildPdfPageLink(source, 7, identity);
  const work = path.join(root, "work");
  await fs.mkdir(work);
  const registry = path.join(root, ".editorlm/state/source-registry.json");
  const before = await fs.readFile(registry);
  for (const locale of locales) {
    setInterfaceLocale(locale);
    const file = path.join(work, labels[locale] + ".md");
    const draft = `# ${labels[locale]}\n\n١٢٫٥٪ – 12,5 % [${labels[locale]}](${link})\n`;
    await fs.writeFile(file, draft);
    const [, label, href] = /\[([^\]]+)\]\(([^)]+)\)/u.exec(await fs.readFile(file, "utf8"))!;
    assert.equal(label, labels[locale]);
    const query = new URL(href).search;
    assert.deepEqual(parsePdfEvidenceQuery(root, query).identity, identity);
    assert.equal(new URLSearchParams(query).get("page"), "7");
    await editor.click(href);
    assert.equal(editor.opened.at(-1)?.relativePath, source);
    assert.equal(editor.opened.at(-1)?.page, 7);
    assert.equal(await fs.readFile(file, "utf8"), draft);
  }
  assert.equal(editor.opened.length, locales.length);
  assert.deepEqual(editor.warnings, []);
  assert.deepEqual(editor.errors, []);
  assert.deepEqual(await fs.readFile(registry), before);
});

test("each locale preserves explicit consent for stale and path-only citations and shows safe diagnostics", async t => {
  const original = getInterfaceLocale();
  t.after(() => setInterfaceLocale(original));
  const { root, source, query } = await fixture(t);
  const editor = await editorEvidenceHarness(root);
  const stale = new URLSearchParams(query);
  stale.set("canonicalRevision", "1");
  const pathOnly = new URL(buildPdfPageLink(source, 5)).search;
  for (const locale of locales) {
    setInterfaceLocale(locale);
    for (const [status, link, page] of [["path_only", pathOnly, 5], ["version_changed", stale.toString(), 7]] as const) {
      const prompt = pdfLinkMessages.pdfLinkPrompt(status, locale);
      const before = editor.opened.length;
      editor.choose();
      await editor.open(link);
      assert.equal(editor.opened.length, before);
      assert.equal(editor.warnings.at(-1), prompt.message);
      assert.equal(editor.actions.at(-1), prompt.action);
      if (locale !== "en") {
        const english = pdfLinkMessages.pdfLinkPrompt(status, "en");
        assert.notEqual(prompt.message, english.message);
        assert.notEqual(prompt.action, english.action);
        editor.choose(english.action);
        await editor.open(link);
        assert.equal(editor.opened.length, before);
      }
      editor.choose(prompt.action);
      await editor.open(link);
      assert.equal(editor.opened.length, before + 1);
      assert.equal(editor.opened.at(-1)?.page, page);
    }
  }
  await fs.unlink(path.join(root, source));
  await processExistingBasicTextSources(root);
  const detail = "private-file.pdf?token=123";
  for (const locale of locales) {
    setInterfaceLocale(locale);
    await editor.open(query);
    assert.equal(editor.errors.at(-1), pdfLinkMessages.pdfLinkFailure(new PdfEvidenceError("deleted", detail)));
    assert.doesNotMatch(pdfLinkMessages.pdfLinkFailure(new Error(detail)), /private-file|token/);
  }
  assert.equal(new Set(editor.errors).size, locales.length);
  assert.equal(new Set(locales.map(locale => pdfLinkMessages.pdfPrintFailure(locale))).size, locales.length);
  for (const issue of ["unresolved", "deleted", "unregistered", "word", "changed", "failed"] as const) {
    const localized = locales.map(locale => pdfLinkMessages.pdfLinkFailure(new PdfEvidenceError(issue, detail), locale));
    assert.equal(new Set(localized).size, locales.length);
    assert.ok(localized.every(value => value && !value.includes(detail)));
  }
});

test("Markdown citations preserve identity and revision through the shared host handler", async t => {
  const { root, source, query } = await fixture(t);
  const editor = await editorEvidenceHarness(root);
  const withoutHint = new URLSearchParams(query); withoutHint.delete("path");
  await editor.open(withoutHint.toString());
  assert.equal(editor.opened.at(-1)?.relativePath, source);
  assert.equal(editor.opened.at(-1)?.page, 7);
  const moved = "sources/renamed %20 # עברית.pdf";
  await fs.rename(path.join(root, source), path.join(root, moved));
  await processExistingBasicTextSources(root);
  await fs.writeFile(path.join(root, source), "Replacement at the old hint");
  await processBasicTextSource(root, source);
  await editor.open(query, "vscode-insiders");
  assert.equal(editor.opened.at(-1)?.relativePath, moved);
  assert.equal(editor.errors.length, 0);
  const count = editor.opened.length;
  const revision = new URLSearchParams(query); revision.set("canonicalRevision", "1");
  await editor.open(revision.toString());
  assert.equal(editor.opened.length, count, "stale revision must wait for user choice");
  assert.match(editor.warnings.at(-1)!, /changed/);
  await fs.writeFile(path.join(root, moved), "Changed PDF");
  await processBasicTextSource(root, moved);
  await editor.open(query);
  assert.equal(editor.opened.length, count, "stale version must wait for user choice");
  editor.choose("Open current document");
  await editor.open(query);
  assert.equal(editor.opened.at(-1)?.page, 7);
  assert.equal(editor.opened.at(-1)?.relativePath, moved);
  await fs.unlink(path.join(root, moved));
  await processExistingBasicTextSources(root);
  const beforeDeletion = editor.opened.length;
  await editor.open(query);
  assert.equal(editor.opened.length, beforeDeletion);
  assert.match(editor.errors.at(-1)!, /deleted/);
});

test("Markdown path-only links require consent and malformed queries cannot open a PDF", async t => {
  const { root, source } = await fixture(t);
  const editor = await editorEvidenceHarness(root);
  const query = new URL(buildPdfPageLink(source, 2)).search;
  await editor.open(query);
  assert.equal(editor.opened.length, 0);
  assert.match(editor.warnings.at(-1)!, /cannot verify/);
  editor.choose("Open file");
  await editor.open(query);
  assert.equal(editor.opened.at(-1)?.relativePath, source);
  assert.equal(editor.opened.at(-1)?.page, 2);
  for (const invalid of ["sourceId=a&page=1", "sourceId=a&versionId=v1&page=1&page=2", "path=sources/a.pdf&page=0", "path=sources/%FF.pdf&page=1"]) {
    await editor.open(invalid);
  }
  assert.equal(editor.opened.length, 1);
  assert.equal(editor.errors.length, 4);
});


test("native citation handoff reaches the cited project on startup and rejects a mismatched selection", async t => {
  const cited = await fixture(t), other = await fixture(t);
  const { ensureProjectIdentity } = await import("../src/usage/projectIdentity.js");
  const id = ensureProjectIdentity(cited.root).id;
  ensureProjectIdentity(other.root);
  const query = new URL(buildPdfPageLink(cited.source, 7, cited.identity, id)).search;
  const known = new Map<string, string>();
  const subscriptions: { dispose(): void }[] = [];
  t.after(() => subscriptions.forEach(item => item.dispose()));
  let selection = other.root;
  const openedFolders: string[] = [];
  const openedPages: string[] = [];
  const openedOther: string[] = [];
  const moduleFile = require.resolve("../src/integrations/desktopEvidence.js");
  const moduleRequire = (await import("node:module")).createRequire(moduleFile);
  const compiled = await fs.readFile(moduleFile, "utf8");
  function windowFor(root: string) {
    const exports: any = {};
    const api = { workspace: { workspaceFolders: [{ uri: { fsPath: root } }] },
      Uri: { file: (value: string) => value },
      window: { showOpenDialog: async () => [{ fsPath: selection }] },
      commands: { executeCommand: async (_command: string, folder: string) => openedFolders.push(folder) } };
    runInNewContext(compiled, { exports, process, require: (key: string) => key === "vscode" ? api : moduleRequire(key) });
    return exports.desktopEvidence({ globalStorageUri: { fsPath: other.root }, subscriptions,
      globalState: { get: (k: string) => known.get(k), update: (k: string, v: string) => known.set(k, v) } },
      async (evidence: string, kind: string) => {
        if (kind === "slide") { openedOther.push("slide-" + parseSlideQuery(evidence).slide); return; }
        if (kind === "media") { openedOther.push("media-" + parseMediaRangeQuery(evidence).startMs); return; }
        assert.equal(kind, "pdf");
        const resolved = await resolvePdfEvidenceLink(root, evidence);
        assert.equal(resolved.status, "current");
        if (resolved.status === "current") openedPages.push(resolved.target.absolutePath + "#" + resolved.target.page);
      });
  }
  const origin = windowFor(other.root);
  await assert.rejects(origin.dispatch(query), /not the cited project/);
  selection = cited.root;
  await origin.dispatch(query);
  assert.deepEqual(openedFolders, [cited.root]);
  assert.equal(openedPages.length, 0);
  const slide = new URL(buildSlideLink({sourceId:"deck",versionId:"v1",canonicalRevision:1,slide:26,line:103},id)).search;
  const media = new URL(buildMediaRangeLink({sourceId:"audio",versionId:"v1"},125,400,id)).search;
  await assert.rejects(origin.dispatch(slide,"media"),/recording link/);
  await assert.rejects(origin.dispatch(media,"slide"),/slide link/);
  await origin.dispatch(slide,"slide");
  await origin.dispatch(media,"media");
  assert.equal(openedOther.length,0);
  const target = windowFor(cited.root);
  await target.resume();
  assert.deepEqual(openedOther.sort(),["media-125","slide-26"]);
  await target.dispatch(slide,"slide");
  assert.equal(openedOther.at(-1),"slide-26");
  await target.dispatch(query);
  assert.deepEqual(openedPages, Array(2).fill(path.join(cited.root, cited.source) + "#7"));
  // Deliver to an already running editor, after the startup drain has finished.
  await origin.dispatch(query);
  for (let i = 0; i < 60 && openedPages.length < 3; i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(openedPages, Array(3).fill(path.join(cited.root, cited.source) + "#7"));
});
