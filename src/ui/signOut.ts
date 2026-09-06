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
    running = (async () => {
      let signedOut = false;
      try {
        await actions.progress(async () => {
          await actions.signOut();
          signedOut = true;
          await actions.resetViews();
          await actions.openSignIn();
        });
        actions.inform("Signed out of EditorLM. Enter another email to change accounts. Local projects were kept.");
      } catch (error) {
        if (signedOut) {
          actions.warn("Signed out of EditorLM, but the sign-in page could not open. Run EditorLM: Open Setup from the Command Palette. Local projects were kept.");
        } else {
          const busy = error instanceof Error && error.message === "editorlm_account_refresh_busy";
          actions.warn(busy
            ? "EditorLM could not finish signing out because another account operation is busy. Wait briefly, then click Sign out or change account again."
            : "EditorLM could not finish signing out. Please try again. If this continues, reload the VS Code window and retry. No account or project was deleted.");
        }
      }
    })().finally(() => { running = undefined; });
    return running;
  };
}
