"use strict";
// Run after building the extension. The UI transport, VS Code shell and clipboard
// are synthetic. Commands, multi-picker, review, SQLite and panel code are real.
if (require.main === module) require("../scripts/test-report.cjs").superviseEntry("tag-view-integration");
const assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path");
const {test} = require("node:test");
const {withTestBrowser} = require("../scripts/qa-browser.cjs");
const {chromium} = require(process.env.EDITORLM_TEST_PLAYWRIGHT || "playwright");
const {tagFixture} = require("./tagViewFixture.cjs");
const {wire, origin} = require("./tagView.browser.cjs");
const {sandbox, saveExample} = require("../out/test/taggingFixture.js");
const {readTags, writeTags} = require("../out/src/tagging/store.js");
const {TagEdit} = require("../out/src/tagging/model.js");
const {setInterfaceLocale} = require("../out/src/ui/interfaceLocale.js");

function workbench(root, page) {
  const uri = file => ({scheme:"file",fsPath:path.resolve(root,file)});
  const commands = new Map(), saved = [], prompts = [], answers = [], inputs = [], warnings = [];
  let fixture, picker, copied;
  const noop = () => ({dispose() {}});
  const binding = (object, name) => listener => { object[name] = listener; return noop(); };
  const vscode = {
    ThemeIcon:class {}, TabInputText:class {}, TabInputCustom:class {},
    Disposable:class { constructor(dispose) { this.dispose = dispose; } },
    EventEmitter:class { event = noop; dispose() {} },
    CancellationTokenSource:class {
      token = { isCancellationRequested: false, onCancellationRequested: noop };
      cancel() { this.token.isCancellationRequested = true; }
      dispose() {}
    },
    workspace:{
      isTrusted:true, workspaceFolders:[{uri:uri("")}], textDocuments:[],
      registerTextDocumentContentProvider:noop, onDidChangeTextDocument:noop, onDidSaveTextDocument:noop,
      onDidCloseTextDocument:noop, onDidRenameFiles:noop, onDidChangeWorkspaceFolders:noop, onDidGrantWorkspaceTrust:noop
    },
    window:{
      tabGroups:{activeTabGroup:{}}, visibleTextEditors:[], onDidChangeVisibleTextEditors:noop,
      onDidChangeActiveTextEditor:noop, onDidChangeTextEditorSelection:noop,
      showInformationMessage:async message => { saved.push(message); return answers.shift(); },
      showWarningMessage:async (text, detail, yes) => {
        if (!detail?.modal) return void warnings.push(text);
        prompts.push({text,detail:detail.detail});
        return answers.shift() === true ? yes : undefined;
      },
      showInputBox:async options => { const value = inputs.shift(); assert.equal(options.validateInput(value),undefined); return value; },
      createQuickPick() {
        const events = {}, pick = {
          value:"", selectedItems:[], activeItems:[],
          onDidChangeValue:binding(events,"input"), onDidTriggerButton:binding(events,"button"),
          onDidAccept:binding(events,"accept"), onDidHide:binding(events,"hide"),
          show() { assert.equal(picker,undefined); picker = this; },
          dispose() { picker = undefined; }, hide() { events.hide(); },
          input(text) { this.value = text; events.input(text); },
          existing() { return this.items.filter(i => i.choice?.id).map(i => i.choice.id); },
          choose(id) {
            const next = this.items.find(i => i.choice?.id === id || i.action === id);
            assert.ok(next, "Missing QuickPick choice " + id);
            this.activeItems = this.selectedItems = [next];
            events.accept();
            this.selectedItems = [];
          }
        };
        return pick;
      }
    },
    env:{clipboard:{writeText:async text => { copied = text; }}},
    commands:{
      registerCommand(name, fn) { commands.set(name,fn); return noop(); },
      executeCommand:async name => { assert.equal(name,"setContext"); }
    }
  };
  const mod = require("node:module"), native = mod._load;
  let register;
  try {
    mod._load = function(name, parent, main) {
      if (name === "vscode") return vscode;
      if (parent.filename.endsWith("host.js") && name === "./viewerBridge.js") {
        return {registerTagViewers:() => ({dispose(){},refresh(){}})};
      }
      if (parent.filename.endsWith("host.js") && name === "./tagView.js") {
        return {createTagView:(_,host) => {
          fixture = tagFixture({state:() => host.state(), perform:(action,token) => host.perform(action,token),
            post:async value => { await page.evaluate(data => window.postMessage(data,location.origin),value); return true; }});
          return fixture.instance;
        }};
      }
      return native.call(this,name,parent,main);
    };
    register = require("../out/src/tagging/registration.js").registerTagging;
  } finally { mod._load = native; }
  const registration = register({}, {onDidChange:noop,onDidCreate:noop,onDidDelete:noop},async folder => folder.fsPath === root);
  return {uri, saved, prompts, answers, inputs, warnings, dispose:() => registration.dispose(),
    command:(name,...args) => commands.get("editorlm.tags." + name)(...args),
    get fixture() { return fixture; }, get picker() { return picker; }, get copied() { return copied; }};
}

test("Explorer, tag picker and accessible panel preserve private data and operate on the intended targets",
    {timeout:90000}, async t => {
  const root = await sandbox(t);
  const filenames = ["work/ראיון א.md","work/ראיון ב.md","work/ראיון ג.md","work/ראיון ד.md"];
  const injection = '<img src="https://blocked.test/x" onerror="alert(1)"> $(error) [קישור](command:test)';
  const passage = "בתחילת השנה קיבלתי תמיכה מקצועית";
  const longer = "ההכנה נמשכה כמה שבועות. ".repeat(10) + "סוף הקטע הנגיש";
  const words = [[passage,longer],["ליווי קבוע"],["המורות הגיעו",injection],[]];
  const items = [];
  for (const [i,file] of filenames.entries()) {
    await fs.writeFile(path.join(root,file),["ראש",...words[i].map(w => i === 1 ? "הצוות סיפק " + w + " השנה." : w),"סוף"].join("\n"));
    for (const text of words[i]) items.push(await saveExample(root,file,text));
  }
  const state = readTags(root), edit = new TagEdit(state);
  const plan = edit.editTag("תִּכְנוּן"), observation = edit.editTag("תצפית");
  const school = edit.editTag("בית ספר"), literal = edit.editTag(injection);
  const ids = items.map(item => item.id);
  edit.link("passages",ids.slice(0,2),[{id:plan.id}]);
  await writeTags(root,state.token,edit.changes());
  setInterfaceLocale("he");
  await withTestBrowser(chromium,async browser => {
    const page = await browser.newPage({viewport:{width:242,height:640},serviceWorkers:"block"});
    page.setDefaultTimeout(4200);
    const app = workbench(root,page);
    try {
      await app.command("showHe");
      const f = app.fixture;
      assert.equal(f.commands[0],"editorlm.tags.focus");
      const {key,button,screen,waitFor,problems,blocked} = await wire(page,f);
      const snapshot = async name => {
        await screen(name);
        const tree = await page.locator("body").ariaSnapshot();
        await fs.writeFile(path.join(process.env.EDITORLM_TEST_REPORT,name + ".txt"),tree);
        return tree;
      };
      const press = async (name,what = "Enter") => key(name).press(what);
      const settled = async () => {
        await page.locator("#panel[aria-busy=false]").waitFor();
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      };
      const last = () => f.messages.filter(m => m.type === "state").at(-1)?.state;
      let completedCount = 0;
      const visibleFocus = async pattern => {
        const current = await page.evaluate(() => {
          const active = document.activeElement, box = active.getBoundingClientRect();
          const at = document.elementFromPoint(box.left + box.width / 2, Math.max(0,box.top) + 8);
          return {key:active.dataset.key, hit:active.contains(at), outlined:active.matches(":focus-visible")};
        });
        assert.match(current.key || "",pattern);
        assert.ok(current.hit && current.outlined,JSON.stringify(current));
      };
      const completed = async (status = "done") => {
        completedCount++;
        await waitFor(() => f.messages.filter(m => m.type === "result").length === completedCount);
        assert.equal(f.actions.length,completedCount);
        assert.equal(f.messages.filter(m => m.type === "result").at(-1)?.status,status);
        if (status === "done") await waitFor(() => last().passages.length === readTags(root).passages.size);
        await settled();
      };
      const linked = (table,id,tag) => readTags(root)[table].get(id).links.some(link => link.tagId === tag);
      await page.goto(origin);
      await settled();
      const tree = await snapshot("11-rtl-keyboard");
      assert.match(tree,/combobox "שם תגית"/);
      await key("name").fill("ת");
      assert.deepEqual((await page.locator(".option").allTextContents()).sort(),["תמיכה מקצועית",plan.name,observation.name].sort());
      await press("name","ArrowDown");
      assert.equal(await key("name").getAttribute("aria-activedescendant"),"option-1");
      await key("name").fill("תכ");
      await press("name");
      assert.equal(await page.locator(".passage").count(),2);
      await press("chosen");
      await key("name").fill("תמ");
      await press("name");
      assert.equal(await page.locator(".passage").count(),5);
      const files = filenames.map(app.uri);
      const batch = app.command("documentsHe",files[0],files);
      await waitFor(() => app.picker);
      assert.ok(!app.picker.items.find(item => item.choice?.id === literal.id).label.includes("$(error)"));
      app.picker.input("ת");
      assert.deepEqual(app.picker.existing().sort(),[plan.id,items[0].theme,observation.id].sort());
      app.picker.input("ות");
      assert.equal(app.picker.existing().length,0);
      app.picker.input("שנ");
      app.picker.choose(items[0].group);
      assert.match(app.picker.items[0].detail,/^4 מסמכים · שיוך חדש אחד · 3 שיוכים קיימים$/);
      app.answers.push("הצג");
      app.picker.choose("apply");
      assert.equal(await batch,true);
      await waitFor(() => f.messages.some(m => m.focus?.documentIds?.length === 4));
      await settled();
      assert.equal(readTags(root).documents.size,4);
      assert.equal(await page.locator(".passage").count(),5);
      assert.equal(await page.locator(".selection").count(),0);
      await snapshot("12-from-explorer");
      await key("row:" + ids[0]).focus();
      await page.keyboard.press("Tab");
      await visibleFocus(/^expand:/);
      await page.keyboard.press("Tab");
      await visibleFocus(/^copy:/);
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Enter");
      await visibleFocus(/^row:/);
      assert.equal(await key("expand:" + ids[0]).getAttribute("aria-expanded"),"true");
      await page.keyboard.press("Escape");
      assert.equal(await key("expand:" + ids[0]).getAttribute("aria-expanded"),"false");
      console.log("PASS first-letter search, multi-file Explorer command, existing links and Show.");

      // Five passages, three documents. Two already have the requested tag.
      await press("multi");
      await key("row:" + ids[0]).focus();
      for (let i = 0; i < ids.length; i++) {
        await page.keyboard.press("Space");
        if (i < ids.length - 1) await page.keyboard.press("ArrowDown");
      }
      assert.match(await page.locator(".selection").innerText(),/5 קטעים נבחרו מתוך 3 מסמכים/);
      await key("query").fill("המורות");
      assert.equal(await key("assign").isDisabled(),true);
      assert.equal(await key("remove").isDisabled(),true);
      await button("הצג את הנבחרים").press("Enter");
      assert.equal(await page.locator(".passage").count(),5);
      await snapshot("13-hidden-choices");
      await press("assign");
      await waitFor(() => app.picker);
      assert.ok(!app.picker.items.some(i => i.action === "apply"));
      app.picker.input("תכ");
      app.picker.choose(plan.id);
      assert.match(app.picker.title,/5 קטעים/);
      assert.match(app.picker.items[0].detail,/3 מסמכים.*3 שיוכים חדשים · 2 שיוכים קיימים/);
      app.picker.input("ב");
      app.picker.choose(school.id);
      assert.match(app.picker.items[0].detail,/8 שיוכים חדשים · 2 שיוכים קיימים/);
      app.picker.hide();
      await completed("cancelled");
      assert.match(await page.locator(".selection").innerText(),/5 קטעים/);
      assert.deepEqual(ids.map(id => linked("passages",id,plan.id)),[true,true,false,false,false]);
      await press("assign");
      await waitFor(() => app.picker);
      app.picker.choose(plan.id);
      app.picker.choose("apply");
      await completed();
      await waitFor(() => last().passages.every(row => row.tagIds.includes(plan.id)));
      assert.ok(ids.every(id => linked("passages",id,plan.id)));
      assert.equal(await key("query").inputValue(),"המורות");
      // A second window edits a note after the first window's batch save.
      // Even a previously held reference to the old Undo button must do nothing.
      const batchUndo = page.locator("#notice").getByRole("button",{name:"בטל תיוג",exact:true});
      await batchUndo.waitFor();
      const oldUndo = await batchUndo.elementHandle();
      const peer = new TagEdit(readTags(root));
      peer.memo(ids[1],"הערה מחלון אחר");
      const peerToken = await writeTags(root,peer.data.token,peer.changes());
      f.instance.refresh();
      await waitFor(() => last().passages.some(row => row.note === "הערה מחלון אחר"));
      await settled();
      assert.equal(await batchUndo.count(),0);
      await oldUndo.evaluate(node => node.click());
      await settled();
      assert.equal(f.actions.length,completedCount);
      assert.equal(readTags(root).token,peerToken);
      assert.equal(readTags(root).passages.get(ids[1]).note.text,"הערה מחלון אחר");
      await writeTags(root,peerToken,"undo");
      f.instance.refresh();
      await waitFor(() => !last().passages.some(row => row.note === "הערה מחלון אחר"));
      await settled();
      assert.equal(await batchUndo.count(),0);
      console.log("PASS a batch notification cannot undo another window's note.");
      await button("הצג קטעים שתויגו").press("Enter");
      assert.equal(await page.locator(".passage").count(),5);
      assert.equal(await page.locator(".selection").count(),0);
      await press("menu");
      await press("undo");
      await completed();
      await waitFor(() => last().canRedo);
      assert.deepEqual(ids.map(id => linked("passages",id,plan.id)),[true,true,false,false,false]);
      await press("menu");
      await press("redo");
      await completed();
      await waitFor(() => last().passages.every(row => row.tagIds.includes(plan.id)));
      console.log("PASS five passages, three documents, three new and two existing, hidden selection, cancel, undo and redo.");

      // Private notes, tag names and quotes must be plain text, and copying is opt-in.
      app.inputs.push(injection);
      await press("note:" + ids[0]);
      await completed();
      await waitFor(() => last().passages.find(p => p.id === ids[0]).note === injection);
      await press("expand:" + ids[0]);
      assert.equal(await page.locator(".annotation bdi").last().textContent(),injection);
      await press("copy:" + ids[0]);
      await completed();
      assert.ok(app.copied.includes(passage) && app.copied.includes(filenames[0]));
      assert.ok(!app.copied.includes(injection));
      await press("expand:" + ids[1]);
      await visibleFocus(/^row:/);
      const noteButton = key("note:" + ids[1]);
      const description = await noteButton.evaluate(node => document.getElementById(node.getAttribute("aria-describedby"))?.textContent);
      assert.ok(description.includes(filenames[0]) && description.includes("שורה 3"));
      await page.setViewportSize({width:360,height:680});
      await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
      await settled();
      const enlarged = await snapshot("14-zoom-accessibility");
      assert.ok(enlarged.includes("סוף הקטע הנגיש"));
      await visibleFocus(/^row:/);
      assert.equal(await page.locator("img, iframe, a, [onerror]").count(),0);
      await page.evaluate(() => { document.documentElement.style.zoom = ""; });
      await page.setViewportSize({width:242,height:640});
      console.log("PASS private notes and literal quotes, copying excludes private notes.");

      // Compare a changed quote before approving. No copy command for a questionable quote.
      const changed = "ליווי אישי";
      await fs.writeFile(path.join(root,filenames[1]),"ראש\nהצוות סיפק " + changed + " השנה.\nסוף");
      await app.command("showHe");
      await key("tab:review").waitFor();
      await press("tab:review");
      assert.deepEqual(await page.locator(".comparison .quote").allTextContents(),["ליווי קבוע",changed]);
      assert.equal(await key("copy:" + ids[2]).count(),0);
      assert.equal(readTags(root).passages.get(ids[2]).anchor.text,"ליווי קבוע");
      await snapshot("15-review-difference");
      await button("דלג").press("Enter");
      assert.equal(readTags(root).passages.get(ids[2]).review,true);
      await press("tab:review");
      await button("אשר שיוך").press("Enter");
      await completed();
      await waitFor(() => last().passages.every(p => !p.review));
      assert.equal(readTags(root).passages.get(ids[2]).anchor.text,changed);
      console.log("PASS review separates saved text, proposed text, skip and explicit approval.");

      // Single deletion, cancellation, undo, then deletion of a whole tag only.
      const selected = ids[0];
      await press("more:" + selected);
      await button("מחק קטע…").press("Enter");
      await completed("cancelled");
      assert.equal(readTags(root).passages.has(selected),true);
      app.answers.push(true);
      await button("מחק קטע…").press("Enter");
      await completed();
      await key("row:" + selected).waitFor({state:"detached"});
      assert.equal(readTags(root).passages.has(selected),false);
      await visibleFocus(/^row:/);
      await press("menu");
      await press("undo");
      await completed();
      await key("row:" + selected).waitFor();
      assert.equal(readTags(root).passages.get(selected).note.text,injection);
      await press("chosen");
      await key("name").fill("תכ");
      await press("name");
      await press("menu");
      app.answers.push(true);
      await button("מחק תגית מהפרויקט…").press("Enter");
      await completed();
      await waitFor(() => !last().tags.some(tag => tag.id === plan.id));
      assert.match(app.prompts.at(-1).detail,/5 שיוכים יוסרו/);
      assert.ok(ids.every(id => linked("passages",id,items[0].theme) && !linked("passages",id,plan.id)));
      assert.equal(readTags(root).passages.get(selected).note.text,injection);
      await visibleFocus(/^(menu|chosen)$/);
      console.log("PASS cancelled and confirmed deletion, undo with note, tag removal preserves all other links.");

      // Removing one tag from a group of documents never affects passages or other tags.
      await press("tab:docs");
      const docs = last().documents.map(row => row.id);
      assert.equal(docs.length,4);
      const chooseDocs = async () => {
        await press("multi");
        for (const id of docs) await press("row:" + id,"Space");
        assert.match(await page.locator(".selection").innerText(),/4 מסמכים נבחרו/);
      };
      await chooseDocs();
      await press("assign");
      await waitFor(() => app.picker);
      app.picker.choose(school.id);
      app.picker.choose("apply");
      await completed();
      await waitFor(() => last().documents.every(row => row.tagIds.includes(school.id)));
      assert.ok(docs.every(id => linked("documents",id,school.id)));
      assert.ok(ids.every(id => !linked("passages",id,school.id)));
      await batchUndo.press("Enter");
      await completed();
      await waitFor(() => last().documents.every(row => !row.tagIds.includes(school.id)));
      assert.ok(docs.every(id => !linked("documents",id,school.id)));
      await press("menu");
      await press("redo");
      await completed();
      await waitFor(() => last().documents.every(row => row.tagIds.includes(school.id)));
      assert.ok(docs.every(id => linked("documents",id,school.id)));
      await chooseDocs();
      await press("remove");
      await waitFor(() => app.picker);
      assert.deepEqual(app.picker.existing().sort(),[items[0].group,school.id].sort());
      app.picker.input("לא קיימת");
      assert.ok(app.picker.items.every(i => !i.choice?.create));
      app.picker.input("בי");
      app.picker.choose(school.id);
      assert.match(app.picker.items[0].detail,/4 מסמכים.*4 שיוכים להסרה/);
      app.picker.choose("apply");
      await completed();
      await waitFor(() => last().documents.every(row => !row.tagIds.includes(school.id)));
      assert.ok(docs.every(id => linked("documents",id,items[0].group)));
      console.log("PASS assign and remove document tags; passages and unrelated links are unchanged.");

      // Recheck the storage token after the real picker, without leaking errors into the UI.
      await chooseDocs();
      await press("assign");
      await waitFor(() => app.picker);
      app.picker.choose(observation.id);
      const earlier = readTags(root), other = new TagEdit(earlier);
      other.editTag("במקביל");
      await writeTags(root,earlier.token,other.changes());
      app.picker.choose("apply");
      await completed("failed");
      assert.ok(docs.every(id => !linked("documents",id,observation.id)));
      assert.match(await page.locator("#notice").innerText(),/הפעולה לא הושלמה/);
      assert.doesNotMatch(await page.locator("body").innerText(),/TagError|at Object\.|error:\s|[A-Z]:\\/);
      await press("end");
      await press("tab:passages");
      setInterfaceLocale("en");
      await page.locator('html[lang="en"][dir="ltr"]').waitFor();
      await page.emulateMedia({forcedColors:"active"});
      await key("query").fill("img");
      assert.equal(await page.locator(".passage").count(),1);
      await press("expand:" + ids[4]);
      await visibleFocus(/^row:/);
      await snapshot("16-english-forced-colors");
      assert.equal(await page.locator("img, iframe, a, [onerror]").count(),0);
      console.log("PASS stale picker refuses to save; English high-contrast panel treats text as literal.");

      // Removing the last link preserves the note and highlight until explicitly removed.
      await press("more:" + ids[4]);
      await button("Remove tags…").press("Enter");
      await waitFor(() => app.picker);
      app.picker.choose(items[0].theme);
      app.picker.choose("apply");
      await completed();
      await waitFor(() => !last().passages.find(p => p.id === ids[4]).tagIds.length);
      assert.equal(readTags(root).passages.get(ids[4]).note.text,"הערה פנימית");
      app.inputs.push("");
      await press("note:" + ids[4]);
      await completed();
      await waitFor(() => !last().passages.find(p => p.id === ids[4]).note);
      assert.equal(readTags(root).passages.get(ids[4]).anchor.text,injection);
      const changedFile = path.join(root,filenames[0]);
      await fs.writeFile(changedFile,(await fs.readFile(changedFile,"utf8")).replace(passage,"שינוי בלי הקשר ייחודי"));
      await app.command("show");
      await press("tab:review");
      assert.equal(await button("Approve match").count(),0);
      assert.equal(await key("copy:" + ids[0]).count(),0);
      assert.equal(await button("Reselect").count(),1);
      assert.equal(await button("Skip").count(),1);
      assert.equal(readTags(root).passages.get(ids[0]).anchor.text,passage);
      console.log("PASS last-link and note removal preserve highlights; missing context cannot be approved or copied.");
      assert.deepEqual(problems,[]);
      assert.deepEqual(blocked,[]);
      assert.deepEqual(app.warnings,[]);
    } catch (error) {
      await page.screenshot({path:path.join(process.env.EDITORLM_TEST_REPORT,"integration-failure.png")}).catch(()=>{});
      console.error("Recent actions",app.fixture?.actions.slice(-3),app.warnings);
      console.error("UI",(await page.locator("body").innerText()).slice(0,1800));
      throw error;
    } finally { app.dispose(); await page.close(); }
  });
});
