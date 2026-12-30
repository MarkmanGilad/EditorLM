import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { textLines } from "../src/shared/textLines.js";
import type { ViewerSnapshot } from "../src/tagging/viewerContract.js";
import { currentMarks, matchSelection, pdfUnits, physicalPage, Projection, unitLocations, wordLocations, type Unit } from "../src/tagging/viewerMapping.js";
import { projectWords, retainedWords } from "../src/tagging/viewerScan.js";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const version = { sourceId: "s", versionId: "v1", sourceSha256: hash("pdf"), canonicalRevision: 7, canonicalTextSha256: hash("text") };
function source(text: string): ViewerSnapshot {
  const lines = textLines(text);
  return { uri: { scheme: "file", path: "/sources/דו״ח.pdf" }, source: "sources/דו״ח.pdf", root: "",
    canonical: { record: { lastProcessed: { locationMapSha256: hash("map") } }, text, lines, version, entries: lines.map((_, i) => ({
      parsedTextLineStart: i + 1, parsedTextLineEnd: i + 1, sourceLocation: "page[" + (i + 1) + "]", kind: "pdf-page"
    })) }, highlights: [] } as unknown as ViewerSnapshot;
}
function unit(text: string): Unit { return unitLocations(source(text).canonical)[0]; }
const mark = (start: number, end: number) => ({ id: "x", start, end, quote: "", color: "#00ff00" });

test("physical page and exact repeated occurrence, CRLF, astral glyphs and bidi text", () => {
  const s = source("א 🚀\r\nליווי שבועי וגם ליווי שבועי\r\nאחרון\n");
  const pages = pdfUnits(unitLocations(s.canonical));
  assert.equal(pages.size, 3);
  const u = pages.get(2)!;
  assert.equal(physicalPage(u), 2);
  const shown = { key: "pdf", text: "ליווי שבועי וגם ליווי\nשבועי" };
  const p = Projection.create(u, shown)!;
  const start = shown.text.lastIndexOf("ליווי");
  const first = u.text.indexOf("ליווי");
  const at = s.canonical.text.lastIndexOf("ליווי");
  assert.equal(u.start, 6);
  assert.deepEqual(p.read({ start, end: shown.text.length }), { start: at, end: u.end });
  assert.equal(p.paint(mark(u.start + first, u.start + 5))?.start, 0);
  assert.equal(p.paint(mark(at, u.end))?.start, start);
  assert.equal(p.read({ start: -1, end: 7 }), undefined);
  assert.equal(p.read({ start: NaN, end: 7 }), undefined);
  assert.equal(p.read({ start, end: 900 }), undefined);
  assert.equal(Projection.create(u, { ...shown, text: "ליווי שבועי" }), undefined);
  assert.equal(Projection.create(u, { ...shown, text: "יעובש יוויל" }), undefined);
});

test("only reversible grapheme and whitespace matches, never split vowels, ligatures or emoji", () => {
  const p = Projection.create(unit("é  👩‍🔬 שָׁלוֹם"), { key: "pdf", text: "e\u0301 👩‍🔬 שָׁלוֹם" })!;
  assert.deepEqual(p.read({ start: 0, end: 2 }), { start: 0, end: 1 });
  assert.equal(p.read({ start: 0, end: 1 }), undefined);
  assert.equal(p.read({ start: 3, end: 5 }), undefined);
  assert.equal(p.paint(mark(3, 4)), undefined);
  const hebrew = p.shown.text.indexOf("ש");
  assert.equal(p.read({ start: hebrew, end: hebrew + 1 }), undefined);
  assert.equal(Projection.create(unit("ﬁrst"), { key: "pdf", text: "first" }), undefined);
  assert.equal(Projection.create(unit("one two"), { key: "pdf", text: "onetwo" }), undefined);
  const split = Projection.create(unit("one two"), { key: "pdf", text: "onetwo", joins: [3] })!;
  assert.deepEqual(split.read({ start: 3, end: 6 }), { start: 4, end: 7 });
  assert.deepEqual(split.read({ start: 0, end: 6 }), { start: 0, end: 7 });
});

test("partially selected, out-of-order fragments may only span contiguous exact evidence", () => {
  const snap = source("123 FIRST\r\nSECOND\r\nBARRIER\r\nFOUR");
  const pages = pdfUnits(unitLocations(snap.canonical));
  const find = (page: number) => {
    const u = pages.get(page);
    return u && Projection.create(u, { key: "pdf", text: u.text });
  };
  const a = { page: 1, key: "pdf", start: 4, end: 9 };
  const b = { page: 2, key: "pdf", start: 0, end: 6 };
  const c = { page: 4, key: "pdf", start: 0, end: 4 };
  assert.equal(matchSelection(snap, [b, a], find)?.quote, "FIRST\r\nSECOND");
  assert.equal(matchSelection(snap, [a, c], find), undefined);
  assert.equal(matchSelection(snap, [a, a], find), undefined);
  assert.equal(matchSelection(snap, [], find), undefined);
  assert.equal(matchSelection(snap, [{ ...a, page: 0 }], find), undefined);
  assert.equal(matchSelection(snap, [a, { ...b, start: 1 }], find), undefined);
  assert.equal(matchSelection(snap, [a, b], find)?.sourceSha256, version.sourceSha256);
});

test("duplicated physical locations, uncertain visual material and stale notes never become marks", () => {
  const snap = source("SAME\nSAME\nSAME\nSAME\nSAME");
  const data = unitLocations(snap.canonical);
  data[1].entry.sourceLocation = "page[1]";
  data[2].entry.pageNumber = 1;
  data[3].entry.kind = "ocr-reviewed-unresolved";
  assert.deepEqual([...pdfUnits(data).keys()], [5]);
  const valid = { ...mark(0, 4), quote: "SAME" };
  snap.highlights.push({ ...valid, quote: "obsolete" }, valid, { ...valid, color: "url(x)" });
  assert.deepEqual(currentMarks(snap), [valid]);
  const projected = Projection.create(data[0], { key: "pdf", text: "SAME" })!;
  assert.deepEqual(Object.keys(projected.paint({ ...valid, ...{ note: "private" } })!).sort(),
    ["color", "end", "first", "id", "start"]);
});

function paragraph(text: string, index: number, story = "body", part = "word/document.xml") {
  const u = unit(text);
  Object.assign(u.entry, { kind: "paragraph", story, sourcePart: part, elementId: "docx-" + hash(part + story + index),
    structuralPath: "document[1]/body[1]/p[" + index + "]" });
  return u;
}

test("fragments are ordered by canonical range and never bridge missing or malformed PDF geometry", () => {
  const snap = source("first\r\nשני");
  const units = unitLocations(snap.canonical);
  const find = (page: number) => {
    const item = units[page - 1];
    return item && Projection.create(item, { key: "pdf", text: item.text });
  };
  const box = [0, 50, 40, 50, 40, 35, 0, 35];
  const first = { key: "pdf", page: 1, start: 0, end: 5, quads: [box] };
  const next = { key: "pdf", page: 2, start: 0, end: 3, quads: [box] };
  assert.deepEqual(matchSelection(snap, [next, first], find)?.fragments, [
    { start: 0, end: 5, kind: "pdf", page: 1, basis: "pdf-user-space", quads: [box] },
    { start: 7, end: 10, kind: "pdf", page: 2, basis: "pdf-user-space", quads: [box] },
  ]);
  for (const quads of [[], [[-1]], [[NaN, ...box.slice(1)]], [[0,0,1,1,1,0,0,1]], [[0,0,1,0,2,0,3,0]], Array(4097).fill(box)]) {
    assert.equal(matchSelection(snap, [{ ...first, quads }], find), undefined);
  }
  assert.equal(matchSelection(snap,[first,{ ...next, quads: undefined }],find)?.fragments, undefined);
  assert.equal(matchSelection(snap,[first],() => find(2)), undefined);
});

test("Word fragments use the verified logical location, independent of the layout page", () => {
  const snap = source("## פרק");
  const unit = paragraph(snap.canonical.text, 1);
  const selection = matchSelection(snap, [{ key: "body:body:0", page: 4, start: 0, end: 3 }],
    () => Projection.create(unit, { key: "body:body:0", text: "פרק" }));
  assert.deepEqual(selection?.fragments, [{ kind: "docx", start: 3, end: 6, from: 3, to: 6,
    sourcePart: "word/document.xml", structuralPath: "document[1]/body[1]/p[1]", elementId: unit.entry.elementId }]);
});

test("Word matches a heading without claiming its added markdown prefix", () => {
  const heading = paragraph("## אבג", 1);
  const shown = Projection.create(heading, { key: "body:body:0", text: "אבג" })!;
  assert.deepEqual(shown.read({ start: 0, end: 3 }), { start: 3, end: 6 });
  assert.equal(shown.paint(mark(0, 6)), undefined);
  assert.equal(Projection.create(unit("## אבג"), { key: "pdf", text: "אבג" }), undefined);
  assert.equal(Projection.create(paragraph("Tab\t next", 2), { key: "body:body:1", text: "Tab next" })?.read({ start: 4, end: 8 })?.start, 5);
});

test("Word story and structural path disambiguate headings, repeated text and table cells", () => {
  const body = paragraph("Same", 1), table = paragraph("Same", 2), last = paragraph("Same", 3);
  table.entry.structuralPath = "document[1]/body[1]/tbl[1]/tr[1]/tc[2]/p[1]";
  const h = paragraph("Same", 1, "body/section[1]/header[default]", "word/header1.xml");
  h.entry.structuralPath = "hdr[1]/p[1]";
  const positions = ["body:body:0", "body:body:2.0.1.0", "body:body:3", "header:default:0"].map((key, i) => ({ key, page: i + 1 }));
  const units = [body, table, last, h];
  const index = wordLocations(units, positions.slice().reverse());
  assert.equal(index.size, 4);
  positions.forEach((p, i) => assert.equal(index.get(p.key)?.unit, units[i]));
  assert.equal(wordLocations(units, positions.slice(1)).size, 1, "missing a body item invalidates only that story");
  const other = paragraph("Same", 1, "body/section[2]/header[default]", "word/header2.xml");
  other.entry.structuralPath = h.entry.structuralPath;
  assert.equal(wordLocations([...units, other], positions).has("header:default:0"), false);
  assert.equal(wordLocations(units, positions.concat(positions[0])).size, 0);
  const wrong = positions.map(x => ({ ...x }));
  wrong[1].key = "body:body:2.0.2.0";
  assert.equal(wordLocations(units, wrong).has(wrong[1].key), false);
});

function scanWords() {
  return { pageNumber: 1, width: 10, height: 15, unit: "inch", words: [
    { content: "שלום", polygon: [5, 2, 7, 2, 7, 3, 5, 3] },
    { content: "עולם", polygon: [2, 2, 4, 2, 4, 3, 2, 3] },
  ] };
}

test("retained OCR is all-or-nothing for visible word geometry, content and page dimensions", () => {
  const u = unit("שלום עולם");
  u.entry.kind = "ocr-unreviewed";
  const data = scanWords();
  const layer = projectWords(u, data, 720, 1080)!;
  assert.ok(layer.pending);
  assert.equal(layer.words[0].points[0], 0.5);
  assert.deepEqual(layer.projection.read({ start: 5, end: 9 }), { start: 5, end: 9 });
  assert.equal(layer.projection.read({ start: 1, end: 9 }), undefined);
  assert.equal(layer.projection.paint(mark(0, 8)), undefined);
  assert.equal(projectWords(u, data, 1080, 720), undefined);
  assert.equal(projectWords(u, { ...data, unit: "cm" }, 720, 1080), undefined);
  assert.equal(projectWords({ ...u, text: "שלום שונה" }, data, 720, 1080), undefined);
  for (const polygon of [[0], [1, 2, 2, 2, 0, 0, 2, 1], [9, 2, 11, 2, 11, 3, 9, 3], Array(8).fill(0),
    [1, 2, 2, 2, 4, 4, 2, NaN], data.words[0].polygon]) {
    const altered = scanWords();
    altered.words[1].polygon = polygon;
    assert.equal(projectWords(u, altered, 720, 1080), undefined);
  }
});

test("Azure batch page 1 binds to physical page 17 only through a current manifest and checked raw bytes", async () => {
  const s = source("שלום עולם");
  const u = unitLocations(s.canonical)[0];
  const prefix = ".editorlm/processed/fixture/ocr/id/run";
  const raw = prefix + "/raw/page-0017.azure.json";
  const file = prefix + "/manifest.json";
  s.root = await mkdtemp(path.join(tmpdir(), "tags-scan-"));
  try {
    await mkdir(path.join(s.root, prefix, "raw"), { recursive: true });
    const content = JSON.stringify(scanWords());
    await writeFile(path.join(s.root, raw), content);
    s.canonical.record.lastProcessed = { ocrManifestPath: file, locationMapSha256: hash("map") };
    Object.assign(u.entry, { kind: "ocr-reviewed-confirmed", sourceLocation: "page[17]", pageNumber: 17,
      ocrProvider: "azure-document-intelligence", ocrRawResultPath: raw });
    const binding = { sourceId: "s", versionId: "v1", sourceSha256: version.sourceSha256 };
    const doc = { sourceBinding: binding, sourcePath: s.source, sourceFingerprint: version.sourceSha256,
      publishedArtifacts: { locationMapSha256: hash("map"), canonicalTextSha256: hash("text") },
      pages: [{ page: 17, mode: "ocr", rawAzurePath: raw, provider: "azure-document-intelligence",
        artifactHashes: { rawAzurePath: hash(content) }, rotationApplied: 90 }] };
    const update = (m: unknown) => writeFile(path.join(s.root, file), JSON.stringify(m));
    const load = () => retainedWords(s, u, 720, 1080);
    await update(doc);
    assert.equal((await load())?.words[0].text, "שלום");
    assert.equal((await load())?.pending, false);
    for (const invalid of [
      { sourceBinding: { ...binding, versionId: "v2" } }, { sourcePath: "sources/else.pdf" },
      { publishedArtifacts: { ...doc.publishedArtifacts, canonicalTextSha256: hash("outdated") } },
      { pages: [doc.pages[0], doc.pages[0]] },
      { pages: [{ ...doc.pages[0], page: 1 }] },
      { pages: [{ ...doc.pages[0], rotationApplied: 38 }] }
    ]) {
      await update({ ...doc, ...invalid });
      assert.equal(await load(), undefined);
    }
    await update(doc);
    await writeFile(path.join(s.root, raw), content + " ");
    assert.equal(await load(), undefined);
    await writeFile(path.join(s.root, raw), content);
    u.entry.ocrRawResultPath = prefix + "/../raw/page-0017.azure.json";
    assert.equal(await load(), undefined);
    assert.equal(await readFile(path.join(s.root, raw), "utf8"), content);
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});
