/** Ephemeral form state only. Never persist addresses in workspace files. */
export interface SignInFormState {
  email?: string;
  sentEmail?: string;
  busy?: boolean;
  error?: string;
}

export function isSignInEmail(value: unknown): value is string {
  return typeof value === "string" && value.trim().length <= 254
    && /^[^\s@<>\"]+@[^\s@<>\"]+\.[^\s@<>\"]+$/.test(value.trim());
}

export class SignInFormController {
  private current: SignInFormState = {};
  private revision = 0;
  private viewRevision = 0;
  constructor(private readonly send: (email: string) => Promise<void>,
    private readonly changed: () => void, private readonly locale: () => string = () => "en") {}

  get state(): SignInFormState { return { ...this.current }; }
  get renderRevision(): number { return this.viewRevision; }
  private notifyChanged(): void { this.viewRevision++; this.changed(); }

  // Retain unfinished typing through background view refreshes without rerendering
  // on each keystroke or persisting the address to disk.
  edit(value: unknown): void {
    if (!this.current.busy && typeof value === "string" && value.length <= 254) {
      this.current.email = value;
      this.current.error = undefined;
    }
  }

  reset(): void { this.revision++; this.current = {}; this.notifyChanged(); }

  async submit(value: unknown): Promise<void> {
    if (this.current.busy) return;
    const he = this.locale() === "he";
    if (!isSignInEmail(value)) {
      this.current.error = he ? "יש להזין כתובת מייל תקינה." : "Enter a valid email address.";
      this.notifyChanged();
      return;
    }
    const email = value.trim(), revision = ++this.revision;
    this.current = { ...this.current, email, busy: true, error: undefined };
    this.notifyChanged();
    try {
      await this.send(email);
      if (revision === this.revision) this.current.sentEmail = email;
    } catch (error) {
      if (revision !== this.revision) return;
      const message = error instanceof Error ? error.message : "";
      // Only expose known, user-facing wait guidance; never raw transport errors.
      this.current.error = /one minute|בעוד דקה|המתן דקה|המתן.*דקה/.test(message)
        ? he ? "בדוק את הדואר, או נסה שוב בעוד דקה." : "Check your inbox, or try again in one minute."
        : he ? "לא הצלחנו לאשר את השליחה. בדוק את הדואר לפני ניסיון נוסף."
          : "We couldn’t confirm sending. Check your inbox before trying again.";
    } finally {
      if (revision === this.revision) { this.current.busy = false; this.notifyChanged(); }
    }
  }
}

export function getSignInFormHtml(command: "editorlm-sign-in" | "start-sign-in", state: SignInFormState = {}, locale = "en"): string {
  const he = locale === "he";
  return `<form class="sign-in-form" data-sign-in-command="${command}" novalidate aria-busy="${Boolean(state.busy)}" lang="${he ? "he" : "en"}" dir="${he ? "rtl" : "ltr"}">
    <label for="sign-in-email">${he ? "כתובת מייל" : "Email address"}</label>
    <input id="sign-in-email" name="email" type="email" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false" dir="ltr" required maxlength="254" placeholder="you@example.com" value="${escapeHtml(state.email ?? state.sentEmail ?? "")}" aria-describedby="sign-in-feedback" ${state.busy ? "disabled" : ""}>
    <p id="sign-in-feedback" role="status" aria-live="polite" class="sign-in-feedback${state.error ? " sign-in-error" : ""}">${escapeHtml(state.error ?? (state.busy ? he ? "שולח קישור… זה עשוי לקחת כדקה." : "Sending your link… This may take a minute." : ""))}</p>
    <button class="primary" type="submit" ${state.busy ? "disabled" : ""}>${state.busy ? he ? "שולח…" : "Sending…" : state.sentEmail ? he ? "שליחת קישור נוסף" : "Send another email" : he ? "שליחת קישור התחברות" : "Send sign-in link"}</button>
  </form>`;
}

/** Static provider links: VS Code opens HTTPS links in this machine's browser. */
export function getWebmailLinksHtml(locale = "en"): string {
  const he = locale === "he";
  return `<div class="webmail-links" aria-label="${he ? "פתח את הדואר בדפדפן" : "Open email in your browser"}">
    <a href="https://mail.google.com/">${he ? "פתח Gmail" : "Open Gmail"}</a>
    <a href="https://outlook.office.com/mail/">${he ? "פתח Microsoft 365 Mail" : "Open Microsoft 365 Mail"}</a>
  </div><p class="status">${he
    ? "התחבר לתיבת הדואר באתר שלה. פתח את קישור האימות בדפדפן של אותו מחשב שבו מתקינים את EditorLM."
    : "Sign in on your email provider’s website. Open the verification link in the browser on the same computer where you are installing EditorLM."}</p>`;
}

export const signInFormStyles = `
  .webmail-links { display:flex; flex-wrap:wrap; gap:10px; margin:16px 0 8px; }
  .webmail-links a { display:inline-flex; align-items:center; box-sizing:border-box; min-height:40px; padding:9px 14px; border:1px solid var(--vscode-button-border,var(--vscode-widget-border,#777)); border-radius:4px; color:var(--vscode-textLink-foreground,#70baff); text-decoration:underline; }
  .webmail-links a:hover { color:var(--vscode-textLink-activeForeground,#9acbff); }
  .sign-in-form { width:100%; max-width:420px; margin:18px 0; }
  .sign-in-form label { display:block; font-size:14px; font-weight:600; margin-bottom:8px; }
  .sign-in-form input { box-sizing:border-box; width:100%; min-width:0; padding:11px 12px; font:inherit; color:var(--vscode-input-foreground,#eee); background:var(--vscode-input-background,#292929); border:1px solid var(--vscode-input-border,#777); border-radius:4px; }
  .sign-in-form button { width:100%; text-align:center; min-height:40px; }
  .sign-in-form button:disabled { opacity:.6; cursor:default; }
  .sign-in-feedback { font-size:13px; line-height:1.5; min-height:1.5em; margin:8px 0; overflow-wrap:anywhere; }
  .sign-in-error { color:var(--vscode-errorForeground,#ff9090); }
`;

// Form submission supports Enter and never navigates or sends directly from the webview.
export function getSignInFormScript(locale = "en"): string {
  return `document.querySelectorAll('form[data-sign-in-command]').forEach((form) => {
    const email = form.querySelector('input[name="email"]');
    const button = form.querySelector('button[type="submit"]');
    const feedback = form.querySelector('[role="status"]');
    email.addEventListener('input', () => {
      if (button.disabled) return;
      email.removeAttribute('aria-invalid');
      feedback.textContent = ''; feedback.classList.remove('sign-in-error');
      vscode.postMessage({command:'sign-in-email-changed', email:email.value});
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (button.disabled) return;
      email.value = email.value.trim();
      if (!email.checkValidity() || !/^[^\\s@<>\"]+@[^\\s@<>\"]+\\.[^\\s@<>\"]+$/.test(email.value)) {
        feedback.textContent = ${JSON.stringify(locale === "he" ? "יש להזין כתובת מייל תקינה." : "Enter a valid email address.")};
        feedback.classList.add('sign-in-error');
        email.setAttribute('aria-invalid', 'true'); email.focus(); return;
      }
      email.removeAttribute('aria-invalid');
      feedback.classList.remove('sign-in-error');
      feedback.textContent = ${JSON.stringify(locale === "he" ? "שולח קישור… זה עשוי לקחת כדקה." : "Sending your link… This may take a minute.")};
      button.disabled = true; email.disabled = true; form.setAttribute('aria-busy', 'true');
      button.textContent = ${JSON.stringify(locale === "he" ? "שולח…" : "Sending…")};
      vscode.postMessage({command:form.dataset.signInCommand, email:email.value});
    });
  });`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>\"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '\"': "&quot;" })[c]!);
}
