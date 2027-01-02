'use strict';
const {isLocale, direction} = window.EditorLmLanguages;
const {format, messages} = window.EditorLmUpdateText;
const get = id => document.getElementById(id);
let locale, countdown, megabytes, percentText;
function setLanguage(next) {
  locale = isLocale(next) ? next : 'en';
  document.documentElement.lang = locale;
  document.documentElement.dir = direction(locale);
  document.title = get('title').textContent = format(locale, 'title');
  get('progress').setAttribute('aria-label', format(locale, 'progress'));
  get('restart').textContent = format(locale, 'restart');
  get('showFile').textContent = format(locale, 'reveal');
  megabytes = new Intl.NumberFormat(locale, {minimumFractionDigits:1, maximumFractionDigits:1, useGrouping:false});
  percentText = new Intl.NumberFormat(locale, {style:'percent'});
}
window.editorlmUpdate.status(state => {
  if (locale !== (state.locale || 'en')) setLanguage(state.locale);
  document.body.dataset.phase = state.phase;
  get('version').textContent = state.version || '';
  const finalCheck = state.phase === 'verifying' && typeof state.windows === 'boolean';
  const waitingForWindows = state.windows && ['opening','waitingWindows'].includes(state.phase);
  let key = Object.hasOwn(messages, state.phase) ? state.phase : 'connecting';
  if (state.component && state.phase === 'saving') key = 'savingAll';
  else if (finalCheck) key = state.windows ? 'finalWindows' : 'finalMac';
  else if (waitingForWindows && state.phase === 'opening') key = 'openingWindows';
  else if (state.windows === false && state.phase === 'waitingWindows') key = 'opening';
  get('message').textContent = format(locale, key);
  const warning = get('warning');
  warning.hidden = state.windows === false || !state.unsigned || !!state.finished;
  warning.textContent = warning.hidden ? '' : format(locale, 'unsigned');
  get('restart').hidden = !(state.finished && state.canRestart);
  get('showFile').hidden = !(state.finished && state.canReveal);
  const bar = get('progress');
  const percent = state.total > 0 ? Math.min(100, Math.floor(state.bytes * 100 / state.total)) : 0;
  bar.hidden = !!state.finished;
  if (['checking','connecting','saving','verifying','opening','waitingWindows'].includes(state.phase)) bar.removeAttribute('value');
  else bar.value = percent;
  const mb = value => megabytes.format(value / 1048576);
  const amount = get('amount');
  if (countdown !== undefined) { clearTimeout(countdown); countdown = undefined; }
  amount.hidden = !!state.finished;
  amount.dir = 'ltr';
  amount.textContent = ['downloading','retrying'].includes(state.phase) && state.total > 0
    ? percentText.format(percent / 100) + ' · ' + mb(state.bytes) + ' / ' + mb(state.total) + ' MB' : '';
  if (waitingForWindows && Number.isFinite(state.waitUntil)) {
    amount.dir = direction(locale);
    const tick = () => {
      const remaining = state.waitUntil - Date.now();
      const left = Math.ceil(remaining / 1000);
      amount.textContent = left > 1 ? format(locale, 'seconds', {count:left.toLocaleString(locale)}) : format(locale, 'finishing');
      // A timer can fire just before a second changes or after a delayed frame.
      // Schedule the next boundary from the original launch deadline.
      const next = remaining - (left - 1) * 1000;
      countdown = left > 1 ? setTimeout(tick, Math.max(16, next)) : undefined;
    };
    tick();
  }
  const waiting = finalCheck || waitingForWindows || state.phase === 'saving';
  const close = state.canRestart ? 'later' : waiting ? 'cancelWait' : state.phase === 'checking' ? 'cancelCheck'
    : ['connecting','retrying','downloading','verifying'].includes(state.phase) ? 'cancelDownload' : 'close';
  get('close').textContent = format(locale, close);
  document.body.hidden = false;
});
get('restart').onclick = () => window.editorlmUpdate.restart();
get('close').onclick = () => window.editorlmUpdate.close();
get('showFile').onclick = () => window.editorlmUpdate.showFile();
