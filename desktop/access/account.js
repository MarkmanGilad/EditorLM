const titles = {
  preparing: 'מכינים את סביבת העבודה', workspaceFailed: 'הכנת הפרויקט ממתינה', prepareFailed: 'ההתקנה נעצרה', initial: 'כניסה לסביבת העבודה', browser: 'ממתינים לכניסה בדפדפן', checking: 'מאמתים את המנוי',
  subscription: 'נדרש מנוי פעיל', signIn: 'נדרשת כניסה מחדש', unavailable: 'החיבור לחשבון לא הושלם',
  saving: 'שומרים את העבודה', saveFailed: 'השמירה ממתינה', failed: 'הפעולה לא הושלמה'
};
let locked = false;
function render(message, phase = 'initial') {
  document.body.dataset.phase = phase;
  document.getElementById('heading').textContent = titles[phase] || titles.initial;
  document.getElementById('message').textContent = message;
  const retry = document.getElementById('retry');
  retry.textContent = phase === 'workspaceFailed' ? 'פתיחה מחדש וניסיון נוסף' : 'בדיקה חוזרת';
  retry.hidden = !['subscription','unavailable','failed','prepareFailed','workspaceFailed','saveFailed'].includes(phase);
  document.getElementById('login-label').textContent = phase === 'starterConsent' ? 'אישור והמשך' : phase === 'browser' ? 'פתיחה חוזרת של הדפדפן' : 'כניסה דרך הדפדפן';
  document.getElementById('login').hidden = locked || ['preparing','prepareFailed','workspaceFailed','checking','subscription','saving','saveFailed'].includes(phase);
  document.getElementById('save').hidden = !locked || phase === 'saving';
  if (phase === 'subscription') {
    document.querySelector('.actions').prepend(document.getElementById('account'));
    document.getElementById('account').classList.add('primary');
  } else {
    document.querySelector('footer').prepend(document.getElementById('account'));
    document.getElementById('account').classList.remove('primary');
  }
}
for (const action of ['login','account','retry','diagnostics','save']) {
  document.getElementById(action).onclick = () => window.editorlmAccount.act(action);
}
window.editorlmAccount.status(render);
window.editorlmAccount.locking(() => {
  locked = true;
  render(document.getElementById('message').textContent, document.body.dataset.phase);
});
