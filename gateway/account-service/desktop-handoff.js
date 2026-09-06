// Keep the ordinary CSRF-protected POST and desktop redirect. The browser may
// leave this document visible after opening a native protocol handler, so show
// the next step without claiming that the desktop has completed sign-in.
(() => {
  const form = document.getElementById("desktop-handoff");
  if (!form) return;
  const title = document.querySelector("main h1");
  const message = document.querySelector("main > p");
  const button = form.querySelector('button[type="submit"]');
  if (!title || !message || !button) return;
  message.setAttribute("role", "status");
  message.setAttribute("aria-live", "polite");
  form.addEventListener("submit", () => {
    title.textContent = form.dataset.nextTitle;
    message.textContent = form.dataset.nextMessage;
    button.textContent = form.dataset.retryLabel;
    document.title = `${form.dataset.nextTitle} · EditorLM`;
    // No preventDefault, navigation replacement, automatic close, token access
    // or repeated request. The same button remains available for an explicit retry.
  });
})();
