'use strict';
const messages={checking:'בודקים אם קיים עדכון…',current:'הגרסה המותקנת מעודכנת. אין צורך להתקין דבר.',unavailable:'לא ניתן לבדוק עדכון כעת. בדוק את החיבור ונסה שוב.',connecting:'מתחברים להורדת העדכון…',downloading:'מורידים את העדכון. אפשר להמשיך לעבוד עד סיום ההורדה.',
  retrying:'החיבור נקטע. מנסים להמשיך את ההורדה אוטומטית…',
  verifying:'ההורדה הסתיימה. מאמתים את הקובץ…',verified:'העדכון הורד ואומת.',
  offerChanged:'העדכון הזמין השתנה. בדוק שוב ועדכן מתוך פאנל EditorLM.',
  componentReady:'עדכון הרכיבים מוכן. סגור את כל חלונות EditorLM ופתח מחדש כדי להפעיל אותו.',
  opening:'פותחים את מתקין העדכון…',installer:'המתקין הופעל. ייתכן ש־Windows יבקש אישור. בסיום ההתקנה EditorLM ייפתח מחדש.',
  failed:'העדכון לא הושלם. אפשר לנסות שוב דרך העורך.'};
window.editorlmUpdate.status(state=>{
  document.body.dataset.phase=state.phase;
  document.getElementById('version').textContent=state.version;
  document.getElementById('message').textContent=messages[state.phase]||messages.connecting;
  document.getElementById('warning').hidden=!state.unsigned;
  const bar=document.getElementById('progress');
  const percent=state.total>0?Math.min(100,Math.floor(state.bytes*100/state.total)):0;
  bar.hidden=['current','unavailable','failed','installer','componentReady','offerChanged'].includes(state.phase);
  if(state.phase==='checking'||state.phase==='connecting'||state.phase==='opening')bar.removeAttribute('value');else bar.value=percent;
  const mb=value=>(value/1048576).toFixed(1);
  document.getElementById('amount').textContent=['downloading','retrying'].includes(state.phase)?`${percent}% · ${mb(state.bytes)} / ${mb(state.total)} MB`:'';
  document.getElementById('close').textContent=state.phase==='checking'?'ביטול בדיקה':['connecting','retrying','downloading','verifying'].includes(state.phase)?'ביטול הורדה':'סגור';
});
document.getElementById('close').onclick=()=>window.editorlmUpdate.close();
