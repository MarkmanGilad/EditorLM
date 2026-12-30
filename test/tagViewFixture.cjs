"use strict";
const fs = require("node:fs"), path = require("node:path");
const {createRequire} = require("node:module"), {runInNewContext} = require("node:vm");

// Resolve the packaged provider against an isolated, synthetic workbench.
function tagFixture({state, perform, post, file = "out/src/tagging/tagView.js"} = {}) {
  const api = {}, messages = [], actions = [], commands = [], registrations = [];
  const filename = path.resolve(file), local = createRequire(filename);
  let active, provider, gone = false;
  const vscode = {
    Uri:{joinPath:(uri,...parts) => new URL(parts.join("/"),uri.toString().replace(/\/?$/, "/"))},
    commands:{executeCommand:async name => { commands.push(name); }},
    window:{registerWebviewViewProvider(name, value, options) {
      provider = value;
      registrations.push({name,options});
      return {dispose() { gone = true; }};
    }}
  };
  const module = {exports:api};
  runInNewContext(fs.readFileSync(filename,"utf8"), {
    module, exports:api, require:id => id === "vscode" ? vscode : local(id), __dirname:path.dirname(filename)
  });
  const instance = module.exports.createTagView({extensionUri:new URL("https://tag-panel.test/")}, {
    state:state || (async () => sample()),
    perform:async (action, token) => {
      actions.push({action,token});
      return perform ? perform(action, token) : true;
    }
  });
  function resolve() {
    const listeners = {};
    const on = name => callback => {
      listeners[name] = callback;
      return {dispose() { delete listeners[name]; }};
    };
    const view = {visible:true, onDidDispose:on("closed"), onDidChangeVisibility:on("visibility"),
      webview:{cspSource:"https://tag-panel.test", asWebviewUri:uri => uri, onDidReceiveMessage:on("received"),
        postMessage:async data => {
          if (!view.visible) return false;
          messages.push(data);
          return post ? post(data) : true;
        }}};
    provider.resolveWebviewView(view);
    active = {view, listeners};
    return active;
  }
  resolve();
  return {instance, messages, actions, commands, registrations, resolve, get gone() { return gone; },
    get webview() { return active.view.webview; },
    send:data => active.listeners.received?.(data),
    close:() => active.listeners.closed?.(),
    visible:value => { active.view.visible = value; active.listeners.visibility?.(); }};
}

function sample(locale = "en") {
  const tr = (en, he) => locale === "he" ? he : en;
  const tags = [
    ["support",tr("Professional support","תְּמִיכָה מקצועית"),"#3282db"],
    ["year",tr("First year","שנת הלימודים הראשונה"),"#d19329"],
    ["school",tr("School","בית ספר"),"#32a781"],
    ["plan",tr("Planning","תכנון"),"#a26dc0"],
    ["obs",tr("Observations","תצפית"),"#d35c58"],
    ["latin","Assessment","#5e9c61"],["number","5 Interviews","#5489d9"],
    ["symbol","🌱 " + tr("Growth","צמיחה"),"#769548"],
  ].map(([id,name,color]) => ({id,name,color,definition:tr("From the interviews","מתוך הראיונות")}));
  const documents = [
    ["a",tr("North/Interview.docx","צפון/ראיון.docx"),["year"]],
    ["b",tr("South/Interview.docx","דרום/ראיון.docx"),["year"]],
    ["c",tr("Observation log.pdf","יומן תצפית.pdf"),["year"]],
    ["d",tr("Position paper.md","נייר עמדה.md"),["year"]],
    ["e",tr("Next year.md","שנה שנייה.md"),["school"]],
    ["f",tr("Lesson plan.md","מערך שיעור.md"),["plan"],tr("Source not verified","המקור לא אומת")],
  ].map(([id,path,tagIds,issue]) => ({id,path,tagIds,issue,selectionKey:"doc-" + id}));
  const row = (id,documentId,text,location,more={}) => ({
    id,documentId,selectionKey:"passage-" + id,tagIds:["support"],kind:"text",text,location,
    before:tr("Earlier in the year.","בתחילת השנה."),after:tr("The work continued.","העבודה נמשכה."),
    note:"",searchUnits:[text],...more
  });
  const passages = [
    row("p1","a",tr("During the first week, I had a mentor in my classroom.","בשבוע הראשון קיבלתי ליווי מהמורה שנכנסה איתי לכיתה."),
      tr("00:12:08–00:12:27 · Speaker 1","00:12:08–00:12:27 · דובר 1"),{note:tr("Private note","הערה אישית"),canOpenOriginal:true}),
    row("p2","a",tr("I asked for regular support in mathematics too.","בהמשך ביקשתי ליווי קבוע גם בשיעורי המתמטיקה."),
      tr("00:31:20–00:31:39 · Speaker 1","00:31:20–00:31:39 · דובר 1")),
    row("p3","b",tr("I asked for guidance before meeting the parents.","ביקשתי ליווי לקראת השיחה הראשונה עם ההורים."),
      tr("Paragraph 8","פסקה 8"),{tagIds:["support","school"]}),
    row("p4","c",tr("Weekly professional\nsupport helped me plan the lesson.","תמיכה\nמקצועית עזרה לי לתכנן את השיעור."),
      tr("Page 7","עמ׳ 7"),{caveat:tr("OCR text awaiting visual review","טקסט מזיהוי סריקה, ממתין לבדיקה חזותית"),canOpenOriginal:true}),
    row("p5","c",tr("A follow-up has not been arranged.","לא נקבע מועד להמשך הליווי."),tr("Page 12","עמ׳ 12")),
    row("p6","e","Professional support · תמיכה מקצועית","L12",{searchUnits:["Professional","support","תמיכה","מקצועית"]}),
    row("agent","b","AgentOnly","Fig. 5",{kind:"description"}),
    row("uncertain","a","UnknownOrigin","2",{kind:"uncertain"}),
    row("private","a","Saved highlight","L20",{tagIds:[],note:"My own note"}),
    row("review1","c",tr("There was a meeting","התקיימה פגישה"),tr("Page 8","עמ׳ 8"),
      {review:{reason:tr("Wording changed","הנוסח השתנה"),candidate:tr("There was no meeting","לא התקיימה פגישה")}}),
    row("review2","a","Disputed","L24",{review:{reason:"Multiple matches"}}),
    row("unavailable","f","No verified location","L2"),
  ];
  return {scopeId:"fixture",locale,token:"version-1",tags,documents,passages,currentDocumentId:"a",
    canUndo:true,canRedo:false,highlightsVisible:true};
}

module.exports={tagFixture,sample};
