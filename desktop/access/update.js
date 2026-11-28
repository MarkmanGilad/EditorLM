'use strict';
const messages={connecting:'מתחברים להורדת העדכון…',downloading:'מורידים את העדכון. אפשר להמשיך לעבוד עד סיום ההורדה.',
  verifying:'ההורדה הסתיימה. מאמתים את הקובץ…',verified:'העדכון הורד ואומת. יש לאשר את פתיחת המתקין בחלון ההודעה.',
  opening:'פותחים את מתקין העדכון…',installer:'המתקין הופעל. המשך בחלון ההתקנה; ייתכן שנדרש אישור של Windows. בסיום יש לפתוח מחדש את EditorLM.',
  failed:'העדכון לא הושלם. אפשר לנסות שוב דרך העורך.'};
window.editorlmUpdate.status(state=>{
  document.body.dataset.phase=state.phase;
  document.getElementById('version').textContent=state.version;
  document.getElementById('message').textContent=messages[state.phase]||messages.connecting;
  document.getElementById('warning').hidden=!state.unsigned;
  const bar=document.getElementById('progress');
  const percent=state.total>0?Math.min(100,Math.floor(state.bytes*100/state.total)):0;
  if(state.phase==='connecting'||state.phase==='opening')bar.removeAttribute('value');else bar.value=percent;
  const mb=value=>(value/1048576).toFixed(1);
  document.getElementById('amount').textContent=state.phase==='downloading'?`${percent}% · ${mb(state.bytes)} / ${mb(state.total)} MB`:'';
  document.getElementById('close').textContent=['connecting','downloading','verifying'].includes(state.phase)?'ביטול הורדה':'סגור';
});
document.getElementById('close').onclick=()=>window.editorlmUpdate.close();
