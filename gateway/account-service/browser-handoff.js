"use strict";
(() => {
  const status = document.getElementById("handoff-status");
  const form = document.getElementById("browser-finish");
  const button = document.getElementById("confirm-desktop");
  if (!status || !form || !button) return;
  const deadline = Date.now() + 180000;
  function stop() {
    status.textContent = status.dataset.expired;
    button.removeAttribute("href");
    button.setAttribute("aria-disabled", "true");
  }
  async function poll() {
    if (Date.now() >= deadline) return stop();
    try {
      const response = await fetch("/auth/browser/status", { credentials: "same-origin", cache: "no-store", redirect: "error" });
      if (response.status === 410 || response.status === 401) return stop();
      if (response.ok) {
        const result = await response.json();
        if (result.phase === "ready") return form.submit();
        if (result.phase === "cancelled" || result.phase === "failed") return stop();
      }
    } catch { /* A short network interruption does not create another handoff. */ }
    setTimeout(poll, 1500);
  }
  void poll();
})();
