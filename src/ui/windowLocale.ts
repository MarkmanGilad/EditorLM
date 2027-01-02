import { readAccountLocale, saveAccountLocale, type SetupPreferenceStore } from "../capabilities/userSetup.js";
import { hasExistingEditorLmProject } from "../project/setupFolder.js";
import { interfaceLocaleKey, initialInterfaceLocaleKey, isLocale, setInterfaceLocale, type InterfaceLocale } from "./interfaceLocale.js";

interface WindowStores {
  workspaceState: SetupPreferenceStore;
  globalState: SetupPreferenceStore;
}

export function localDisplayChoice(workspaceState: SetupPreferenceStore): InterfaceLocale | undefined {
  const manual = workspaceState.get(interfaceLocaleKey);
  if (isLocale(manual)) return manual;
  const initial = workspaceState.get(initialInterfaceLocaleKey);
  return isLocale(initial) ? initial : undefined;
}

/**
 * Each window has its own display choice. Resolving a suggestion must never
 * turn opening a folder, logging in or repainting a form into a preference.
 * Only a verified session can supply a personal default.
 */
export async function windowLocale(stores: WindowStores, folder: string | undefined, opening: InterfaceLocale,
  desktop: boolean, currentAccount: () => string | undefined) {
  const localChoice = () => folder ? localDisplayChoice(stores.workspaceState) : undefined;
  const existing = desktop && folder && !localChoice()
    ? await hasExistingEditorLmProject(folder).catch(() => true) : false;
  const fallback = !desktop || existing ? "en" : opening;
  let subject: string | undefined;
  function restore() {
    subject = desktop ? currentAccount() : undefined;
    const preference = localChoice() ?? (!existing && subject ? readAccountLocale(stores.globalState, subject) : undefined);
    setInterfaceLocale(preference ?? fallback);
  }
  restore();
  return {
    accountChanged() {
      if (desktop && subject !== currentAccount()) restore();
    },
    restore,
    async choose(locale: InterfaceLocale) {
      if (!isLocale(locale)) return;
      const owner = desktop && currentAccount();
      // Retire the old document and its approval controls synchronously.
      setInterfaceLocale(locale);
      if (folder) await stores.workspaceState.update(interfaceLocaleKey, locale);
      else if (owner) await saveAccountLocale(stores.globalState, owner, locale);
    },
  };
}
