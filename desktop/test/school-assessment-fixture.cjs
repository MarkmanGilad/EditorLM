'use strict';
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {root}=require('./school-batch-fixture.cjs');

// Deliberately separate the persisted data from the browser DOM. A local echo
// without a request reaching this server cannot make the regression test pass.
function teacherPage(studentNames) {
  const get=id=>document.getElementById(id);
  const form=get('add-event');
  let events=[],pending=[];
  const request=async(action,value)=>{
    const r=await fetch('/'+action,value ? {method:'POST',body:JSON.stringify(value)} : {});
    if (!r.ok) throw Error('fixture');
    return r.json();
  };
  function render(data){
    events=data;
    const table=document.createElement('table'),head=table.createTHead().insertRow();
    function heading(text){const c=document.createElement('th');c.textContent=text;head.append(c);return c;}
    heading('מס׳');heading('שם התלמיד');heading('כיתה');heading('מין');
    for(const e of events){
      const th=heading('תרגיל '+e.id+' - '+e.title+' '+e.date.slice(0,5)+' ('+e.weight+'%)');
      th.dataset.eventId=e.id;
    }
    heading('ציון משוקלל מחצית א');heading('העתקה');heading('ציון סופי מחצית א');
    const body=table.createTBody();
    for(const [i,name] of studentNames.entries()){
      const row=body.insertRow();
      row.insertCell().textContent=String(i+1);
      row.insertCell().textContent=name;
      row.insertCell().textContent='י״א '+(i+1);
      row.insertCell().textContent='—';
      for(const e of events){
        const cell=row.insertCell();
        const edit=()=>{
          const input=document.createElement('input');
          input.type='number';input.min=0;input.max=100;input.step='any';
          input.value=e.marks[i]??'';
          input.onchange=()=>{
            e.marks[i]=input.valueAsNumber;
            pending.push({id:e.id,row:i,grade:input.valueAsNumber});
          };
          if (e.id%2) input.onblur=()=>{cell.textContent=String(e.marks[i]??'');};
          cell.replaceChildren(input);
        };
        if (e.id%2) {
          cell.textContent=e.marks[i]??'';
          cell.onclick=evt=>{if(evt.target===cell)edit();};
        } else edit();
      }
      row.insertCell().textContent='76';
      row.insertCell().textContent='←';
      const locked=document.createElement('input');
      locked.value=String(51+i);
      locked.onchange=()=>request('forbidden',{i});
      row.insertCell().append(locked);
    }
    get('grid').replaceChildren(table);
  }
  get('open').onclick=()=>{form.hidden=false;};
  get('menu').onclick=get('footer').onclick=()=>request('forbidden',{});
  get('cancel').onclick=()=>{form.hidden=true;get('title').value='';};
  get('make').onclick=async()=>{
    const item={title:get('title').value,date:get('day').value,type:get('type').value,
      group:get('group').value,period:get('period').value,weight:get('weight').value,public:get('disclose').checked};
    const saved=await request('create',item);
    get('cancel').click();render(saved);
  };
  get('save').onclick=async()=>{
    const data=await request('grades',pending);
    if(data.rejected){
      const error=document.createElement('div');
      error.setAttribute('role','alert');error.textContent='שגיאה. הציונים לא נשמרו';
      get('receipt').append(error);
      return;
    }
    pending=[]; render(data);
    const m=document.createElement('div');m.setAttribute('role','status');m.textContent='הציונים נשמרו בהצלחה';
    get('receipt').replaceChildren(m);
  };
  request('data').then(data=>{render(data);return request('ready');});
}

const pageFor=names=>'<!doctype html><html dir="rtl" lang="he"><meta charset="UTF-8">'+
  '<body><nav><button id="menu">הוספת אירוע הערכה</button></nav>'+
  '<main><h1>ציונים שוטפים/תקופתיים</h1>'+
  '<label><input type="checkbox" id="filter">הצג אירועי הערכה החל מ</label>'+
  '<button id="open">+ הוספת אירוע הערכה</button><button>עריכת פרטי אירועים</button>'+
  '<button>הגדרות חשיפה לציונים</button><button id="save">שמירה</button>'+
  '<div id="grid"></div><div id="receipt"></div><button id="footer">שמירה</button></main>'+
  '<div id="add-event" role="dialog" hidden><h2>הוספת אירוע הערכה</h2>'+
  '<button>ייבוא פרטי אירוע מאירוע קיים</button><table>'+
  '<tr><td>שם אירוע הערכה:</td><td><input id="title" maxlength="80"></td>'+
  '<td>קבוצת לימוד:</td><td><select id="group"><option value="grp2">קבוצת תכנות</option></select></td></tr>'+
  '<tr><td>תקופת לימוד:</td><td><select id="period"><option value="term1">מחצית א</option></select></td>'+
  '<td>תאריך ושעות:</td><td><input id="day" type="text"></td><td>משעה:</td><td><select><option>0</option></select></td></tr>'+
  '<tr><td>סוג האירוע:</td><td><select id="type"><option value="">---</option><option value="3">תרגיל</option><option value="4">מבחן</option></select></td>'+
  '<td>נושא:</td><td><input></td><td>משקל (%):</td><td><select id="weight"><option>1</option><option>5</option></select></td></tr></table>'+
  '<h3>אפשרויות חשיפה אירוע הערכה לתלמידים/הורים</h3>'+
  '<label><input id="disclose" type="checkbox">חשיפת האירוע לתלמידים/הורים</label>'+
  '<button id="make">שמירה</button><button id="cancel">ביטול</button></div>'+
  '<script>('+teacherPage.toString()+')('+JSON.stringify(names)+')</script></body></html>';
const demoNames=['בדיקה אלף','בדיקה בית','ניסוי גימל','ניסוי דלת'];
const html=pageFor(demoNames);

async function fixture(t,dir,names=demoNames){
  const events=[],calls=[],outside=[];
  let loaded,rejectSave=false;
  const nextLoad=()=>new Promise(resolve=>{loaded=resolve;});
  const server=http.createServer(async(req,res)=>{
    if(req.url.startsWith('/login.aspx?')){
      res.writeHead(302,{Location:'/default.aspx'});return res.end();
    }
    res.setHeader('Content-Type','text/html;charset=utf-8');
    if(req.url==='/default.aspx')return res.end('<iframe src="/marks" width="1100" height="740"></iframe>');
    if(req.url==='/marks')return res.end(pageFor(names));
    if(req.url==='/favicon.ico'){res.writeHead(204);return res.end();}
    res.setHeader('Content-Type','application/json');
    if(req.url==='/data')return res.end(JSON.stringify(events));
    if(req.url==='/ready'){loaded?.();return res.end('{}');}
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8')||'null');
    calls.push({path:req.url,body});
    if(req.method==='POST' && req.url==='/create'){
      events.push({...body,id:events.length+1,marks:Array(names.length).fill(null)});
      events.sort((a,b)=>b.id-a.id);
    } else if(req.method==='POST' && req.url==='/grades'){
      if(rejectSave){rejectSave=false;return res.end('{"rejected":true}');}
      for(const c of body)events.find(e=>e.id===c.id).marks[c.row]=c.grade;
    } else outside.push(req.url);
    res.end(JSON.stringify(events));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>server.close());
  const address='http://127.0.0.1:'+server.address().port;
  // Only the disposable copy talks to localhost. No test endpoints in the add-on.
  const src=fs.readFileSync(path.join(root,'webtop.cjs'),'utf8')
    .replaceAll('https://www.smartschool.co.il',address)
    .replaceAll('https://webtop.smartschool.co.il',address)
    .replaceAll('https://webtopserver.smartschool.co.il',address)
    .replace("'--no-first-run'","'--no-first-run','--headless=new'");
  if (src.includes('smartschool.co.il') || !src.includes('--headless=new'))throw Error('Fixture not isolated');
  const copy=path.join(dir,'school-test.cjs');
  for(const file of ['transfer.cjs','gradebook.cjs','search.cjs'])fs.copyFileSync(path.join(root,file),path.join(dir,file));
  fs.writeFileSync(copy,src,{flag:'wx'});
  return {openWebtop:require(copy).openWebtop,events,calls,nextLoad,outside,html,
    rejectNextSave:()=>{rejectSave=true;}};
}
module.exports={fixture,html};
