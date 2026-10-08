'use strict';
// Same-origin Coder logout revokes the browser session and its application tokens.
// The next origin separately clears EditorLM's account-service session.
const he = new URLSearchParams(location.search).get('locale') === 'he';
document.documentElement.lang = he ? 'he' : 'en';
document.documentElement.dir = he ? 'rtl' : 'ltr';
const status = document.getElementById('status'), retry = document.getElementById('retry');
document.getElementById('title').textContent = he ? 'יציאה מ־EditorLM' : 'Signing out of EditorLM';
retry.textContent = he ? 'נסה שוב' : 'Try again';
let running = false;
async function signOut() {
  if (running) return;
  running = true; retry.hidden = true;
  status.textContent = he ? 'מסיימים את החיבור לסביבה…' : 'Ending your editor session…';
  try {
    const login = await fetch('/login', { credentials: 'same-origin', cache: 'no-store' });
    if (!login.ok) throw Error('session_unavailable');
    const page = new DOMParser().parseFromString(await login.text(), 'text/html');
    const csrf = page.querySelector('meta[property="csrf-token"]')?.getAttribute('content');
    if (!csrf) throw Error('session_unavailable');
    const response = await fetch('/api/v2/users/logout', { method: 'POST', credentials: 'same-origin',
      headers: { 'X-CSRF-TOKEN': csrf }, cache: 'no-store' });
    if (!response.ok && response.status !== 401) throw Error('sign_out_failed');
    location.replace('https://app.editorlm.com/cloud/sign-out');
  } catch {
    status.textContent = he ? 'היציאה לא הושלמה. נסה שוב.' : 'Sign-out did not finish. Try again.';
    retry.hidden = false;
  } finally { running = false; }
}
retry.onclick = signOut;
void signOut();
