"use strict";
// After compiling, run node test/tagView.browser.cjs with EDITORLM_TEST_PLAYWRIGHT
// pointing to a local Playwright installation. No browser or package downloads.
if (require.main === module) require("../scripts/test-report.cjs").superviseEntry("tag-view-browser");
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const {tagFixture, sample} = require("./tagViewFixture.cjs");
const {withTestBrowser} = require("../scripts/qa-browser.cjs");
const {chromium} = require(process.env.EDITORLM_TEST_PLAYWRIGHT || "playwright");
const report = process.env.EDITORLM_TEST_REPORT;
const origin = "https://tag-panel.test/";
const dark = ":root {--vscode-sideBar-background:#252526;--vscode-sideBar-foreground:#ccc;--vscode-descriptionForeground:#b7b7b7;--vscode-input-background:#3c3c3c;--vscode-textLink-foreground:#75beff;--vscode-input-placeholderForeground:#b4b4b4;--vscode-badge-background:#4d4d4d;--vscode-badge-foreground:#fff;--vscode-editorWarning-foreground:#cca700;--vscode-focusBorder:#007fd4;--vscode-dropdown-background:#3c3c3c;--vscode-button-background:#0e639c;--vscode-button-foreground:#fff;--vscode-button-secondaryBackground:#444;--vscode-errorForeground:#f48771;color-scheme:dark;}";
const light = ":root {--vscode-sideBar-background:#f3f3f3;--vscode-input-background:#fff;--vscode-dropdown-background:#fff;--vscode-sideBarSectionHeader-background:#e7e7e7;--vscode-list-inactiveSelectionBackground:#e4e6f1;color-scheme:light;}";
async function wire(page, fixture, getTheme = () => light) {
  const problems = [], blocked = [];
  page.on("pageerror", error => { problems.push(error.message); console.error("Page exception",error.message); });
  page.on("console", message => { if (message.type()==="error") { problems.push(message.text()); console.error("Browser console",message.text()); } });
  await page.route("**/*",route => {
    const url = route.request().url();
    const leaf = url.slice(origin.length);
    if (url === origin) return route.fulfill({contentType:"text/html; charset=utf-8",body:fixture.webview.html});
    if (url.startsWith(origin) && /^resources\/tagging\/(?:panel\.css|(?:panel|toolbar|rows|results)\.js)$/.test(leaf)) {
      const css = leaf.endsWith(".css");
      return route.fulfill({contentType:css ? "text/css" : "application/javascript",
        body:fs.readFileSync(leaf,"utf8") + (css ? getTheme() : "")});
    }
    blocked.push(url);
    return route.abort();
  });
  await page.exposeFunction("sendToFixture", data => fixture.send(data));
  await page.addInitScript(() => {
    window.acquireVsCodeApi = () => Object.freeze({postMessage:data => window.sendToFixture(data)});
    window.statesSeen = 0;
    window.addEventListener("message", e => { if (["state","passageUpdate"].includes(e.data?.type)) window.statesSeen++; });
  });
  const button = name => page.getByRole("button",{name,exact:true});
  const pick = name => page.locator("#tag-options").getByRole("option",{name,exact:true});
  const key = name => page.locator('[data-key="' + name + '"]');
  const screen = async name => {
    await page.screenshot({path:path.join(report,name + ".png")});
    const overflow = await page.evaluate(() => [...document.querySelectorAll("body,main,.scroll,article,.commands,.wrap,.selection,nav,.read")].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className));
    assert.deepEqual(overflow,[],name);
  };
  const waitFor = async check => {
    for (let i=0;i<150;i++) {
      if (await check()) return;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.fail("Timed out waiting for " + check);
  };
  return {problems, blocked, button, pick, key, screen, waitFor};
}

const run = async browser => {
  const page = await browser.newPage({viewport:{width:280,height:700},serviceWorkers:"block"});
  page.setDefaultTimeout(4200);
  let data = sample("he"), outcome = true, theme = light;
  const fixture = tagFixture({
    file:process.env.EDITORLM_TEST_TAG_BUNDLE,
    state:async () => data,
    perform:async action => {
      if (outcome === "error") throw Error("sensitive exception");
      if (outcome && action.type === "tagPassages" && data.scopeId === "scale") {
        data = {...data,token:"saved-batch",undoBatchFor:data.token};
      }
      if (outcome && action.type === "approve") {
        const item = data.passages.find(row => row.id === action.id);
        item.text = item.review.candidate;
        item.review = undefined;
      }
      return outcome;
    },
    post:async payload => {
      await page.evaluate(value => window.postMessage(value,location.origin),payload);
      return true;
    }
  });
  const {problems, blocked, button, pick, key, screen, waitFor} = await wire(page,fixture,() => theme);
  const refresh = async next => {
    data = next;
    const count = fixture.messages.length;
    fixture.instance.refresh();
    await waitFor(() => fixture.messages.length>count);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  };
  const reload = async (state, style) => {
    theme = style; data = state;
    fixture.close();
    fixture.resolve();
    await page.goto(origin);
    await page.locator("#panel[aria-busy=false]").waitFor();
  };
  try {
    // The same selection survives an interface change. Project text, paths and
    // action identifiers must not acquire direction controls or be translated.
    const mixed = sample();
    const name = "المشروع 42 · Café / נתונים", definition = "Dossier 5 · مسودة (2027)";
    mixed.tags[0] = {...mixed.tags[0], name, definition};
    mixed.documents[0].path = "بيانات/פרק-42.fr.docx";
    mixed.passages[0].location = "00:12:08–00:12:27 · المتحدث 1";
    mixed.passages[0].text = "مثال 12 · Texto (אבג) ٣٤";
    mixed.quickTagName = name;
    const translations = [
      ["en", "ltr", "Tag name", "Tag passage…", "Copy with reference"],
      ["fr", "ltr", "Nom de l’étiquette", "Étiqueter le passage…", "Copier avec la référence"],
      ["es", "ltr", "Nombre de la etiqueta", "Etiquetar fragmento…", "Copiar con referencia"],
      ["ar", "rtl", "اسم الوسم", "وسم المقطع…", "نسخ مع الإحالة"],
      ["he", "rtl", "שם תגית", "תייג קטע…", "העתק עם הפניה"],
    ];
    await reload(mixed,light);
    for (const [locale, dir, placeholder, assign, copy] of translations) {
      await refresh({...mixed,locale,scopeId:"mixed-" + locale});
      assert.deepEqual(await page.evaluate(() => [document.documentElement.lang, document.documentElement.dir]),[locale,dir]);
      assert.equal(await key("name").getAttribute("placeholder"),placeholder);
      await key("name").fill("المش");
      assert.equal(await key("name").evaluate(el=>getComputedStyle(el).direction),"rtl");
      assert.equal(await pick(name).locator("bdi[dir=auto]").textContent(),name);
      assert.equal(await pick(name).getAttribute("title"),"\u2068" + definition + "\u2069");
      await key("name").press("Enter");
      assert.equal(await key("chosen").getAttribute("title"),"\u2068" + name + "\u2069 · \u2068" + definition + "\u2069");
      assert.equal(await key("row:p1").locator(".quote").textContent(),mixed.passages[0].text);
      const file = key("group:source:a").locator(".filename > bdi").first();
      assert.equal(await file.textContent(),"פרק-42.fr.docx");
      assert.equal(await file.getAttribute("dir"),"ltr");
      assert.equal(await file.evaluate(node => {
        const start = node.firstElementChild.getBoundingClientRect();
        const extension = document.createRange();
        extension.selectNodeContents(node.lastChild);
        return extension.getBoundingClientRect().left >= start.right - 1;
      }),true, "The extension follows the name in both reading directions");
      assert.equal(await key("group:source:a").getAttribute("title"),"\u2066\u2068بيانات\u2069/\u2068פרק\u2069-42.fr.docx\u2069");
      assert.equal(await key("row:p1").locator(".location bdi[dir=ltr]").first().textContent(),"00:12:08–00:12:27");
      assert.equal(await key("copy:p1").getAttribute("title"),copy);
      assert.ok((await key("quick").getAttribute("title")).includes("\u2068" + name + "\u2069"));
      await key("multi").click();
      await key("check:p1").check();
      assert.equal(await key("assign").getAttribute("title"),assign);
      await screen("tags-mixed-" + locale);
    }
    assert.equal(fixture.actions.length,0);
    await refresh({...mixed,scopeId:"mixed-he",locale:"fr"});
    assert.equal(await key("chosen").innerText(),name);
    assert.equal(await key("check:p1").isChecked(),true);
    assert.equal(await key("assign").getAttribute("title"),translations[1][3]);
    await key("assign").click();
    await waitFor(()=>fixture.actions.at(-1)?.action.type==="tagPassages");
    assert.deepEqual([...fixture.actions.at(-1).action.ids],["p1"]);
    assert.equal(fixture.actions.length,1);
    await page.locator(".selection").waitFor({state:"detached"});
    console.log("PASS five tag-panel languages, mixed-direction tag names and tooltips, and one explicit selection.");
    await reload(sample("he"),light);
    await screen("01-hebrew-dictionary");
    await key("name").fill("ת");
    assert.deepEqual((await page.locator(".option").allTextContents()).sort(),["תכנון","תצפית","תְּמִיכָה מקצועית"].sort());
    await key("name").fill("תמ");
    assert.deepEqual(await page.locator(".option").allTextContents(),["תְּמִיכָה מקצועית"]);
    await key("name").press("Backspace");
    assert.equal(await page.locator(".option").count(),3);
    await key("name").fill("מקצועית");
    assert.equal(await page.locator(".option").count(),0);
    await key("anywhere").check();
    assert.equal(await page.locator(".option").count(),1);
    await key("initial").selectOption("ש");
    assert.equal(await key("name").inputValue(),"ש");
    await pick("שנת הלימודים הראשונה").click();
    assert.equal(await page.locator(".document").count(),4);
    await button("הצג קטעים ממסמכים אלה").click();
    await key("chosen").click();
    await pick("תְּמִיכָה מקצועית").click();
    assert.equal(await page.locator(".passage").count(),5);
    assert.match(await page.locator(".summary").innerText(), /5 קטעים ב־3 מתוך 4 מסמכים/);
    assert.match(await key("tab:docs").innerText(),/0/);
    await key("row:p4").click();
    await waitFor(()=>fixture.actions.at(-1)?.action.id==="p4");
    await key("expand:p4").click();
    await screen("02-hebrew-reading");
    await key("next").click();
    await waitFor(()=>fixture.actions.at(-1)?.action.id==="p5");
    assert(await key("next").isDisabled());
    await key("prev").click();
    await waitFor(()=>fixture.actions.at(-1)?.action.id==="p4");
    await key("copy:p4").click();
    await waitFor(()=>fixture.actions.at(-1)?.action.type==="copy");
    assert.equal(fixture.actions.at(-1).action.id,"p4");
    await page.locator(".scopes .chip").first().click();
    assert.equal(await page.locator(".passage").count(),6);
    await key("query").fill("תמיכה   מקצועית");
    assert.equal(await page.locator(".passage").count(),1);
    assert(await key("row:p4").isVisible());
    await key("query").fill("");
    await key("multi").click();
    for (const id of ["p1","p2","p3","p4","p5"]) await key("check:" + id).check();
    await key("row:p6").click();
    assert.equal(await page.locator(".passage input:checked").count(),5);
    await key("query").fill("תמיכה");
    await screen("03-hebrew-hidden-selection");
    assert.match(await page.locator(".selection strong").innerText(),/5 קטעים נבחרו מתוך 3 מסמכים/);
    assert.match(await page.locator(".selection .warning").innerText(),/^4 מוסתרים/);
    assert(await key("assign").isDisabled());
    await button("הצג את הנבחרים").click();
    assert.equal(await page.locator(".passage input:checked").count(),5);
    assert(await key("assign").isEnabled());
    outcome = false;
    await key("assign").click();
    await waitFor(()=>fixture.actions.at(-1)?.action.type==="tagPassages");
    assert.deepEqual([...fixture.actions.at(-1).action.ids],["p1","p2","p3","p4","p5"]);
    assert.equal(await page.locator(".passage input:checked").count(),5);
    outcome = true;
    await key("assign").click();
    await page.locator(".selection").waitFor({state:"detached"});
    assert.equal(await key("query").inputValue(),"תמיכה");
    await key("query").fill("");
    await key("tab:review").click();
    await page.locator(".comparison").waitFor();
    assert.equal(await page.locator(".comparison mark").count(),1);
    assert.equal(await key("copy:review1").count(),0);
    await screen("04-hebrew-review");
    await button("אשר שיוך").click();
    await waitFor(()=>fixture.actions.at(-1)?.action.type==="approve");
    await key("row:review2").waitFor();
    await button("דלג").click();
    await key("query").waitFor();

    await reload(sample(),dark);
    await key("name").fill("PRof");
    await key("name").press("Enter");
    await key("row:p1").focus();
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.row),"p2");
    await page.keyboard.press("Enter");
    await waitFor(()=>fixture.actions.at(-1)?.action.id==="p2");
    await key("filters").click();
    await key("agents").check();
    await key("row:agent").waitFor();
    await key("filters").click();
    await key("back").click();
    await screen("05-english-dark");
    await key("multi").click();
    await key("row:p1").focus();
    await page.keyboard.press("Space");
    assert(await key("check:p1").isChecked());
    await key("tab:docs").click();
    await button("Clear and continue").waitFor();
    await button("Dismiss").click();
    assert(await key("check:p1").isChecked());
    outcome = "error";
    await key("copy:p1").click();
    await page.locator("#notice").getByText(/Copy failed/).waitFor();
    assert(!(await page.locator("body").textContent()).includes("sensitive exception"));
    assert(await key("check:p1").isChecked());
    outcome = true;
    await refresh({...sample(), scopeId:"second", token:"second-scope"});
    assert.equal(await page.locator(".selection").count(),0);
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.key),undefined);
    await key("name").waitFor();
    const next = sample();
    next.tags[0].name="<img onerror='throw 1' src='https://example.invalid'>" + "Long".repeat(28);
    next.passages[0].text = "<script>throw 1</script>";
    await refresh({...next, scopeId:"untrusted"});
    await pick(next.tags[0].name).click();
    assert.equal(await page.locator("img").count(),0);
    assert((await key("row:p1").textContent()).includes("<script>throw 1</script>"));
    await page.setViewportSize({width:180,height:540});
    await page.emulateMedia({forcedColors:"active"});
    await screen("06-contrast-narrow");
    await page.emulateMedia({forcedColors:"none"});
    await page.setViewportSize({width:280,height:640});
    await reload({...sample("he"),tags:[],documents:[],passages:[]},light);
    await screen("07-hebrew-empty");
    await refresh({...sample(),scopeId:"failed",error:"Project data unavailable"});
    await page.getByText("Project data unavailable").waitFor();
    assert.equal(await page.locator(".results").count(),0);
    await page.setViewportSize({width:280,height:760});
    await reload(sample("he"),light);
    await page.evaluate(()=>{document.documentElement.style.zoom = "2";});
    await key("name").fill("תמ");
    await key("name").press("Enter");
    await key("row:p1").focus();
    await screen("08-zoom-200");
    await page.evaluate(()=>{document.documentElement.style.zoom = "";});
    await refresh({...sample(),scopeId:"batch-documents",token:"documents"});
    await pick("First year").click();
    await key("multi").click();
    await key("check:a").check();
    await key("check:d").check();
    await key("row:b").click();
    await waitFor(()=>fixture.actions.at(-1)?.action.type==="openDocument");
    await key("remove").click();
    await waitFor(()=>fixture.actions.at(-1)?.action.type==="untagDocuments");
    assert.deepEqual([...fixture.actions.at(-1).action.ids],["a","d"]);
    await page.locator(".selection").waitFor({state:"detached"});
    await refresh({...sample(),scopeId:"open",token:"open", quickTagName:"Planning"});
    await key("quick").click();
    await waitFor(()=>fixture.actions.at(-1)?.action.type==="quickTag");
    await key("filters").click();
    await key("kind").selectOption("uncertain");
    assert.equal(await key("copy:uncertain").count(),0);
    assert.equal(await key("row:uncertain").count(),1);
    await key("kind").selectOption("text");
    await key("notes").check();
    assert.deepEqual(await page.locator(".passage .read").evaluateAll(rows=>rows.map(n=>n.dataset.row)),["p1","private"]);
    await key("multi").click();
    await key("check:private").check();
    await key("check:p1").check();
    await key("query").fill("mentor");
    await button("Deselect hidden").click();
    assert.equal(await page.locator(".passage input:checked").count(),1);
    assert(await key("assign").isEnabled());
    await key("assign").click();
    await waitFor(()=>fixture.actions.at(-1)?.action.type==="tagPassages");
    assert.deepEqual([...fixture.actions.at(-1).action.ids],["p1"]);
    await page.locator(".selection").waitFor({state:"detached"});
    // A focus request never selects rows for writing, even with recycled IDs.
    const show = async target => {
      await fixture.instance.show(target);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    };
    const first = fixture.actions.length;
    await refresh({...sample(),scopeId:"focus",token:"focus"});
    await show({documentIds:[]});
    assert.equal(await page.locator(".passage").count(),0);
    await show({documentIds:["a","b","a"]});
    assert.equal(await page.locator(".passage").count(),4);
    await key("query").fill("mentor");
    await button("Clear filters").click();
    assert.equal(await page.locator(".passage").count(),4);
    await show({passageId:"p4"});
    assert.equal(await key("row:p4").getAttribute("aria-current"),"true");
    assert.equal(await page.locator(".selection").count(),0);
    await show({review:true});
    assert.equal(await page.locator(".comparison").count(),1);
    assert.equal(fixture.actions.length,first);
    await refresh({...sample(),scopeId:"batch-document-view",token:"batch-document-view"});
    await pick("First year").click();
    await key("multi").click();
    for (const id of ["a","c"]) await key("check:" + id).check();
    await key("assign").click();
    await page.locator("#notice").getByRole("button",{name:"Show passages from these documents"}).click();
    await key("row:p4").waitFor();
    assert.equal(await key("row:p3").count(),0);
    assert.equal(await key("row:p6").count(),0);
    assert.equal(await page.locator(".selection").count(),0);
    await refresh({...sample(),scopeId:"late-verification",token:"late"});
    await pick("Professional support").click();
    await key("multi").click();
    await key("check:p3").check();
    await key("check:p4").check();
    await key("group:source:b").click();
    assert(await key("assign").isDisabled());
    await button("Show selected").click();
    assert(await key("assign").isEnabled());
    await button("Back to results").click();
    assert.equal(await key("group:source:b").getAttribute("aria-expanded"),"false");
    await button("Show selected").click();
    const nextState = {...sample(),scopeId:"late-verification",token:"late-2"};
    nextState.documents[1].issue = "Cannot verify";
    await refresh(nextState);
    assert.equal(await key("row:p3").count(),0);
    assert.match(await page.locator("#notice").innerText(),/One changed or unavailable item was deselected/);
    assert(await key("assign").isEnabled());
    assert(await key("check:p4").isChecked());
    await key("assign").click();
    await page.locator(".selection").waitFor({state:"detached"});
    assert.deepEqual([...fixture.actions.at(-1).action.ids],["p4"]);
    assert.equal(fixture.actions.at(-1).token,"late-2");

    // A temporarily filtered row remains checked. A note edit, deletion,
    // reassignment, disputed match, anchor change or new file version does not.
    const beforeChecks = fixture.actions.length;
    const checkState = token => ({...sample(),scopeId:"check-refresh",token});
    await refresh(checkState("initial"));
    await key("all").click();
    await key("multi").click();
    for (const id of ["p1","p2","p3","p4","p5","p6","private"]) await key("check:" + id).check();
    await key("query").fill("mentor");
    const changed = checkState("changed"), find = id => changed.passages.find(item => item.id === id);
    find("p1").note = "New note";
    changed.passages = changed.passages.filter(item => item.id !== "p2");
    find("p3").documentId = "a";
    find("p4").review = {reason:"Please confirm"};
    find("p5").selectionKey = "different anchor";
    changed.documents.find(d => d.id === "e").selectionKey = "different file";
    find("private").tagIds = ["school"];
    await refresh(changed);
    assert.match(await page.locator("#notice").innerText(),/6 changed or unavailable items were deselected/);
    assert(!(await key("check:p1").isChecked()));
    assert(await key("assign").isDisabled());
    await screen("17-filtered-refresh");
    await button("Show selected").click();
    assert.equal(await page.locator(".passage").count(),1);
    assert(await key("check:private").isChecked());
    // Restoring the old IDs and their original content must not reselect them.
    await refresh(checkState("reappeared"));
    assert.equal(await page.locator(".passage").count(),1);
    await button("Back to results").click();
    await key("query").fill("");
    assert.equal(await page.locator("article :checked").count(),1);
    assert(await key("check:private").isChecked());
    await key("query").fill("mentor");
    await button("Show selected").click();
    const empty = checkState("gone");
    empty.passages = empty.passages.filter(item => item.id !== "private");
    await refresh(empty);
    assert.equal(await key("query").inputValue(),"mentor");
    assert.equal(await page.locator("article :checked").count(),0);
    assert.equal(await key("assign").count(),0);
    assert.equal(fixture.actions.length,beforeChecks);

    await refresh({...sample(),scopeId:"document-refresh",token:"before"});
    await pick("First year").click();
    await key("multi").click();
    for (const id of ["a","b","c","d"]) await key("check:" + id).check();
    const replacements = {...sample(),scopeId:"document-refresh",token:"after"};
    replacements.documents[0].path = "Different.docx";
    replacements.documents[1].selectionKey = "replaced";
    replacements.documents[2].tagIds.push("school");
    replacements.documents = replacements.documents.filter(doc => doc.id !== "d");
    await refresh(replacements);
    assert.match(await page.locator("#notice").innerText(),/3 changed or unavailable items were deselected/);
    assert(await key("check:c").isChecked());
    assert.equal(await page.locator("article :checked").count(),1);
    await key("assign").click();
    await page.locator(".selection").waitFor({state:"detached"});
    assert.deepEqual([...fixture.actions.at(-1).action.ids],["c"]);
    assert.equal(fixture.actions.at(-1).token,"after");
    await refresh({...sample(),scopeId:"keyboard",token:"keyboard"});
    await key("name").focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await key("tab:docs").waitFor();
    assert.equal(await key("tab:docs").getAttribute("aria-pressed"),"true");
    await key("chosen").click();
    await key("name").press("Escape");
    assert.equal(await key("chosen").innerText(),"First year");
    const add = {...sample(),scopeId:"keyboard",token:"updated-tag"};
    add.tags.push({id:"new",name:"Zed",definition:"Last",color:"#228811"});
    await refresh(add);
    await key("chosen").click();
    await key("initial").selectOption("z");
    assert.equal(await page.locator(".option").innerText(),"Zed");
    await refresh({...sample(),scopeId:"keyboard",token:"undo-tag"});
    assert.equal(await key("initial").locator('option[value="z"]').count(),0);
    // Keep all matching data available, but only materialize one page of rows.
    const scale = sample("he");
    scale.scopeId = "scale";
    while (scale.tags.length < 500) {
      const n = scale.tags.length;
      scale.tags.push({...scale.tags[0],id:"tag-" + n,name:(n % 2 ? "תמיכה באביב " : "תצפית מסכמת ") + n});
    }
    scale.documents = Array.from({length:100},(_,i)=>({id:"d"+i,selectionKey:"doc-"+i,path:"מחברת "+i+".md",tagIds:["year"]}));
    scale.currentDocumentId = "d0";
    scale.passages = Array.from({length:10000},(_,i) => {
      const text = "קטע " + i + " · תמיכה\nמקצועית" + (i%5 ? "" : " בכיתה") + " · 10:53";
      return {...scale.passages[0],id:"r"+i, selectionKey:"anchor-"+i, documentId:"d"+(i<1000?0:1+Math.floor((i-1000)*99/9000)),
        location:"שורה "+(i+1), note:"", text, searchUnits:[text], tagIds:i%2 ? ["support"] : ["support","school"]};
    });
    const started = performance.now();
    await refresh(scale);
    await key("row:r0").waitFor();
    const loadMs = Math.round(performance.now()-started);
    const timings = await page.evaluate(async () => {
      const field = name => document.querySelector('[data-key="'+name+'"]');
      const frame = () => new Promise(resolve=>requestAnimationFrame(resolve));
      const change = (name,value) => {
        const input=field(name);
        input.value = value;
        input.dispatchEvent(new InputEvent("input",{bubbles:true}));
      };
      const sample = async action => {
        const start = performance.now();
        action();
        await frame();
        // Force layout, then let the browser paint before measuring.
        document.querySelector(".results").getBoundingClientRect();
        await frame();
        return Math.round((performance.now()-start)*10)/10;
      };
      const names = [], tags = [], text = [];
      for (let i=0;i<24;i++) {
        names.push(await sample(()=>change("name",["ת","תמ","ת",""][i%4])));
        if (document.querySelectorAll(".passage").length !== 36) throw Error("Name search changed the passage list");
      }
      for (let i=0;i<24;i++) {
        if (i) field("chosen").click();
        await frame();
        tags.push(await sample(()=>document.querySelectorAll(".option")[i%2 ? 0 : 2].click()));
        if (!field("tab:passages").textContent.includes(i%2 ? "10000" : "5000")) throw Error("Passage count lost");
      }
      for (let i=0;i<24;i++) {
        text.push(await sample(()=>change("query",i%2?"":"תמיכה  מקצועית בכיתה")));
        if (!field("tab:passages").textContent.includes(i%2 ? "10000" : "2000")) throw Error("Incorrect content count");
      }
      return {names, tags, text, heapBytes:performance.memory?.usedJSHeapSize};
    });
    const p95 = list => [...list].sort((a,b)=>a-b)[Math.ceil(list.length*.95)-1];
    const stats = {loadMs, nameP95:p95(timings.names), tagP95:p95(timings.tags), textP95:p95(timings.text)};
    console.log("Synthetic view, 500 tags, 100 documents, 10,000 passages, 24 samples each (ms)",stats);
    fs.writeFileSync(path.join(report,"tag-view-timings.json"),JSON.stringify({stats,timings},null,2));
    await key("row:r0").focus();
    await page.keyboard.press("End");
    await key("row:r9999").waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.row),"r9999");
    await page.keyboard.press("Home");
    await key("row:r0").waitFor();
    await key("filters").click();
    await button("המסמך הפתוח").click();
    assert.match(await key("tab:passages").innerText(),/1000/);
    assert.equal(await page.locator(".passage").count(),36);
    await screen("09-thousand-passages");
    await key("multi").click();
    await key("check:r24").check();
    await key("row:r25").focus();
    await page.keyboard.press("Space");
    const scrollTop = () => page.locator(".scroll").evaluate(el=>el.scrollTop);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const top = await scrollTop(), oldState = await page.evaluate(()=>window.statesSeen);
    assert(top>300);
    fixture.visible(false); fixture.visible(true);
    await page.waitForFunction(n=>window.statesSeen>n,oldState,{timeout:12000});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const restored = await scrollTop();
    console.log("Scroll after reopening", {top,restored});
    assert(Math.abs(restored-top)<2);
    assert(await key("check:r24").isChecked() && await key("check:r25").isChecked());
    const beforeApply = await page.evaluate(()=>window.statesSeen);
    await key("assign").click();
    await page.locator(".selection").waitFor({state:"detached"});
    await page.waitForFunction(n=>window.statesSeen>n,beforeApply,{timeout:12000});
    const applied = await scrollTop();
    console.log("Scroll after applying", {top,applied});
    assert(Math.abs(applied-top)<2);
    assert.deepEqual([...fixture.actions.at(-1).action.ids],["r24","r25"]);
    await screen("10-scroll-after-batch");
    // Update one visible row, then simulate a dropped delivery. A retained view
    // cannot combine a new partial message with an older copy of the list.
    const revised = (id,text) => ({...data,token:text,passages:data.passages.map(row =>
      row.id === id ? {...row,text,searchUnits:[text]} : row)});
    const batchUndo = page.locator("#notice").getByRole("button",{name:"בטל תיוג",exact:true});
    assert.equal(await batchUndo.count(),1);
    assert(await batchUndo.isEnabled());
    await refresh({...revised("r23","עדכון בחלון אחר"),undoBatchFor:undefined});
    assert.equal(await batchUndo.count(),0);
    await key("multi").click();
    await key("check:r24").check();
    await key("check:r25").check();
    const sent = fixture.actions.length;
    await key("assign").evaluate(control => { window.oldAssign = control; });
    const refreshStart = performance.now();
    await refresh(revised("r24","שינוי יחיד"));
    console.log("Checked selection, one changed passage out of 10,000 (ms)",Math.round(performance.now() - refreshStart));
    assert(!await key("check:r24").isChecked());
    assert(await key("check:r25").isChecked());
    assert.match(await page.locator("#notice").innerText(),/הוסר מהבחירה/);
    await screen("18-partial-refresh");
    await page.evaluate(() => window.oldAssign.click());
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    assert.equal(fixture.actions.length,sent);
    const patch = fixture.messages.at(-1);
    assert.equal(patch.type,"passageUpdate");
    assert.equal(patch.state.passages.length,1);
    assert.match(await key("row:r24").innerText(),/שינוי יחיד/);
    assert.match(await key("tab:passages").innerText(),/1000/);
    await page.evaluate(m => window.postMessage(m,location.origin),{...patch,base:-1});
    await waitFor(() => fixture.messages.at(-1).type === "state");
    await key("row:r24").waitFor();
    assert.match(await key("row:r24").innerText(),/שינוי יחיד/);
    assert.match(await key("tab:passages").innerText(),/1000/);
    assert(!await key("check:r24").isChecked());
    assert(await key("check:r25").isChecked());
    await key("assign").click();
    await page.locator(".selection").waitFor({state:"detached"});
    assert.deepEqual([...fixture.actions.at(-1).action.ids],["r25"]);
    assert.equal(fixture.actions.at(-1).token,"שינוי יחיד");

    // The Explorer split after returning from a document can be only 118 CSS px.
    // Move just the main scroll area. Hit-test the real target so a covering
    // heading or a second scrollbar cannot silently pass as a visible control.
    const hit = async (control, center = false) => {
      const result = await control.evaluate((el, center) => {
        const pane = el.closest(".scroll");
        if (center && pane) {
          const frame = pane.getBoundingClientRect(), rect = el.getBoundingClientRect();
          pane.scrollTop += (rect.top + rect.bottom - frame.top - frame.bottom) / 2;
        }
        const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
        let exposed = 0;
        for (let row = Math.ceil(r.top); row < Math.floor(r.bottom); row++)
          if (el.contains(document.elementFromPoint(x,row + .5))) exposed++;
        return {x,y,exposed,control:el.dataset.key || el.title,center:el.contains(document.elementFromPoint(x,y))};
      },center);
      assert(result.center && result.exposed >= 12, JSON.stringify(result));
      return result;
    };
    for (const locale of ["he","en"]) {
      const he = locale === "he", test = sample(locale);
      test.passages = test.passages.filter(row => ["p1","p3","p4"].includes(row.id));
      test.documents[0].path = he ? "בדיקת חזרה.docx" : "Return.docx";
      Object.assign(test.passages[0], {location:he ? "פסקה 2" : "Paragraph 2",text:he ? "ליווי שבועי" : "Weekly support"});
      await page.setViewportSize({width:299,height:118});
      await reload(test,dark);
      await key("all").click();
      await key("row:p1").click();
      await key("back").waitFor();
      await page.locator("#panel[aria-busy=false]").waitFor();
      await key("back").click();
      for (const action of ["expand","copy","note","original","more"]) await hit(key(action + ":p1"));
      await hit(page.locator(".result-group > .group").first());
      await screen("11-short-active-" + locale);
      await key("multi").click();
      await key("check:p1").check();
      await hit(key("tab:docs"),true);
      const previous = await scrollTop();
      await key("tab:docs").click();
      const dismiss = button(he ? "סגור" : "Dismiss");
      await hit(dismiss);
      await hit(key("assign"));
      await hit(key("remove"));
      await screen("11-short-warning-" + locale);
      await dismiss.click();
      assert(previous > 0 && Math.abs(await scrollTop() - previous) < 2);
      await key("tab:docs").press("Enter");
      assert(await dismiss.evaluate(el => el === document.activeElement && el.matches(":focus-visible")));
      await hit(dismiss);
      await screen("11-short-keyboard-" + locale);
      await page.keyboard.press("Escape");
      assert(await key("tab:docs").evaluate(el => el === document.activeElement));
      await hit(key("tab:docs"));
      assert(await key("check:p1").isChecked());
      await key("tab:docs").click();
      const target = await hit(key("check:p3"),true);
      console.log("Second checkbox under switch warning",locale,target);
      await screen("12-short-target-" + locale);
      await page.mouse.click(target.x,target.y);
      assert(await key("check:p3").isChecked());
      assert(await key("check:p1").isChecked());
      await dismiss.click();
      await key("filters").click();
      await key("notes").check();
      await key("tab:docs").click();
      const show = button(he ? "הצג את הנבחרים" : "Show selected");
      const drop = button(he ? "הסר מהבחירה את המוסתרים" : "Deselect hidden");
      assert(await key("assign").isDisabled() && await key("remove").isDisabled());
      await hit(show);
      await hit(drop);
      await hit(dismiss);
      await hit(button(he ? "נקה בחירה והמשך" : "Clear and continue"));
      const scrollers = await page.evaluate(() => [...document.querySelectorAll("body *")].filter(node =>
        /^(auto|scroll)$/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1).map(node => node.className));
      assert.deepEqual(scrollers,["scroll"]);
      await screen("13-short-hidden-" + locale);
      await key("end").focus();
      await page.keyboard.press("Tab");
      assert(await show.evaluate(el => el === document.activeElement));
      await page.keyboard.press("Enter");
      assert.equal(await page.locator("article :checked").count(),2);
      await page.keyboard.press("Escape");
      assert.equal(await page.locator("#notice > *").count(),0);
      await button(he ? "חזרה לתוצאות" : "Back to results").click();
      await drop.click();
      assert(await key("assign").isEnabled());
      await hit(key("end"));
      await key("end").focus();
      await page.setViewportSize({width:180,height:82});
      await page.locator(".scroll > .selection").waitFor();
      assert(await key("end").evaluate(el => el === document.activeElement));
      await hit(key("end"),true);
      await page.setViewportSize({width:340,height:620});
      await page.locator("body > #notice").waitFor({state:"attached"});
      assert(await key("check:p1").isChecked());
      assert(await page.locator("#panel > nav").isVisible());
      await key("end").click();
      assert.equal(await page.locator(".selection").count(),0);
    }
    assert.deepEqual(problems,[]);
    assert.deepEqual(blocked,[]);
    console.log("PASS Hebrew and English, keyboard, review, counts, filters, selected items, cancellation, cross-project isolation, text escaping, dark and light themes and forced colors.");
  } catch (e) {
    await page.screenshot({path:path.join(report,"failure.png")}).catch(()=>{});
    console.error("Recent fixture actions:",JSON.stringify(fixture.actions.slice(-4)));
    console.error("Last fixture UI:",(await page.locator("body").innerText()).slice(0,1700));
    throw e;
  } finally {
    fixture.instance.dispose();
    await page.close();
  }
};

module.exports = {wire, origin};
if (require.main === module) withTestBrowser(chromium,run).catch(error => { console.error(error); process.exitCode = 1; });
