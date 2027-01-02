import { accountDisplayChoice, readAccountLocale, saveAccountLocale, type SetupPreferenceStore } from "../capabilities/userSetup.js";
import { hasExistingEditorLmProject } from "../project/setupFolder.js";
import { getInterfaceLocale, interfaceLocaleKey, initialInterfaceLocaleKey, isLocale, setInterfaceLocale, type InterfaceLocale } from "./interfaceLocale.js";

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

// Each extension host owns one window. Read its current stores at link opening
// so that choices made in Settings also apply without a second preference.
let explicitChoice: (() => InterfaceLocale | undefined) | undefined;
export function desktopWebsiteChoice(): InterfaceLocale | undefined {
  try {
    const choice = explicitChoice?.();
    return isLocale(choice) && choice === getInterfaceLocale() ? choice : undefined;
  } catch { return undefined; } // A retired window must not block opening My Account.
}

/**
 * Each window has its own display choice. Resolving a suggestion must never
 * turn opening a folder, logging in or repainting a form into a preference.
 * Only a verified session can supply a personal default.
 */
export async function windowLocale(stores: WindowStores, folder: string | undefined, opening: InterfaceLocale,
  desktop: boolean, currentAccount: () => string | undefined) {
  explicitChoice = undefined;
  const localChoice = () => folder ? localDisplayChoice(stores.workspaceState) : undefined;
  const existing = desktop && folder && !localChoice()
    ? await hasExistingEditorLmProject(folder).catch(() => true) : false;
  const fallback = !desktop || existing ? "en" : opening;
  let subject: string | undefined;
  // A pre-sign-in choice belongs to this window. It can cover the initial
  // sign-in, but must neither overwrite an account default nor follow a switch.
  let openingChoice: InterfaceLocale | undefined;
  function restore() {
    const next = desktop ? currentAccount() : undefined;
    if (subject && subject !== next) openingChoice = undefined;
    subject = next;
    const preference = localChoice() ?? (!existing && subject ? readAccountLocale(stores.globalState, subject) : undefined);
    setInterfaceLocale(preference ?? openingChoice ?? fallback);
  }
  if (desktop) explicitChoice = () => {
    // An initial suggestion or an inherited setup locale can be the active
    // language without being a manual choice, even when the codes coincide.
    if (folder && localChoice()) {
      const manual = stores.workspaceState.get(interfaceLocaleKey);
      return isLocale(manual) ? manual : undefined;
    }
    if (existing || currentAccount() !== subject) return undefined;
    if (subject && readAccountLocale(stores.globalState, subject))
      return accountDisplayChoice(stores.globalState, subject);
    return openingChoice ?? (process.env.EDITORLM_DESKTOP_DISPLAY_CHOICE === opening ? opening : undefined);
  };
  restore();
  return {
    accountChanged() {
      if (desktop && subject !== currentAccount()) restore();
    },
    restore,
    async choose(locale: InterfaceLocale) {
      if (!isLocale(locale)) return;
      const owner = desktop && currentAccount();
      if (desktop && !folder && !owner) openingChoice = locale;
      // Retire the old document and its approval controls synchronously.
      setInterfaceLocale(locale);
      if (folder) await stores.workspaceState.update(interfaceLocaleKey, locale);
      else if (owner) await saveAccountLocale(stores.globalState, owner, locale);
    },
  };
}
