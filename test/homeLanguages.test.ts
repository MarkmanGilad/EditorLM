import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import type { EditorLmAllowanceSnapshot } from "../src/gateway/accountSnapshot.js";
import { sourceFeedbackTooltip, summarizeSourceFeedback, type SourceFeedback } from "../src/sources/sourceReadinessFeedback.js";
import { accountMessages, accountPlanStatus, accountText } from "../src/ui/accountMessages.js";
import { accountPageHtml } from "../src/ui/accountPage.js";
import { homeLanguageScript } from "../src/ui/homeLanguage.js";
import { homeMessages, homeText } from "../src/ui/homeMessages.js";
import { initializationWaitHtml } from "../src/ui/initializationWait.js";
import { installationCopy, installationMessages } from "../src/ui/installationMessages.js";
import { direction, locales, nativeNames, type InterfaceLocale, type MessageTable } from "../src/ui/interfaceLocale.js";
import { getEditorLmPanelHtml, getPanelData, getPanelLayoutKey, getPanelLoadErrorHtml, panelAmount, updateProgressText } from "../src/ui/panel.js";
import { attentionText, panelMessages, panelText } from "../src/ui/panelMessages.js";
import { SignInFormController } from "../src/ui/signInForm.js";
import { sourceActionMessages } from "../src/ui/sourceActionMessages.js";
import { failureMessages, sourceFailureMessage, sourceMessages, sourceText } from "../src/ui/sourceMessages.js";
import { usageReviewHtml } from "../src/ui/usageReview.js";
import { getWelcomeHtml } from "../src/ui/welcome.js";

const displayOrder = ["en", "fr", "es", "ar", "he"] as const;

test("opening, installation, account and source messages cover all languages with the same named arguments", () => {
  const tables: MessageTable[] = [homeMessages, installationMessages, accountMessages, panelMessages, sourceMessages,
    failureMessages, sourceActionMessages];
  const parameters = (value: string) => (value.match(/\{[a-z]\w*\}/gi) ?? []).sort();
  for (const table of tables) for (const [key, row] of Object.entries(table)) {
    assert.deepEqual(Object.keys(row).sort(), [...displayOrder].sort(), key);
    for (const locale of locales) {
      const label = key + " / " + locale;
      assert.ok(row[locale].trim(), label);
      assert.deepEqual(parameters(row[locale]), parameters(row.en), label);
      assert.doesNotMatch(row[locale], /[<>]/, label);
      if (locale !== "he") assert.doesNotMatch(row[locale], /[\u0590-\u05ff]/, label);
    }
  }
});

function checkDocument(html: string, locale: InterfaceLocale, selector = false) {
  assert.ok(html.includes('<html lang="' + locale + '" dir="' + direction(locale) + '">'));
  assert.match(html, /default-src 'none'/);
  if (selector) {
    const selects = html.match(/<select id="interface-language"[^>]*>.*?<\/select>/gs) ?? [];
    assert.equal(selects.length, 1);
    assert.match(selects[0], /aria-label="[^"]+"/);
    const options = [...selects[0].matchAll(/<option value="([a-z]+)" lang="\1" dir="(ltr|rtl)"( selected)?>([^<]+)<\/option>/g)];
    assert.deepEqual(options.map(o => o.slice(1)), displayOrder.map(code =>
      [code, direction(code), code === locale ? " selected" : undefined, nativeNames[code]]));
  }
  if (locale !== "he") {
    // Native option labels and the shared cloud warning function are multilingual.
    const markup = html.replace(/<select\b.*?<\/select>|<script\b.*?<\/script>/gs, "");
    assert.doesNotMatch(markup, /[\u0590-\u05ff]/);
  }
}

test("a missing or invalid choice always starts in English, with the same selector order as RTL windows", () => {
  for (const interfaceLocale of [undefined, "", "he-IL", "fr-FR", "xx", "__proto__"]) {
    const state = { initialized: false, workspaceOpen: false, accountState: "signed-out" as const, interfaceLocale };
    checkDocument(getWelcomeHtml(state), "en", true);
    checkDocument(getEditorLmPanelHtml(state), "en", true);
    checkDocument(accountPageHtml(interfaceLocale ?? ""), "en");
    checkDocument(initializationWaitHtml(interfaceLocale ?? ""), "en");
  }
});

test("sign-in guidance follows the browser flow and the localized OCR section in My Account", () => {
  const labels = {
    en: ["window number","browser","OCR processing approval"],
    fr: ["numéro de fenêtre","navigateur","Autorisation du traitement par OCR"],
    es: ["número de ventana","navegador","Autorización del procesamiento por OCR"],
    ar: ["رقم النافذة","المتصفّح","الموافقة على معالجة النصوص بالتعرّف الضوئي على الحروف (OCR)"],
    he: ["מספר החלון","דפדפן","אישור עיבוד OCR"],
  };
  for (const locale of locales) {
    const [windowNumber, browser, ocr] = labels[locale];
    const hint = homeText(locale, "websiteHint"), account = accountText(locale, "browser");
    assert.ok(hint.includes(windowNumber) && hint.includes(browser), locale);
    assert.ok(account.includes(browser) && account.includes("EditorLM"), locale);
    assert.doesNotMatch(hint + account, /Send sign-in code|Confirm in EditorLM|in English|en anglais|en inglés|باللغة الإنجليزية|באנגלית/);
    for (const text of [sourceActionMessages.ocrApproval[locale], sourceFailureMessage(locale, "azure_ocr_consent_required")]) {
      assert.ok(text.includes(accountText(locale, "myAccount")) && text.includes(ocr), locale);
    }
  }
});

test("both entry points render account states, guidance, trust gates and safe recovery in each direction", () => {
  for (const locale of locales) {
    const state = { workspaceOpen: true, initialized: false, interfaceLocale: locale };
    for (const accountState of ["active", "signed-out", "invited", "suspended", "deleted", "closing", "missing", "unavailable", "unconfigured"] as const) {
      const welcome = getWelcomeHtml({ ...state, accountState }, 61);
      const panel = getEditorLmPanelHtml({ ...state, accountState }, 62);
      checkDocument(welcome, locale, true);
      checkDocument(panel, locale, true);
      if (accountState === "signed-out") for (const page of [welcome, panel]) {
        assert.ok(page.includes(homeText(locale, "signIn")));
        assert.ok(page.includes(homeText(locale, "websiteHint")));
        assert.doesNotMatch(page, /type="(?:password|email)"/);
      }
    }
    const trust = getWelcomeHtml({ ...state, accountState: "active", workspaceTrusted: false });
    assert.ok(trust.includes(homeText(locale, "trustPending")));
    assert.match(trust, /data-command="open-setup" disabled/);
    const account = accountPageHtml(locale, true);
    checkDocument(account, locale);
    assert.ok(account.includes(accountText(locale, "browser")));
    assert.match(account, /data-action="sign-out" class="danger" disabled/);
    assert.doesNotMatch(account, /data-action="admin-dashboard"/);
    assert.match(accountPageHtml(locale, false, true), /data-action="admin-dashboard"/);
    checkDocument(initializationWaitHtml(locale), locale);
    const failed = getPanelLoadErrorHtml(locale);
    checkDocument(failed, locale);
    assert.ok(failed.includes(panelText(locale, "loadFailed")));
    assert.match(failed, /command:workbench.action.reloadWindow/);
    assert.doesNotMatch(failed, /<script/);
  }
});

test("language replacement preserves the reviewed consent text and never remembers a decision", () => {
  const keys = new Set<string>();
  for (const locale of locales) {
    const state = { interfaceLocale: locale, accountState: "active" as const, initialized: false, usageConsentAccepted: false };
    const review = usageReviewHtml(locale);
    const panel = { ...state, reviewUsageInPlace: true };
    keys.add(getPanelLayoutKey(panel, 1));
    for (const page of [getEditorLmPanelHtml(panel, 41), getWelcomeHtml({ ...state, workspaceOpen: true }, 42)]) {
      checkDocument(page, locale, true);
      assert.ok(page.includes(review));
      assert.equal(page.match(/type="checkbox"/g)?.length, 2);
      assert.doesNotMatch(page, /<input[^>]+ checked/);
      assert.match(page, /data-command="accept-usage-consent" disabled/);
    }
    assert.ok(review.includes(homeText(locale, "usageHeading")));
    assert.ok(review.includes(homeText(locale, "acceptUsage")));
    const conditions = (html: string) => html.match(/<div lang="en" dir="ltr">([\s\S]*?)<\/div>/)?.[1];
    assert.ok(conditions(review)?.includes("Allow EditorLM's local tools"));
    assert.equal(conditions(review), conditions(usageReviewHtml("en")));
    if (locale !== "en") {
      assert.ok(review.includes(homeText(locale, "reviewEnglish")));
      assert.equal(installationCopy(locale).approval, installationCopy("en").approval);
    }
  }
  assert.equal(keys.size, locales.length);
});

test("a trusted language change sends just the current document and returns focus to the selector", () => {
  let change!: (event: { isTrusted: boolean }) => void;
  let state: Record<string, unknown> = { disclosures: ["account"], oldChoice: true };
  let focus = 0;
  const sent: unknown[] = [];
  const select = { value: "ar", focus() { focus++; }, addEventListener(_: string, cb: typeof change) { change = cb; } };
  const inputs = [{ checked: true }, { checked: true }], buttons = [{ disabled: false }, { disabled: false }];
  const controls: Record<string, unknown[]> = {
    "select#interface-language": [select], "#usage-review input": inputs, "#usage-review button, #install-approve": buttons,
  };
  const mount = (lang: string, documentId: number) => runInNewContext(homeLanguageScript(documentId), {
    document: { documentElement: { lang }, querySelectorAll: (query: string) => controls[query] },
    vscode: { postMessage: (data: unknown) => sent.push({ ...data as object }), getState: () => state,
      setState: (next: Record<string, unknown>) => { state = { ...next }; } },
  });
  mount("ar", 37);
  change({ isTrusted: true });
  select.value = "es";
  change({ isTrusted: false });
  assert.equal(sent.length, 0);
  assert.ok(inputs.every(input => input.checked));
  change({ isTrusted: true });
  assert.deepEqual(sent, [{ command: "interface-language", language: "es", documentId: 37 }]);
  assert.ok(inputs.every(input => !input.checked));
  assert.ok(buttons.every(button => button.disabled));
  assert.deepEqual(state, { disclosures: ["account"], focusLanguage: true });
  mount("es", 38);
  assert.equal(focus, 1);
  assert.deepEqual(state, { disclosures: ["account"] });
  mount("es", 39);
  assert.equal(focus, 1);
});

test("changing language updates a failed sign-in without launching the website again", async () => {
  let opens = 0, current = "en";
  const form = new SignInFormController(async () => { opens++; throw Error("private diagnostic"); }, () => {}, () => current);
  await form.submit();
  for (const locale of locales) {
    current = locale;
    assert.equal(form.state.error, homeText(locale, "signInFailed"));
    const html = getWelcomeHtml({ interfaceLocale: locale, workspaceOpen: false, initialized: false, accountState: "signed-out", signInForm: form.state });
    assert.ok(html.includes(form.state.error!));
    assert.doesNotMatch(html, /private diagnostic/);
  }
  assert.equal(opens, 1);
});

test("account and panel share translated plan status without inventing a status for an unrecognized plan", () => {
  const states = ["active", "scheduled", "expired", "revoked", "retrying"] as const;
  const snapshot: EditorLmAllowanceSnapshot = {
    schemaVersion: 1, accountStatus: "active", model: "test-only", pricingVersion: "test-only",
    fetchedAt: "2027-01-01T00:00:00Z", expiresAt: "2027-01-01T00:05:00Z", balanceUnit: "microcredits",
    allowanceCreditUnits: "1000000", usedCreditUnits: "0", reservedCreditUnits: "0",
    planName: "Pro <3> المستوى ב", planEndsAt: "2027-01-12T03:45:00Z",
  };
  for (const locale of locales) {
    const labels = states.map(status => accountPlanStatus(locale, status));
    assert.equal(new Set(labels).size, states.length);
    for (const planStatus of states) {
      const status = accountPlanStatus(locale, planStatus);
      assert.equal(status, accountText(locale, planStatus));
      const html = getEditorLmPanelHtml({ interfaceLocale: locale, initialized: true, accountState: "active",
        accountDisplay: { state: "active", stale: false, snapshot: { ...snapshot, planStatus } } });
      assert.ok(html.includes("<bdi>Pro &lt;3&gt; المستوى ב</bdi></strong> · " + status));
      assert.match(html, /<bdi dir="ltr">2027-01-12 03:45<\/bdi>/);
    }
    for (const status of ["none", "administrator", "legacy", undefined, "signOut", "__proto__", "unverified"]) {
      assert.equal(accountPlanStatus(locale, status), undefined);
    }
  }
  assert.equal(new Set(locales.map(locale => accountText(locale, "accountActionFailed"))).size, locales.length);
});

test("per-language updates keep processing, OCR review and search readiness separate", () => {
  const source: SourceFeedback = { path: "sources/ملاحظة 12.pdf", color: "orange", system: false, textAvailable: true, embedded: true,
    visualReview: true, checksComplete: false, automaticPending: false, extraction: "finished", embedding: "finished",
    ocrPages: 1250, visualItems: null };
  const summary = summarizeSourceFeedback([source]);
  for (const locale of locales) {
    const hover = sourceFeedbackTooltip(source, locale);
    assert.ok(hover.includes(sourceText(locale, "textAvailable")));
    assert.ok(hover.includes(sourceText(locale, "current")));
    assert.ok(hover.includes(sourceText(locale, "visualReview")));
    assert.ok(hover.includes(sourceText(locale, "inventoryIncomplete")));
    assert.ok(hover.includes((1250).toLocaleString(locale)));
    assert.equal(sourceFailureMessage(locale, "__proto__"), sourceFailureMessage(locale, "private diagnostic"));
    assert.match(sourceFailureMessage(locale, "azure_ocr_retry_exhausted"), /azure_ocr_retry_exhausted/);
    const { texts } = getPanelData({ interfaceLocale: locale, initialized: true, sourceFeedback: summary });
    assert.equal(texts["sourceReady-embedded"], (1).toLocaleString(locale));
    assert.equal(texts.sourceNext, panelText(locale, "review", { count: (1).toLocaleString(locale) }));
    assert.ok(!texts.sourceNext.includes(panelText(locale, "allReady")));
    assert.ok(!JSON.stringify(texts).includes(source.path));
    assert.ok(updateProgressText({ phase: "downloading", percent: 37, busy: true }, locale)
      .includes(new Intl.NumberFormat(locale, { style: "percent" }).format(0.37)));
  }
  assert.equal(attentionText("ar", 0), "");
  assert.match(attentionText("ar", 2), /مستندان/);
  assert.match(attentionText("ar", 3), /مستندات/);
  assert.match(attentionText("ar", 11), /مستندًا/);
});

test("credit balances keep the exact integer and truncate fractional microcredits before localization", () => {
  const snapshot: EditorLmAllowanceSnapshot = {
    schemaVersion: 1, accountStatus: "active", model: "test-only", pricingVersion: "test-only",
    fetchedAt: "2027-01-01T00:00:00Z", expiresAt: "2027-01-01T00:05:00Z", balanceUnit: "microcredits",
    allowanceCreditUnits: "1234567899999", usedCreditUnits: "0", reservedCreditUnits: "0",
  };
  for (const locale of locales) {
    const format = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    assert.equal(panelAmount(snapshot, "available", locale), format.format(1234567.89));
    // A valid int64 balance one microcredit short of the next cent. Converting to
    // Number before truncation would incorrectly display an extra cent.
    const precise: EditorLmAllowanceSnapshot = { ...snapshot, allowanceCreditUnits: "9223372036854769999" };
    assert.equal(panelAmount(precise, "available", locale), format.format(9223372036854.76));
  }
});
