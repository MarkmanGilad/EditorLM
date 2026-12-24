'use strict';
const $=id=>document.getElementById(id);
const token=location.hash.slice(1);
history.replaceState(null,'','/');
let mode,configured=false,localOnly=false,connected=false,closed=false,busy=false,transferring=false;
const root=$('body'), statusLine=$('status');
function element(tag,text,parent=root){
  const e=document.createElement(tag);
  e.textContent=text;parent.append(e);return e;
}
function clear(){root.replaceChildren();statusLine.textContent='';}
function done(text){closed=true;clear();$('close').hidden=true;element('p',text);}
async function api(action,fields={}){
  const response=await fetch('/local',{method:'POST',headers:{'Content-Type':'application/json','X-School-Request':token,
    'X-School-Progress':action==='progress'?'yes':'no',
    'X-School-Cancel':action==='cancel'?'yes':'no'},body:JSON.stringify({action,...fields})});
  if(!response.ok) throw Error((await response.json().catch(()=>({}))).error || 'local');
  return response.json();
}
const problems={
  batch_filtered:'פעיל מסנן תאריכים שמסתיר אירועים. בטלו אותו בוובטופ, לחצו על ״הצג נתונים״ וקראו שוב את הטבלה.',
  batch_book:'יש לפתוח בחלון בית הספר את ״ציונים שוטפים/תקופתיים״ בקבוצה הרצויה. ודאו שכל הטבלה מוצגת ושרק לשונית אחת של המערכת פתוחה.',
  batch_form:'לא זוהה טופס ריק להוספת אירוע. סגרו חלונות עריכה באתר וחזרו לטבלת הציונים. אין לסגור טופס עם שינויים שלא שמרתם.',
  batch_stale:'הנתונים השתנו מאז הבדיקה. טענו מחדש את הקורס ואת טבלת הציונים לפני אישור נוסף.',
  batch_store:'לא ניתן לאמת את רישום ההעברה במחשב. ההעברה נעצרה כדי למנוע כפילויות.',
  batch_busy:'העברה אחרת פועלת מול הקבוצה הזאת. בסיומה קראו מחדש את טבלת הציונים.',
  batch_bound:'האירוע כבר שויך למטלה אחרת. בדקו את שם המטלה, התאריך והקבוצה לפני המשך.',
  batch_title:'צריך לבחור שם קצר יותר לאירוע חדש. חזרו לבחירת המטלות ופתחו את ״שמות לאירועים חדשים״.',
  batch_unresolved:'כבר נרשם ניסיון להעביר מטלה, אך העמודה אינה מזוהה. בדקו באתר את השמירה, הקבוצה, התקופה ושם האירוע. לא ייפתח אירוע נוסף.',
  batch_ambiguous:'נמצאו אירועים או מטלות שעלולים להיות כפולים. בדקו את השמות והתאריכים. למטלות חדשות באותו שם ותאריך אפשר לתת שמות נפרדים.',
  batch_roster:'לא נמצאה התאמה ודאית בין התלמידים בקורס ובקבוצה. בדקו את בחירת הקבוצה.',
  batch_settings:'בחרו מטלות, תאריכים תקינים, סוג אירוע ומשקל מתוך האפשרויות של בית הספר.',
  batch_source:'לא ניתן לזהות בוודאות את המטלות או את התלמידים בקלאסרום. טענו את הקורס מחדש.',
  batch_before_save:'לא ניתן היה לאמת את כל פרטי האירוע או הגדרות החשיפה. לא נלחץ כפתור השמירה לאירוע הזה.',
  batch_verify:'תוצאת השמירה שונה מהתצוגה שאושרה. בדקו את הטבלה באתר לפני ניסיון חוזר.',
  batch_save:'לא התקבל אישור ברור לשמירה. בדקו מה נשמר באתר ורעננו את הדף של וובטופ לפני ניסיון חוזר.',
  batch_reload:'ייתכן שנשארו שינויים שלא נשמרו. בדקו את הציונים, רעננו את דף וובטופ ופתחו שוב את הקבוצה הרצויה לפני הבדיקה.',
  batch_unavailable:'הפעולה נקטעה. בדקו את הכניסה לגוגל ואת טבלת הציונים בוובטופ לפני ניסיון חוזר.'
};
function button(text,fn){
  const b=element('button',text);
  b.onclick=async()=>{
    if(busy || closed) return;
    busy=true;b.disabled=true;statusLine.textContent='טוען…';
    try{await fn();if(statusLine.textContent==='טוען…')statusLine.textContent='';}
    catch(e){if(!closed) statusLine.textContent=problems[e.message] || 'הפעולה לא הושלמה. בדקו הרשאות, סוג קובץ, בחירת עמודות ותוקף החלון. לפני ניסיון מילוי חוזר יש לבדוק אילו תאים השתנו באתר.';}
    finally{busy=false;b.disabled=false;}
  };
  return b;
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
$('close').onclick=async()=>{
  const stopped=transferring;
  closed=true;
  try{await api('cancel');}catch{}finally{
    done(stopped?'ההעברה נעצרה. בדקו באתר מה נשמר לפני ניסיון חוזר.':'החלון נסגר ללא שיתוף.');
  }
};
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
      const {options,assignments,courseName}=await api('works',{index:course()});
      if(!options.length){statusLine.textContent='אין מטלות זמינות בקורס הזה.';return;}
      clear();
      if(assignments?.some(w=>w.enabled)){
        const open=button('העברת מטלות וציונים לוובטופ',()=>chooseTasks(courseName,assignments));
        open.id='batch-start';
        element('p','לכל מטלה יותאם אירוע הערכה נפרד. לפני השמירה תוצג רשימת השינויים לאישור אחד.');
        element('hr');
      }
      const work=select('מטלה',options);
      button('טעינת הגשות וציונים',async()=>show(await api('submissions',{index:work()})));
      button('חזרה לקורסים',loadCourses);
    });
  }
  button('החלפת חשבון Google',()=>signIn());
  button('חזרה',start);
}
function chooseTasks(course,assignments,previous,reuse=false){
  clear();
  element('h2','בחירת מטלות · '+course);
  element('p','התאריך המוצע הוא מועד ההגשה. בהיעדר מועד מוצע תאריך הפרסום המתוכנן או היצירה. אפשר לשנות אותו באירוע חדש.');
  const all=input('בחירת כל המטלות עם ניקוד','checkbox');
  const names=element('details','');
  element('summary','שמות לאירועים חדשים (רשות)',names);
  element('small','שם המטלה ישמש כשם האירוע. אפשר לקצר שם או להבחין בין מטלות באותו שם ותאריך. אירוע שכבר שויך במחשב הזה ישמור על שמו.',names);
  const choices=[];
  for(const task of assignments){
    if(!task.enabled)continue;
    const row=element('div','');row.className='task';
    const label=element('label','',row);
    const checked=element('input','',label);checked.type='checkbox';
    const item=previous?.find(v=>v.index===task.index);
    checked.checked=!!item;
    element('bdi',task.title,label);
    element('small','עד '+task.max+' נקודות · '+(task.due?'לפי מועד ההגשה':'לפי פרסום או יצירה'),label);
    const date=element('input','',element('label','תאריך האירוע ',row));
    date.type='date';date.value=item?.date || task.date;
    date.onchange=()=>{checked.checked=true;update();};
    checked.onchange=()=>update();
    const title=element('input','',element('label',task.title+' ',names));
    title.type='text';title.maxLength=200;title.placeholder='שם חלופי';title.value=item?.title || '';
    if(title.value)names.open=true;
    title.oninput=()=>{checked.checked=true;update();};
    choices.push({index:task.index,checked,date,title});
  }
  if(choices.length!==assignments.length)
    element('small','מטלות ללא ניקוד או שלא פורסמו אינן כלולות ברשימה.');
  function update(){
    const n=choices.filter(v=>v.checked.checked).length;
    all.indeterminate=n>0 && n<choices.length;all.checked=n===choices.length;
    next.disabled=!n;
    next.textContent=(reuse?'בדיקת המטלות בוובטופ':'פתיחת וובטופ')+(n?' · '+n+' מטלות':'');
  }
  all.onchange=()=>{for(const v of choices)v.checked.checked=all.checked;update();};
  const next=button('פתיחת וובטופ',async()=>{
    const selected=choices.filter(v=>v.checked.checked).map(v=>({index:v.index,date:v.date.value,
      ...(v.title.value.trim() ? {title:v.title.value.trim()} : {})}));
    if(!selected.length || selected.some(s=>!s.date))throw Error('batch_settings');
    const selection={course,assignments,selected};
    if(reuse)return scanBook(selection);
    await api('batchOpen');
    clear();
    element('h2','בחירת הקבוצה בוובטופ');
    element('p','התחברו בחלון שנפתח, עברו אל ״ציונים והערכות״ ואז ״ציונים שוטפים/תקופתיים״ ובחרו את קבוצת הלימוד והתקופה. השאירו את הטבלה המלאה פתוחה ללא עריכות.');
    element('small','בטלו סינון לפי תאריך ולחצו על ״הצג נתונים״. בבדיקה ייפתח וייסגר טופס ריק לקריאת הגדרות הקבוצה. שום ציון לא יישמר בשלב זה.');
    button('קריאת טבלת הציונים',()=>scanBook(selection)).id='batch-scan';
    button('חזרה לבחירת מטלות',()=>chooseTasks(course,assignments,selected,true)).className='secondary';
  });
  next.id='batch-open';
  button('חזרה לקורסים',loadCourses).className='secondary';
  update();
}
async function scanBook(selection) {
  const {course,assignments,selected}=selection;
  const {context,count,events,creates}=await api('batchScan',{selected});
  const target=[context.group.label,context.period.label,context.year].filter(Boolean).join(' · ');
  if(creates===0){
    const p=await api('batchPlan',{selected});
    return batchPreview(selection,p,target);
  }
  clear();
  element('h2','הגדרות לאירועים חדשים · '+creates);
  element('p','מקור בקלאסרום · '+course);
  element('p','יעד בוובטופ · '+target);
  element('small',count+' תלמידים בקבוצה · '+events+' אירועים קיימים');
  if(context.maxTitle>0)element('small','אורך שם אירוע באתר עד '+context.maxTitle+' תווים.');
  const settings=element('div','');settings.className='settings';
  const type=element('select','',element('label','סוג אירוע ',settings));type.id='batch-type';
  type.add(new Option('בחירת סוג',''));
  context.types.forEach((v,i)=>type.add(new Option(v.label,String(i))));
  if(context.types.length===1)type.value='0';
  const weight=element(context.weights.length?'select':'input','',element('label','משקל לכל אירוע באחוזים ',settings));
  weight.id='batch-weight';
  if(context.weights.length){
    weight.add(new Option('בחירת משקל',''));
    for(const n of context.weights)weight.add(new Option(n+'%',String(n)));
  }else{weight.type='number';weight.min='0';weight.max='100';weight.step='any';}
  weight.value=context.defaultWeight??'';
  element('small','באירועים קיימים יישמרו המשקל והגדרות החשיפה. אירועים חדשים ייווצרו ללא חשיפה לתלמידים ולהורים.');
  button('תצוגה מקדימה',async()=>{
    if(!type.value || !weight.value || !weight.checkValidity())throw Error('batch_settings');
    const config={type:Number(type.value),weight:Number(weight.value)};
    const p=await api('batchPlan',{selected,...config});
    batchPreview(selection,p,target,context.types[config.type].label,config.weight);
  }).id='batch-plan';
  button('קריאה חוזרת של הקבוצה',()=>scanBook(selection)).className='secondary';
  button('בחירת מטלות',()=>chooseTasks(course,assignments,selected,true)).className='secondary';
}
function displayDate(value){return value.split('-').reverse().join('/');}
function batchPreview(selection,p,target,type,weight){
  clear();
  element('h2','בדיקת השינויים לפני שמירה');
  element('p','מקור · '+selection.course);
  element('p','יעד · '+target);
  const skipped=p.overview.reduce((sum,v)=>sum+v.skipped.length,0);
  const summary=element('div','');summary.className='summary';summary.id='batch-summary';
  element('b',p.creates+' אירועים חדשים',summary);
  element('b',p.count+' ציונים לשמירה',summary);
  if(skipped)element('span',skipped+' דילוגים',summary).className='warn';
  if(p.creates)element('p','אירועים חדשים · '+type+' · משקל '+weight+'% לכל אירוע · ללא חשיפה');
  for(const task of p.overview){
    const details=element('details','');
    const status=task.create?'יצירה':task.changes.length?'עדכון':'ללא שינוי';
    const replaced=task.changes.some(c=>c.before!==null);
    const heading=element('summary','',details);
    element('bdi',task.title,heading);
    heading.append(' · '+displayDate(task.date)+' · '+status+' · '+task.changes.length+' ציונים');
    if(task.skipped.length)heading.append(' · '+task.skipped.length+' דילוגים');
    if(task.title!==task.source)element('p','שם המטלה בקלאסרום · '+task.source,details);
    element('small','סולם מקור עד '+task.max+' · המרה לסולם 100 · '+task.unchanged+' ציונים זהים',details);
    details.open=replaced || task.title!==task.source;
    if(task.changes.length){
      const table=element('table','',details);
      const header=table.createTHead().insertRow();
      for(const title of ['תלמיד/ה','קודם','חדש'])element('th',title,header);
      const body=table.createTBody();
      for(const c of task.changes){
        const row=body.insertRow();
        for(const value of [c.name,c.before??'ריק',c.value])row.insertCell().textContent=String(value);
      }
    }
    if(task.skipped.length)element('pre',task.skipped.map(v=>v.name+' · '+v.reason).join('\n'),details).className='warn';
  }
  if(!p.ticket)element('p','אין שינויים להעברה. לא נוצרו אירועים ולא נשמרו ציונים.');
  else{
    element('p','האישור כולל את כל השינויים המוצגים. ציונים קיימים עשויים להיות גלויים לפי הגדרות החשיפה באתר.');
    const confirm=button(p.creates?'אישור יצירת האירועים ושמירת הציונים':'אישור שמירת הציונים שהשתנו',async()=>{
      transferring=true;
      clear();
      element('h2','מעבירים את הציונים לוובטופ');
      element('p','השאירו את טבלת הציונים פתוחה עד לסיום. עצירה לא תבטל פעולות שכבר נשמרו.');
      const progress=element('p','בודקים שהציונים והיעד לא השתנו…');
      progress.setAttribute('role','status');
      const timer=setInterval(async()=>{
        try {
          const {progress:p}=await api('progress');
          if(p && !closed) progress.textContent='הושלמו '+p.finished+' מתוך '+(p.finished+p.remaining)+' מטלות';
        }catch{}
      },1000);
      $('close').textContent='עצירת ההעברה';
      try{
        const result=await api('batchApply',{ticket:p.ticket,confirm:true});
        if(closed)return;
        clear();
        element('h2',result.stopped?'ההעברה נעצרה':'ההעברה הושלמה');
        element('p','אירועים חדשים שנמצאו בטבלה · '+result.created+'  |  ציונים שנבדקו אחרי שמירה · '+result.updated);
        if(result.stopped)element('p',problems[result.problem] || problems.batch_unavailable).className='warn';
        if(skipped)element('small','דילוגים בתצוגה המקדימה · '+skipped);
      }catch(e){
        if(closed)return;
        clear();element('h2','יש לבדוק את הטבלה לפני ניסיון נוסף');
        element('p',problems[e.message] || problems.batch_unavailable).className='warn';
      }finally{transferring=false;clearInterval(timer);$('close').textContent='סיום ללא שיתוף';}
      if(!closed){
        element('small','לאישור השמירה בשרת בדקו את הציונים לאחר פתיחה מחדש באתר.');
        button('בדיקה חוזרת של המטלות',()=>scanBook(selection)).id='batch-rescan';
        button('חזרה לקורסים',loadCourses).className='secondary';
      }
    });
    confirm.id='batch-confirm';
  }
  if(p.creates)button('חזרה להגדרות',()=>scanBook(selection)).className='secondary';
  button('בחירת מטלות אחרת',()=>chooseTasks(selection.course,selection.assignments,selection.selected,true)).className='secondary';
  button('חזרה לקורסים',loadCourses).className='secondary';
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
