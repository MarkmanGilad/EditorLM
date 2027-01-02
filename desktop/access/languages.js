// Generated from src/core/languageRuntime.js by scripts/sync-languages.cjs.
"use strict";

// Shared by the extension, the Electron main process and its sandboxed pages.
// No file, environment, application, account or provider access in this module.
// Refresh the launcher's standalone copy with scripts/sync-languages.cjs.
const editorLmLanguages = (() => {
  const nativeNames = Object.freeze({ar: "العربية", en: "English", es: "Español", fr: "Français", he: "עברית"});
  const projectNames = Object.freeze({ar: "Arabic", en: "English", es: "Spanish", fr: "French", he: "Hebrew"});
  const locales = Object.freeze(Object.keys(nativeNames));
  /** @param {unknown} value @returns {value is keyof typeof nativeNames} */
  const isLocale = value => typeof value === "string" && Object.hasOwn(nativeNames, value);
  const direction = locale => locale === "ar" || locale === "he" ? "rtl" : "ltr";

  // Only normalize machine suggestions. Invalid saved project data must be surfaced.
  function preferredLocale(preferences) {
    for (const value of Array.isArray(preferences) ? preferences : []) {
      if (typeof value !== "string" || !value || value.length > 100) continue;
      try {
        const code = new Intl.Locale(value.replaceAll("_", "-")).language;
        if (isLocale(code)) return code; // Includes the historical iw → he alias.
      } catch { /* Skip a malformed system entry, keeping the user's order. */ }
    }
    return "en";
  }

  const token = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;
  const slots = value => (value.match(token) ?? []).sort().join("");
  const warned = new Set();
  function warn(key) {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(key) || warned.has(key)) return;
    warned.add(key);
    console.warn("EditorLM missing translation", key);
  }

  // Plain text only. Callers escape for HTML or assign textContent. Consent
  // documents have their own version checks and must not use this fallback.
  function message(table, locale, key, params = {}) {
    const row = Object.hasOwn(table, key) ? table[key] : undefined;
    const english = row?.en;
    if (typeof english !== "string" || !english.trim()) {
      warn(key);
      return "";
    }
    let text = isLocale(locale) ? row[locale] : english;
    if (typeof text !== "string" || !text.trim() || slots(text) !== slots(english)) {
      warn(key);
      text = english;
    }
    return text.replace(token, (match, name) => {
      if (!Object.hasOwn(params, name)) throw Error("Missing message parameter: " + key + "." + name);
      return String(params[name]);
    });
  }

  // Each locale supplies only the plural categories it actually uses.
  function plural(forms, locale, count) {
    const code = isLocale(locale) ? locale : "en";
    const {other, ...variants} = forms;
    return variants[new Intl.PluralRules(code).select(count)] ?? other;
  }

  return Object.freeze({locales, nativeNames, projectNames, isLocale, direction, preferredLocale, message, plural});
})();

if (typeof module === "object" && module.exports) module.exports = editorLmLanguages;
else globalThis.EditorLmLanguages = editorLmLanguages;
