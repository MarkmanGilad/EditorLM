'use strict';
const messages={checking:'בודקים אם קיים עדכון…',current:'הגרסה המותקנת מעודכנת. אין צורך להתקין דבר.',unavailable:'לא ניתן לבדוק עדכון כעת. בדוק את החיבור ונסה שוב.',connecting:'מתחברים להורדת העדכון…',downloading:'מורידים את העדכון. אפשר להמשיך לעבוד עד סיום ההורדה.',
  retrying:'החיבור נקטע. מנסים להמשיך את ההורדה אוטומטית…',
  verifying:'ההורדה הסתיימה. מאמתים את הקובץ…',verified:'העדכון הורד ואומת.',
  saving:'שומרים את העבודה לפני ההתקנה…',
  offerChanged:'העדכון הזמין השתנה. בדוק שוב ועדכן מתוך פאנל EditorLM.',
  componentInvalid:'לא ניתן לאמת את קובץ העדכון במחשב. העורך נשאר פתוח. בחרו ״הורדת עדכון״ בפאנל EditorLM כדי לנסות שוב.',
  componentReady:'העדכון מוכן. העבודה תישמר בכל החלונות ו־EditorLM ייפתח מחדש. אפשר גם להמשיך לעבוד ולעדכן בפתיחה הבאה.',
  restartFailed:'לא ניתן להפעיל מחדש כעת. יש לסגור את כל חלונות EditorLM ולפתוח את היישום מחדש. רענון החלון לא יפעיל את העדכון.',
  opening:'פותחים את מתקין העדכון…',installer:'ההתקנה התחילה. העורך ייפתח מחדש בסיום העדכון.',
  waitingWindows:'אם כבר אישרתם, המתינו. בדיקת הקובץ עלולה להימשך יותר מדקה. אם טרם אישרתם, חפשו חלון אישור ב־Alt+Tab.',
  saveIncomplete:'השמירה לא הושלמה. העורך נשאר פתוח. שמרו את העבודה ונסו שוב.',
  windowsStopped:'המתקין לא נפתח. העורך נשאר פתוח. אפשר לנסות שוב מתוך העורך בלי להוריד מחדש.',
  windowsTimeout:'לא התקבל אישור מ־Windows שהמתקין נפתח. העורך נשאר פתוח. אם נותר חלון אישור של Windows, סגרו אותו לפני ניסיון נוסף.',
  installerFailed:'פתיחת המתקין לא הושלמה. העורך נשאר פתוח. אפשר לנסות שוב מתוך העורך.',
  failed:'ההורדה או אימות הקובץ נכשלו. אפשר לנסות שוב מתוך העורך.'};
let countdown;
window.editorlmUpdate.status(state=>{
  document.body.dataset.phase=state.phase;
  document.getElementById('version').textContent=state.version;
  const finalCheck=state.phase==='verifying' && typeof state.windows==='boolean';
  const waitingForWindows=state.windows && ['opening','waitingWindows'].includes(state.phase);
  const message=document.getElementById('message');
  if (state.component && state.phase==='saving') message.textContent='שומרים את העבודה בכל החלונות לפני ההפעלה מחדש…';
  else if (finalCheck) message.textContent=state.windows?'בודקים את הקובץ לפני פתיחת המתקין…':'בודקים את החתימה ואת תקינות העדכון למק…';
  else if (waitingForWindows && state.phase==='opening') message.textContent='ממתינים לפתיחת המתקין ב־Windows. זה עשוי לקחת כמה עשרות שניות.';
  else message.textContent=messages[state.phase]||messages.connecting;
  document.getElementById('warning').hidden=!state.unsigned || !!state.finished;
  document.getElementById('restart').hidden=!(state.finished && state.canRestart);
  document.getElementById('showFile').hidden=!(state.finished && state.canReveal);
  const bar=document.getElementById('progress');
  const percent=state.total>0?Math.min(100,Math.floor(state.bytes*100/state.total)):0;
  bar.hidden=!!state.finished;
  if(['checking','connecting','saving','verifying','opening','waitingWindows'].includes(state.phase))bar.removeAttribute('value');else bar.value=percent;
  const mb=value=>(value/1048576).toFixed(1);
  const amount=document.getElementById('amount');
  if (countdown !== undefined) { clearTimeout(countdown); countdown=undefined; }
  amount.hidden=!!state.finished;
  amount.dir='ltr';
  amount.textContent=['downloading','retrying'].includes(state.phase)?`${percent}% · ${mb(state.bytes)} / ${mb(state.total)} MB`:'';
  if (waitingForWindows && Number.isFinite(state.waitUntil)) {
    amount.dir='rtl';
    const tick=()=>{
      const remaining=state.waitUntil-Date.now();
      const left=Math.ceil(remaining/1000);
      amount.textContent=left>1?'נותרו עד '+left+' שניות להמתנה':'מסיימים את ההמתנה…';
      // A timer can fire just before a second changes or after a delayed frame.
      // Schedule the next boundary from the original launch deadline.
      const next=remaining-(left-1)*1000;
      countdown=left>1?setTimeout(tick,Math.max(16,next)):undefined;
    };
    tick();
  }
  const waiting=finalCheck || waitingForWindows || state.phase==='saving';
  document.getElementById('close').textContent=state.canRestart?'מאוחר יותר':waiting?'ביטול ההמתנה':state.phase==='checking'?'ביטול בדיקה':['connecting','retrying','downloading','verifying'].includes(state.phase)?'ביטול הורדה':'סגור';
});
document.getElementById('restart').onclick=()=>window.editorlmUpdate.restart();
document.getElementById('close').onclick=()=>window.editorlmUpdate.close();
document.getElementById('showFile').onclick=()=>window.editorlmUpdate.showFile();
