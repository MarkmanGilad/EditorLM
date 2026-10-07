(() => {
  'use strict';
  const input = document.getElementById('email-code');
  if (!input || !input.form) return;
  const form = input.form;
  const button = form.querySelector('button[type="submit"]');
  let pending = false;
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
    if (pending) { event.preventDefault(); return; }
    pending = true;
    form.setAttribute('aria-busy', 'true');
    if (button) button.disabled = true;
  });
  input.focus({ preventScroll: true });
})();
