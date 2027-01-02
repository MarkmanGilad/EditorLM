import runtime from "./languageRuntime.js";

export type InterfaceLocale = keyof typeof runtime.nativeNames;
export const locales = runtime.locales as readonly InterfaceLocale[];
export const { nativeNames, projectNames } = runtime;
export const isLocale: (value: unknown) => value is InterfaceLocale = runtime.isLocale;
export const direction: (locale: unknown) => "ltr" | "rtl" = runtime.direction;
export const preferredLocale: (preferences: readonly unknown[]) => InterfaceLocale = runtime.preferredLocale;

export type ProjectLanguage = typeof projectNames[InterfaceLocale];
export const languageChoices = Object.freeze(locales.map(locale => projectNames[locale]));
export const languageLocales = Object.freeze(Object.fromEntries(locales.map(locale =>
  [projectNames[locale], locale]))) as Readonly<Record<ProjectLanguage, InterfaceLocale>>;

/** Keep recognition-only codes. The interface and the document never choose an OCR hint. */
export const ocrLanguageCodes: Readonly<Record<string, string>> = Object.freeze({
  en: "eng", he: "heb", fr: "fra", ar: "ara", ru: "rus", es: "spa", de: "deu",
  it: "ita", pt: "por", uk: "ukr", pl: "pol", nl: "nld", tr: "tur", el: "ell",
  hi: "hin", ja: "jpn", ko: "kor", "zh-Hans": "chi_sim", "zh-Hant": "chi_tra",
});

export function projectLanguage(value: string): ProjectLanguage {
  const language = languageChoices.find(item => item === value || languageLocales[item] === value);
  if (!language) throw new Error("project_language_unsupported");
  return language;
}
export function validateOcrLanguages(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 12 || value.some(code => typeof code !== "string" || !/^(?:auto|[a-z]{3}(?:_[a-z]{3,8})?)$/.test(code)) || new Set(value).size !== value.length || value.includes("auto") && value.length !== 1) {
    throw new Error("ocr_languages_invalid");
  }
  return [...value].sort();
}

/** Later package installs add recognition data, not a new project-wide OCR default. */
export function setupOcrLanguages(existing: string[] | undefined, selected: string[]): string[] {
  return validateOcrLanguages(existing ?? [...new Set(["eng", "heb", ...selected])]);
}
