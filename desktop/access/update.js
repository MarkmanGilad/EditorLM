'use strict';
const messages={checking:'בודקים אם קיים עדכון…',current:'הגרסה המותקנת מעודכנת. אין צורך להתקין דבר.',unavailable:'לא ניתן לבדוק עדכון כעת. בדוק את החיבור ונסה שוב.',connecting:'מתחברים להורדת העדכון…',downloading:'מורידים את העדכון. אפשר להמשיך לעבוד עד סיום ההורדה.',
  retrying:'החיבור נקטע. מנסים להמשיך את ההורדה אוטומטית…',
  verifying:'ההורדה הסתיימה. מאמתים את הקובץ…',verified:'העדכון הורד ואומת.',
  offerChanged:'העדכון הזמין השתנה. בדוק שוב ועדכן מתוך פאנל EditorLM.',
  componentReady:'עדכון הרכיבים מוכן. סגור את כל חלונות EditorLM ופתח מחדש כדי להפעיל אותו.',
  opening:'פותחים את מתקין העדכון…',installer:'המתקין הופעל. ייתכן ש־Windows יבקש אישור. בסיום ההתקנה EditorLM ייפתח מחדש.',
  waitingWindows:'ממתינים ל־Windows. אם נפתח חלון אישור, בחרו בו אם להמשיך. אפשר לחפש אותו באמצעות Alt+Tab.',
  failed:'העדכון לא הושלם. אפשר לנסות שוב דרך העורך.'};
let countdown;
window.editorlmUpdate.status(state=>{
  document.body.dataset.phase=state.phase;
  document.getElementById('version').textContent=state.version;
  const finalCheck=state.windows && state.phase==='verifying';
  document.getElementById('message').textContent=finalCheck?'בודקים את הקובץ לפני פתיחת המתקין…':messages[state.phase]||messages.connecting;
  document.getElementById('warning').hidden=!state.unsigned;
  const bar=document.getElementById('progress');
  const percent=state.total>0?Math.min(100,Math.floor(state.bytes*100/state.total)):0;
  bar.hidden=['current','unavailable','failed','installer','componentReady','offerChanged'].includes(state.phase);
  if(['checking','connecting','verifying','opening','waitingWindows'].includes(state.phase))bar.removeAttribute('value');else bar.value=percent;
  const mb=value=>(value/1048576).toFixed(1);
  const amount=document.getElementById('amount');
  if (countdown !== undefined) { clearInterval(countdown); countdown=undefined; }
  amount.dir='ltr';
  amount.textContent=['downloading','retrying'].includes(state.phase)?`${percent}% · ${mb(state.bytes)} / ${mb(state.total)} MB`:'';
  if (state.phase==='waitingWindows' && Number.isFinite(state.waitUntil)) {
    amount.dir='rtl';
    const tick=()=>{
      const left=Math.max(0,Math.ceil((state.waitUntil-Date.now())/1000));
      amount.textContent=left>1?'ההמתנה תסתיים בעוד '+left+' שניות':'מסיימים את ההמתנה…';
    };
    tick();
    countdown=setInterval(tick,1000);
  }
  const waiting=finalCheck || (state.windows && ['opening','waitingWindows'].includes(state.phase));
  document.getElementById('close').textContent=waiting?'ביטול ההמתנה':state.phase==='checking'?'ביטול בדיקה':['connecting','retrying','downloading','verifying'].includes(state.phase)?'ביטול הורדה':'סגור';
});
document.getElementById('close').onclick=()=>window.editorlmUpdate.close();
