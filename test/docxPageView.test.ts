import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { localErrorLogPath } from "../src/shared/localErrorLog.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { readSourceRegistry, saveSourceRegistry, fileSha256 } from "../src/sources/sourceRegistry.js";
import { readSourceText, getSourceLineMetadata } from "../src/sources/sourceText.js";
import { resolvePdfEvidenceLink } from "../src/sources/pdfEvidenceLink.js";
import { buildPdfPageLink } from "../src/integrations/pdfPageNavigation.js";
import { checkReferences } from "../src/sources/referenceChecker.js";
import { initializeTestProject } from "./projectFixture.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ManagedToolService } from "../src/tools/managedToolService.js";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

async function fixture(t: any) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-word-pages-"));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-word-pages-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  await initializeTestProject(root);
  const source = "sources/פסק דין.docx";
  await fs.writeFile(path.join(root, source), "Synthetic original for identity testing");
  await processBasicTextSource(root, source);
  const registry = await readSourceRegistry(root), record = registry.sources[source]!;
  const text = "A complete paragraph retained in the original Word document.\n\nA repeated heading\n";
  const parsed = ".editorlm/state/text.txt", mapPath = ".editorlm/state/map.json";
  await fs.writeFile(path.join(root, parsed), text);
  const map = { schemaVersion: 3, sourcePath: source, sourceSha256: record.sourceSha256, canonicalTextSha256: sha(text),
    entries: [{ sourceLocation: "paragraph[1]", kind: "paragraph", parsedTextLineStart: 1, parsedTextLineEnd: 1 },
      { sourceLocation: "paragraph[2]", kind: "paragraph", parsedTextLineStart: 3, parsedTextLineEnd: 3 }] };
  await fs.writeFile(path.join(root, mapPath), JSON.stringify(map));
  Object.assign(record.lastProcessed, { sourceSha256: record.sourceSha256, parsedTextPath: parsed, canonicalTextSha256: sha(text),
    locationMapPath: mapPath, locationMapSha256: await fileSha256(path.join(root, mapPath)) });
  await saveSourceRegistry(root, registry);
  const { version } = await readSourceText(root, source, {});
  const currentRecord = (await readSourceRegistry(root)).sources[source]!;
  const base = ".editorlm/derived/source-pages/";
  const pdf = "Synthetic immutable PDF bytes; renderer tested separately";
  const pdfPath = `${base}${sha(pdf)}.pdf`;
  await fs.mkdir(path.join(root, base), { recursive: true });
  await fs.writeFile(path.join(root, pdfPath), pdf);
  const view = { schemaVersion: 1, kind: "docx-page-view", sourceSha256: version.sourceSha256,
    canonicalTextSha256: version.canonicalTextSha256, locationMapSha256: currentRecord.lastProcessed!.locationMapSha256,
    pdfPath, pdfSha256: sha(pdf), pageCount: 4, pageBasis: "retained_writer_render",
    locations: [{ sourceLocation: "paragraph[1]", lineStart: 1, lineEnd: 1, status: "matched", pageStart: 3, pageEnd: 4,
      basis: "complete_normalized_text_match" }, { sourceLocation: "paragraph[2]", lineStart: 3, lineEnd: 3, status: "unresolved" }] };
  const data = JSON.stringify(view), renderId = sha(data);
  const key = sha([version.sourceSha256, version.canonicalTextSha256, view.locationMapSha256].join("\n"));
  const pointer = path.join(root, `${base}current-${key}.json`);
  await fs.writeFile(path.join(root, `${base}${renderId}.json`), data);
  await fs.writeFile(pointer, JSON.stringify({ renderId }));
  return { root, source, version, pdfPath, renderId, pointer };
}

test("Word metadata links open the retained exact page and retain logical provenance", async t => {
  const f = await fixture(t);
  const meta = await getSourceLineMetadata(f.root, f.source, { version: f.version, line_ranges: [1, 3], detail: "links" });
  assert.equal(meta.pagination?.status, "available");
  assert.match(meta.pagination!.limitation, /not printed page labels/);
  assert.equal(meta.locations[0].sourceLocation, "paragraph[1]");
  assert.equal(meta.locations[0].pageStart, 3);
  assert.equal(meta.locations[0].pageEnd, 4);
  assert.equal(meta.locations[0].originalLink, f.source);
  assert.equal(meta.locations[1].pageMappingStatus, "unresolved");
  assert.equal(meta.locations[1].link, f.source);
  const resolved = await resolvePdfEvidenceLink(f.root, new URL(meta.locations[0].link).search);
  assert.equal(resolved.status, "current");
  if (resolved.status !== "current") throw new Error("not current");
  assert.equal(resolved.target.relativePath, f.pdfPath);
  assert.equal(resolved.target.page, 3);
  assert.equal(resolved.pageBasis, "retained_writer_render");
  const doc = "work/check.md";
  await fs.writeFile(path.join(f.root, doc), `[Mapped](${meta.locations[0].link})\n[Word](../sources/${encodeURIComponent('פסק דין.docx')})`);
  const checked = await checkReferences(f.root, [doc]);
  assert.equal(checked.findings[0]!.status, "valid");
  assert.equal(checked.findings[1]!.status, "not_checked");
});

test("Word page links reject stale revisions, altered PDFs, invalid pages and path substitution", async t => {
  const f = await fixture(t);
  const identity = { sourceId: f.version.sourceId!, versionId: f.version.versionId!, canonicalRevision: f.version.canonicalRevision!, renderId: f.renderId };
  const query = new URL(buildPdfPageLink("sources/unrelated.pdf", 3, identity)).search;
  const resolved = await resolvePdfEvidenceLink(f.root, query);
  assert.equal(resolved.status === "current" && resolved.target.relativePath, f.pdfPath);
  await assert.rejects(resolvePdfEvidenceLink(f.root, new URL(buildPdfPageLink(f.pdfPath, 99, identity)).search), /outside/);
  await assert.rejects(resolvePdfEvidenceLink(f.root, new URL(buildPdfPageLink(f.pdfPath, 3, { ...identity, canonicalRevision: 99 })).search), /publication changed/);
  await fs.writeFile(path.join(f.root, f.pdfPath), "altered bytes");
  await assert.rejects(resolvePdfEvidenceLink(f.root, query), /PDF changed/);
  const meta = await getSourceLineMetadata(f.root, f.source, { version: f.version, line_ranges: [1] });
  assert.equal(meta.pagination?.status, "unavailable");
  assert.equal(meta.locations[0].link, f.source);
});

test("metadata demand renders missing Word pages once and preserves stale-read fencing", async t => {
  const f = await fixture(t), pointer = await fs.readFile(f.pointer);
  await fs.unlink(f.pointer);
  const service = new ManagedToolService(f.root, async () => {});
  let calls = 0;
  (service as any).run = async (script: string, args: string[]) => {
    assert.equal(script, "docx_page_view.py"); assert.deepEqual(args, ["--source", f.source]); calls++;
    await fs.writeFile(f.pointer, pointer); return { stdout: "{}" };
  };
  const request = { version: f.version, line_ranges: [1] };
  assert.equal((await service.getSourceLineMetadata(f.source, request) as any).pagination.status, "available");
  await service.getSourceLineMetadata(f.source, request);
  assert.equal(calls, 1);
  await fs.unlink(f.pointer);
  const stale = await service.getSourceLineMetadata(f.source, { ...request, version: { ...f.version, canonicalRevision: 99 } }) as any;
  assert.equal(stale.versionStatus, "changed"); assert.equal(calls, 1);
});

test("native DOCX receives exact page links without any DOC conversion", async t => {
  const runtime = process.env.EDITORLM_TEST_PYTHON ?? (process.platform === "win32"
    ? path.join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/python-3.12.10/Scripts/python.exe")
    : path.join(process.env.XDG_DATA_HOME || path.join(process.env.HOME ?? "", ".local/share"), "EditorLM/runtime/python-3.12.10/bin/python3"));
  const run = promisify(execFile);
  await run(runtime, ["-B", "test/docx_page_view_test.py"]);
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-word-native-"));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-word-native-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  await initializeTestProject(root);
  const seed = "sources/native.docx";
  const source = `sources/${"n".repeat(222)}-בדיקה.docx`;
  await run(runtime, ["-B", "-c", "from docx import Document;import sys;d=Document();d.add_paragraph('The first original paragraph is uniquely located on the first page.');d.add_page_break();d.add_paragraph('The second original paragraph is uniquely located on the second page.');t=d.add_table(rows=1,cols=1);t.cell(0,0).text='תוכן התא בטבלה מאפשר בדיקה של הפניה מדויקת לעמוד השני במסמך';d.save(sys.argv[1])", path.join(root, seed)]);
  await fs.rename(path.join(root, seed), path.join(root, source));
  const original = await fs.readFile(path.join(root, source));
  await processBasicTextSource(root, source);
  const service = new ManagedToolService(root, async () => {});
  await (service as any).run("extract-source.py", ["--source", source]);
  const read = await readSourceText(root, source, {});
  const metadata = await service.getSourceLineMetadata(source, { version: read.version, line_ranges: [{ start: 1, end: 5 }] }) as any;
  // Retain the original failure from this synthetic project. A second render
  // may succeed and would hide intermittent failures in the first process.
  if (metadata.pagination.status !== "available") {
    const log = await fs.readFile(path.join(root, localErrorLogPath), "utf8").catch(() => "");
    const entry = log.trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
      .reverse().find(item => item.operation === "docx_page_view.py");
    if (entry) t.diagnostic(String(entry.error?.stderr || entry.error?.message || entry.error?.code).slice(-1800));
  }
  assert.equal(metadata.pagination.status, "available");
  const mapped = metadata.locations.filter((item: any) => item.pageStart);
  assert.deepEqual(mapped.map((item: any) => item.pageStart), [1, 2, 2]);
  assert.ok(mapped[2].sourceLocation.includes("table"));
  const resolution = await resolvePdfEvidenceLink(root, new URL(mapped[1].link).search);
  assert.equal(resolution.status === "current" && resolution.target.page, 2);
  assert.deepEqual(await fs.readFile(path.join(root, source)), original);
});
