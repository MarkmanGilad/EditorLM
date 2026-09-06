export type InterfaceLocale = "en" | "he";
export const interfaceLocaleKey = "editorlm.interfaceLocale";

// Per extension-host session. A previous project's global preference is not a
// language choice for a new registration/project.
let current: InterfaceLocale = "en";
const listeners = new Set<() => void>();
export function getInterfaceLocale(): InterfaceLocale { return current; }
export function setInterfaceLocale(value: unknown): void {
  const next = value === "he" ? "he" : "en";
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}
export function onInterfaceLocaleChanged(listener: () => void): { dispose(): void } {
  listeners.add(listener);
  return { dispose: () => { listeners.delete(listener); } };
}
