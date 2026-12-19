'use strict';
const by = id => document.getElementById(id);
const startWebtop = location.hash.startsWith('#webtop-');
const token = location.hash.slice(startWebtop ? 8 : 1);
history.replaceState(null, '', '/');
const titles = { teacher_grades: 'מערכת הציונים · חשבון מורה', grades_connection: 'בדיקת כניסה למערכת הציונים', connection: 'בדיקת חיבור לסמארטסקול', schedule: 'מערכת שעות', students: 'רשימת תלמידים', homework: 'שיעורי בית',
  exams: 'מבחנים במשו״ב', behavior: 'נוכחות והתנהגות', messages: 'כותרות הודעות בחשבון' };
let state, ticket, done = false, timer;
let choices = [], selection = false;
const errors = {
  question: 'הקלידו שאלה קצרה על הדוח, ללא קישורים או פרטי כניסה.',
  grade_page: 'השאירו לשונית אחת של מערכת הציונים פתוחה והמתינו לסיום טעינת הדוח.',
  grade_tables: 'לא נמצאה טבלה נתמכת. נסו דוח תצוגה או סמנו טקסט באתר ובחרו בקריאת טקסט מסומן.',
  grade_selection: 'סמנו בעזרת העכבר טקסט מוצג בדוח אחד באתר וחזרו לכאן. שדות הזנה אינם נקראים.',
  grade_columns: 'בחרו לפחות עמודה אחת עם טקסט מוצג.',
  grade_limit: 'יש יותר מדי נתונים לקריאה אחת. צמצמו את הדוח, בחרו פחות עמודות או סמנו קטע קצר.',

  grades_home: 'עמוד הבית של מערכת הציונים עדיין לא זוהה. השאירו לשונית אחת של סמארטסקול פתוחה בעמוד default.aspx.',
  chrome: 'לא ניתן לפתוח את Chrome. ודאו שהוא מותקן במחשב.',
  sign_in: 'טרם התקבלה גישה לנתונים. השלימו את הכניסה בחלון שנפתח והשאירו לשונית Webtop אחת פתוחה.',
  children: 'האתר החזיר רשימת תלמידים ריקה. בדקו בחלון הרשמי אם מוצגים תלמידים בחשבון.',
  student_format: 'פעולה זו דורשת רשימת ילדים בחשבון הורה. בחשבון מורה אפשר לבקש מהסוכן בדיקת חיבור לסמארטסקול.',
  format: 'מבנה הנתונים שהתקבל מסמארטסקול אינו מוכר לתוסף.',
  portal: 'הדפדפן לא הצליח לקבל נתונים מהאתר. ודאו שעמוד הבית פתוח. אין צורך להזין שוב סיסמה.',
  closed: 'החלון של סמארטסקול אינו זמין. פתחו אותו מחדש.'
};
function closeView(note) {
  done = true;
  clearInterval(timer);
  by('remaining').hidden = true;
  by('credentials').reset();
  by('question').value = '';
  by('find').hidden = true;
  by('preview').textContent = '';
  clearGrades();
  by('kid').replaceChildren();
  for (const id of ['credentials','choose','grades','result','cancel','problem']) by(id).hidden = true;
  by('note').textContent = note;
}
async function request(action, values = {}) {
  const res = await fetch('/local', { method: 'POST', cache: 'no-store', credentials: 'omit',
    headers: { 'content-type': 'application/json', 'x-school-request': token },
    body: JSON.stringify({ action, site: by('site').value, ...values }) });
  if (res.status === 502) throw Error((await res.json()).error);
  if (!res.ok) throw Error(String(res.status));
  return res.json();
}
function run(fn) {
  return async event => {
    event?.preventDefault();
    if (done) return;
    by('problem').textContent = '';
    const controls = document.querySelectorAll('button,select,input,textarea');
    controls.forEach(el => el.disabled = true);
    try { await fn(); }
    catch (e) {
      if (Object.hasOwn(errors, e.message)) by('problem').textContent = errors[e.message];
      else if (e.message === '429') by('problem').textContent = 'יש להמתין דקה לפני ניסיון נוסף.';
      else if (e.message === '503') by('problem').textContent = 'לא ניתן לגשת לפרטי הכניסה השמורים. בדקו את הרשאות חשבון המשתמש במחשב.';
      else if (e.message === '400') by('problem').textContent = 'הבקשה נכשלה. בדקו את הפרטים ואת זמינות המערכת. אם נדרש אימות נוסף יש להשתמש בפורטל הרשמי.';
      else closeView('החיבור המקומי הסתיים. אפשר לפתוח בקשה חדשה.');
    } finally { controls.forEach(el => el.disabled = false); }
  };
}
function fields() {
  const webtop = by('site').value === 'webtop';
  const fresh = !state.saved && !webtop;
  by('mashov').hidden = webtop;
  by('webtop').hidden = !webtop;
  by('returnToApp').hidden = true;
  by('openWebtop').textContent = 'פתיחת האתר הרשמי של סמארטסקול';
  by('openWebtop').className = '';
  by('fresh').hidden = !fresh;
  by('remove').hidden = !state.saved;
  by('remove').textContent = webtop ? 'מחיקת פרטי כניסה קודמים מהמחשב' : 'מחיקת פרטי הכניסה מהמחשב';
  by('school').hidden = by('site').value !== 'mashov';
  by('semel').required = fresh && !by('school').hidden;
  by('username').required = by('password').required = fresh;
  by('saved').hidden = fresh;
  by('saveOption').hidden = !!state.unavailable;
  by('storageNotice').hidden = !state.unavailable;
  by('storageNotice').textContent = 'האחסון המאובטח אינו זמין. אפשר להתחבר ללא שמירה.';
}
async function setup() {
  for (const id of ['username','password','semel']) by(id).value = '';
  by('remember').checked = false;
  state = await request('state');
  if (!timer) {
    if (state.localOnly) by('note').textContent = 'התוכן יוצג במחשב בלבד.';
    const tick = () => {
      const left = Math.ceil((state.expiresAt - Date.now())/1000);
      if (left <= 0) return closeView('זמן הבקשה הסתיים. אפשר לסגור את החלון.');
      by('clock').textContent = Math.floor(left/60) + ':' + String(left%60).padStart(2,'0');
      by('remaining').hidden = false;
    };
    timer = setInterval(tick,1000);
    tick();
    if (done) return;
  }
  by('title').textContent = titles[state.section];
  if (['connection','grades_connection','teacher_grades'].includes(state.section)) {
    by('site').hidden = document.querySelector('label[for="site"]').hidden = true;
    by('instructions').textContent = 'כשמוצג ״ריכוז מידע״ או עמוד הבית, השאירו אותו פתוח וחזרו לכאן. הבדיקה תציג רק את מצב החיבור, ללא שמות או רשימות תלמידים.';
    by('share').textContent = 'אישור חד־פעמי לשליחת מצב החיבור בלבד';
  }
  if (state.section === 'exams') by('site').options[1].disabled = true;
  fields();
  if (['grades_connection','teacher_grades'].includes(state.section)) {
    by('portalHost').textContent = 'www.smartschool.co.il';
    by('openWebtop').textContent = 'פתיחת מערכת הציונים של סמארטסקול';
    by('instructions').textContent = 'לאחר הכניסה השאירו את עמוד הבית פתוח וחזרו לכאן. התוסף יבדוק רק את כתובת העמוד. אין צורך לפתוח את Webtop.';
  }
  if (state.section === 'teacher_grades') {
    by('find').hidden = false;
    by('question').value = state.question;
    by('question').readOnly = !!state.question;
    by('names').checked = state.names;
    by('instructions').textContent = 'התחברו בחשבון המורה. בעמוד הבית חזרו לכאן. אם מופיעה שאלה, אישור הכניסה יתחיל את החיפוש במחשב.';
    if (state.question) by('connect').textContent = 'השלמתי את האימות · אישור חיפוש מקומי';
  }
  by('credentials').hidden = by('cancel').hidden = false;
}
by('site').onchange = run(setup);
by('remove').onclick = run(async () => {
  if (confirm('למחוק את פרטי הכניסה השמורים למערכת זו מהמחשב?')) {
    await request('remove');
    await setup();
  }
});
by('openWebtop').onclick = run(async () => {
  by('returnToApp').hidden = true;
  await request('open', { regular: by('regular').checked });
  by('openWebtop').textContent = 'סגירה ופתיחה מחדש של האתר';
  by('openWebtop').className = 'secondary';
  by('returnToApp').hidden = false;
});
by('connect').onclick = run(async () => {
  const data = await request('connect');
  if (done) return;
  if (state.section === 'teacher_grades' && data.ready) {
    by('credentials').hidden = true;
    by('grades').hidden = false;
    by('search').hidden = false;
    if (by('question').value.trim()) return searchReports();
    return;
  }
  if (!['connection','grades_connection'].includes(state.section)) return showStudents(data);
  by('credentials').hidden = true;
  showPreview(data);
});
by('credentials').onsubmit = run(async () => {
  if (by('site').value !== 'mashov') return;
  const payload = { saved: state.saved, remember: by('remember').checked };
  if (!state.saved) for (const id of ['username','password','semel']) payload[id] = by(id).value;
  by('password').value = '';
  await showStudents(await request('login', payload));
});
async function showStudents({students, saveFailed}) {
  if (done) return;
  by('credentials').hidden = true;
  if (saveFailed) by('note').textContent = 'התחברת, אך שמירת פרטי הכניסה במחשב נכשלה.';
  by('username').value = by('semel').value = '';
  by('kid').replaceChildren(...students.map((name,i) => new Option(name, String(i))));
  by('student').hidden = ['messages','students'].includes(state.section);
  by('scope').textContent = state.section === 'messages' ? 'עד 20 כותרות אחרונות מכל החשבון, ללא קבצים מצורפים.' : '';
  by('choose').hidden = false;
  if (state.section === 'students') await readSelection();
}
by('kid').onchange = () => { by('result').hidden = true; ticket = undefined; };
async function readSelection() {
  by('result').hidden = true;
  const data = await request('read', { index: Number(by('kid').value) });
  showPreview(data);
}
function showPreview(data) {
  if (done) return;
  ticket = data.ticket;
  by('preview').textContent = data.empty ? 'לא התקבלו רשומות להצגה.' : data.text;
  by('consent').hidden = !ticket || state.localOnly;
  by('result').hidden = false;
}
function clearPreview() {
  ticket = undefined;
  by('preview').textContent = '';
  by('result').hidden = by('gradeActions').hidden = by('consent').hidden = true;
}
function clearGrades() {
  clearPreview();
  choices = [];
  by('match').textContent = by('summary').textContent = '';
  by('gradeChoice').hidden = true;
  by('table').replaceChildren();
  by('columns').replaceChildren();
}
function chooseTable() {
  clearPreview();
  const table = choices[Number(by('table').value)];
  const notes = [];
  if (table.title) notes.push(table.title);
  if (table.linked) notes.push('דוח מקושר');
  if (table.missingNames) notes.push('לא זוהתה עמודת שם. בדקו את העמודות.');
  if (table.groupFiltered) notes.push('נכללו רק שורות עם כיתה תואמת שזוהתה במפורש.');
  if (table.verifyGroup) notes.push('הכיתה לא זוהתה בכותרת. ודאו שזו הכיתה המבוקשת.');
  if (table.verifyDate) notes.push('בדקו את תאריכי הדוח ואת סדר המבחנים.');
  by('match').textContent = notes.join(' · ');
  by('columns').replaceChildren(...table.columns.map((value,i)=>{
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!table.suggested?.includes(i);
    input.value = String(i);
    label.append(input,' ' + (i+1) + '. ' + (value || 'ללא כותרת'));
    return label;
  }));
}
async function gradePreview(statusOnly = false) {
  clearPreview();
  const table = selection ? 0 : Number(by('table').value);
  const columns = selection ? [0] : [...by('columns').querySelectorAll('input:checked')].map(e=>Number(e.value));
  const data = await request('preview',{table,columns,statusOnly});
  if (done) return;
  showPreview(data);
  by('consent').hidden = state.localOnly || !statusOnly;
  by('gradeActions').hidden = state.localOnly || statusOnly;
  if (!statusOnly && choices[table]?.suggested) {
    by('manualHelp').textContent = 'לשינוי הדוח אפשר לפתוח אותו באתר ולחפש שוב, או לבחור ידנית.';
  }
  by('share').textContent = statusOnly ? 'אישור שליחת הודעת המצב בלבד' : 'אישור שליחת הנתונים המוצגים למודל';
}
function displayChoices() {
  by('table').replaceChildren(...choices.map((entry,i)=>{
    const title = entry.title || (entry.suggested ? entry.columns.filter(Boolean).slice(0,3).join(' · ') : '');
    return new Option((i+1) + '. ' + (title || 'טבלה') + ' · ' + entry.count + ' שורות · ' +
      entry.columns.length + ' עמודות',String(i));
  }));
  chooseTable();
  by('gradeChoice').hidden = false;
}
async function searchReports() {
  clearGrades();
  const question = by('question').value.trim();
  by('summary').textContent = 'מחפש טבלאות מתאימות במערכת הציונים…';
  let data;
  try {
    data = await request('search',{question,names:by('names').checked,links:by('links').checked});
  } finally { by('summary').textContent = ''; }
  if (done) return;
  choices = data.choices;
  selection = false;
  const {checked, unavailable, limited, ambiguous} = data.summary;
  const summary = [];
  if (checked) summary.push('קישורים שנבדקו ' + checked + '.');
  if (unavailable || limited) summary.push('חלק מהדוחות לא נבדקו או לא נטענו.');
  if (!choices.length) {
    summary.push('לא נמצאה התאמה. פתחו את הדוח באתר, בחרו כיתה אם צריך ולחצו על חיפוש חוזר. אפשר גם לזהות טבלאות ידנית.');
  } else {
    summary.push('נמצאו ' + choices.length + ' טבלאות. ' + (ambiguous ?
      'כמה התאמות דומות. בחרו את הדוח המתאים לפני השיתוף.' : 'מוצגת ההתאמה הראשונה.'));
    summary.push('בדקו את העמודות והשורות. סינון לפי ציונים וחישובים יתבצעו בצ׳אט רק אחרי אישור.');
  }
  by('summary').textContent = summary.join(' ');
  if (!choices.length) by('summary').scrollIntoView({block:'nearest'});
  if (!choices.length) return;
  displayChoices();
  await gradePreview();
  if (!done) by('summary').scrollIntoView({block:'start'});
}
by('search').onclick = run(searchReports);
for (const id of ['question','names','links']) by(id).oninput = clearGrades;
async function scan(mode) {
  clearGrades();
  const data = await request('scan',{mode});
  if (done) return;
  choices = data.choices;
  selection = mode === 'selection';
  if (selection) return gradePreview();
  displayChoices();
}
by('tables').onclick = run(()=>scan('tables'));
by('selection').onclick = run(()=>scan('selection'));
by('table').onchange = run(async ()=>{
  chooseTable();
  if (choices[Number(by('table').value)].suggested) await gradePreview();
});
by('columns').onchange = clearPreview;
by('gradeRead').onclick = run(()=>gradePreview());
by('receipt').onclick = run(()=>gradePreview(true));
by('prepare').onclick = run(async ()=>{
  by('gradeActions').hidden = true;
  by('consent').hidden = false;
  by('preview').scrollIntoView({block:'nearest'});
});
by('read').onclick = run(readSelection);
by('cancel').onclick = run(async () => { await request('cancel'); closeView('הבקשה הסתיימה ללא שיתוף. אפשר לסגור את החלון.'); });
by('share').onclick = run(async () => { await request('approve', { ticket }); closeView('אישרת את שליחת התוצאה לבקשה זו בלבד. אפשר לסגור את החלון.'); });
window.addEventListener('pagehide', () => {
  if (!done) {
    fetch('/local', { method: 'POST', keepalive: true, credentials: 'omit',
      headers: { 'content-type': 'application/json', 'x-school-request': token, 'x-school-cancel': 'yes' },
      body: JSON.stringify({ action: 'cancel' }) }).catch(() => {});
    closeView('החלון נסגר.');
  }
});
if (startWebtop) by('site').value = 'webtop';
if (/^[a-f0-9]{64}$/.test(token)) run(setup)();
else closeView('יש לפתוח את החלון מתוך בקשה מקומית חדשה.');
