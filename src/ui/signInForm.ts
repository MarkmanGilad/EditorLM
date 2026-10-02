/** Ephemeral website-launch feedback. Email and registration belong to the site. */
export interface SignInFormState { opened?: boolean; busy?: boolean; error?: string }

export class SignInFormController {
  private current: SignInFormState = {};
  private revision = 0;
  private viewRevision = 0;
  constructor(private readonly open: () => Promise<void>, private readonly changed: () => void,
    private readonly locale: () => string = () => "en") {}
  get state(): SignInFormState { return { ...this.current }; }
  get renderRevision(): number { return this.viewRevision; }
  private notifyChanged(): void { this.viewRevision++; this.changed(); }
  reset(): void { this.revision++; this.current = {}; this.notifyChanged(); }

  async submit(): Promise<void> {
    if (this.current.busy) return;
    const he = this.locale() === "he", revision = ++this.revision;
    this.current = { busy: true };
    this.notifyChanged();
    try {
      await this.open();
      if (revision === this.revision) this.current.opened = true;
    } catch (error) {
      if (revision !== this.revision) return;
      const message = error instanceof Error ? error.message : "";
      this.current.error = /one minute|המתן.*דקה/.test(message)
        ? he ? "המשך בדפדפן, או נסה שוב בעוד דקה." : "Continue in the browser, or try again in one minute."
        : he ? "לא ניתן לפתוח את הכניסה באתר כרגע. נסה שוב." : "Website sign-in could not be opened. Try again.";
    } finally {
      if (revision === this.revision) { this.current.busy = false; this.notifyChanged(); }
    }
  }
}

export function getSignInFormHtml(command: "editorlm-sign-in" | "start-sign-in", state: SignInFormState = {}, locale = "en"): string {
  const he = locale === "he";
  const feedback = state.error ?? (state.busy ? he ? "פותח את האתר… זה עשוי לקחת כדקה." : "Opening the website… This may take a minute."
    : state.opened ? he ? "המשך את הכניסה בדפדפן והשאר חלון זה פתוח." : "Continue sign-in in your browser and keep this window open." : "");
  return `<form class="sign-in-form" data-sign-in-command="${command}" aria-busy="${Boolean(state.busy)}" lang="${he ? "he" : "en"}" dir="${he ? "rtl" : "ltr"}">
    <p id="sign-in-feedback" role="status" aria-live="polite" class="sign-in-feedback${state.error ? " sign-in-error" : ""}">${escapeHtml(feedback)}</p>
    <button class="primary" type="submit" ${state.busy ? "disabled" : ""}>${state.busy ? he ? "פותח…" : "Opening…" : he ? "כניסה" : "Sign in"}</button>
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
      feedback.textContent = ${JSON.stringify(locale === "he" ? "פותח את האתר… זה עשוי לקחת כדקה." : "Opening the website… This may take a minute.")};
      button.disabled = true; form.setAttribute('aria-busy', 'true');
      button.textContent = ${JSON.stringify(locale === "he" ? "פותח…" : "Opening…")};
      vscode.postMessage({command:form.dataset.signInCommand});
    });
  });`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
