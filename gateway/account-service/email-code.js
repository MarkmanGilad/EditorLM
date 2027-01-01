(() => {
  'use strict';
  const he = document.documentElement?.lang === 'he';
  const input = document.getElementById('email-code');
  const waiting = document.getElementById('signin-pending');
  const expired = document.getElementById('signin-expired');
  const lifetime = Number(waiting?.dataset?.flowSeconds);
  const flowDeadline = Number.isSafeInteger(lifetime) && lifetime >= 0 ? Date.now() + lifetime * 1000 : Infinity;
  // This is the remaining browser flow, including resend-only recovery.
  // Never retry or send mail on a timer.
  function hasExpired() {
    if (Date.now() < flowDeadline || !waiting || !expired) return false;
    if (input) input.value = '';
    waiting.hidden = true;
    expired.hidden = false;
    return true;
  }
  if (Number.isFinite(flowDeadline)) {
    if (hasExpired()) return;
    setTimeout(hasExpired, Math.max(0, flowDeadline - Date.now()));
    if (typeof window !== 'undefined') window.addEventListener('pageshow', hasExpired);
  }
  for (const counter of document.querySelectorAll?.('[data-signin-countdown]') || []) {
    const deadline = Date.now() + Number(counter.dataset.signinCountdown) * 1000;
    const update = () => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      counter.textContent = counter.dataset.countdownTemplate.replace('{seconds}', String(left));
      if (!left) clearInterval(timer);
    };
    const timer = setInterval(update, 1000);
    update();
  }
  for (const mailForm of document.querySelectorAll?.('[data-email-request]') || []) {
    const mailButton = mailForm.querySelector('button[type="submit"]');
    if (!mailButton) continue;
    const email = mailForm.querySelector('input[name="email"]');
    const label = mailButton.textContent;
    let deadline = Date.now() + Number(mailForm.dataset.emailCooldown || 0) * 1000;
    let limitedEmail = (mailForm.dataset.cooldownEmail || '').toLowerCase();
    let sending = false;
    const remaining = () => email && limitedEmail && email.value.trim().toLowerCase() !== limitedEmail
      ? 0 : Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const update = () => {
      const left = remaining();
      mailButton.disabled = sending || left > 0;
      mailButton.textContent = sending ? (he ? 'שולח…' : 'Sending…') : label + (left ? ` (${left}s)` : '');
    };
    let timer;
    const countdown = () => {
      clearInterval(timer);
      if (deadline > Date.now()) timer = setInterval(() => { update(); if (deadline <= Date.now()) clearInterval(timer); }, 1000);
      update();
    };
    mailForm.addEventListener('submit', event => {
      if (sending || remaining() || hasExpired()) { event.preventDefault(); return; }
      sending = true;
      limitedEmail = email?.value.trim().toLowerCase() || '';
      deadline = Date.now() + 60000;
      mailForm.setAttribute('aria-busy', 'true');
      countdown();
    });
    email?.addEventListener('input', update);
    if (typeof window !== 'undefined') window.addEventListener('pageshow', event => {
      if (!event.persisted) return;
      sending = false;
      mailForm.removeAttribute('aria-busy');
      countdown();
    });
    countdown();
  }
  // Only the Desktop trial loads this script on the consent page. Keep all
  // fields intact for normal browser POST and lock only after native validation.
  const trial = document.querySelector?.('form[method="post"][action="/register/trial"]');
  if (trial) {
    const submit = trial.querySelector('button[type="submit"]');
    const label = submit?.textContent;
    let activating = false;
    trial.addEventListener('submit', event => {
      if (activating) { event.preventDefault(); return; }
      if (event.defaultPrevented) return;
      activating = true;
      trial.setAttribute('aria-busy', 'true');
      if (submit) {
        submit.disabled = true;
        submit.textContent = he ? 'מפעילים את תקופת הניסיון…' : 'Activating trial…';
      }
    });
    window.addEventListener('pageshow', event => {
      if (!event.persisted || !activating) return;
      activating = false;
      trial.removeAttribute('aria-busy');
      if (submit) {
        submit.disabled = false;
        submit.textContent = label;
      }
    });
  }
  if (!input || !input.form) return;
  const form = input.form;
  const button = form.querySelector('button[type="submit"]');
  let pending = false;
  if (typeof window !== 'undefined') window.addEventListener('pageshow', event => {
    if (hasExpired() || !event.persisted) return;
    pending = false;
    form.removeAttribute('aria-busy');
    if (button) button.disabled = false;
  });
  const digits = value => value.replace(/\D/g, '').slice(0, 8);
  function format(value, position, deleting = false) {
    const raw = digits(value);
    input.value = raw.length >= 4 ? raw.slice(0, 4) + '-' + raw.slice(4) : raw;
    const count = Math.min(position, raw.length);
    const caret = count + (count > 4 || count === 4 && !deleting ? 1 : 0);
    input.setSelectionRange(caret, caret);
  }
  input.addEventListener('input', event => {
    if (event.isComposing) return;
    const before = digits(input.value.slice(0, input.selectionStart)).length;
    format(input.value, before, event.inputType?.startsWith('delete'));
  });
  input.addEventListener('beforeinput', event => {
    if (input.selectionStart !== input.selectionEnd) return;
    const at = input.selectionStart;
    if (event.inputType === 'deleteContentBackward' && at === 5 && input.value[4] === '-') {
      event.preventDefault();
      const raw = digits(input.value);
      format(raw.slice(0, 3) + raw.slice(4), 3, true);
    } else if (event.inputType === 'deleteContentForward' && at === 4 && input.value[4] === '-') {
      event.preventDefault();
      const raw = digits(input.value);
      format(raw.slice(0, 4) + raw.slice(5), 4, true);
    }
  });
  input.addEventListener('paste', event => {
    const incoming = digits(event.clipboardData?.getData('text') || '');
    if (!incoming) return;
    event.preventDefault();
    const current = digits(input.value);
    const start = digits(input.value.slice(0, input.selectionStart)).length;
    const end = digits(input.value.slice(0, input.selectionEnd)).length;
    const value = incoming.length === 8 ? incoming : current.slice(0, start) + incoming + current.slice(end);
    format(value, incoming.length === 8 ? 8 : start + incoming.length);
  });
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (!pending && button) form.requestSubmit(button);
  });
  form.addEventListener('submit', event => {
    if (pending || hasExpired()) { event.preventDefault(); return; }
    pending = true;
    form.setAttribute('aria-busy', 'true');
    if (button) button.disabled = true;
  });
  const feedback = document.getElementById('signin-feedback');
  if (feedback) feedback.focus();
  else input.focus({ preventScroll: true });
})();
