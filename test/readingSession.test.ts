import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { getInterfaceLocale, setInterfaceLocale } from "../src/ui/interfaceLocale.js";
import type { ViewerHooks, ViewerSnapshot, ViewerSelection } from "../src/tagging/viewerContract.js";
import type { ReadingPort } from "../src/tagging/viewerPorts.js";
import { ReadingSession, type Destination } from "../src/tagging/readingSession.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => resolve = done);
  return { promise, resolve };
}

function setup(locale: () => string = () => "he") {
  const uri = { path: "/sources/מסמך.pdf", scheme: "file" } as ReadingPort["uri"];
  const sha = "f".repeat(64);
  let snapshot = {
    uri, root: "private", source: "sources/מסמך.pdf", annotationToken: "before",
    canonical: { text: "one test\ntwo test\n", lines: ["one test", "two test"], version: {
      sourceId: "source-a", versionId: "v4", canonicalRevision: 3, canonicalTextSha256: "e".repeat(64), sourceSha256: sha },
      record: { lastProcessed: { locationMapSha256: "a".repeat(64) } },
      entries: [1, 2].map(n => ({ kind: "pdf-page", sourceLocation: "page[" + n + "]",
        parsedTextLineStart: n, parsedTextLineEnd: n })) },
    highlights: [
      { id: "same", start: 13, end: 17, quote: "test", color: "#00eecc", note: "private-note" },
      { id: "same", start: 4, end: 8, quote: "test", color: "#00eecc", note: "private-note" }
    ]
  } as unknown as ViewerSnapshot;
  let listener: (message: object) => void = () => {};
  let visible = () => {}, close = () => {};
  const sent: any[] = [];
  const trust = { granted: true };
  const called = { closed: 0, error: 0, snapshots: 0, opened: [] as number[], tags: [] as ViewerSelection[], details: [] as string[], disposed: 0 };
  const disposable = () => ({ dispose() { called.disposed++; } });
  const port = {
    uri, visible: true, active: true, hide() { port.visible = false; visible(); }, reveal() { port.visible = true; visible(); },
    send(m: object) { sent.push(m); return Promise.resolve(true); },
    onMessage(fn: typeof listener) { listener = fn; return disposable(); },
    onVisible(fn: () => void) { visible = fn; return disposable(); },
    onClose(fn: () => void) { close = fn; return disposable(); }
  };
  let destination: Destination | undefined;
  const hooks: ViewerHooks = {
    async snapshot() { called.snapshots++; return snapshot; },
    async tag(selection) { called.tags.push(selection); },
    async openText(_uri, page) { called.opened.push(page ?? 0); },
    async details(id) { called.details.push(id); }
  };
  const session = new ReadingSession(port, hooks, locale, () => trust.granted, () => destination,
    () => { called.closed++; }, () => { called.error++; });
  let instance = "instance-one";
  async function post(action: string, extra: object = {}) {
    listener({ instance, gen: sent.at(-1)?.gen, action, ...extra });
    await setImmediate();
  }
  const page = (n: number, request = 1) => post("page", { page: n, request,
    groups: [{ key: "pdf", text: n === 1 ? "one test" : "two test" }] });
  const tag = (packet?: object) => post("tag", { parts: [{ key: "pdf", page: 1, start: 4, end: 8, request: 1 }], ...packet });
  async function open() {
    await post("ready");
    await post("bound", { sha256: sha });
    await page(1);
  }
  const nav = (finish: (ok: boolean) => void, accepts?: Destination["accepts"]) => {
    destination = { id: "same", serial: 41, finish, accepts };
    session.navigate();
  };
  return { sent, session, hooks, post, page, port, tag, open, called, trust, snapshot, nav, sha, close,
    newFrame() { instance = "instance-two"; },
    replace(doc: ViewerSnapshot) { snapshot = doc; } };
}

test("changing reading labels keeps the same generation, highlights, selection and canonical offsets", async t => {
  const original = getInterfaceLocale();
  setInterfaceLocale("ar");
  const v = setup(getInterfaceLocale);
  t.after(() => { v.session.dispose(); setInterfaceLocale(original); });
  await v.post("ready");
  assert.equal(v.sent.at(-1).language, "ar");
  const generation = v.sent.at(-1).gen;
  setInterfaceLocale("es");
  await v.post("bound", { sha256: v.sha });
  assert.equal(v.sent.at(-1).language, "es", "apply a change during binding");
  await v.page(1);
  const count = v.sent.length;
  for (const locale of ["fr", "he", "en", "ar"]) {
    setInterfaceLocale(locale);
    assert.deepEqual(v.sent.at(-1), { action: "begin", gen: generation, instance: "instance-one", language: locale });
  }
  assert.equal(v.sent.length, count + 4);
  assert.equal(v.called.snapshots, 1);
  await v.post("details", { id: "same", page: 1 });
  assert.deepEqual(v.called.details, ["same"]);
  await v.tag();
  assert.equal(v.called.tags[0].quote, "test");
  assert.equal(v.called.tags[0].start, 4);
  assert.equal(v.called.tags[0].end, 8);
  v.session.dispose();
  const final = v.sent.length;
  setInterfaceLocale("fr");
  assert.equal(v.sent.length, final);
});

test("PDF tag runs sort RTL letters spatially and preserve numeric and marked text", async () => {
  const adapter = await readFile("resources/pdf-viewer/assets/pdfReadingTags.mjs", "utf8");
  const read = runInNewContext(adapter.replace(/^import .*;/m, "").replace("export function", "function") + "\nreadPage", {
    NodeFilter: { SHOW_TEXT: 1, SHOW_ELEMENT: 2 }, Node: { TEXT_NODE: 3 },
    document: { createTreeWalker: (surface: { nodes: object[] }) => ({ nextNode: () => surface.nodes.shift() }) },
  });
  function line(boxes: string[]) {
    const nodes = boxes.map((data, index) => ({
      data, length: data.length, nodeType: 3,
      parentElement: { textContent: data, offsetTop: 0, offsetLeft: index * 50, closest: () => null },
    }));
    const [result] = read({ surface: { matches: () => true, nodes } });
    for (const run of result.runs) assert.equal(result.text.slice(run.start, run.end), run.node.data);
    return result.text;
  }
  assert.equal(line(["١٢٣٤٥٦٫٧٨", " USD"]), "١٢٣٤٥٦٫٧٨ USD");
  assert.equal(line(["Été", " ٢٠٢٧"]), "Été ٢٠٢٧");
  assert.equal(line(["٢٠٢٧", "تَقْرِير "]), "تَقْرِير ٢٠٢٧");
  assert.equal(line(["52%", "סִיכּוּם "]), "סִיכּוּם 52%");
});

test("a webview can select only mapped active ranges; no raw note, arbitrary path, offset or HTML crosses the port", async t => {
  const v = setup();
  t.after(() => v.session.dispose());
  await v.open();
  const packet = v.sent.at(-1);
  assert.equal(packet.action, "paint");
  assert.equal(packet.groups[0].marks[0].first, true);
  assert.ok(!JSON.stringify(v.sent).includes("private"));
  assert.ok(!JSON.stringify(v.sent).includes("one test"));
  await v.tag({ uri: "elsewhere", quote: "<html>", start: 11, sourceId: "source-b", versionId: "v2",
    canonicalRevision: 5, locationMapSha256: "b".repeat(64) });
  assert.deepEqual(v.called.tags, [{ uri: v.port.uri, quote: "test", start: 4, end: 8,
    sourceId: "source-a", versionId: "v4", canonicalRevision: 3, sourceSha256: v.sha,
    canonicalTextSha256: "e".repeat(64), locationMapSha256: "a".repeat(64) }]);
  await v.post("details", { id: "unrelated", page: 1 });
  await v.post("details", { id: "same", page: 1 });
  assert.deepEqual(v.called.details, ["same"]);
  await v.post("text", { page: 2, path: "arbitrary-file" });
  assert.deepEqual(v.called.opened, [2]);
  v.port.active = false;
  await v.tag();
  assert.equal(await v.session.tagActive(), false);
  assert.equal(v.called.tags.length, 1);
  v.port.active = true;
  await v.page(1, 2);
  await v.tag();
  assert.equal(v.sent.at(-1).action, "unmapped");
  assert.equal(v.called.tags.length, 1);
  assert.equal(v.called.error, 0);
});

test("ignore a stale iframe, generation, unloaded page, hidden tab and mismatched file hash", async t => {
  const v = setup();
  t.after(() => v.session.dispose());
  await v.open();
  const gen = v.sent.at(-1).gen;
  await v.tag({ gen: gen - 1 });
  await v.tag({ instance: "instance-stale" });
  v.port.visible = false;
  v.session.refresh();
  await v.tag();
  assert.equal(v.called.snapshots, 1);
  v.port.reveal();
  await setImmediate();
  await v.post("bound", { sha256: "a".repeat(64) });
  assert.equal(v.sent.at(-1).action, "inactive");
  await v.tag();
  v.newFrame();
  await v.open();
  await v.post("unload", { page: 1, request: 1 });
  await v.tag();
  assert.equal(v.called.tags.length, 0);
  assert.equal(v.sent.at(-1).action, "unmapped");
  await v.page(1, 2);
  v.trust.granted = false;
  await v.tag({ parts: [{ key: "pdf", start: 4, end: 8, request: 2, page: 1 }] });
  assert.equal(v.called.tags.length, 0);
});

test("a late lookup cannot paint an earlier revision; bursts use a single follow-up read", async () => {
  const v = setup();
  const pending = deferred<ViewerSnapshot>();
  let reads = 0;
  v.hooks.snapshot = async () => ++reads === 1 ? pending.promise : v.snapshot;
  await v.post("ready");
  for (let i = 0; i < 15; i++) v.session.refresh();
  pending.resolve({ ...v.snapshot, highlights: [] });
  await setImmediate();
  await v.post("bound", { sha256: v.sha });
  await v.page(1);
  assert.equal(reads, 2);
  assert.equal(v.sent.filter(p => p.action === "begin").length, 1);
  assert.equal(v.sent.at(-1).groups[0].marks.length, 1);
  v.close();
  await v.tag();
  v.session.dispose();
  assert.equal(v.called.tags.length, 0);
  assert.equal(v.called.disposed, 3);
  assert.equal(v.called.closed, 1);
});

test("destination acknowledgment requires an actual first range on the current page generation", async t => {
  const v = setup();
  t.after(() => v.session.dispose());
  await v.open();
  await v.page(2, 2);
  assert.equal(v.sent.at(-1).groups[0].marks[0].first, false);
  const answers: boolean[] = [];
  v.nav(ok => answers.push(ok));
  assert.equal(v.sent.at(-1).page, 1);
  const good = { id: "same", page: 1, request: 1, serial: 41, shown: true };
  await v.post("arrived", { ...good, serial: 22 });
  await v.post("arrived", { ...good, id: "unrelated" });
  assert.deepEqual(answers, []);
  await v.post("arrived", { ...good, page: 2, request: 2 });
  await v.post("arrived", { ...good, request: 3 });
  await v.post("arrived", good);
  assert.deepEqual(answers, [false, false, true]);
});

test("an open picker belongs only to its original source generation and page rendering", async t => {
  for (const invalidate of ["refresh", "redraw", "close", "new-frame", "hidden"]) {
    const v = setup(), done = deferred<void>();
    t.after(() => v.session.dispose());
    let isCurrent: (() => boolean) | undefined;
    v.hooks.tag = async (_selection, valid) => { isCurrent = valid; await done.promise; };
    await v.open();
    await v.tag();
    assert.ok(isCurrent);
    assert.equal(isCurrent(), true);
    if (invalidate === "refresh") v.session.refresh();
    if (invalidate === "redraw") await v.page(1, 2);
    if (invalidate === "close") v.close();
    if (invalidate === "new-frame") { v.newFrame(); await v.open(); }
    if (invalidate === "hidden") v.port.visible = false;
    assert.equal(isCurrent(), false, invalidate);
    done.resolve();
    await setImmediate();
    assert.equal(v.called.error, 0);
  }
});

test("hiding a viewer during lookup or binding never strands its next visible frame", async t => {
  const v = setup(), pending = deferred<ViewerSnapshot>();
  t.after(() => v.session.dispose());
  let loads = 0;
  v.hooks.snapshot = async () => ++loads === 1 ? pending.promise : v.snapshot;
  await v.post("ready", { gen: 23 });
  v.port.hide();
  pending.resolve(v.snapshot);
  await setImmediate();
  assert.equal(v.sent.some(m => m.action === "begin"), false);
  v.port.reveal();
  await setImmediate();
  const first = v.sent.at(-1);
  assert.equal(first.action, "begin");
  assert.ok(first.gen > 23);
  v.port.hide();
  await v.post("bound", { sha256: v.sha, gen: first.gen });
  v.port.reveal();
  await setImmediate();
  assert.equal(v.sent.at(-1).action, "begin");
  assert.ok(v.sent.at(-1).gen > first.gen);
  await v.post("bound", { sha256: v.sha });
  await v.page(1);
  await v.tag();
  assert.equal(loads, 3);
  assert.equal(v.called.tags.length, 1);
  v.session.dispose();
  assert.equal(v.sent.at(-1).action, "clear");
});

test("a late ready from a replaced iframe cannot revive its selection", async t => {
  const v = setup();
  t.after(() => v.session.dispose());
  await v.open();
  v.newFrame();
  await v.open();
  const count = v.sent.length;
  await v.post("ready", { instance: "instance-one" });
  assert.equal(v.sent.length, count);
  await v.tag();
  assert.equal(v.called.tags.length, 1);
});

test("a reused passage ID cannot navigate to an earlier revision, and a stale retry fails closed", async t => {
  for (const updated of [true, false]) {
    const v = setup(), answers: boolean[] = [];
    t.after(() => v.session.dispose());
    await v.open();
    if (updated) v.replace({ ...v.snapshot, annotationToken: "current", highlights: [v.snapshot.highlights[0]!] });
    v.nav(ok => answers.push(ok), s => s.annotationToken === "current");
    assert.equal(v.sent.some(p => p.action === "go"), false);
    await setImmediate();
    await v.post("bound", { sha256: v.sha });
    await setImmediate();
    assert.equal(v.called.snapshots, 2);
    assert.deepEqual(v.sent.filter(p => p.action === "go").map(p => p.page), updated ? [2] : []);
    assert.deepEqual(answers, updated ? [] : [false]);
  }
});

test("closing while an active selection is being saved never opens a second picker", async () => {
  const v = setup();
  const pending = deferred<void>();
  let calls = 0;
  v.hooks.tag = async () => { calls++; return pending.promise; };
  await v.open();
  await v.tag();
  await v.tag();
  v.close();
  pending.resolve();
  await setImmediate();
  assert.equal(calls, 1);
  assert.equal(v.called.error, 0);
});
