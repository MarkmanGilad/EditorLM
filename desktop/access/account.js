const titles = {
  openingBrowser: 'פותחים את הדפדפן', loginFailed: 'הכניסה לא הושלמה',
  preparing: 'מכינים את העורך', workspaceFailed: 'הכנת הפרויקט ממתינה', prepareFailed: 'ההתקנה נעצרה', initial: 'ברוכים הבאים', browser: 'ממתינים לכניסה בדפדפן', checking: 'מאמתים את המנוי',
  subscription: 'המנוי אינו פעיל', signIn: 'נדרשת כניסה מחדש', unavailable: 'החיבור לחשבון לא הושלם', starterConsent: 'אישור חד־פעמי',
  saving: 'שומרים את העבודה', saveFailed: 'השמירה ממתינה', failed: 'הפעולה לא הושלמה'
};
// Which of the three opening steps each phase belongs to.
const stepOf = { initial: 1, openingBrowser: 1, loginFailed: 1, browser: 1, signIn: 1, checking: 2, subscription: 2, unavailable: 2, failed: 2,
  starterConsent: 3, preparing: 3, prepareFailed: 3, workspaceFailed: 3 };
// The brand column says whether to wait or act, phase by phase.
const taglines = { 1: 'כתיבה מבוססת מקורות, עם הסוכן שלך, על המחשב שלך.', 2: 'העבודה שלך נשמרת תמיד במחשב שלך.', 3: 'אפשר להמתין. אין צורך ללחוץ על דבר.' };
const phaseTaglines = {
  browser: 'אם הדפדפן לא נפתח או שהכניסה נקטעה, אפשר לפתוח את דף הכניסה שוב.',
  prepareFailed: 'הרכיבים שכבר הותקנו נשמרו. לחיצה על ״נסה שוב״ משלימה רק את החסר.',
  workspaceFailed: 'אפשר להמשיך להמתין, או ללחוץ כדי לפתוח מחדש ולנסות שוב.',
  starterConsent: 'נדרש אישור אחד כדי להכין את הפרויקט.',
  unavailable: 'המסמכים שלך שמורים במחשב. אפשר לבדוק שוב כשהחיבור יחזור.',
  failed: 'המסמכים שלך שמורים במחשב. אפשר לנסות שוב.',
};
const taskWords = { done: 'מוכן', run: 'בתהליך', wait: 'ממתין', failed: 'נעצר' };
let locked = false, selective = false;
const agentOptions = document.getElementById('agent-options');
function selectedIds() {
  return Array.from(agentOptions.querySelectorAll('input:checked'), box => box.value);
}
agentOptions.onchange = () => {
  const ids = selectedIds();
  document.getElementById('login').disabled = !ids.length;
  if (ids.length) window.editorlmAccount.act('agents:' + ids.join(','));
};

function renderTasks(tasks) {
  const list = document.getElementById('tasks');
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
    detail.textContent = task.detail || taskWords[task.state] || '';
    row.append(detail);
    return row;
  }));
}

function render(message, phase = 'initial', tasks) {
  document.body.dataset.phase = phase;
  document.getElementById('heading').textContent = titles[phase] || titles.initial;
  document.getElementById('message').textContent = message;
  const step = stepOf[phase] || 0;
  for (const item of document.querySelectorAll('.steps li')) {
    const own = Number(item.dataset.step);
    item.className = own < step ? 'done' : own === step ? 'on' : '';
    if (own === step) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
  }
  document.getElementById('tagline').textContent = phaseTaglines[phase] || taglines[step] || taglines[1];
  renderTasks(phase === 'preparing' || phase === 'prepareFailed' ? tasks : undefined);
  document.getElementById('agent-choice').hidden = selective || locked || phase !== 'initial';
  agentOptions.hidden = !selective || locked || !['initial', 'signIn'].includes(phase);
  if (selective) document.getElementById('consent-agents').textContent = 'הסוכנים שנבחרו';
  document.getElementById('login').disabled = !agentOptions.hidden && !selectedIds().length;
  const retry = document.getElementById('retry');
  retry.textContent = phase === 'workspaceFailed' ? 'פתיחה מחדש וניסיון נוסף' : phase === 'prepareFailed' ? 'נסה שוב' : 'בדיקה חוזרת';
  retry.className = ['prepareFailed','workspaceFailed','unavailable','failed','saveFailed'].includes(phase) ? 'primary' : 'secondary';
  retry.hidden = !['subscription','unavailable','failed','prepareFailed','workspaceFailed','saveFailed'].includes(phase);
  const login = document.getElementById('login');
  login.className = phase === 'browser' ? 'secondary' : 'primary';
  document.getElementById('login-label').textContent = phase === 'starterConsent' ? 'אישור והמשך'
    : phase === 'browser' ? 'פתיחת דף הכניסה מחדש'
    : phase === 'loginFailed' ? 'ניסיון כניסה נוסף' : 'כניסה דרך הדפדפן';
  login.hidden = locked || ['openingBrowser','preparing','prepareFailed','workspaceFailed','checking','subscription','saving','saveFailed'].includes(phase);
  document.getElementById('save').hidden = !locked || phase === 'saving';
  const account = document.getElementById('account');
  account.hidden = ['openingBrowser','browser','loginFailed'].includes(phase);
  if (phase === 'subscription') {
    document.querySelector('.actions').prepend(account);
    account.className = 'primary';
    account.textContent = 'חידוש מנוי';
  } else {
    document.querySelector('.links').prepend(account);
    account.className = '';
    account.textContent = 'ניהול וחידוש מנוי';
  }
}
document.getElementById('first-agent').onchange = event => window.editorlmAccount.act('first:' + event.target.value);
for (const action of ['login','account','retry','diagnostics','save']) {
  document.getElementById(action).onclick = () => window.editorlmAccount.act(action);
}
let lastTasks;
window.editorlmAccount.status((message, phase, tasks, choose) => { selective = choose === true; if (tasks !== undefined) lastTasks = tasks; render(message, phase, lastTasks); });
window.editorlmAccount.locking(() => {
  locked = true;
  render(document.getElementById('message').textContent, document.body.dataset.phase, lastTasks);
});
