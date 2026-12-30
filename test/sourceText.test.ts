import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readSourceText, getSourceLineMetadata, correctDirectSourceText } from "../src/sources/sourceText.js";
import { responseFitsBudget } from "../src/shared/responseBudget.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { readSourceRegistry, saveSourceRegistry, fileSha256 } from "../src/sources/sourceRegistry.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { loadEmbeddableSources } from "../src/embedding/projectCorpus.js";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
async function fixture(t: any, mapped = true) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-text-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "sources"));
  const source = mapped ? "sources/test.pdf" : "sources/test.txt";
  const text = "alpha\n\nbeta hit\n\ngamma\ndelta hit\n";
  await fs.writeFile(path.join(root, source), mapped ? "original fixture" : text);
  await processBasicTextSource(root, source);
  if (mapped) {
    const registry = await readSourceRegistry(root);
    const parsed = ".editorlm/state/text.txt", mapPath = ".editorlm/state/map.json";
    await fs.writeFile(path.join(root, parsed), text);
    const record = registry.sources[source]!;
    const map = { schemaVersion: 3, sourcePath: source, canonicalTextSha256: hash(text), sourceSha256: record.sourceSha256,
      entries: [{ sourceLocation: "page[1]", parsedTextLineStart: 1, parsedTextLineEnd: 3 },
        { sourceLocation: "page[2]", parsedTextLineStart: 5, parsedTextLineEnd: 6 }] };
    await fs.writeFile(path.join(root, mapPath), JSON.stringify(map));
    Object.assign(record.lastProcessed, { parsedTextPath: parsed, canonicalTextSha256: hash(text), locationMapPath: mapPath,
      locationMapSha256: await fileSha256(path.join(root, mapPath)) });
    await saveSourceRegistry(root, registry);
  }
  return { root, source };
}
test("corrected text for a long file name keeps a distinct, valid directory and the original bytes", async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-long-text-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "sources"));
  const parents = new Set<string>();
  for (const suffix of ["a", "b"]) {
    const source = "sources/" + "x".repeat(246) + suffix + ".txt";
    await fs.writeFile(path.join(root, source), "original " + suffix);
    await processBasicTextSource(root, source);
    const first = await readSourceText(root, source);
    await correctDirectSourceText(root, source, first.version, "revised " + suffix, "original_verified");
    assert.equal((await readSourceText(root, source)).lines[0]!.text, "1: revised " + suffix);
    assert.equal(await fs.readFile(path.join(root, source), "utf8"), "original " + suffix);
    const relative = (await readSourceRegistry(root)).sources[source]!.lastProcessed.parsedTextPath;
    const parent = relative.split("/")[2];
    assert.ok(parent.length <= 255 && parent.endsWith("--" + hash(source).slice(0, 12)));
    parents.add(parent);
  }
  assert.equal(parents.size, 2);
});

test("exact locations map both ways, including empty lines and cross-page ranges", async t => {
  const { root, source } = await fixture(t);
  const read = await readSourceText(root, source, { location: "page[1]", location_end: "page[2]" });
  assert.equal(read.lines.length, 6);
  assert.deepEqual(read.lines[3]!.locations, []);
  assert.equal(read.lines[1]!.text, "2: ");
  assert.equal((read.lines[4]!.locations[0] as any).sourceLocation, "page[2]");
  const pageLink = new URL((read.lines[4]!.locations[0] as any).link);
  assert.equal(pageLink.searchParams.get("page"), "2");
  assert.equal(pageLink.searchParams.get("sourceId"), read.version.sourceId);
  assert.equal(pageLink.searchParams.get("versionId"), read.version.versionId);
  assert.equal(pageLink.searchParams.get("canonicalRevision"), String(read.version.canonicalRevision));
  assert.deepEqual((await readSourceText(root, source, { line_start: 5, line_end: 5 })).lines[0]!.locations, read.lines[4]!.locations);
  await assert.rejects(readSourceText(root, source, { location: "page[99]" }), /not found/);
  await assert.rejects(readSourceText(root, source, { line_start: 9 }), /outside/);
});

test("read ceilings report applied limits and metadata coverage counts overlaps once", async t => {
  const { root, source } = await fixture(t, false);
  for (const [max_chars, max_lines] of [[40000, 1000], [90000, 2000]]) {
    const result = await readSourceText(root, source, { max_chars, max_lines });
    assert.deepEqual(result.appliedLimits, max_chars === 40000 ? undefined : { max_chars: 40000, max_lines: 1000 });
  }
  await assert.rejects(readSourceText(root, source, { max_chars: 500 }), /max_chars: minimum is 1000/);
  await assert.rejects(readSourceText(root, source, { max_lines: 1.5 }), /max_lines must be an integer/);
  await assert.rejects(readSourceText(root, source, { line_start: 3, line_end: 2 }), /line_end must be at least line_start/);
  const { version } = await readSourceText(root, source);
  await getSourceLineMetadata(root, source, { version, line_ranges: [{ start: 1, end: 500 }, { start: 10, end: 20 }] });
  await assert.rejects(getSourceLineMetadata(root, source, { version, line_ranges: [{ start: 1, end: 250 }, { start: 251, end: 501 }] }), /501 lines; the maximum is 500/);
});

test("MCP source reads serialize one compact numbered text body and move locations to metadata", async t => {
  const { root, source } = await fixture(t);
  const read = await readSourceText(root, source, { line_start: 1, line_end: 3, query: "beta" });
  const visible = JSON.parse(JSON.stringify(read));
  assert.equal(visible.text, "[1?] alpha\n[2?] \n[3?] beta hit");
  assert.deepEqual(visible.matches, [3]);
  assert.equal("lines" in visible, false);
  assert.equal("unverifiedVisualItems" in visible.reviewState, false);
  assert.equal(responseFitsBudget(visible), true);
  const metadata = await getSourceLineMetadata(root, source, { version: read.version, line_ranges: [1, { start: 2, end: 3 }, 3] });
  assert.equal(metadata.versionStatus, "current");
  assert.equal(metadata.locations.length, 1);
  assert.deepEqual(metadata.locations[0]!.requestedRanges, [{ start: 1, end: 3 }]);
  assert.equal(metadata.locations[0]!.sourceLocation, "page[1]");
  assert.equal(metadata.currentLineTexts, undefined);
  const links = await getSourceLineMetadata(root, source, { version: read.version, line_ranges: [1], detail: "links" });
  assert.equal(links.detail, "links");
  assert.deepEqual(Object.keys(links.locations[0]!).sort(), ["link", "requestedRanges", "sourceLocation"]);
});

test("line metadata retains the current link and comparison text for an old version", async t => {
  const { root, source } = await fixture(t, false);
  const old = await readSourceText(root, source, { line_start: 1, line_end: 2 });
  await correctDirectSourceText(root, source, old.version, "replacement\nsecond", "original_verified");
  const metadata = await getSourceLineMetadata(root, source, { version: old.version, line_ranges: [{ start: 1, end: 2 }] });
  assert.equal(metadata.versionStatus, "changed");
  assert.equal(metadata.locations[0]!.link, source);
  assert.deepEqual(metadata.currentLineTexts, [{ line: 1, text: "replacement" }, { line: 2, text: "second" }]);
  assert.match(metadata.limitation!, /Do not cite through them: refresh/);
  const links = await getSourceLineMetadata(root, source, { version: old.version, line_ranges: [1], detail: "links" });
  assert.equal(links.versionStatus, "changed");
  assert.deepEqual(links.currentLineTexts, [{ line: 1, text: "replacement" }]);
  await assert.rejects(getSourceLineMetadata(root, source, { version: old.version, line_ranges: [{ start: 1, end: 101 }] }), /maximum is 100 because versionStatus is "changed"/);
  await assert.rejects(getSourceLineMetadata(root, source, { version: { ...old.version, sourceId: "other" }, line_ranges: [1] }), /different source/);
  await assert.rejects(getSourceLineMetadata(root, source, { version: old.version, line_ranges: [1], detail: "other" as any }), /full or links/);
});

test("an incomplete source permits current mapped passages and explicitly scoped embedding", async t => {
  const { root, source } = await fixture(t);
  await fs.writeFile(path.join(root, "AGENTS.md"), "Test project");
  await fs.writeFile(path.join(root, ".editorlm/PROJECT_MAP.md"), "Test project map");
  const registry = await readSourceRegistry(root);
  registry.sources[source]!.lastProcessed.ocrReviewStatus = "complete-with-limitations";
  registry.sources[source]!.lastProcessed.ocrUnresolvedCount = 1;
  await saveSourceRegistry(root, registry);
  const match = await readSourceText(root, source, { location: "page[1]", query: "alpha" });
  assert.equal(match.lines[0]!.text, "1: alpha");
  assert.equal((match.lines[0]!.locations[0] as any).sourceLocation, "page[1]");
  const checked = await readSourceText(root, source, { line_start: 1, line_end: 1, version: match.version });
  assert.deepEqual(checked.version, match.version);
  assert.equal((await loadEmbeddableSources(root, [source]))[0]?.relativePath, source);
  assert.equal((await readSourceRegistry(root)).sources[source]!.lastProcessed.ocrUnresolvedCount, 1);
  await fs.writeFile(path.join(root, source), "changed original");
  await assert.rejects(readSourceText(root, source, { line_start: 1, line_end: 1, version: match.version }), /version changed/);
});
test("bounded search retains context across continuations and stays within source range", async t => {
  const { root, source } = await fixture(t);
  const seen = [];
  let request: any = { location: "page[1]", query: "hit", max_lines: 1 };
  do {
    const result = await readSourceText(root, source, request);
    seen.push(...result.lines.map(l => l.line));
    request = result.continuation;
  } while (request);
  assert.deepEqual(seen, [1, 2, 3]);
  assert.deepEqual((await readSourceText(root, source, { query: "absent" })).lines, []);
});

test("source text reads reject stale bytes without changing registry or derived state", async t => {
  for (const changed of ["original", "canonical"]) {
    const { root, source } = await fixture(t);
    const service = new ManagedToolService(root, async () => {});
    await fs.writeFile(path.join(root, changed === "original" ? source : ".editorlm/state/text.txt"), "changed bytes");
    const snapshot = async () => {
      const files = await fs.readdir(path.join(root, ".editorlm"), { recursive: true });
      const result: Record<string, unknown> = {};
      for (const file of files) {
        const full = path.join(root, ".editorlm", file);
        const stat = await fs.stat(full);
        if (stat.isFile()) result[file] = { bytes: (await fs.readFile(full)).toString("base64"), mtime: stat.mtimeMs };
      }
      return result;
    };
    const before = await snapshot();
    await assert.rejects(service.readSourceText(source, {}), /version changed/);
    assert.deepEqual(await snapshot(), before);
  }
});
test("rejects mismatched maps, canonical edits and old continuation versions", async t => {
  const { root, source } = await fixture(t);
  const first = await readSourceText(root, source, { max_lines: 1 });
  await fs.writeFile(path.join(root, ".editorlm/state/map.json"), "{}");
  await assert.rejects(readSourceText(root, source), /does not match/);
  await fs.writeFile(path.join(root, ".editorlm/state/text.txt"), "changed");
  await assert.rejects(readSourceText(root, source, first.continuation!), /version changed/);
});
test("direct correction preserves original and invalidates summaries without invented original locations", async t => {
  const { root, source } = await fixture(t, false);
  const original = await fs.readFile(path.join(root, source));
  const first = await readSourceText(root, source);
  const registry = await readSourceRegistry(root);
  registry.sources[source]!.navigation = { version: first.version, description: "retained", complete: true };
  await saveSourceRegistry(root, registry);
  const correction = await correctDirectSourceText(root, source, first.version, "new\nlonger\ntext", "user_supplied_unverified");
  assert.deepEqual(await fs.readFile(path.join(root, source)), original);
  assert.notEqual(correction.version.canonicalTextSha256, first.version.canonicalTextSha256);
  assert.equal((await readSourceRegistry(root)).sources[source]!.navigation!.complete, false);
  assert.match((await readSourceText(root, source)).lines[0]!.text, /not visually verified/);
  await assert.rejects(readSourceText(root, source, { location: "page[1]" }), /no conversion map/);
  await assert.rejects(correctDirectSourceText(root, source, first.version, "stale", "original_verified"), /version changed/);
  await processBasicTextSource(root, source);
  assert.equal((await readSourceText(root, source)).version.canonicalTextSha256, correction.version.canonicalTextSha256);
});
test("flattened PDF warnings follow their exact columns across continuations", async t => {
  const { root, source } = await fixture(t);
  const file = path.join(root, ".editorlm/state/map.json");
  const parsed = path.join(root, ".editorlm/state/text.txt");
  const registry = await readSourceRegistry(root);
  const map = JSON.parse(await fs.readFile(file, "utf8"));
  const line = "אבג ".repeat(280) + "19%" + " xyz".repeat(320);
  const text = line + "\n\nbeta hit\n\ngamma\ndelta hit\n";
  await fs.writeFile(parsed, text);
  map.canonicalTextSha256 = hash(text);
  Object.assign(map.entries[0], { kind: "pdf-page", pageNumber: 1, pdfTextExtraction: { version: 2,
    method: "pdfium-positions", warnings: [{ line: 1, startColumn: line.indexOf("19%") + 1,
      length: 3, reason: "table_column_uncertain" }] } });
  await fs.writeFile(file, JSON.stringify(map));
  Object.assign(registry.sources[source]!.lastProcessed!, { canonicalTextSha256: hash(text),
    locationMapSha256: await fileSha256(file) });
  await saveSourceRegistry(root, registry);
  let request: any = { line_end: 1, max_chars: 1000, numbered: false };
  const parts: string[] = [];
  do {
    const result = await readSourceText(root, source, request);
    const segment = result.lines[0]!;
    const marked = segment.text.includes("19%");
    assert.equal(!!result.readingOrderWarnings?.length, marked);
    assert.equal(!!(segment.locations[0] as any).readingOrderWarnings?.length, marked);
    assert.equal(result.text.includes("?] "), marked);
    parts.push(segment.text);
    request = result.continuation;
  } while (request);
  assert.equal(parts.length, 3);
  assert.equal(parts.join(""), line);
});

test("long lines continue at exact columns without losing text", async t => {
  const { root, source } = await fixture(t, false);
  const first = await readSourceText(root, source);
  const text = "אבג".repeat(5000);
  await correctDirectSourceText(root, source, first.version, text, "original_verified");
  let request: any = { max_chars: 1000, numbered: false };
  let resultText = "";
  do {
    const result = await readSourceText(root, source, request);
    resultText += result.lines.map(l => l.text).join("");
    request = result.continuation;
  } while (request);
  assert.equal(resultText, text);
});
test("sheet, slide and block locations retain converter labels without pretending to be PDF pages", async t => {
  const { root, source } = await fixture(t);
  for (const location of ["Sheet1!A1", "slide[2]", "paragraph[3]"]) {
    const registry = await readSourceRegistry(root);
    const target = path.join(root, ".editorlm/state/map.json");
    const map = JSON.parse(await fs.readFile(target, "utf8"));
    map.entries[0].sourceLocation = location;
    await fs.writeFile(target, JSON.stringify(map));
    registry.sources[source]!.lastProcessed.locationMapSha256 = await fileSha256(target);
    await saveSourceRegistry(root, registry);
    const result = await readSourceText(root, source, { location });
    assert.equal((result.lines[0]!.locations[0] as any).sourceLocation, location);
    assert.equal((result.lines[0]!.locations[0] as any).link, source);
  }
});

test("end beyond EOF is clipped and reported, including paginated reads", async t => {
  const {root, source} = await fixture(t);
  let request: any = {line_start: 1, line_end: 500, max_lines: 2};
  const seen: number[] = [];
  do {
    const result = await readSourceText(root, source, request);
    assert.equal(result.totalLines, 6);
    assert.deepEqual(result.range, {start: 1, end: 6});
    assert.equal(result.rangeClipped, true);
    seen.push(...result.lines.map(line => line.line));
    request = result.continuation;
  } while (request);
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6]);
  await assert.rejects(readSourceText(root, source, {line_start: 500}), /outside/);
});

test("physical line counts agree for LF, CRLF, CR, blank and unterminated text", async t => {
  const {root, source} = await fixture(t, false);
  for (const [text, count] of [["", 0], ["\n", 1], ["\n\n", 2], ["\nvalue\n", 2], ["\r\nvalue\r\n\r\n", 3], ["\rvalue\r", 2], ["value", 1]] as const) {
    await fs.writeFile(path.join(root, source), text);
    await processBasicTextSource(root, source);
    const result = await readSourceText(root, source);
    assert.equal(result.totalLines, count, JSON.stringify(text));
    assert.equal((await readSourceRegistry(root)).sources[source]!.lastProcessed.lineCount, count);
    assert.equal(result.lines.length, count);
  }
});

test("changed originals retain the superseded correction in the record, status and journal", async t => {
  const {root, source} = await fixture(t, false);
  const first = await readSourceText(root, source);
  await correctDirectSourceText(root, source, first.version, "Old user correction\n", "user_supplied_unverified");
  const corrected = await readSourceText(root, source);
  assert.equal(corrected.textOrigin, "user_supplied_unverified");
  const old = (await readSourceRegistry(root)).sources[source]!.lastProcessed;
  assert.match(old.parsedTextPath, new RegExp(`/test--${hash(source).slice(0, 12)}/corrections/`));
  await fs.writeFile(path.join(root, source), "A different original document\n");
  await assert.rejects(readSourceText(root, source), /editorlm_get_source_processing_status/);
  await processBasicTextSource(root, source);
  const result = await readSourceText(root, source);
  assert.equal(result.textOrigin, "original");
  assert.equal(result.supersededCorrection.parsedTextPath, old.parsedTextPath);
  assert.equal(result.supersededCorrection.sourceSha256, first.version.sourceSha256);
  assert.equal(result.supersededCorrection.canonicalTextSha256, corrected.version.canonicalTextSha256);
  assert.match(await fs.readFile(path.join(root, old.parsedTextPath), "utf8"), /Old user correction/);
  const status = await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source);
  assert.deepEqual(status.sources[0]!.supersededCorrection, result.supersededCorrection);
  const logPath = path.join(root, ".editorlm/state/processing-log.jsonl");
  const journal = await fs.readFile(logPath, "utf8");
  assert.deepEqual(JSON.parse(journal.trim().split("\n").at(-1)!).supersededCorrection, result.supersededCorrection);
  await processBasicTextSource(root, source);
  assert.equal(await fs.readFile(logPath, "utf8"), journal, "repeat registration does not log supersession again");
  await correctDirectSourceText(root, source, result.version, "New correction for the changed original\n", "original_verified");
  const renewed = await readSourceText(root, source);
  assert.equal(renewed.supersededCorrection, undefined, "a new correction clears the superseded one");
  assert.equal((await readSourceRegistry(root)).sources[source]!.supersededCorrection, undefined);
});

test("converter blocks normalize boundary whitespace before mapping; blank OCR pages keep their positions", async () => {
  const script = `import importlib.util,json,sys
from pathlib import Path
root=Path(sys.argv[1]);sys.path.insert(0,str(root))
results=[]
for name in ['extract-source','ocr-source']:
 spec=importlib.util.spec_from_file_location(name,root/(name+'.py'));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
 lines=[];entries=[]
 if name=='ocr-source':
  m.append_page(lines,entries,'sources/scan.pdf',1,'','pdf-selectable')
  m.append_page(lines,entries,'sources/scan.pdf',2,'\\n First\\n\\nLast \\n','pdf-selectable')
  m.append_page(lines,entries,'sources/scan.pdf',3,'','pdf-selectable')
  expected=['','First\\n\\nLast','']
 else:
  m.append_block(lines,entries,'block[1]','text','\\n \\nFirst\\n\\nLast \\n\\n')
  m.append_block(lines,entries,'empty','text',' \\n\\n')
  m.append_block(lines,entries,'block[2]','text','\\nSecond\\n\\n')
  expected=['First\\n\\nLast','Second']
 actual=['\\n'.join(lines[e['parsedTextLineStart']-1:e['parsedTextLineEnd']]) for e in entries]
 assert actual==expected,(name,actual,expected)
 assert all(1<=e['parsedTextLineStart']<=e['parsedTextLineEnd']<=len(lines) for e in entries)
 results.append(name)
print(json.dumps(results))`;
  const result = await promisify(execFile)("python", ["-c", script, path.resolve("resources/project-shell/tools")]);
  assert.deepEqual(JSON.parse(result.stdout), ["extract-source", "ocr-source"]);
});

test("OCR publication retains blank edge pages without shifting the middle page map", async t => {
  const {root, source} = await fixture(t);
  const script = `import importlib.util,sys,json
from pathlib import Path
tools=Path(sys.argv[1]);sys.path.insert(0,str(tools))
spec=importlib.util.spec_from_file_location('ocr',tools/'ocr-source.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
root=Path(sys.argv[2]);source=sys.argv[3];original=root/source
from pypdf import PdfWriter
writer=PdfWriter()
for _ in range(3): writer.add_blank_page(width=612,height=792)
writer.write(original);writer.close()
ocr=root/'.editorlm/processed'/m.artifact_id(source)/'ocr';ocr.mkdir(parents=True)
pages=[]
for page,text in enumerate(['','Visible middle page',''],1):
 raw=ocr/(str(page)+'.txt');raw.write_text(text,encoding='utf-8')
 pages.append({'page':page,'mode':'selectable','rawTextPath':raw.relative_to(root).as_posix()})
manifest={'sourcePath':source,'sourceFingerprint':m.file_fingerprint(original),'pages':pages,'engineVersion':'fixture','runtimeSignature':'fixture','languages':'eng'}
(ocr/'manifest.json').write_text(json.dumps(manifest));(ocr/'review-queue.json').write_text('{"items":[]}')
`;
  await promisify(execFile)("python", ["-c", script, path.resolve("resources/project-shell/tools"), root, source]);
  await processBasicTextSource(root, source);
  const publish = `import importlib.util,sys,json
from pathlib import Path
tools=Path(sys.argv[1]);sys.path.insert(0,str(tools))
spec=importlib.util.spec_from_file_location('ocr',tools/'ocr-source.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
root=Path(sys.argv[2]);source=sys.argv[3]
registry_path=root/'.editorlm/state/source-registry.json';registry=m.read_registry(registry_path)
ocr=root/'.editorlm/processed'/m.artifact_id(source)/'ocr'
binding=m.source_content_binding(registry['sources'][source])
manifest=json.loads((ocr/'manifest.json').read_text());manifest['sourceBinding']=binding
(ocr/'manifest.json').write_text(json.dumps(manifest))
(ocr/'review-queue.json').write_text(json.dumps(dict(sourcePath=source,sourceBinding=binding,items=[])))
registry['sources'][source]['ocrPending']=dict(reviewQueuePath=(ocr/'review-queue.json').relative_to(root).as_posix())
registry_path.write_text(json.dumps(registry))
m.complete_review(root,source,root/source,registry)`;
  await promisify(execFile)("python", ["-c", publish, path.resolve("resources/project-shell/tools"), root, source]);
  const middle = await readSourceText(root, source, {location: "page[2]"});
  assert.equal(middle.lines[0]!.line, 3);
  assert.equal(middle.lines[0]!.text, "3: Visible middle page");
  const last = await readSourceText(root, source, {location: "page[3]"});
  assert.equal(last.lines[0]!.line, 5);
  assert.equal(last.totalLines, 5);
  assert.equal((await readSourceRegistry(root)).sources[source]!.lastProcessed.lineCount, 5);
  const mapPath = (await readSourceRegistry(root)).sources[source]!.lastProcessed.locationMapPath;
  const map = JSON.parse(await fs.readFile(path.join(root, mapPath), "utf8"));
  assert.equal(map.schemaVersion, 4);
  assert.equal(map.pageCount, 3);
});
