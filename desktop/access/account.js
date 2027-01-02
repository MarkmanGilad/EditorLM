'use strict';
const {locales, nativeNames, direction, isLocale} = window.EditorLmLanguages;
const {format} = window.EditorLmAccountText;
const get = id => document.getElementById(id);
const stepOf = { initial: 1, openingBrowser: 1, loginFailed: 1, browser: 1, signIn: 1, checking: 2, subscription: 2, unavailable: 2, failed: 2,
  starterConsent: 3, preparing: 3, prepareFailed: 3, workspaceFailed: 3 };
const taglines = { 1: 'tagline', 2: 'local', 3: 'waitHere' };
const phaseTaglines = {browser:'browserHint', prepareFailed:'prepareHint', workspaceFailed:'workspaceHint',
  starterConsent:'starterHint', unavailable:'unavailableHint', failed:'failedHint'};
const language = get('language');
for (const code of locales) {
  const option = document.createElement('option');
  option.value = option.lang = code;
  option.dir = direction(code);
  option.textContent = nativeNames[code];
  language.append(option);
}
language.onchange = () => window.editorlmAccount.act('locale:' + language.value);
let locked = false, selective = false, locale;
const t = key => format(locale, key);

function setLanguage(next) {
  locale = isLocale(next) ? next : 'en';
  document.documentElement.lang = language.value = locale;
  document.documentElement.dir = language.dir = direction(locale);
  language.setAttribute('aria-label', t('language'));
  language.title = t('language');
  document.querySelector('.steps').setAttribute('aria-label', t('steps'));
  get('tasks').setAttribute('aria-label', t('tasks'));
  document.querySelector('.arrow').textContent = direction(locale) === 'rtl' ? '←' : '→';
  for (const item of document.querySelectorAll('[data-label]')) item.textContent = t(item.dataset.label);
}

// Keep the existing approved Hebrew disclosure and the English disclosure
// from installer.iss (FirstSetup). Do not substitute ordinary UI translations.
function showSetupNotice() {
  const notice = get('notice');
  const label = get('notice-language');
  notice.lang = locale === 'he' ? 'he' : 'en';
  notice.dir = direction(notice.lang);
  label.hidden = notice.lang === locale;
  label.textContent = label.hidden ? '' : t('englishNotice');
  const agents = selective ? 'הסוכנים שנבחרו' : 'Codex,\u200f Claude Code ו־Copilot';
  notice.textContent = notice.lang === 'he'
    ? 'הכניסה מאשרת הכנת פרויקט עם ' + agents + ', עיבוד מקומי ואינדוקס לצורך חיפוש סמנטי בחיוב קרדיטים של EditorLM. בחיבור החשבון בדפדפן אפשר לאשר גם זיהוי טקסט בעמודים סרוקים באמצעות Microsoft Azure. השימוש בסוכן מחויב בחשבון שלך אצל הספק.'
    : 'Connecting your account sets up the first project with the assistants you choose. Local document processing and semantic search are enabled. Search indexing uses EditorLM credits. Assistant usage is covered by your provider. Recognition of scanned pages with Microsoft Azure is optional.';
}

const agentOptions = get('agent-options');
function selectedIds() {
  return Array.from(agentOptions.querySelectorAll('input:checked'), box => box.value);
}
agentOptions.onchange = () => {
  const ids = selectedIds();
  get('login').disabled = !ids.length;
  if (ids.length) window.editorlmAccount.act('agents:' + ids.join(','));
};

function renderTasks(tasks) {
  const list = get('tasks');
  list.hidden = !Array.isArray(tasks) || !tasks.length;
  if (list.hidden) return;
  list.replaceChildren(...tasks.map(task => {
    const row = document.createElement('li');
    row.dataset.state = task.state;
    const mark = document.createElement('span'); mark.className = 'st';
    const name = document.createElement('span'); name.className = 'name'; name.dir = 'auto'; name.textContent = task.name;
    row.append(mark, name);
    if (task.state === 'run' && typeof task.percent === 'number') {
      const bar = document.createElement('span'); bar.className = 'bar';
      const fill = document.createElement('i'); fill.style.width = Math.max(2, Math.min(100, task.percent)) + '%';
      bar.append(fill); row.append(bar);
    }
    const detail = document.createElement('small'); detail.dir = 'auto';
    detail.textContent = task.detail || t(task.state === 'failed' ? 'stopped' : task.state);
    row.append(detail);
    return row;
  }));
}

function render(message, phase = 'initial', tasks) {
  document.body.dataset.phase = phase;
  get('heading').textContent = t(phase);
  get('message').textContent = message;
  const step = stepOf[phase] || 0;
  for (const item of document.querySelectorAll('.steps li')) {
    const own = Number(item.dataset.step);
    item.className = own < step ? 'done' : own === step ? 'on' : '';
    if (own === step) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
  }
  get('tagline').textContent = t(phaseTaglines[phase] || taglines[step] || taglines[1]);
  renderTasks(phase === 'preparing' || phase === 'prepareFailed' ? tasks : undefined);
  get('agent-choice').hidden = selective || locked || phase !== 'initial';
  agentOptions.hidden = !selective || locked || !['initial', 'signIn'].includes(phase);
  get('login').disabled = !agentOptions.hidden && !selectedIds().length;
  const retry = get('retry');
  retry.textContent = t(phase === 'workspaceFailed' ? 'retryOpen' : phase === 'prepareFailed' ? 'retry' : 'checkAgain');
  retry.className = ['prepareFailed','workspaceFailed','unavailable','failed','saveFailed'].includes(phase) ? 'primary' : 'secondary';
  retry.hidden = !['subscription','unavailable','failed','prepareFailed','workspaceFailed','saveFailed'].includes(phase);
  const login = get('login');
  login.className = phase === 'browser' ? 'secondary' : 'primary';
  get('login-label').textContent = t(phase === 'starterConsent' ? 'confirm'
    : phase === 'browser' ? 'reopen' : phase === 'loginFailed' ? 'signInAgain' : 'login');
  login.hidden = locked || ['openingBrowser','preparing','prepareFailed','workspaceFailed','checking','subscription','saving','saveFailed'].includes(phase);
  get('save').hidden = !locked || phase === 'saving';
  const account = get('account');
  account.hidden = ['openingBrowser','browser','loginFailed'].includes(phase);
  const inActions = phase === 'subscription';
  const container = document.querySelector(inActions ? '.actions' : '.links');
  if (container !== account.parentElement) container.prepend(account);
  account.className = inActions ? 'primary' : '';
  account.textContent = t(inActions ? 'renew' : 'manage');
}
get('first-agent').onchange = event => window.editorlmAccount.act('first:' + event.target.value);
for (const action of ['login','account','retry','diagnostics','save']) {
  get(action).onclick = () => window.editorlmAccount.act(action);
}
let lastTasks;
window.editorlmAccount.status((message, phase, tasks, choose, next = 'en', temporary = false) => {
  if (locale !== next || selective !== (choose === true)) {
    selective = choose === true;
    setLanguage(next);
    showSetupNotice();
  }
  get('language-warning').hidden = !temporary;
  get('language-warning').textContent = temporary ? t('languageTemporary') : '';
  if (tasks !== undefined) lastTasks = tasks;
  render(message, phase, lastTasks);
  document.body.hidden = false;
});
window.editorlmAccount.locking(() => {
  locked = true;
  render(get('message').textContent, document.body.dataset.phase, lastTasks);
});
