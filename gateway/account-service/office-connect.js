"use strict";
// Ordinary navigation after the CSRF-protected POST does not broaden form-action.
const authorize = document.querySelector("a[data-office-authorize]");
const connect = document.querySelector("form[data-office-connect]");
if (authorize) {
  const target = new URL(authorize.href);
  if (target.protocol === "https:" && target.hostname === "login.microsoftonline.com"
      && !target.username && !target.password && !target.port) window.location.replace(target.href);
} else if (connect) {
  connect.requestSubmit();
}
