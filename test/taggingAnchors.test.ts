import assert from "node:assert/strict";
import { test } from "node:test";
import { anchorFor, currentAnchor, locate, Positions, type Content } from "../src/tagging/anchors.js";
import { directContent, mappedContent, type Canonical, type TranscriptParts } from "../src/tagging/content.js";
import { sha, TagError, type Segment } from "../src/tagging/model.js";

const version = (text: string, revision = 1) => ({
  sourceId: "source-1", versionId: "v1", canonicalRevision: revision, sourceSha256: sha("source"), canonicalTextSha256: sha(text),
});
function source(text: string, rows: Canonical["entries"], rev = 1, format = "pdf", audio?: TranscriptParts) {
  return mappedContent(text, version(text, rev), sha(JSON.stringify(rows)), format, rows, audio);
}
const row = (kind: string, sourceLocation: string, first: number, last = first) => ({
  kind, sourceLocation, parsedTextLineStart: first, parsedTextLineEnd: last,
});
const direct = (text: string) => directContent(text, { sourceSha256: sha(text), canonicalTextSha256: sha(text) }, true);
const select = (doc: Content, text: string, last = false) => {
  const n = last ? doc.text.lastIndexOf(text) : doc.text.indexOf(text);
  assert.ok(n >= 0);
  return anchorFor(doc, n, n + text.length);
};
const fails = (code: string) => (error: unknown) => error instanceof TagError && error.code === code;

test("UTF-16 offsets round-trip BOM, CRLF, bare CR and surrogate pairs without altering Markdown", () => {
  const raw = "\ufeffעִבְרִית 😀\r\n**מילה**, קישור\r[מקור](a.md)\n", p = new Positions(raw);
  assert.equal(p.text, raw.slice(1).replace(/\r\n?/g, "\n"));
  for (let i = 0; i <= p.text.length; i++) {
    if (i === p.text.indexOf("😀") + 1) assert.throws(() => p.rawOffset(i), fails("invalid"));
    else assert.equal(p.normalizedOffset(p.rawOffset(i)), i);
  }
  assert.throws(() => p.normalizedOffset(0), fails("invalid"));
  assert.throws(() => p.normalizedOffset(raw.indexOf("\n")), fails("invalid"));
  const a = select(direct(raw), "**מילה**, קישור\n[מקור]");
  assert.deepEqual([a.parts[0]!.line, a.parts[0]!.column, a.parts[0]!.endLine, a.parts[0]!.endColumn], [2, 1, 3, 7]);
  assert.equal(a.text, "**מילה**, קישור\n[מקור]");
  assert.equal(locate(direct(p.text), a).active?.text, a.text);
  assert.throws(() => anchorFor(direct(raw), 1, 1), fails("invalid"));
});

test("preserve exact unique text in its unchanged block, reject changed wording, deletion of a twin and semantic negation", () => {
  const doc = direct("אבחנה\nנמצא שבר.\nסיום");
  const a = select(doc, "נמצא שבר");
  assert.equal(locate(direct("כותרת\n" + doc.text), a).active?.start, a.start + 6);
  assert.equal(locate(direct(doc.text.replace("נמצא", "לא נמצא")), a).active, undefined);
  assert.equal(locate(direct(doc.text.replace("נמצא שבר", "נמצא  שבר")), a).active, undefined);
  assert.equal(locate(direct(doc.text.replace(".", "!")), a).active, undefined);
  assert.equal(locate(direct(doc.text + "\nנמצא שבר"), a).active, undefined);
  const twins = direct("ביטוי\nביטוי");
  const first = select(twins, "ביטוי"), second = select(twins, "ביטוי", true);
  assert.notEqual(first.start, second.start);
  assert.equal(locate(direct("ביטוי"), second).active, undefined);
  const moved = direct("ביטוי"), trail = { from: sha(twins.text), to: sha(moved.text), batches: [[{ start: 0, end: second.start, text: "" }]] };
  assert.equal(locate(moved, second, trail).active?.start, 0);
  assert.equal(locate(moved, first, trail).active, undefined);
  assert.equal(locate(moved, second, { ...trail, to: sha("stale") }).active, undefined);
});

test("a hundred Hebrew selections survive proven shifts and isolate punctuation, spacing, context and duplicate cases", () => {
  // The first 80 spans are unique. The final 20 repeat the same quote.
  const rows = Array.from({length:100}, (_, i) => {
    const label = String(i).padStart(3, "0");
    const before = "סעיף " + label + " · 👁 ";
    const quote = i < 80 ? "תמיכה במחקר " + label : "תמיכה חוזרת";
    return { before, quote, after: " נרשמה." };
  });
  const header = "כותרת חדשה\n\n";
  const markdown = rows.map(row => row.before + row.quote + row.after).join("\n");
  const source = direct(markdown);
  const saved = rows.map((row, i) => {
    const at = source.positions.line(i + 1) + row.before.length;
    return anchorFor(source, at, at + row.quote.length);
  });
  const changes = [{start:0, end:0, text:header}];
  const next = header + rows.map(({before,quote,after}, i) => {
    const at = saved[i]!.start;
    if (i < 20) {
      // Ten punctuation changes and ten spacing changes within the selection.
      const text = quote.replace(" ", i < 10 ? ", " : "  ");
      changes.push({ start:at, end:at + quote.length, text });
      return before + text + after;
    }
    if (i < 30) {
      changes.push({ start:at, end:at, text:"לא " });
      return before + "לא " + quote + after;
    }
    return before + quote + after;
  }).join("\n");
  for (const [text, recorded, expected] of [
    [header + markdown, true, 100],
    [header + markdown, false, 80],
    [next, true, 70],
    [next, false, 50],
  ] as const) {
    const revised = direct(text);
    const trail = recorded ? {from:sha(markdown), to:sha(text), batches:[text===next ? changes : changes.slice(0,1)]} : undefined;
    let active = 0;
    for (const [i, anchor] of saved.entries()) {
      const decision = locate(revised, anchor, trail);
      const exact = (text !== next || i >= 30) && (recorded || i < 80);
      assert.equal(!!decision.active, exact, "unexpected review state for row " + i);
      if (!decision.active) continue;
      ++active;
      const wanted = revised.positions.line(i + 3) + rows[i]!.before.length;
      assert.deepEqual([decision.active.start, decision.active.end, decision.active.text],
        [wanted, wanted + anchor.text.length, anchor.text], "wrong occurrence for row " + i);
    }
    assert.equal(active, expected);
  }
});

test("a technical slide heading is not its author's text, unmapped rows and ambiguous placements block only that range", () => {
  const text = "# Slide 1\n# Slide 1\nחסר\nעוד";
  const map = [row("slide", "slide[1]", 1), row("text", "slide[1]/shape[1]", 2), row("text", "slide[1]/shape[2]", 4)];
  const doc = source(text, map, 1, "pptx");
  assert.throws(() => select(doc, "# Slide 1"), fails("unmapped"));
  const a = select(doc, "# Slide 1", true);
  assert.equal(a.parts[0]!.line, 2);
  assert.equal(select(doc, "עוד").parts[0]!.location, "slide[1]/shape[2]");
  assert.throws(() => anchorFor(doc, a.start, text.length), fails("technical"));
  assert.equal(currentAnchor(source(text, map, 2), a), undefined);
  assert.equal(locate(source(text, [...map, map[1]!]), a).active, undefined);
  assert.equal(locate(source(text, [map[0]!, map[2]!]), a).active, undefined);
  assert.equal(locate(doc, { ...a, version: { ...a.version, sourceId: "other" } }).active, undefined);
  assert.equal(locate(doc, { ...a, version: { ...a.version, versionId: "v2" } }).active, undefined);
});

test("multi-page OCR confirmation moves each exact span without selecting review headers or duplicating annotations", () => {
  const text = "מילה מילה\n\nעמוד נוסף";
  const map = [{ ...row("ocr-unreviewed", "page[1]", 1), visualReviewStatus: "pending" }, row("ocr-unreviewed", "page[2]", 3)];
  const a = select(source(text, map), "מילה\n\nעמוד");
  assert.equal(a.parts.length, 2);
  assert.equal(a.parts[0]!.occurrences, 2);
  assert.ok(a.parts[0]!.caveats.includes("pending_review"));
  const heading = "[Visual OCR review completed: OCR confirmed against the original page.]";
  const out = heading + "\nמילה מילה\n\n" + heading + "\nעמוד נוסף";
  const updated = [1, 4].map((n, i) => ({ ...row("ocr-reviewed-confirmed", "page[" + (i + 1) + "]", n, n + 1),
    ocrReviewItem: "review-" + i, visualReviewStatus: "confirmed", textOrigin: "original_verified", reviewDecisionHash: sha("approved") }));
  const doc = source(out, updated, 2);
  const moved = locate(doc, a).active;
  assert.ok(moved);
  assert.deepEqual(moved.parts.map(part => part.line), [2, 5]);
  assert.equal(moved.text, a.text);
  assert.equal(moved.start, out.lastIndexOf("מילה"));
  assert.equal(currentAnchor(doc, moved)?.text, a.text);
  assert.ok(!moved.parts[0]!.caveats.includes("pending_review"));
  assert.throws(() => anchorFor(doc, moved.start, moved.end), fails("technical"));
  assert.throws(() => select(doc, heading), fails("unmapped"));
  assert.equal(select(source(heading, [row("pdf-page", "page[1]", 1)]), heading).text, heading);
  assert.equal(locate(source(out.replace("עמוד", "דף"), updated, 3), a).active, undefined);
  assert.equal(locate(source(out, [{ ...updated[0]!, textOrigin: "user_supplied_unverified" }, updated[1]!], 3), a).active, undefined);
});

test("PDF reading order warnings reject the exact damaged span and leave unrelated text for tagging", () => {
  const text = "שורש א ב ג\nעמוד נוסף";
  const doc = source(text, [{ ...row("pdf-selectable", "page[1]", 1, 2), pageNumber: 1,
    pdfTextExtraction: { warnings: [{ reason: "broken", line: 1, startColumn: 6, length: 5 }] } }]);
  assert.throws(() => select(doc, "א ב ג"), fails("reading_order"));
  assert.equal(select(doc, "שורש").text, "שורש");
  assert.equal(select(doc, "עמוד נוסף").text, "עמוד נוסף");
});

test("agent descriptions, visual transcriptions, alternative results and generated metadata stay separate", () => {
  const text = "מקור\nפרשנות\n[Agent visual transcription: shape]\nתעתיק\n[Agent alternative result: page]\nאפשרות\n[Verification basis: eyes; limitations: blur]";
  const doc = source(text, [
    row("pdf-page", "page[1]", 1), { ...row("pdf-appearance-review", "page[1]", 2), textOrigin: "visual_description" },
    { ...row("visual-review", "shape", 3, 4), textOrigin: "visual_transcription" },
    { ...row("alternative-result", "page", 5, 7), textOrigin: "agent_alternative", provenance: { verification: "eyes", limitations: "blur" } },
  ]);
  assert.equal(select(doc, "פרשנות").kind, "description");
  assert.equal(select(doc, "אפשרות").kind, "alternative");
  assert.equal(select(doc, "תעתיק").parts[0]!.origin, "visual_transcription");
  assert.throws(() => select(doc, "מקור\nפרשנות"), fails("mixed"));
  for (const marker of ["Agent visual", "Agent alternative", "Verification basis"]) assert.throws(() => select(doc, marker), fails("unmapped"));
});

test("Excel row values are searchable without synthetic formula wrappers, delimiters or a fabricated cell", () => {
  const value = "שכר | Formula expression: =B2*3 [cached result not extracted] | 7";
  const text = "## Sheet: תחום\n" + value;
  const doc = source(text, [row("worksheet", "sheet[תחום]", 1), row("worksheet-row", "תחום!A17", 2),
    row("cell", "תחום!A17", 2), row("cell", "תחום!B17", 2)], 1, "spreadsheet");
  const a = select(doc, value);
  assert.equal(a.kind, "row");
  assert.equal(a.parts[0]!.location, "sheet[תחום]/row[17]");
  assert.deepEqual(a.parts[0]!.searchUnits, ["שכר", "=B2*3", "7"]);
  assert.throws(() => select(doc, "cached result"), fails("technical"));
  assert.throws(() => select(doc, "|"), fails("technical"));
  assert.throws(() => select(doc, "## Sheet"), fails("unmapped"));
});

test("transcript selection stores exact words, speaker and segment times, never crosses missing material", () => {
  const segment: Segment = { id: 1, startMs: 1, endMs: 300, provider: "azure", piece: 1, speaker: "מורה" };
  const parts: TranscriptParts = new Map([
    [1, { segment, prefix: "(0) מורה: ", continues: false }],
    [2, { segment: { ...segment, id: 2, speaker: undefined, startMs: 301, endMs: 500 }, prefix: "(1) ", continues: true }],
  ]);
  const rows = [1, 2].map(n => ({ ...row("segment", "time[" + n + "]", n), segmentId: n, textOrigin: "audio_transcription" }));
  const text = "(0) מורה: סוף דבר\n(1) תחילת תשובה", doc = source(text, rows, 1, "media", parts);
  const a = anchorFor(doc, text.indexOf("דבר"), text.indexOf(" תשובה"));
  assert.equal(a.text, "דבר\nתחילת");
  assert.equal(a.parts[0]!.segment!.speaker, "מורה");
  assert.ok(a.parts[1]!.caveats.includes("unknown_speaker"));
  assert.throws(() => select(doc, "מורה"), fails("unmapped"));
  parts.get(1)!.segment = { ...segment, speaker: "מורה אחרת" };
  assert.equal(locate(source(text, rows, 2, "media", parts), a).active, undefined);
  parts.get(2)!.continues = false;
  assert.throws(() => anchorFor(source(text, rows, 3, "media", parts), a.start, a.end), fails("unmapped"));
});
