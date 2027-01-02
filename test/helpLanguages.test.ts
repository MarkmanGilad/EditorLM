import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { agentHostIds, type AgentHost } from "../src/core/agentHosts.js";
import { agentNavigationMessages } from "../src/ui/agentNavigationMessages.js";
import { desktopHelpHtml } from "../src/ui/desktopHelp.js";
import { helpMarkup, helpMessages, helpPanelTitle, helpReportFallback } from "../src/ui/helpMessages.js";
import { helpTopicMessages } from "../src/ui/helpTopicMessages.js";
import { direction, locales, nativeNames, type InterfaceLocale } from "../src/ui/interfaceLocale.js";
import { userGuideTopicsHtml } from "../src/ui/userGuide.js";

const names = { ar: "المساعدة", en: "Help", es: "Ayuda", fr: "Aide", he: "עזרה" };
const images = {base: "guide", csp: "vscode-resource:"};

test("the extension overview has one local destination per language with the correct writing direction", async () => {
  const page = await readFile("resources/guide/extension.md", "utf8");
  const links = [...page.matchAll(/\[([^\]]+)\]\(#help-([a-z]+)\)/g)];
  assert.deepEqual(links.map(link => link[2]), locales);
  for (const locale of locales) {
    assert.ok(page.includes(`[${nativeNames[locale]}](#help-${locale})`));
    const sections = page.split(`<div id="help-${locale}" dir="${direction(locale)}" lang="${locale}">`);
    assert.equal(sections.length, 2);
    const body = sections[1].split("</div>")[0];
    assert.equal(body.match(/^\d\. /gm)?.length, 3);
    assert.match(body, /sources.*work/);
    if (locale !== "he") assert.doesNotMatch(body, /[\u0590-\u05ff]/);
  }
});

test("help strings retain their named arguments, local punctuation and literal provider controls", () => {
  for (const table of [agentNavigationMessages, helpMessages, helpTopicMessages]) {
    for (const [key, row] of Object.entries(table)) {
      const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();
      assert.deepEqual(Object.keys(row).sort(), [...locales].sort(), key);
      for (const lang of locales) {
        const text = row[lang];
        assert.ok(text.trim(), key + "." + lang);
        assert.deepEqual(placeholders(text), placeholders(row.en), key + "." + lang);
        assert.doesNotMatch(text, /[<>`]/, "Messages contain text only");
        if (lang !== "he") assert.doesNotMatch(text, /[\u0590-\u05ff]/);
        if (lang === "es" && text.includes("?")) assert.match(text, /¿[^?]+\?/);
        if (lang === "fr") assert.doesNotMatch(text, /[^\u202f\u00a0][?!]/);
      }
    }
  }
  assert.equal(helpMarkup('<x>"&`a<b`'), '&lt;x&gt;&quot;&amp;<bdi dir="ltr">a&lt;b</bdi>');
});

test("the single English price list has one localized Help label in picker order", () => {
  assert.deepEqual(locales.map(code => helpMessages.priceList[code]),
    ["Price list", "Tarifs en anglais", "Precios en inglés", "الأسعار بالإنجليزية", "מחירון באנגלית"]);
});

test("browser help describes the website picker and matching window without requiring English navigation", () => {
  const evidence = {
    en: ["top of the page","window number","this Help tab","new email"],
    fr: ["haut de la page","numéro de fenêtre","cet onglet d’aide","nouvel e-mail"],
    es: ["parte superior","número de ventana","esta pestaña","otro correo"],
    ar: ["أعلى الصفحة","رقم النافذة","علامة تبويب المساعدة","رسالة جديدة"],
    he: ["בראש הדף","מספר החלון","לשונית העזרה","הודעת מייל חדשה"],
  };
  for (const locale of locales) {
    const [picker, number, tab, retry] = evidence[locale];
    const page = desktopHelpHtml(locale, agentHostIds, images);
    for (const text of [picker, number, tab, retry]) assert.ok(page.includes(text), locale + " " + text);
    assert.doesNotMatch(page, /Send sign-in code|Send a new email|Sign in and connect EditorLM|Connect this account to the app|Sign in with another account|Open the editor again|Continue without enabling OCR/);
    const guidance = [helpTopicMessages.browserText, helpTopicMessages.scansText].map(entry => entry[locale]).join(" ");
    assert.doesNotMatch(guidance, /in English|English account|en anglais|en inglés|باللغة الإنجليزية|באנגלית/);
  }
});

test("all five desktop guides are local, use one native five-way selector and keep Hebrew images scoped", () => {
  for (const locale of locales) {
    const page = desktopHelpHtml(locale, agentHostIds, images);
    const title = names[locale];
    assert.equal(helpPanelTitle(locale), "EditorLM · " + title);
    assert.ok(page.includes(`<html lang="${locale}" dir="${direction(locale)}">`));
    assert.ok(page.includes(`<h1>${title}</h1>`));
    const picker = page.match(/<select id="help-language"[^>]*>[\s\S]*?<\/select>/)?.[0];
    assert.ok(picker);
    assert.match(picker, /aria-label="[^"]+"/);
    assert.deepEqual([...picker.matchAll(/<option value="([a-z]+)"/g)].map(match => match[1]), locales);
    assert.equal(picker.match(/ selected>/g)?.length, 1);
    for (const code of locales) {
      assert.ok(picker.includes(`<option value="${code}" lang="${code}" dir="${direction(code)}"${code === locale ? " selected" : ""}>${nativeNames[code]}</option>`));
    }
    if (locale === "he") {
      assert.match(page, /img-src vscode-resource:;/);
      assert.match(page, /<img src="guide\/workspace.png"/);
    } else {
      assert.doesNotMatch(page, /<img\b|img-src/);
      assert.doesNotMatch(page.replace(picker, ""), /[\u0590-\u05ff]/);
    }
    assert.match(page, /default-src 'none';/);
    assert.doesNotMatch(page, /<input|<form|https?:\/\/|fetch\(|localStorage| style="/);
    const nonce = page.match(/script-src 'nonce-([^']+)'/)![1];
    assert.ok(page.includes(`<style nonce="${nonce}">`) && page.includes(`<script nonce="${nonce}">`));
    const body = page.slice(page.indexOf("<body>"), page.indexOf("<script nonce="));
    assert.doesNotMatch(body, /\{\w+\}|`/);
    for (const label of ["Sign in with ChatGPT", "Use device code", "Trust folder", "Claude.ai Subscription", "Continue in browser",
      "Authorize", "Continue with GitHub", "Approve OCR and connect",
      "Microsoft Azure Document Intelligence", "sources/", "sources/templates/", "work/"]) {
      assert.ok(body.includes(`<bdi dir="ltr">${label}</bdi>`), locale + " · " + label);
    }
    for (const topic of ["start", "workspace", "sources", "agent", "word", "template", "account"]) {
      assert.ok(body.includes(`data-topic="${topic}"`) && body.includes(`data-panel="${topic}"`));
    }
    for (const key of ["readiness", "scans", "scanPermission", "scanProblem", "tagPassage", "tagReturn",
      "firstDocument", "citation", "settings", "browser", "browserProblem"] as const) {
      assert.ok(body.includes(`<h3>${helpTopicMessages[key][locale]}</h3>`), locale + " · " + key);
    }
    for (const host of agentHostIds) {
      const one = desktopHelpHtml(locale, [host]);
      assert.equal(one.match(/data-instructions="/g)?.length, 1);
      assert.match(one, /<li>.*<\/li><li>.*<\/li><li>.*<\/li>/);
      assert.ok(one.includes(helpMessages.noSecrets[locale]));
      assert.ok(one.includes(`id="help-retry-${host}"`));
      assert.equal(one.includes("SessionStart"), host === "claude-code");
      assert.equal(one.includes("Use device code"), host === "codex");
      assert.equal(one.includes("Continue with GitHub"), host === "github-copilot");
    }
    const empty = desktopHelpHtml(locale, []);
    assert.ok(empty.includes(helpMessages.notReady[locale]));
    assert.doesNotMatch(empty, /data-host="|data-instructions="|SessionStart|Sign in with ChatGPT|Continue with GitHub/);
    assert.match(empty, /data-command="open-setup"/);
    const url = "https://example.invalid/support/report?lang=en";
    assert.ok(helpReportFallback(locale, url).includes(direction(locale) === "rtl" ? "\u2066" + url + "\u2069" : url));
  }
  const fallback = desktopHelpHtml('fr" onclick="bad', ["<invalid>" as AgentHost], images);
  assert.match(fallback, /<html lang="en" dir="ltr">/);
  assert.doesNotMatch(fallback, /onclick="bad|<invalid>|<img\b/);
});

test("desktop Help uses the platform's Word route without changing the cloud topic set", () => {
  for (const locale of locales) {
    const win = userGuideTopicsHtml(locale, undefined, "win32", {}, true).panels;
    const mac = userGuideTopicsHtml(locale, undefined, "darwin", {}, true).panels;
    assert.ok(win.includes(helpTopicMessages.wordOpen[locale]));
    assert.ok(!win.includes(helpTopicMessages.wordPrepare[locale]));
    assert.ok(mac.includes(helpTopicMessages.wordPrepare[locale]));
    assert.ok(!mac.includes(helpTopicMessages.wordOpen[locale]));
    const cloud = userGuideTopicsHtml(locale, undefined, "linux").panels;
    assert.doesNotMatch(cloud, /data-page="scans"|data-page="tagDocuments"|data-page="browser"/);
  }
});

test("switching Help language preserves focus, open explanations, the selected assistant and the current step without opening it", () => {
  let state: { host: string; topic: string; step: number; helpResume?: unknown } = {host:"claude-code", topic:"sources", step:2};
  const calls: unknown[] = [];
  let focusCount = 0, scroll = 60;
  const render = (language: InterfaceLocale) => {
    const page = desktopHelpHtml(language, agentHostIds);
    const script = page.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1];
    const details = [{id:"help-hook",open:false},{id:"help-report",open:false}];
    let changed!: (e: {isTrusted: boolean}) => void;
    const picker = {value: language, focus() { focusCount++; }, addEventListener(type: string, callback: typeof changed) {
      assert.equal(type,"change"); changed=callback;
    }};
    const hosts = agentHostIds.map(host=>({dataset:{host}, setAttribute() {}}));
    const cards = agentHostIds.map(host=>({dataset:{instructions:host}, hidden:true}));
    const directory = {hidden:false};
    const steps = ["copy","processing","readiness","scans"].map(page => ({dataset:{page},hidden:false,querySelector:()=>null}));
    const panels = [{dataset:{panel:"sources"}, hidden:true, querySelectorAll:()=>steps}];
    let jump!: () => void;
    const shortcuts = [{dataset:{jump:"sources",page:"scans"},addEventListener(_: string, cb: () => void) {jump=cb;}}];
    const elements: Record<string, unknown> = {
      "[data-host]": hosts, "[data-instructions]": cards, "details[id]": details, "[data-panel]": panels, "[data-jump]": shortcuts,
    };
    runInNewContext(script, {
      acquireVsCodeApi: () => ({getState:()=>state, setState:(next: typeof state)=>{state=next;}, postMessage:(m: unknown)=>calls.push(m)}),
      window: {get scrollY(){return scroll;},scrollTo: (_:number,y:number)=>{scroll=y;}},
      document: {
        documentElement:{lang:language},
        querySelector: (s: string) => s === "#help-language" ? picker : s === "[data-directory]" ? directory : null,
        querySelectorAll: (s: string) => elements[s] ?? [],
      },
    });
    assert.ok(directory.hidden && !panels[0].hidden);
    assert.deepEqual(cards.filter(c=>!c.hidden).map(c=>c.dataset.instructions), ["claude-code"]);
    return {picker, changed, details, steps, jump};
  };
  const fr = render("fr");
  assert.deepEqual(fr.steps.map(s=>s.hidden), [true,true,false,true]);
  fr.jump();
  assert.equal(state.step,3);
  scroll=60;
  fr.changed({isTrusted:true});
  fr.details[0].open=true;
  fr.picker.value="ar";
  fr.changed({isTrusted:false});
  assert.equal(calls.length,0);
  fr.changed({isTrusted:true});
  const ar=render("ar");
  assert.equal(focusCount,1);
  assert.equal(scroll,60);
  assert.deepEqual(ar.steps.map(s=>s.hidden), [true,true,true,false]);
  assert.deepEqual(ar.details.map(d=>d.open),[true,false]);
  assert.equal(state.helpResume,undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{command:"help-language",locale:"ar"}]);
});
