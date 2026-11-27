/* EditorLM Office.js feasibility test. Receives scripted commands from the local test
   server, runs them in the open document and reports what worked. No EditorLM data. */
"use strict";
const statusLine = () => document.getElementById("status");
const logBox = () => document.getElementById("log");
const loadedAt = new Date().toISOString();
let host = "unknown";

function show(text) { logBox().textContent = (text + "\n" + logBox().textContent).slice(0, 6000); }
async function post(path, body) {
  await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function requirementSets() {
  const sets = {
    word: [["WordApi", ["1.1", "1.3", "1.4", "1.5", "1.6", "1.7", "1.8", "1.9"]], ["WordApiDesktop", ["1.1", "1.2"]]],
    excel: [["ExcelApi", ["1.1", "1.7", "1.10", "1.12", "1.16"]]],
    powerpoint: [["PowerPointApi", ["1.1", "1.2", "1.3", "1.4", "1.5", "1.8"]]],
  }[host] || [];
  const result = {};
  for (const [name, versions] of [...sets, ["SharedRuntime", ["1.1"]], ["AddinCommands", ["1.1"]]]) {
    result[name] = versions.filter(version => Office.context.requirements.isSetSupported(name, version));
  }
  return result;
}

function autoShow() {
  return new Promise(resolve => {
    Office.context.document.settings.set("Office.AutoShowTaskpaneWithDocument", true);
    Office.context.document.settings.saveAsync(result => resolve({ saved: result.status === Office.AsyncResultStatus.Succeeded,
      note: "Save, close and reopen this document: the pane should open by itself." }));
  });
}

const word = {
  async read() {
    return Word.run(async context => {
      const paragraphs = context.document.body.paragraphs;
      paragraphs.load("items/text,items/style");
      await context.sync();
      const first = paragraphs.items.slice(0, 5).map(p => ({ text: p.text.slice(0, 80), style: p.style }));
      let uniqueLocalId = "unsupported";
      if (Office.context.requirements.isSetSupported("WordApi", "1.6") && paragraphs.items.length) {
        const item = paragraphs.items[0]; item.load("uniqueLocalId"); await context.sync(); uniqueLocalId = item.uniqueLocalId;
      }
      return { count: paragraphs.items.length, first, uniqueLocalId };
    });
  },
  async selection() {
    return Word.run(async context => {
      const selection = context.document.getSelection();
      selection.load("text");
      const paragraph = selection.paragraphs.getFirst(); paragraph.load("text");
      await context.sync();
      return { selectedText: selection.text.slice(0, 80), paragraph: paragraph.text.slice(0, 80) };
    });
  },
  async tracked_insert() {
    return Word.run(async context => {
      if (!Office.context.requirements.isSetSupported("WordApi", "1.4")) throw Error("WordApi 1.4 (change tracking) is not supported");
      context.document.changeTrackingMode = Word.ChangeTrackingMode.trackAll;
      context.document.body.insertParagraph("EditorLM test: tracked insertion — בדיקת הוספה במעקב", "End");
      context.document.load("changeTrackingMode");
      await context.sync();
      return { changeTrackingMode: context.document.changeTrackingMode };
    });
  },
  async replace_in_paragraph() {
    return Word.run(async context => {
      const found = context.document.body.search("tracked insertion", { matchCase: true });
      found.load("items");
      await context.sync();
      if (!found.items.length) throw Error("inserted text not found");
      found.items[0].insertText("tracked replacement", "Replace");
      await context.sync();
      return { replaced: true };
    });
  },
  async comment() {
    return Word.run(async context => {
      const found = context.document.body.search("EditorLM test", { matchCase: true });
      found.load("items");
      await context.sync();
      if (!found.items.length) throw Error("anchor not found");
      found.items[0].insertComment("EditorLM: comment test — הערת בדיקה");
      await context.sync();
      return { commented: true };
    });
  },
  async tracked_list() {
    return Word.run(async context => {
      if (!Office.context.requirements.isSetSupported("WordApi", "1.6")) return { supported: false };
      const changes = context.document.body.getTrackedChanges();
      changes.load("items/author,items/type,items/text");
      await context.sync();
      return { supported: true, changes: changes.items.slice(-6).map(c => ({ author: c.author, type: c.type, text: c.text.slice(0, 60) })) };
    });
  },
  async concurrency() {
    const results = [];
    for (let i = 1; i <= 5; i++) {
      const started = Date.now();
      await Word.run(async context => {
        context.document.body.insertParagraph(`EditorLM test: parallel edit ${i} — עריכה מקבילה ${i}`, "End");
        await context.sync();
      });
      results.push({ edit: i, ms: Date.now() - started });
      await sleep(2000);
    }
    return { edits: results, note: "Keep typing in the first paragraph during this step." };
  },
  async undo_probe() {
    return { manual: "Press Cmd+Z once in Word and report whether one parallel edit or several disappeared." };
  },
};

const excel = {
  async write() {
    return Excel.run(async context => {
      let sheet = context.workbook.worksheets.getItemOrNullObject("EditorLM test");
      await context.sync();
      if (sheet.isNullObject) sheet = context.workbook.worksheets.add("EditorLM test");
      sheet.getRange("A1:B2").values = [["שם", 5], ["נוסחה", null]];
      sheet.getRange("B2").formulas = [["=B1*2"]];
      await context.sync();
      return { written: true };
    });
  },
  async read() {
    return Excel.run(async context => {
      const range = context.workbook.worksheets.getItem("EditorLM test").getRange("A1:B2");
      range.load("values,formulas");
      await context.sync();
      return { values: range.values, formulas: range.formulas };
    });
  },
  async note() {
    return Excel.run(async context => {
      if (!Office.context.requirements.isSetSupported("ExcelApi", "1.10")) return { supported: false };
      context.workbook.comments.add("'EditorLM test'!B1", "EditorLM: previous value test");
      await context.sync();
      return { supported: true, added: true };
    });
  },
  async busy_probe() {
    const started = Date.now();
    await Excel.run(async context => {
      context.workbook.worksheets.getItem("EditorLM test").getRange("C1").values = [["after busy probe"]];
      await context.sync();
    });
    return { ms: Date.now() - started, note: "Start this step while a cell is in edit mode (double-click a cell and leave it open)." };
  },
};

const powerpoint = {
  async shapes() {
    return PowerPoint.run(async context => {
      const slides = context.presentation.slides;
      slides.load("items/id");
      await context.sync();
      if (!slides.items.length) return { slides: 0 };
      const shapes = slides.items[0].shapes;
      shapes.load("items/id,items/name,items/type");
      await context.sync();
      return { slides: slides.items.length, firstSlideId: slides.items[0].id, shapes: shapes.items.map(s => ({ id: s.id, name: s.name, type: s.type })) };
    });
  },
  async set_text() {
    return PowerPoint.run(async context => {
      const shapes = context.presentation.slides.getItemAt(0).shapes;
      shapes.load("items/id,items/name");
      await context.sync();
      for (const shape of shapes.items) {
        const frame = shape.textFrame; frame.load("hasText"); const range = frame.textRange; range.load("text");
        try { await context.sync(); } catch { continue; }
        range.text = "EditorLM test — בדיקת טקסט";
        await context.sync();
        return { shape: shape.id, previous: range.text };
      }
      throw Error("no text shape on slide 1");
    });
  },
  async notes() {
    return { manual: "Speaker notes are not in the PowerPoint JavaScript API checked here; report what PowerPointApi versions are listed in info." };
  },
};

const commands = { word, excel, powerpoint };

async function run(command) {
  if (command.name === "info") {
    return { host, platform: Office.context.platform, version: Office.context.diagnostics && Office.context.diagnostics.version,
      loadedAt, requirementSets: requirementSets(), language: Office.context.displayLanguage };
  }
  if (command.name === "autoshow") return autoShow();
  const handler = commands[host] && commands[host][command.name];
  if (!handler) throw Error("unknown command " + command.name);
  return handler();
}

async function loop() {
  for (;;) {
    let command;
    try { command = await (await fetch("/next?host=" + host)).json(); }
    catch (error) { statusLine().textContent = "החיבור לשרת הבדיקה נכשל: " + error; await sleep(2000); continue; }
    if (!command.id) { statusLine().textContent = command.done ? "הבדיקה הסתיימה. אפשר לסגור את החלונית." : "ממתין…"; await sleep(1000); continue; }
    statusLine().textContent = "מריץ: " + command.name;
    const started = Date.now();
    let report;
    try { report = { id: command.id, host, name: command.name, ok: true, ms: 0, result: await run(command) }; }
    catch (error) { report = { id: command.id, host, name: command.name, ok: false, error: String(error && (error.debugInfo ? JSON.stringify(error.debugInfo) : error.message || error)) }; }
    report.ms = Date.now() - started;
    show(JSON.stringify(report));
    await post("/result", report);
  }
}

Office.onReady(info => {
  host = String(info.host || "").toLowerCase();
  statusLine().textContent = "מחובר (" + host + ")";
  post("/result", { host, name: "loaded", ok: true, result: { loadedAt, platform: Office.context.platform } }).finally(loop);
});
