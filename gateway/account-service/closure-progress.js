/* Continue only the server-rendered, already confirmed Coder-only closure.
 * Bounded polling; every POST rechecks consent, identity and resource state. */
(() => {
  const form = document.querySelector('form[data-automatic-closure="true"]');
  if (!form || form.method !== 'post' || new URL(form.action).origin !== location.origin
      || new URL(form.action).pathname !== '/account/close/continue') return;
  const id = new FormData(form).get('action_id');
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) return;
  const key = 'editorlm-closure-progress:' + id;
  try {
    const count = Number(sessionStorage.getItem(key) || '0');
    if (!Number.isSafeInteger(count) || count < 0 || count >= 8) return;
    const timer = setTimeout(() => {
      sessionStorage.setItem(key, String(count + 1));
      form.requestSubmit();
    }, 3000);
    form.addEventListener('submit', () => clearTimeout(timer), { once: true });
  } catch { /* Private browser storage unavailable: retain the ordinary button. */ }
})();
