import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { passageSearchKey, tagSearchKey, type PanelState } from "../src/tagging/panelContract.js";
import { anchorFor } from "../src/tagging/anchors.js";
import { TagEdit } from "../src/tagging/model.js";
import { panel } from "../src/tagging/presentation.js";
import { verifyTags } from "../src/tagging/review.js";
import { sandbox, saveExample } from "./taggingFixture.js";

const {tagFixture, sample} = require(resolve("test/tagViewFixture.cjs"));
const turn = () => new Promise<void>(done => setImmediate(done));
const plain = (item: unknown) => JSON.parse(JSON.stringify(item));
const ready = {type:"ready"};
const action = (value: unknown, token = "version-1") => ({type:"perform", token, action:value});

test("selection keys distinguish repeated words, notes and file versions, independently of tag links", async t => {
  const root = await sandbox(t), file = "work/repeated.md", text = "same words, same words";
  await writeFile(resolve(root,file), text);
  const { id, doc, group, theme } = await saveExample(root,file,"same words");
  const view = await verifyTags(root,{editor:true});
  const first = panel(view,"scope"), item = first.passages[0]!, source = first.documents[0]!;
  assert.match(item.selectionKey,/^[a-f0-9]{64}$/);
  assert.match(source.selectionKey,/^[a-f0-9]{64}$/);
  const content = view.loaded.get(doc)!.content!;
  const moved = anchorFor(content, text.lastIndexOf("same"), text.length);
  const second = panel({...view,active:new Map([[id,moved]])},"scope").passages[0]!;
  assert.equal(second.text,item.text);
  assert.equal(second.location,item.location);
  assert.notEqual(second.selectionKey,item.selectionKey);
  const edit = new TagEdit(view.data);
  edit.link("documents",[doc],[{id:theme}]);
  edit.link("passages",[id],[{id:group}]);
  const linked = panel({...view,data:edit.data},"scope");
  assert.equal(linked.documents[0]!.selectionKey,source.selectionKey);
  assert.equal(linked.passages[0]!.selectionKey,item.selectionKey);
  edit.memo(id,"updated private note");
  assert.notEqual(panel({...view,data:edit.data},"scope").passages[0]!.selectionKey,item.selectionKey);
  await writeFile(resolve(root,file), text + "\nAnother paragraph.");
  const replacement = panel(await verifyTags(root,{editor:true}),"scope").documents[0]!;
  assert.equal(replacement.id,doc);
  assert.equal(replacement.path,file);
  assert.notEqual(replacement.selectionKey,source.selectionKey);
});

test("the single Explorer view loads only local scripts and sends project content as data", async () => {
  const state = sample("he");
  state.passages[0].text = "</script><img src=x>";
  const f = tagFixture({state:async () => state});
  assert.deepEqual(plain(f.registrations), [{name:"editorlm.tags",options:{webviewOptions:{retainContextWhenHidden:true}}}]);
  assert.equal(f.webview.options.enableCommandUris,false);
  assert.deepEqual(Array.from(f.webview.options.localResourceRoots,String), ["https://tag-panel.test/resources/tagging"]);
  assert.match(f.webview.html,/default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-[a-f0-9]{48}'/);
  assert.doesNotMatch(f.webview.html,/unsafe-|<img|version-1|תְּמִיכָה/u);
  for (const file of ["results.js","panel.js","toolbar.js","rows.js"]) {
    const source = readFileSync("resources/tagging/" + file,"utf8");
    assert.ok(f.webview.html.includes(file));
    assert.doesNotMatch(source, /(?:innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage|\.getState\(|\.setState\(|fetch\(|navigator\.clipboard|eval\()/);
  }
  await f.instance.show({passageId:"p2"});
  assert.deepEqual(f.commands,["editorlm.tags.focus"]);
  assert.equal(f.messages.length,0);
  f.send(ready);
  await turn();
  assert.equal(f.messages[0].state.passages[0].text,state.passages[0].text);
  assert.equal(f.messages[0].focus.passageId,"p2");
  f.instance.refresh();
  await turn();
  assert.equal(f.messages.at(-1).focus,undefined);
  assert.equal(f.actions.length,0);
  const first = f.webview.html;
  f.close(); f.resolve();
  assert.notEqual(f.webview.html,first);
  f.instance.dispose();
  f.send(ready);
  await f.instance.show();
  assert.equal(f.commands.length,1);
  assert.equal(f.gone,true);
  assert.equal(f.webview.html,"");
});

test("large lists update the changed range only for a confirmed view of the same project", async () => {
  let next: PanelState = sample();
  next.passages = Array.from({length: 1000}, (_, i) => ({...next.passages[0]!, id:"row-" + i}));
  let deliver = true;
  const f = tagFixture({state:async () => next, post:() => deliver});
  const refresh = async (changes: Partial<PanelState> = {}) => {
    next = {...next, ...changes};
    f.instance.refresh();
    await turn();
    return f.messages.at(-1);
  };
  f.send(ready);
  await turn();
  const first = f.messages[0];
  assert.equal(first.type,"state");
  const rows = next.passages.slice();
  rows[760] = {...rows[760]!,note:"הערה",searchUnits:["updated"]};
  const updated = await refresh({passages:rows, token:"second"});
  assert.equal(updated.type,"passageUpdate");
  assert.deepEqual([updated.base,updated.head,updated.tail],[first.sequence,760,239]);
  assert.deepEqual(plain(updated.state.passages),plain([rows[760]]));
  // A command for an unchanged row is checked against the full new projection.
  f.send(action({type:"open",id:"row-15"},"second"));
  await turn();
  assert.equal(f.actions.at(-1).action.id,"row-15");
  const removed = await refresh({passages:rows.filter((_,i) => i !== 5)});
  assert.deepEqual([removed.head,removed.tail,removed.state.passages.length],[5,994,0]);
  const inserted = await refresh({passages:rows});
  assert.deepEqual([inserted.head,inserted.tail,inserted.state.passages.length],[5,994,1]);
  assert.equal((await refresh({locale:"he"})).type,"state");
  assert.equal((await refresh({scopeId:"other"})).type,"state");
  deliver = false;
  assert.equal((await refresh()).type,"passageUpdate");
  deliver = true;
  assert.equal((await refresh()).type,"state");
  f.visible(false); f.visible(true); await turn();
  assert.equal(f.messages.at(-1).type,"state");
  f.send({type:"resync"}); await turn();
  assert.equal(f.messages.at(-1).state.passages.length,1000);
  assert.equal((await refresh({error:"Unavailable",passages:[]})).type,"state");
  assert.equal((await refresh({error:undefined,passages:rows})).type,"state");
  f.instance.dispose();
});

test("tag actions reject stale tokens, unrecognized data, duplicate IDs and unavailable targets", async () => {
  const f = tagFixture();
  f.send(ready);
  await turn();
  for (const invalid of [
    {type:"open",id:"../outside"}, {type:"open",id:"p1",path:"local"},
    {type:"runCommand",id:"p1"}, {type:"quickTag"}, {type:"redo"}, {type:"copy",id:"review1"},
    {type:"open",id:"review2"}, {type:"copy",id:"uncertain"}, {type:"original",id:"p2"},
    {type:"open",id:"unavailable"}, {type:"approve",id:"p1"}, {type:"approve",id:"review2"},
    {type:"reselect",id:"p1"}, {type:"tagPassages",ids:[]}, {type:"tagPassages",ids:["p1","p1"]},
    {type:"tagPassages",ids:["p1","review1"]}, {type:"untagPassages",ids:["unavailable"]},
    {type:"tagDocuments",ids:["p1"]}, {type:"purgeDocument",id:"unknown"},
    {type:"deleteTag",id:"p1"}, {type:"purgeProject",ids:[]}, null, "open"
  ]) {
    f.send(action(invalid)); await turn();
    assert.equal(f.actions.length,0,JSON.stringify(invalid));
  }
  f.send(action({type:"open",id:"p1"},"expired"));
  await turn();
  assert.equal(f.actions.length,0);
  const expected = [
    {type:"open",id:"p1"}, {type:"original",id:"p4"}, {type:"copy",id:"agent"},
    {type:"note",id:"p3"}, {type:"approve",id:"review1"}, {type:"reselect",id:"review2"},
    {type:"tagDocuments",ids:["a","f"]}, {type:"untagPassages",ids:["p5","p1"]},
    {type:"editTag",id:"support"}, {type:"undo"}, {type:"toggleHighlights"}
  ];
  for (const accepted of expected) { f.send(action(accepted)); await turn(); }
  assert.deepEqual(plain(f.actions),expected.map(action => ({action,token:"version-1"})));
  f.instance.dispose();
});

test("an in-flight projection from a save is not displaced by a second read of the source", async () => {
  let reads = 0;
  let complete!: (value: PanelState) => void;
  const f = tagFixture({
    state:async () => ++reads === 1 ? sample() : new Promise<PanelState>(resolve => { complete = resolve; }),
    perform:async () => { f.instance.refresh(); return true; }
  });
  f.send(ready); await turn();
  f.send(action({type:"note",id:"p3"})); await turn();
  assert.equal(reads, 2);
  assert.equal(f.messages.at(-1).status, "done");
  complete({...sample(),token:"saved"}); await turn();
  assert.equal(f.messages.at(-1).state.token, "saved");
  assert.equal(reads, 2);
  f.instance.dispose();
});

test("a host without its own projection still refreshes the panel once, including explicit retries", async () => {
  let reads = 0;
  const f = tagFixture({state:async () => ({...sample(), token:"version-" + ++reads})});
  f.send(ready); await turn();
  f.send(action({type:"note",id:"p3"})); await turn();
  assert.equal(f.messages.at(-1).state.token, "version-2");
  f.send(action({type:"refresh"},"version-2")); await turn();
  assert.equal(f.messages.at(-1).state.token, "version-3");
  assert.equal(reads, 3);
  f.instance.dispose();
});

test("only the latest tagging projection and focus survive out-of-order reads and disposal", async () => {
  const waiting: ((state:PanelState) => void)[] = [];
  const f = tagFixture({state:() => new Promise(resolve => waiting.push(resolve))});
  f.send(ready);
  void f.instance.show({documentIds:["a"]}); await turn();
  void f.instance.show({passageId:"p3"}); await turn();
  assert.equal(waiting.length,3);
  waiting[2]({...sample(),token:"new"}); await turn();
  waiting[1](sample()); waiting[0](sample()); await turn();
  assert.equal(f.messages.length,1);
  assert.equal(f.messages[0].state.token,"new");
  assert.equal(f.messages[0].focus.passageId,"p3");
  f.instance.refresh(); f.instance.dispose();
  waiting[3](sample()); await turn();
  assert.equal(f.messages.length,1);
});

test("review failures stay private and retained views receive a pending operation result once", async () => {
  let fail = true, complete!: (ok:boolean) => void;
  const f = tagFixture({
    state:async () => { if (fail) throw Error("private error"); return sample(); },
    perform:async () => { if (fail) throw Error("private failure"); return new Promise(resolve => { complete = resolve; }); }
  });
  f.send(ready); await turn();
  assert.equal(f.messages.at(-1).type,"unavailable");
  fail = false;
  f.send({type:"retry"}); await turn();
  assert.equal(f.messages.at(-1).type,"state");
  const request = action({type:"tagPassages",ids:["p1"]});
  f.send(request); f.send(request); await turn();
  assert.equal(f.actions.length,1);
  f.visible(false); complete(true); await turn();
  f.visible(true); await turn();
  assert.equal(f.messages.filter((m: {status:string}) => m.status === "done").length,1);
  fail = true;
  f.send(request); await turn();
  assert.ok(f.messages.some((m:{status:string}) => m.status === "failed"));
  assert.doesNotMatch(JSON.stringify(f.messages),/private error|private failure/);
  f.instance.dispose();
});

test("a late answer stays in its own project and cannot acknowledge another project's pending action", async () => {
  let current = sample();
  const pending: ((ok:boolean) => void)[] = [];
  const f = tagFixture({
    state:async () => current,
    perform:() => new Promise(resolve => pending.push(resolve))
  });
  f.send(ready); await turn();
  f.send(action({type:"copy",id:"p4"})); await turn();
  // Even recycled identifiers and the same token cannot cross a new scope.
  current = {...sample(),scopeId:"different"};
  f.instance.refresh(); await turn();
  f.send(action({type:"copy",id:"p4"})); await turn();
  assert.equal(pending.length,2);
  pending[0](true); await turn();
  assert.ok(!f.messages.some((m:{status:string}) => m.status === "done"));
  pending[1](false); await turn();
  assert.equal(f.messages.at(-1).status,"cancelled");
  f.visible(false);
  f.send(action({type:"copy",id:"p4"})); await turn();
  assert.equal(f.actions.length,2);
  f.visible(true); await turn();
  assert.ok(f.messages.some((m:{status:string}) => m.status === "stale"));
  f.instance.dispose();
});

test("retry a dropped result after reopening exactly once", async () => {
  let dropped = false, seen = 0;
  const f = tagFixture({post:async (message:{type:string}) => {
    if (message.type === "result") {
      if (!dropped) { dropped = true; throw Error("disposed connection"); }
      seen++;
    }
    return true;
  }});
  f.send(ready); await turn();
  f.send(action({type:"copy",id:"p1"})); await turn();
  assert.equal(seen,0);
  f.visible(false); f.visible(true); await turn();
  assert.equal(seen,1);
  f.instance.refresh(); await turn();
  assert.equal(seen,1);
  f.instance.dispose();
});

test("tag name and passage filtering use shared keys, independent units, direct counts and distinct content", () => {
  const state = sample("he");
  state.tags.push({id:"exact",name:"תמ",color:"#222222",definition:""});
  state.tags.push({id:"alt",name:"תמיכה",color:"#222222",definition:""});
  const script = readFileSync("resources/tagging/results.js","utf8");
  const projection = runInNewContext(script + "; new TagResults(state)", {state,nameKey:tagSearchKey,contentKey:passageSearchKey});
  const ids = (name:string,anywhere=false) => Array.from(projection.findTags(name,anywhere), (entry:any) => entry.tag.id);
  assert.deepEqual(ids("\u200f תּּמ  "),["exact","alt","support"]);
  assert.ok(!ids("ת").includes("school"));
  assert.deepEqual(ids("מקצועית"),[]);
  assert.deepEqual(ids("מקצועית",true),["support"]);
  assert.deepEqual(ids("A"),["latin"]);
  assert.deepEqual(ids("5"),["number"]);
  assert.deepEqual(ids("🌱"),["symbol"]);
  const query = (filters:object) => projection.project({text:"",...filters});
  const all = query({tag:"support"});
  assert.deepEqual(plain(all.counts),{source:6, agent:0, uncertain:0});
  assert.equal(all.direct.length,0);
  assert.equal(all.unavailable.length,1);
  assert.equal(all.reviews.length,2);
  const subset = query({tag:"support",docTag:"year"});
  assert.equal(subset.counts.source,5);
  assert.equal(subset.sourceDocuments,3);
  assert.equal(subset.docs.size,4);
  assert.equal(subset.missing.length,1);
  assert.equal(query({tag:"year",text:"unknown",notes:true}).direct.length,4);
  assert.equal(query({tag:"support",text:"תמיכה  \tמקצועית"}).counts.source,1);
  assert.equal(query({text:"Professional support"}).counts.source,0);
  assert.equal(query({text:"AgentOnly"}).counts.agent,0);
  assert.equal(query({text:"AgentOnly",agents:true}).counts.agent,1);
  assert.equal(query({kind:"uncertain"}).counts.uncertain,1);
  assert.equal(query({text:"My own note"}).counts.source,0);
  assert.equal(query({notes:true}).counts.source,2);
  assert.equal(query({documents:new Set()}).counts.source,0);
  const diff = runInNewContext(script + "; tagDifference", {nameKey:tagSearchKey,contentKey:passageSearchKey});
  assert.deepEqual(plain(diff("🌱 יש","🌱 אין")),[["🌱 ","יש",""],["🌱 ","אין",""]]);
});
