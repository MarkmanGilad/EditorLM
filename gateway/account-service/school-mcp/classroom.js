'use strict';
const $=id=>document.getElementById(id);
const token=location.hash.slice(1);
history.replaceState(null,'','/');
let mode,configured=false,localOnly=false,connected=false,closed=false,busy=false;
const root=$('body'), statusLine=$('status');
function element(tag,text,parent=root){
  const e=document.createElement(tag);
  e.textContent=text;parent.append(e);return e;
}
function clear(){root.replaceChildren();statusLine.textContent='';}
function done(text){closed=true;clear();$('close').hidden=true;element('p',text);}
async function api(action,fields={}){
  const response=await fetch('/local',{method:'POST',headers:{'Content-Type':'application/json','X-School-Request':token,
    'X-School-Cancel':action==='cancel'?'yes':'no'},body:JSON.stringify({action,...fields})});
  if(!response.ok) throw Error('local');
  return response.json();
}
function button(text,fn){
  const b=element('button',text);
  b.onclick=async()=>{
    if(busy || closed) return;
    busy=true;b.disabled=true;statusLine.textContent='טוען…';
    try{await fn();if(statusLine.textContent==='טוען…')statusLine.textContent='';}
    catch{statusLine.textContent='הפעולה לא הושלמה. בדקו הרשאות, סוג קובץ, בחירת עמודות ותוקף החלון. לפני ניסיון מילוי חוזר יש לבדוק אילו תאים השתנו באתר.';}
    finally{busy=false;b.disabled=false;}
  };
}
function input(title,type){
  const label=element('label',title+' ');
  const e=element('input','',label);e.type=type;return e;
}
function select(title,options,skip=false){
  const e=element('select','',element('label',title+' '));
  if(skip) e.add(new Option('ללא','-1'));
  options.forEach((s,i)=>e.add(new Option((i+1)+'. '+(s||'—'),String(i))));
  return ()=>Number(e.value);
}
window.addEventListener('pagehide',()=>{clear();});
window.addEventListener('pageshow',e=>{if(e.persisted)done('פתחו בקשה חדשה כדי להתחבר שוב.');});
$('close').onclick=async()=>{try{await api('cancel');}finally{done('החלון נסגר ללא שיתוף.');}};
async function signIn(drive=false){
  clear();
  const {login}=await api('authorize',{drive});
  const url=new URL(login);
  if(url.origin!=='https://accounts.google.com' || url.pathname!=='/o/oauth2/v2/auth') throw Error();
  location.replace(login);
}
async function loadCourses(){
  const {options}=await api('courses');
  clear();
  element('h2','הקורסים שלי ב־Classroom');
  if(!options.length) element('p','לא נמצאו קורסים פעילים שבהם החשבון שנבחר רשום כמורה.');
  else {
    const course=select('קורס',options);
    button('טעינת מטלות',async()=>{
      const {options}=await api('works',{index:course()});
      if(!options.length){statusLine.textContent='אין מטלות זמינות בקורס הזה.';return;}
      clear();const work=select('מטלה',options);
      button('טעינת הגשות וציונים',async()=>show(await api('submissions',{index:work()})));
      button('חזרה לקורסים',loadCourses);
    });
  }
  button('החלפת חשבון Google',()=>signIn());
  button('חזרה',start);
}
function start(){
  clear();
  element('h2','חיבור לחשבון מורה');
  if(configured){
    element('p','בחרו את חשבון ההוראה שלכם ב־Google. יוצגו רק קורסים שבהם החשבון שנבחר רשום כמורה. החיבור תקף לחלון הזה בלבד.');
    const drive=mode==='review' && input('לאפשר גם בדיקת מסמך מצורף באמצעות הרשאת קריאה לכל Google Drive. לתשובות ישירות אין צורך בהרשאה הזו.','checkbox');
    if(connected) button('הקורסים שלי',loadCourses);
    button(connected?'בחירת חשבון Google מחדש':'חיבור ל־Google Classroom',()=>signIn(!!drive.checked));
  }else{
    element('p','חיבור Google Classroom עדיין לא הוגדר להתקנה הזו. פנו למנהל ההתקנה של EditorLM.');
  }
  if(mode!=='review'){
    element('h2','או ייבוא ציונים מקובץ CSV מקומי');
    const csv=input('קובץ UTF-8 עם כותרות','file');csv.accept='.csv';
    button('בחירת עמודות',async()=>{
      const file=csv.files[0];if(!file || file.size>1000000)throw Error();
      const {options}=await api('csv',{text:await file.text()});
      clear();const name=select('שם',options),second=select('המשך השם',options,true),grade=select('ציון',options);
      const max=input('מתוך כמה נקודות','number');max.min='1';max.value='100';
      button('טעינה',async()=>show(await api('import',{name:name(),second:second(),grade:grade(),max:max.valueAsNumber})));
      button('חזרה',start);
    });
  }
}
function show(data){
  clear();const {title,max,rows}=data;
  element('h2',title+' · '+rows.length+' הגשות ורשומות');
  element('pre',rows.map(r=>[r.name,r.grade??'—',r.state,r.late?'באיחור':''].join('   ')).join('\n'));
  if(mode==='transfer'){
    element('p','פתחו את טבלת הזנת הציונים באתר הרשמי בחלון שייפתח. אין לסגור אותו עד שבדקתם ושמרתם את השינויים.');
    button('פתיחת סמארטסקול',async()=>{await api('open');});
    button('איתור טבלאות לעריכה',async()=>{
      const {tables}=await api('tables');
      if(!tables.length){statusLine.textContent='לא נמצאה טבלה פשוטה עם תאי קלט גלויים. לא בוצע שינוי.';return;}
      clear();
      const table=select('טבלת יעד',tables.map(t=>t.title+' · '+t.count+' שורות · '+t.headers.join(' / ')));
      button('בחירת הטבלה',()=>{
        const target=table(),t=tables[target];clear();
        element('h2',t.title);
        const name=select('שם מלא בסמארטסקול',t.headers);
        const grade=select('עמודת ציון בסולם 100',t.headers.map((s,i)=>s+(t.columns[i]?'':' (לקריאה בלבד)')));
        const replace=input('לכלול החלפת ציונים קיימים בתצוגה המקדימה','checkbox');
        button('הצגת השינויים לפני מילוי',async()=>{
          const p=await api('plan',{target,name:name(),grade:grade(),replace:replace.checked});
          clear();element('h2',p.source+' ← '+p.destination);
          element('p','המרה מסולם של '+max+' נקודות ל־100, בעיגול לשתי ספרות עשרוניות. בדקו את הכיתה, התלמידים והמטלה.');
          element('pre',p.changes.map(c=>c.name+'   '+(c.before||'ריק')+' ← '+c.value).join('\n') || 'אין התאמות למילוי');
          if(p.skipped.length) element('pre','דילגנו על\n'+p.skipped.join('\n'));
          if(p.changes.length){
            const confirm=input('בדקתי את היעד ואת כל השינויים. אני מאשר מילוי באתר שעשוי לשמור מיד.','checkbox');
            button('מילוי '+p.changes.length+' ציונים בסמארטסקול',async()=>{
              if(!confirm.checked) throw Error();
              const result=await api('apply',{ticket:p.ticket,confirm:true});
              clear();element('h2','מולאו '+result.count+' מתוך '+result.total+' תאים');
              element('p','עברו עכשיו לסמארטסקול, בדקו את הטבלה ושמרו באתר לפני סגירת החלון. שמירה סופית לא אומתה.');
            });
          }
          button('חזרה ללא מילוי',()=>show(data));
        });
        button('חזרה',()=>show(data));
      });
      button('חזרה',()=>show(data));
    });
  } else if(localOnly) {
    if(connected) button('חזרה לקורסים',loadCourses);
  } else {
    const names=input('לכלול שמות בתצוגה לשיתוף','checkbox');
    const preview=async fields=>{
      const p=await api('preview',{...fields,names:names.checked});
      clear();element('h2','זהו התוכן שיועבר למודל באישורכם בלבד');
      element('p','גם תוכן העבודה עצמו עשוי לכלול פרטים מזהים.');
      element('pre',p.text);
      button('אישור שיתוף חד־פעמי',async()=>{await api('approve',{ticket:p.ticket});done('התוכן שאושר נשלח.');});
      button('חזרה ללא שיתוף',()=>show(data));
    };
    if(mode==='review'){
      const student=select('עבודה לבדיקה',rows.map(r=>r.name+' · '+r.state));
      button('בחירת הגשה',()=>{
        const index=student();const withNames=names.checked;clear();
        element('h2',rows[index].name);
        const file=select('קובץ טקסט, Google Docs או מצגת',rows[index].files,true);
        element('p','בחרו ״ללא״ לתשובה ישירה. נדרשת עבודה שהוגשה או הוחזרה.');
        names.checked=withNames;
        button('תצוגה לפני שיתוף',()=>preview({index,file:file()}));
        button('חזרה',()=>show(data));
      });
    } else button('תצוגה לפני שיתוף',()=>preview({}));
  }
  button('התחלה מחדש',start);
}
api('state').then(s=>{
  mode=s.mode; configured=s.configured;localOnly=s.localOnly;connected=s.ready;
  $('heading').textContent={grades:'ציוני Classroom',transfer:'העברת ציונים לסמארטסקול',review:'בדיקת עבודה שהוגשה'}[mode];
  setTimeout(()=>done('תוקף הבקשה פג.'),Math.max(0,s.expiresAt-Date.now()));
  if(connected){
    statusLine.textContent='טוען קורסים…';
    return loadCourses().catch(()=>{start();statusLine.textContent='לא ניתן לטעון קורסים. בדקו את חשבון ההוראה וההרשאות ב־Google.';});
  }
  start();
}).catch(()=>done('הבקשה אינה פעילה.'));
