import { projectNames } from "../core/languages.js";
import { direction, isLocale, locales, message, nativeNames, type MessageTable } from "./interfaceLocale.js";

const labels = {
  display: { ar: "لغة الواجهة", en: "Display language", es: "Idioma de la interfaz", fr: "Langue de l’interface", he: "שפת התצוגה" },
  help: { ar: "لغة المساعدة", en: "Help language", es: "Idioma de la ayuda", fr: "Langue de l’aide", he: "שפת העזרה" },
} satisfies MessageTable;

export function languageOptions(locale: string, values: "locale" | "project" = "locale"): string {
  return locales.map(code => {
    const selected = locale === code || locale === projectNames[code];
    return `<option value="${values === "locale" ? code : projectNames[code]}" lang="${code}" dir="${direction(code)}"${selected ? " selected" : ""}>${nativeNames[code]}</option>`;
  }).join("");
}

export function languageSelector(locale: string, id = "interface-language"): string {
  if (!/^[a-z][a-z0-9-]*$/.test(id)) throw Error("invalid_language_selector_id");
  const current = isLocale(locale) ? locale : "en";
  const label = message(labels, current, id === "help-language" ? "help" : "display");
  return `<select id="${id}" class="language-selector" dir="${direction(current)}" aria-label="${label}" title="${label}">${languageOptions(current)}</select>`;
}

export const languageSelectorCss = `
select.language-selector {
  font:inherit; font-size:.95em; padding:3px 4px; max-inline-size:100%; inline-size:auto;
  min-block-size:26px; border:1px solid var(--vscode-dropdown-border, currentColor); border-radius:4px;
  color:var(--vscode-dropdown-foreground,inherit); background-color:var(--vscode-dropdown-background,transparent);
  cursor:pointer;
}
select.language-selector:focus-visible {outline:2px solid var(--vscode-focusBorder, currentColor); outline-offset:2px}
`;
