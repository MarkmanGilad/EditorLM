import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { direction, getInterfaceLocale, locales, setInterfaceLocale } from "../src/ui/interfaceLocale.js";
import { emptyState, filterTags, orderedTags, TagError, type Anchor, type Tag } from "../src/tagging/model.js";
import { explanation, locationOf, panel } from "../src/tagging/presentation.js";
import { verifyTags } from "../src/tagging/review.js";
import { tagMessages } from "../src/tagging/tagMessages.js";
import { tagAdminMessages } from "../src/tagging/tagAdminMessages.js";
import { tagPanelLanguages, tagPanelMessages } from "../src/tagging/tagPanelMessages.js";
import { sandbox, saveExample } from "./taggingFixture.js";

test("the tagging dictionaries preserve named substitutions and use local, text-only panel resources", () => {
  const bundle = tagPanelLanguages();
  assert.doesNotMatch(bundle, /<|<\/script/i);
  const data = JSON.parse(bundle);
  assert.deepEqual(Object.keys(data), locales);
  for (const locale of locales) {
    assert.equal(data[locale].dir, direction(locale));
    for (const table of [tagMessages,tagPanelMessages,tagAdminMessages]) {
      for (const [key, entry] of Object.entries(table)) {
        const slots = (value: string) => (value.match(/\{\w+\}/g) ?? []).sort();
        assert.ok(entry[locale].trim(), key + "." + locale);
        assert.deepEqual(slots(entry[locale]), slots(entry.en), key + "." + locale);
        if (locale !== "he") assert.doesNotMatch(entry[locale], /[\u0590-\u05ff]/u);
        if (table === tagPanelMessages) assert.equal(data[locale].strings[key],entry[locale]);
      }
    }
  }
});

test("localized display ordering preserves recency, exact matches, IDs, storage and query order", () => {
  const data = emptyState();
  const names = ["École 4", "מיזם 4", "مشروع 4", "Índice 4", "4", "New 4"];
  names.forEach((name,i) => data.tags.set(String(i),{id:String(i),name,definition:"",color:"#5595e5",created:1,updated:1}));
  data.documents.set("doc",{id:"doc",path:"work/مشروع.md",hash:"1",links:[{tagId:"5",at:10}]});
  const original = structuredClone(data);
  const query = filterTags(orderedTags(data), "4", true);
  for (const locale of locales) {
    const sorted = orderedTags(data,locale);
    assert.deepEqual(sorted.map(tag => tag.name),[names[5], ...names.slice(0,5).sort((a,b)=>a.localeCompare(b,locale))]);
    const matches = filterTags(sorted, "4", true, locale);
    assert.deepEqual(matches.map(tag => tag.name),["4", ...names.filter(name=>name!=="4").sort((a,b)=>a.localeCompare(b,locale))]);
    assert.ok(matches.every(tag => tag === data.tags.get(tag.id)));
  }
  assert.deepEqual(data,original);
  assert.deepEqual(filterTags(orderedTags(data), "4", true),query);
  assert.deepEqual(query,filterTags(orderedTags(data,"he"), "4", true, "he"));
});

test("the projected language controls locations, caveats and errors without changing the selected evidence", async t => {
  const root = await sandbox(t), file = "work/مقال 42 · פרק.md", words = "Café 24 · دليل · דוגמה";
  await writeFile(resolve(root,file),words);
  const { doc, id, theme } = await saveExample(root,file,words);
  const verified = await verifyTags(root,{editor:true});
  const active = verified.active.get(id)!;
  const original = structuredClone(active);
  const first = panel(verified,"one",doc,undefined,true,"en");
  const pages = {en:"Page",fr:"Page",es:"Página",ar:"الصفحة",he:"עמוד"};
  for (const locale of locales) {
    const preview = panel(verified,"one",doc,undefined,true,locale);
    assert.equal(preview.locale,locale);
    assert.equal(preview.token,first.token);
    assert.deepEqual(preview.documents,first.documents);
    assert.deepEqual(preview.tags,first.tags);
    assert.equal(preview.documents[0]!.path,file);
    const row = preview.passages[0]!;
    assert.equal(row.id,id);
    assert.equal(row.documentId,doc);
    assert.equal(row.text,words);
    assert.equal(row.selectionKey,first.passages[0]!.selectionKey);
    assert.deepEqual(row.tagIds,[theme]);
    assert.equal(row.caveat,tagMessages.work[locale]);
    const at = (location: string): Anchor => ({...active,parts:[{...active.parts[0]!, location}]});
    assert.equal(locationOf(at("page[42]"), locale), pages[locale] + " 42");
    assert.equal(locationOf(at("sheet[École 2 · שלום · مرحبًا]/row[5]"),locale),
      "École 2 · שלום · مرحبًا · " + tagMessages.row[locale] + " 5");
    assert.equal(locationOf(at("table[3]/unknown[4]"),locale),"table[3]/unknown[4]");
    const issue = new TagError("missing");
    assert.equal(explanation(issue,locale),tagMessages.missing[locale]);
    const stale = panel({...verified,active:new Map(),issues:new Map([[doc,issue]])},"one",doc,undefined,true,locale);
    assert.equal(stale.documents[0]!.issue,tagMessages.missing[locale]);
    assert.equal(stale.passages[0]!.review?.reason,tagMessages.missing[locale]);
  }
  assert.deepEqual(active,original);
});

test("native tag creation, selection and rename separate display punctuation from user values and IDs", async t => {
  const previous = getInterfaceLocale();
  t.after(() => setInterfaceLocale(previous));
  const filename = resolve("out/src/tagging/picker.js");
  const load = createRequire(filename);
  const api = {} as typeof import("../src/tagging/picker.js");
  const noop = () => ({dispose() {}});
  const cancellation = { isCancellationRequested:false, onCancellationRequested:noop };
  let update: () => void, accept: () => void, hide: () => void;
  const picker = {
    value:"", title:"", placeholder:"", selectedItems:[], activeItems:[] as {label:string}[],
    onDidChangeValue(fn: () => void) { update = fn; return noop(); },
    onDidAccept(fn: () => void) { accept = fn; return noop(); },
    onDidHide(fn: () => void) { hide = fn; return noop(); },
    onDidTriggerButton:noop, show() {}, dispose() {},
  };
  const original = "Café 23 · פרק · مشروع", edited = "مشروع 7 · Texto $(link) · בדיקה";
  const tag: Tag = {id:"unchanged",name:original,color:"#5595e5",definition:"شرح 2",created:1,updated:1};
  const data = emptyState();
  data.tags.set(tag.id,tag);
  const vscode = {
    ThemeIcon:class {}, window:{
      createQuickPick:() => picker,
      showQuickPick(items: {label:string}[], options: {title:string}) {
        assert.equal(options.title,"\u2068" + original + "\u2069");
        assert.equal(items[0]!.label,tagMessages.tagName[getInterfaceLocale()]);
        return items[0];
      },
      showInputBox(options: {title:string; value:string; validateInput:(v:string)=>string | undefined}) {
        assert.equal(options.title,tagMessages.tagName[getInterfaceLocale()]);
        assert.equal(options.value,original);
        assert.equal(options.validateInput(""),tagMessages.nameLength[getInterfaceLocale()]);
        assert.equal(options.validateInput("a".repeat(121)),tagMessages.nameLength[getInterfaceLocale()]);
        assert.equal(options.validateInput(edited),undefined);
        return edited;
      },
    },
  };
  runInNewContext(readFileSync(filename,"utf8"),{exports:api,require:(id:string) => id === "vscode" ? vscode : load(id)});
  const name = {en:"Tag name",fr:"Nom de l’étiquette",es:"Nombre de la etiqueta",ar:"اسم الوسم",he:"שם תגית"};
  for (const locale of locales) {
    setInterfaceLocale(locale);
    picker.value = "";
    const choice = api.pickTags(data,{cancellation,title:"2027"});
    assert.equal(picker.placeholder,name[locale]);
    picker.value = "Café";
    update!();
    assert.equal(picker.activeItems[0]!.label,"\u2068" + original + "\u2069");
    accept!();
    assert.deepEqual(JSON.parse(JSON.stringify(await choice)),{tags:[{id:tag.id}]});
    const fresh = api.pickTags(data,{cancellation,title:"2027"});
    picker.value = edited;
    update!();
    const label = picker.activeItems[0]!.label;
    assert.ok(label.includes("\u2068" + edited.replace("$(", "$\u200b(") + "\u2069"));
    assert.ok(label.startsWith(tagMessages.assign[locale].split("{name}")[0]));
    accept!();
    assert.deepEqual(JSON.parse(JSON.stringify(await fresh)),{tags:[{create:edited}]});
    const cancelled = api.pickTags(data,{cancellation,title:"2027"});
    hide!();
    assert.equal(await cancelled,undefined);
    const renamed = await api.tagProperties(tag,cancellation);
    assert.equal(renamed?.name,edited);
    assert.equal(renamed?.id,tag.id);
    assert.equal(tag.name,original);
  }
});
