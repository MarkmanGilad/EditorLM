import { homeText } from "./homeMessages.js";
import { direction, isLocale } from "./interfaceLocale.js";

/** Ephemeral website-launch feedback. Email and registration belong to the site. */
export interface SignInFormState { opened?: boolean; busy?: boolean; error?: string; errorKey?: "signInWait" | "signInFailed" }

export class SignInFormController {
  private current: SignInFormState = {};
  private revision = 0;
  private viewRevision = 0;
  constructor(private readonly open: () => Promise<void>, private readonly changed: () => void,
    private readonly locale: () => string = () => "en") {}
  get state(): SignInFormState {
    const { errorKey } = this.current;
    return { ...this.current, ...(errorKey ? { error: homeText(this.locale(), errorKey) } : {}) };
  }
  get renderRevision(): number { return this.viewRevision; }
  private notifyChanged(): void { this.viewRevision++; this.changed(); }
  reset(): void { this.revision++; this.current = {}; this.notifyChanged(); }

  async submit(): Promise<void> {
    if (this.current.busy) return;
    const revision = ++this.revision;
    this.current = { busy: true };
    this.notifyChanged();
    try {
      await this.open();
      if (revision === this.revision) this.current.opened = true;
    } catch (error) {
      if (revision !== this.revision) return;
      const message = error instanceof Error ? error.message : "";
      this.current.errorKey = /one minute|המתן.*דקה/.test(message) ? "signInWait" : "signInFailed";
    } finally {
      if (revision === this.revision) { this.current.busy = false; this.notifyChanged(); }
    }
  }
}

export function getSignInFormHtml(command: "editorlm-sign-in" | "start-sign-in", state: SignInFormState = {}, locale = "en"): string {
  const language = isLocale(locale) ? locale : "en";
  const error = state.errorKey ? homeText(language, state.errorKey) : state.error;
  const feedback = error ?? (state.busy ? homeText(language, "openingSite") : state.opened ? homeText(language, "signInContinue") : "");
  return `<form class="sign-in-form" data-sign-in-command="${command}" aria-busy="${Boolean(state.busy)}" lang="${language}" dir="${direction(language)}">
    <p class="sign-in-feedback">${homeText(language, "websiteHint")}</p>
    <p id="sign-in-feedback" role="status" aria-live="polite" class="sign-in-feedback${error ? " sign-in-error" : ""}">${escapeHtml(feedback)}</p>
    <button class="primary" type="submit" ${state.busy ? "disabled" : ""}>${homeText(language, state.busy ? "opening" : "signIn")}</button>
  </form>`;
}

export const signInFormStyles = `
  .sign-in-form { width:100%; max-width:420px; margin:18px 0; }
  .sign-in-form button { width:100%; text-align:center; min-height:40px; }
  .sign-in-form button:disabled { opacity:.6; cursor:default; }
  .sign-in-feedback { font-size:13px; line-height:1.5; min-height:1.5em; margin:8px 0; overflow-wrap:anywhere; }
  .sign-in-error { color:var(--vscode-errorForeground,#ff9090); }
`;

/** Only the extension opens the pinned website; no account details leave this webview. */
export function getSignInFormScript(locale = "en"): string {
  return `document.querySelectorAll('form[data-sign-in-command]').forEach((form) => {
    const button = form.querySelector('button[type="submit"]');
    const feedback = form.querySelector('[role="status"]');
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (button.disabled) return;
      feedback.classList.remove('sign-in-error');
      feedback.textContent = ${JSON.stringify(homeText(locale, "openingSite"))};
      button.disabled = true; form.setAttribute('aria-busy', 'true');
      button.textContent = ${JSON.stringify(homeText(locale, "opening"))};
      vscode.postMessage({command:form.dataset.signInCommand});
    });
  });`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
