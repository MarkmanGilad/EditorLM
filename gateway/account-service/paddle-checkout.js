"use strict";
(() => {
  const button = document.getElementById("paddle-open");
  if (!button || !window.Paddle) return;
  const { transaction, environment, token, status } = button.dataset;
  if (!/^txn_[a-z0-9]{26}$/.test(transaction || "") ||
      !["sandbox", "live"].includes(environment) ||
      !/^\/account\/purchases\/[a-f0-9-]{36}$/.test(status || "")) return;
  if (environment === "sandbox") window.Paddle.Environment.set("sandbox");
  window.Paddle.Initialize({ token,
    checkout: { settings: { displayMode: "overlay", allowLogout: false, showAddDiscounts: false } },
    eventCallback(event) {
      // Navigate to the server's status only; a browser event never grants credit.
      if (event && event.name === "checkout.completed") window.location.assign(status);
    }
  });
  button.addEventListener("click", () => window.Paddle.Checkout.open({ transactionId: transaction }));
})();
