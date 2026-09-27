import { selectFixtureSummary } from "./summaryFixture.js";
import { createSourceLifecycle } from "../src/shared/sourceState.js";
import { buildPdfPageLink } from "../src/integrations/pdfPageNavigation.js";
import { collectSourceInventory } from "../src/sources/sourceDiscovery.js";
import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { checkReferences } from "../src/sources/referenceChecker.js";
import { activeMarkdown, lineReferences, assertDeliveryMarkdown } from "../src/shared/markdownReferences.js";
import { existingProjectPath, withProjectPathCache } from "../src/shared/projectPaths.js";
import { processBasicTextSource, processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry, updateSourceNavigation, currentSourceVersion, sourceSummaryDirectory, registryRelative, fileSha256, saveSourceRegistry } from "../src/sources/sourceRegistry.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { readSourceText } from "../src/sources/sourceText.js";

const source = "sources/report.md";
async function fixture() {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-references-"));
  await fs.mkdir(path.join(root, "sources")); await fs.mkdir(path.join(root, "work"));
  await writeProjectSettings(root, {layoutVersion: 2, conversation: "English", artifact: "English"});
  await fs.writeFile(path.join(root, source), "first\nsecond\nthird\n");
  await processBasicTextSource(root, source);
  return root;
}
async function versions(root: string, name = source) {
  const record = (await readSourceRegistry(root)).sources[name]!;
  const version = await currentSourceVersion(root, name, record);
  return `<!-- editorlm-source-versions: ${JSON.stringify({schemaVersion: 1, sources: {[name]: version}})} -->`;
}
async function check(root: string, text: string, document = "work/draft.md") {
  await fs.writeFile(path.join(root, document), text);
  return (await checkReferences(root, [document])).findings;
}

test("shared Markdown references exclude code but inspect linked citation labels", () => {
  const text = "[sources/report.md#L1](https://example.org)\n`[L99]`\n\n```md\n[L999]\n```\n\n    [L900]\n\n> ~~~\n> [L800]\n> ~~~\n[L2]";
  const refs = lineReferences(text);
  assert.deepEqual(refs.map(r => r.start), [1, 900, 2]);
  assert.equal(refs[2]!.offset, text.lastIndexOf("[L2]"));
  assert.equal(activeMarkdown(text).length, text.length);
  assert.doesNotThrow(() => assertDeliveryMarkdown("`[L99]`\n\n```md\n[sources/report.md#L1]\n```"));
  assert.throws(() => assertDeliveryMarkdown("[sources/report.md#L1](#section)"), /convert active/);
  assert.throws(() => assertDeliveryMarkdown('<!-- editorlm-source-versions: {} -->'), /metadata/);
});

test("line references distinguish current bounds, stale versions, missing metadata and protected sources", async () => {
  const root = await fixture();
  try {
    const metadata = await versions(root);
    const results = await check(root, `${metadata}\n[sources/report.md#L1-L3]\n[sources/report.md#L4]\n[sources/report.md#L3-L1]\n[sources/templates/template.md#L1]\n[L1]`);
    assert.deepEqual(results.map(f => f.status), ["valid", "broken", "broken", "not_evidence", "unverifiable"]);
    await fs.writeFile(path.join(root, source), "shorter\n");
    assert.equal((await check(root, `${metadata}\n[sources/report.md#L3]`))[0]!.status, "stale");
    assert.equal((await check(root, "[sources/report.md#L1]"))[0]!.status, "unverifiable");
    assert.equal((await check(root, "<!-- editorlm-source-versions: broken -->\n[sources/report.md#L1]"))[0]!.status, "unverifiable");
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test("registered primary and contextual summaries supply their own source and version", async () => {
  const root = await fixture();
  try {
    const version = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
    const summary = `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`;
    await fs.mkdir(path.dirname(path.join(root, summary)), {recursive: true});
    await fs.writeFile(path.join(root, summary), "# Findings\n[L1-L3]\n`[L999]`");
    await selectFixtureSummary(root, source);
    await updateSourceNavigation(root, source, version, {description: "Report", context: "general", generalSummaryPath: summary, complete: true});
    const context = `${sourceSummaryDirectory(source)}/contexts/later.md`;
    await fs.mkdir(path.dirname(path.join(root, context)), {recursive: true});
    await fs.writeFile(path.join(root, context), "[L2]");
    await selectFixtureSummary(root, source, ["later"]);
    await updateSourceNavigation(root, source, version, {contextSummary: {id: "later", path: context, context: "Later", complete: true}});
    assert.deepEqual((await checkReferences(root, [summary, context])).findings.map(f => f.status), ["valid", "valid"]);
    const unregistered = `${sourceSummaryDirectory(source)}/other.md`;
    assert.equal((await check(root, "[L2]", unregistered))[0]!.status, "unverifiable");
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test("canonical line references follow identity across moves and reject removed identities and revision mismatches", async () => {
  const root = await fixture();
  try {
    const original = `${await versions(root)}\n[${source}#L2]`;
    await fs.rename(path.join(root, source), path.join(root, "sources/moved.md"));
    await processExistingBasicTextSources(root);
    await fs.writeFile(path.join(root, source), "Different replacement\nline two\n");
    await processBasicTextSource(root, source);
    assert.equal((await check(root, original))[0]!.status, "valid");
    const current = await currentSourceVersion(root, "sources/moved.md", (await readSourceRegistry(root)).sources["sources/moved.md"]!);
    const changedRevision = { ...current, canonicalRevision: current.canonicalRevision! + 1 };
    const metadata = (version: unknown) => `<!-- editorlm-source-versions: ${JSON.stringify({ schemaVersion: 1, sources: { [source]: version } })} -->\n[${source}#L2]`;
    assert.equal((await check(root, metadata(changedRevision)))[0]!.status, "stale");
    assert.equal((await check(root, metadata({ sourceSha256: current.sourceSha256, canonicalTextSha256: current.canonicalTextSha256 })))[0]!.status, "unverifiable");
    await fs.unlink(path.join(root, "sources/moved.md"));
    await processExistingBasicTextSources(root);
    const deleted = (await check(root, original))[0]!;
    assert.equal(deleted.status, "unverifiable");
    assert.match(deleted.reason, /deleted/);
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-references-"));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("both documented version markers require current registered identity as well as hashes", async () => {
  const root = await fixture();
  try {
    const { version } = await readSourceText(root, source);
    const hashesOnly = { sourceSha256: version.sourceSha256, canonicalTextSha256: version.canonicalTextSha256 };
    const cases = [
      { version: hashesOnly, status: "unverifiable" },
      { version, status: "valid" },
      { version: { ...version, sourceId: "unregistered-source" }, status: "unverifiable" },
      { version: { ...version, versionId: "v999999" }, status: "stale" },
      { version: { ...version, canonicalRevision: version.canonicalRevision! + 1 }, status: "stale" }
    ];
    for (const candidate of cases) {
      const citation = `\n[${source}#L2]`;
      const metadata = `<!-- editorlm-source-versions: ${JSON.stringify({ schemaVersion: 1, sources: { [source]: candidate.version } })} -->`;
      const progress = `## Approved scope\n\n- \`${source}\`\n\n<!-- editorlm-medical-progress: ${JSON.stringify({ source, version: candidate.version, throughLine: 1 })} -->`;
      assert.deepEqual((await check(root, metadata + citation)).map(f => f.status), [candidate.status]);
      assert.deepEqual((await check(root, progress + citation, "work/MEDICAL_EVIDENCE.md")).map(f => f.status), [candidate.status]);
    }
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-references-"));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("explicit anchors, regular links and URLs are checked separately from evidence", async () => {
  const root = await fixture();
  try {
    const result = await check(root, `${await versions(root)}\n<a id="editorlm-ממצאים"></a>\n[go](#editorlm-ממצאים)\n[missing](#editorlm-absent)\n[heading](#כותרת)\n[sources/report.md#L2](https://example.org)\n[missing file](missing.md)\n\`[ignored](missing.md)\``);
    assert.deepEqual(result.map(f => f.status), ["valid", "valid", "broken", "not_checked", "not_checked", "broken"]);
    const duplicates = await check(root, '<a id="editorlm-x"></a>\n<a id="editorlm-x"></a>\n[x](#editorlm-x)');
    assert.equal(duplicates[0]!.status, "broken");
    assert.match(duplicates[0]!.reason, /Duplicate/);
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test("cross-file anchors resolve relative to the linking document and are unique only in the target", async () => {
  const root = await fixture();
  try {
    await fs.mkdir(path.join(root, "work/notes"));
    await fs.mkdir(path.join(root, ".editorlm/knowledge/medical"), {recursive: true});
    const target = ".editorlm/knowledge/medical/other.md";
    const content = '<a id="editorlm-x"></a>\n[x](../../.editorlm/knowledge/medical/other.md#editorlm-x)';
    await fs.writeFile(path.join(root, target), '<a id="editorlm-x"></a>');
    assert.equal((await check(root, content, "work/notes/summary.md"))[0]!.status, "valid");
    await fs.writeFile(path.join(root, target), "# no explicit anchor");
    assert.equal((await check(root, content, "work/notes/summary.md"))[0]!.status, "broken");
    await fs.writeFile(path.join(root, target), '<a id="editorlm-x"></a>\n<a id="editorlm-x"></a>');
    const duplicate = (await check(root, content, "work/notes/summary.md"))[0]!;
    assert.equal(duplicate.status, "broken");
    assert.match(duplicate.reason, /Duplicate/);
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test("PDF page checks use pageCount including blank pages, never PDF parsing", async () => {
  const root = await fixture();
  try {
    const pdf = "sources/בדיקה #1.pdf";
    await fs.writeFile(path.join(root, pdf), "Not a parseable PDF; only fingerprinting is allowed.");
    await processBasicTextSource(root, pdf);
    const registry = await readSourceRegistry(root);
    const canonical = ".editorlm/text.txt", mapPath = ".editorlm/location-map.json";
    await fs.writeFile(path.join(root, canonical), "page two\n");
    const version = {sourceSha256: await fileSha256(path.join(root, pdf)), canonicalTextSha256: await fileSha256(path.join(root, canonical))};
    const map: any = {schemaVersion: 4, format: "pdf", sourcePath: pdf, ...version, pageCount: 5, entries: [{sourceLocation: "page[2]", parsedTextLineStart: 1, parsedTextLineEnd: 1}]};
    const publish = async () => {
      await fs.writeFile(path.join(root, mapPath), JSON.stringify(map));
      registry.sources[pdf] = {...(registry.sources[pdf] ?? createSourceLifecycle(version.sourceSha256)), sourceSha256: version.sourceSha256, lastAttempt: {outcome: "processed"}, lastProcessed: {...version, parsedTextPath: canonical, locationMapPath: mapPath, locationMapSha256: await fileSha256(path.join(root, mapPath))}};
      await saveSourceRegistry(root, registry);
    };
    await publish();
    const prefix = await versions(root, pdf);
    const identity = { sourceId: registry.sources[pdf]!.sourceId, versionId: registry.sources[pdf]!.currentVersion };
    const link = (page: number) => `[page](${buildPdfPageLink(pdf, page, identity)})`;
    assert.equal((await check(root, `[legacy](${buildPdfPageLink(pdf, 5)})`))[0]!.status, "unverifiable");
    assert.deepEqual((await check(root, `${prefix}\n${link(5)}\n${link(6)}`)).map(f => f.status), ["valid", "broken"]);
    delete map.pageCount; map.schemaVersion = 3; await publish();
    assert.deepEqual((await check(root, `${prefix}\n${link(2)}\n${link(5)}`)).map(f => f.status), ["valid", "not_checked"]);
    map.sourceSha256 = "0".repeat(64);
    await fs.writeFile(path.join(root, mapPath), JSON.stringify(map));
    assert.equal((await check(root, `${prefix}\n${link(2)}`))[0]!.status, "stale");
    assert.equal((await check(root, `${prefix}\n[bad](vscode://editorlm.editorlm/open-pdf?path=x&path=y&page=1)`))[0]!.status, "broken");
    map.sourceSha256 = version.sourceSha256; map.pageCount = 5; map.schemaVersion = 4; await publish();
    await fs.mkdir(path.join(root, ".editorlm/processed"), { recursive: true });
    await fs.rename(path.join(root, pdf), path.join(root, "sources/renamed.pdf"));
    await processExistingBasicTextSources(root);
    assert.equal((await check(root, link(2)))[0]!.status, "valid", "identity-bound page links need no path-keyed metadata after a rename");
    await fs.writeFile(path.join(root, "sources/renamed.pdf"), "Changed PDF contents");
    await processBasicTextSource(root, "sources/renamed.pdf");
    assert.equal((await check(root, link(2)))[0]!.status, "stale");
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test("NFC identities reach NFD disk names in TypeScript and Python and reject collisions", async () => {
  const root = await fixture();
  try {
    const physical = "sources/cafe\u0301 שׁ.md";
    const logical = physical.normalize("NFC");
    await fs.writeFile(path.join(root, physical), "first\nsecond\n");
    await processBasicTextSource(root, physical);
    assert.ok((await readSourceRegistry(root)).sources[logical]);
    assert.equal((await readSourceText(root, physical)).lines.length, 2);
    assert.equal((await check(root, `${await versions(root, logical)}\n[${physical}#L2]`))[0]!.status, "valid");
    const script = "import sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);from project_layout import existing_project_path,require_evidence_source;p=Path(sys.argv[2]);sys.stdout.buffer.write(existing_project_path(p,require_evidence_source(p,sys.argv[3])).read_bytes())";
    assert.equal((await promisify(execFile)("python", ["-c", script, path.resolve("resources/project-shell/tools"), root, logical])).stdout, "first\nsecond\n");
    // A normalization-insensitive filesystem cannot create this collision; the Mac gate also checks its native behavior.
    await fs.writeFile(path.join(root, logical), "different");
    if ((await fs.readdir(path.join(root, "sources"))).filter(n => n.normalize("NFC") === path.basename(logical)).length > 1) {
      await assert.rejects(existingProjectPath(root, logical), /collision/);
      await assert.rejects(promisify(execFile)("python", ["-c", script, path.resolve("resources/project-shell/tools"), root, logical]), /collision/);
    }
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test("delivery guards preserve working Markdown and reject unresolved citations before running a producer", async () => {
  const root = await fixture();
  try {
    const service = new ManagedToolService(root, async () => {});
    const original = `${await versions(root)}\n[sources/report.md#L1]`;
    await fs.writeFile(path.join(root, "work/draft.md"), original);
    await fs.writeFile(path.join(root, "work/draft.delivery.md"), original);
    await assert.rejects(service.finalizeDocument("work/draft.delivery.md", "work/draft.html", "html"), /convert active/);
    await assert.rejects(service.finalizeWord("work/draft.md"), /extension/);
    await fs.writeFile(path.join(root, "work/draft.delivery.md"), "Report, line 1 in canonical text.");
    // Reaching the missing managed producer proves the prepared copy passed the guard without changing the original.
    await assert.rejects(service.finalizeDocument("work/draft.delivery.md", "work/draft.html", "html"), /unavailable/);
    assert.equal(await fs.readFile(path.join(root, "work/draft.md"), "utf8"), original);
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test("selectable PDF extraction counts blank physical pages before writing a schema-4 map", async () => {
  const script = `import sys,tempfile,importlib.util
from pathlib import Path
sys.path.insert(0,sys.argv[1])
sys.path.insert(0,'test')
from pdf_visual_probe import build_fixture
from pypdf import PdfWriter
spec=importlib.util.spec_from_file_location('extract',Path(sys.argv[1])/'extract-source.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory() as directory:
 source=build_fixture(directory)
 writer=PdfWriter(clone_from=source)
 for index in (0,2): del writer.pages[index]['/Contents']
 writer.write(source);writer.close()
 metadata={};text,entries=m.extract_pdf(source,metadata)
 assert metadata['pageCount']==3
 assert len(entries)==1 and entries[0]['sourceLocation']=='page[2]'
 assert 'Vector evidence page two' in text
 assert len(metadata['pdfInventory']['pages'])==3
`;
  await promisify(execFile)("python", ["-c", script, path.resolve("resources/project-shell/tools")]);
});

 test("indented list continuations remain visible to checking and delivery guards", async () => {
  const root = await fixture();
  try {
    const text = "1. Item\n    continuation [sources/report.md#L1-L3]\n10. Item\n    - child [L3]\n\t[L7]";
    assert.deepEqual(lineReferences(text).map(r => r.start), [1, 3, 7]);
    assert.throws(() => assertDeliveryMarkdown(text), /convert active/);
    const results = await check(root, `${await versions(root)}\n${text}`);
    assert.deepEqual(results.map(f => f.status), ["valid", "unverifiable", "unverifiable"]);
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test("path resolution reads each Unicode directory once per operation and bypasses ASCII listings", async (t) => {
  const root = await fixture();
  try {
    for (const name of ["é.md", "ö.md"]) await fs.writeFile(path.join(root, "sources", name.normalize("NFD")), "text");
    const nativeFs = require("node:fs/promises") as typeof fs;
    const original = nativeFs.readdir;
    let listings = 0;
    const spy = t.mock.method(nativeFs, "readdir", (...args: any[]) => { listings++; return (original as any)(...args); });
    await withProjectPathCache(async () => {
      await existingProjectPath(root, source);
      assert.equal(listings, 0);
      await Promise.all(Array.from({length: 20}, (_, i) => existingProjectPath(root, `sources/${i % 2 ? "é" : "ö"}.md`)));
      assert.equal(listings, 1);
    });
    await fs.writeFile(path.join(root, "sources/ü.md"), "new");
    await withProjectPathCache(() => existingProjectPath(root, "sources/ü.md"));
    assert.equal(listings, 2, "a later operation must see newly created files");
    spy.mock.restore();
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test("source discovery reports normalization collisions before registration without merging files", () => {
  const nfc = "sources/é.md";
  const nfd = nfc.normalize("NFD");
  const inventory = collectSourceInventory([nfc, nfd, "sources/normal.md", "sources/normal.md"]);
  assert.deepEqual(inventory.pathCollisions, [{path: nfc, physicalPaths: [nfc, nfd].sort()}]);
  assert.deepEqual(inventory.unprocessed, [{path: "sources/normal.md"}]);
});


test("hidden source citations retain offsets, bounds and version checks and cannot leak into delivery", async () => {
  const root = await fixture();
  try {
    const hidden = "<!-- editorlm-source-ref: [sources/report.md#L1-L3] -->";
    const text = `Readable source and page label. ${hidden}\n<!-- example [sources/report.md#L99] -->`;
    const refs = lineReferences(text);
    assert.equal(refs.length, 1);
    assert.equal(refs[0]!.offset, text.indexOf("[sources/report.md#L1"));
    const metadata = await versions(root);
    assert.equal((await check(root, `${metadata}\n${text}`))[0]!.status, "valid");
    assert.equal((await check(root, `${metadata}\n${hidden.replace("L3", "L99")}`))[0]!.status, "broken");
    assert.throws(() => assertDeliveryMarkdown(text), /convert active/);
    assert.equal(lineReferences("```md\n" + hidden + "\n```").length, 0);
    await fs.writeFile(path.join(root, source), "changed\n");
    assert.equal((await check(root, `${metadata}\n${hidden}`))[0]!.status, "stale");
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});


test("HTML references check exact named and ID anchors without claiming viewer navigation", async () => {
  const root = await fixture();
  try {
    await fs.writeFile(path.join(root, 'work/rules.html'), '<a name="Seif88"></a><p id="סעיף&amp;1">Law</p><!-- <a name="hidden"></a> --><script>"<a name=script>"</script><a name="duplicate"></a><p id="duplicate"></p>');
    const findings = await check(root, '[law](rules.html#Seif88) [unicode](rules.html#%D7%A1%D7%A2%D7%99%D7%A3%261) [missing](rules.html#absent) [duplicate](rules.html#duplicate) [comment](rules.html#hidden) [script](rules.html#script)');
    assert.deepEqual(findings.map(f => f.status), ['valid', 'valid', 'broken', 'broken', 'broken', 'broken']);
    assert.match(findings[0]!.reason, /scrolling.*not checked/);
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test("medical progress validates citations without advancing or declaring coverage", async () => {
  const root = await fixture();
  const document = "work/MEDICAL_EVIDENCE.md";
  try {
    const version = await currentSourceVersion(root, source, (await readSourceRegistry(root)).sources[source]!);
    const marker = (v = version, throughLine = 1) => `<!-- editorlm-medical-progress: ${JSON.stringify({source, version: v, throughLine})} -->`;
    const scope = `## Approved scope\n\n- \`${source}\`\n\n`;
    const citation = `\n[sources/report.md#L2-L3]`;
    const original = scope + marker() + citation;
    assert.deepEqual((await check(root, original, document)).map(f => f.status), ["valid"]);
    assert.equal(await fs.readFile(path.join(root, document), "utf8"), original);
    assert.equal(original.includes("editorlm-source-versions"), false);
    for (const invalid of [marker() + marker(), marker(version, -1), "<!-- editorlm-medical-progress: broken -->"]) {
      const findings = await check(root, scope + invalid + citation, document);
      assert.ok(findings.every(f => f.status === "unverifiable"));
    }
    assert.ok((await check(root, marker() + citation, document)).every(f => f.status === "unverifiable"));
    const conflicting = {...version, canonicalTextSha256: "0".repeat(64)};
    assert.ok((await check(root, scope + await versions(root) + marker(conflicting) + citation, document)).every(f => f.status === "unverifiable"));
    assert.deepEqual((await check(root, scope + await versions(root) + marker() + citation, document)).map(f => f.status), ["valid"]);
    assert.deepEqual((await check(root, scope + marker() + citation)).map(f => f.status), ["unverifiable"]);
    assert.deepEqual((await check(root, scope + "```\n" + marker() + "\n```" + citation, document)).map(f => f.status), ["unverifiable"]);
    await fs.writeFile(path.join(root, source), "changed\n");
    assert.deepEqual((await check(root, original, document)).map(f => f.status), ["stale"]);
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});


test("Hebrew medical evidence filename retains progress-version validation and supports local links", async () => {
  const root = await fixture();
  try {
    await writeProjectSettings(root, { layoutVersion: 2, conversation: "English", artifact: "Hebrew" });
    const { version } = await readSourceText(root, source);
    const document = "work/ראיות רפואיות.md";
    const progress = (value: unknown) => `## Approved scope\n\n- \`${source}\`\n\n<!-- editorlm-medical-progress: ${JSON.stringify({ source, version: value, throughLine: 1 })} -->\n[${source}#L2]`;
    assert.deepEqual((await check(root, progress(version), document)).map(f => f.status), ["valid"]);
    assert.ok((await check(root, progress({ ...version, versionId: "v999999" }), document)).some(f => f.status === "stale"));
    const local = await check(root, `[medical](./${encodeURIComponent("ראיות רפואיות.md")})`, "work/סיכום רפואי.md");
    assert.deepEqual(local.map(f => f.status), ["valid"]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
