import runtime from "../core/languageRuntime.js";
import { isLocale, preferredLocale, type InterfaceLocale } from "../core/languages.js";
export { direction, isLocale, locales, nativeNames, preferredLocale, type InterfaceLocale } from "../core/languages.js";

export type MessageTable = Readonly<Record<string, Readonly<Record<InterfaceLocale, string>>>>;
export const message: <T extends MessageTable>(table: T, locale: string, key: keyof T & string,
  params?: Readonly<Record<string, string | number>>) => string = runtime.message;
export const plural: (forms: Partial<Record<Intl.LDMLPluralRule, string>> & {other: string},
  locale: string, count: number) => string = runtime.plural;
export const interfaceLocaleKey = "editorlm.interfaceLocale";
export const initialInterfaceLocaleKey = "editorlm.initialInterfaceLocale";

/** Electron has the ordered list of display languages, independent of date/number region. */
export function entryLocale(hostLanguage?: string): InterfaceLocale {
  const opening = process.env.EDITORLM_DESKTOP_LOCALE;
  return isLocale(opening) ? opening : preferredLocale([hostLanguage]);
}

/** The account website only accepts its existing language contract. */
export function websiteLocale(locale: string): "en" | "he" {
  return locale === "he" ? "he" : "en";
}

// Per extension-host session. A previous project's global preference is not a
// language choice for a new registration/project.
let current: InterfaceLocale = "en";
const listeners = new Set<() => void>();
export function getInterfaceLocale(): InterfaceLocale { return current; }
export function setInterfaceLocale(value: unknown): void {
  const next = isLocale(value) ? value : "en";
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}
export function onInterfaceLocaleChanged(listener: () => void): { dispose(): void } {
  listeners.add(listener);
  return { dispose: () => { listeners.delete(listener); } };
}
