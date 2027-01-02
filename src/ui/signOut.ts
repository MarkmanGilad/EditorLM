import { desktopText } from "./desktopMessages.js";
import { getInterfaceLocale } from "./interfaceLocale.js";

export const missingAccountMessage = "The account linked to your saved sign-in could not be found. In the EditorLM panel, use the sign-out/change-account button, then sign in again with your email. Your local project files will not be deleted.";

interface SignOutActions {
  signOut(): Promise<void>;
  resetViews(): Promise<void>;
  openSignIn(): Promise<void>;
  progress(action: () => Promise<void>): Promise<void>;
  inform(message: string): void;
  warn(message: string): void;
}

/** One visible account-switch operation, with no account or project deletion. */
export function createSignOutAction(actions: SignOutActions): () => Promise<void> {
  let running: Promise<void> | undefined;
  return () => {
    if (running) return running;
    const locale = getInterfaceLocale();
    running = (async () => {
      let signedOut = false;
      try {
        await actions.progress(async () => {
          await actions.signOut();
          signedOut = true;
          await actions.resetViews();
          await actions.openSignIn();
        });
        actions.inform(desktopText(locale, "signedOut"));
      } catch (error) {
        if (signedOut) {
          actions.warn(desktopText(locale, "signOutPage"));
        } else {
          const busy = error instanceof Error && error.message === "editorlm_account_refresh_busy";
          actions.warn(desktopText(locale, busy ? "signOutBusy" : "signOutFailed"));
        }
      }
    })().finally(() => { running = undefined; });
    return running;
  };
}
