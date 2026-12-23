'use strict';

// Serialized into an isolated world in the temporary gradebook tab. No network,
// storage, form values, HTML or links. Read only on the user's local instruction.
function visibleGrades(mode, expected, root = document, source = '') {
  const detached = root !== document;
  const tables = [];
  const grid = 'table,[role=grid],[role=table],[role=treegrid]';
  const row = 'tr,[role=row]';
  const cell = 'td,th,[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]';
  const skip = 'input,textarea,select,button,script,style,noscript,template,[hidden],[aria-hidden=true],[contenteditable]:not([contenteditable=false]),[role=textbox]';
  const visible = el => {
    if (el.closest(skip)) return false;
    if (!detached) return el.checkVisibility({opacityProperty:true,visibilityProperty:true});
    // Linked HTML is parsed in an inert template. No stylesheets or scripts run.
    for (let p=el;p;p=p.parentElement) {
      if (p.style.display==='none' || p.style.visibility==='hidden' || p.style.opacity==='0' ||
          /(?:^|\s)(?:hidden|sr-only|d-none|invisible)(?:$|\s)/i.test(p.className)) return false;
    }
    return true;
  };
  const clean = s => s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\s]+/gu,' ').trim();
  let remaining = 120000, docs = 0, nodes = 0;
  const limit = () => { throw Error('grade_limit'); };
  function text(root, range) {
    const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const parts = [];
    let node;
    while ((node = walker.nextNode())) {
      if (++nodes > 100000) limit();
      if (range && !range.intersectsNode(node)) continue;
      const parent = node.parentElement;
      if (!parent || !visible(parent) || (!range && parent.closest(cell) !== root)) continue;
      const piece = node.data.slice(range?.startContainer === node ? range.startOffset : 0,
        range?.endContainer === node ? range.endOffset : undefined);
      const value = clean(piece);
      if (!value) continue;
      remaining -= value.length;
      if (remaining < 0) limit();
      parts.push(value);
    }
    return parts.join(' ');
  }
  function readGrid(table) {
    const rows = [], spans = [];
    for (const tr of table.querySelectorAll(row)) {
      if (tr.closest(grid) !== table || !visible(tr)) continue;
      const cells = [];
      let i = 0;
      for (const td of tr.querySelectorAll(cell)) {
        if (td.closest(row) !== tr || td.closest(grid) !== table || !visible(td)) continue;
        while (spans[i] > 0) { cells.push(''); i++; }
        const width = Number(td.getAttribute('aria-colspan') || td.colSpan || 1);
        const height = Number(td.getAttribute('aria-rowspan') || td.rowSpan || 1);
        if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
            i + width > 80 || height > 500) return;
        const value = td.querySelector(grid) ? '' : text(td);
        for (let k=0; k<width; k++,i++) {
          cells.push(k ? '' : value);
          spans[i] = height;
        }
      }
      for (let j=0; j<spans.length; j++) if (spans[j]) spans[j]--;
      if (cells.some(Boolean)) rows.push(cells);
      if (rows.length > 500) limit();
    }
    if (rows.length >= 2 && rows.some(r=>r.length >= 2)) {
      if (tables.length >= 24) limit();
      if (mode !== 'search') tables.push(rows);
      else {
        const caption = table.querySelector(':scope > caption');
        const section = table.closest('section,article,main,[role=region]') || table.getRootNode();
        const heading = section.querySelector('h1,h2,h3,[role=heading]');
        const title = [source,heading,caption].map(el=>typeof el === 'string' ? el :
          el && visible(el) ? clean(detached ? el.textContent : el.innerText) : '').filter(Boolean).join(' · ').slice(0,160);
        tables.push({rows,title,linked:detached});
      }
    }
  }
  function visit(doc, depth) {
    if (!doc || !doc.body || depth > 5 || doc.location.origin !== expected ||
        /(?:login|logout|password|reset|verify|authentication)/i.test(doc.location.pathname) ||
        [...doc.querySelectorAll('input[type=password],input[autocomplete=one-time-code]')]
          .some(el => el.getClientRects().length)) return;
    if (++docs > 32) limit();
    if (mode === 'selection') {
      const selected = doc.getSelection();
      if (selected?.rangeCount === 1 && !selected.isCollapsed) {
        const value = text(doc.body, selected.getRangeAt(0));
        if (value) tables.push([[value]]);
      }
    } else {
      for (const el of doc.querySelectorAll(grid)) if (visible(el)) readGrid(el);
    }
    for (const frame of doc.querySelectorAll('iframe,frame')) {
      if (visible(frame) && frame.contentDocument) visit(frame.contentDocument,depth+1);
    }
  }
  try {
    if (location.origin !== expected || !['selection','tables','search'].includes(mode)) return {error:'grade_page'};
    if (detached) {
      if (mode !== 'search' || root.querySelector('input[type=password],input[autocomplete=one-time-code]')) return {error:'grade_page'};
      for (const el of root.querySelectorAll(grid)) if (visible(el)) readGrid(el);
    } else visit(document,0);
    if (mode === 'selection' && tables.length !== 1) return {error:'grade_selection'};
    if (!tables.length) return {error:'grade_tables'};
    return {data:tables};
  } catch (e) { return {error:e.message === 'grade_limit' ? 'grade_limit' : 'grade_page'}; }
}

// Snapshot stays in this process. No strings, CSS selectors or page addresses
// supplied by the MCP client or the local UI become part of a result.
function snapshot(tables, selection) {
  if (!Array.isArray(tables) || !tables.length || tables.length > 24 ||
      (selection && tables.length !== 1)) throw Error('grade_page');
  const choices = tables.map(rows => {
    if (!Array.isArray(rows) || !rows.length || rows.length > 500 ||
        !rows.every(r=>Array.isArray(r) && r.length && r.length<=80 &&
          r.every(v=>typeof v==='string')) || !rows.some(r=>r.some(Boolean))) throw Error('grade_page');
    const width = Math.max(...rows.map(r=>r.length));
    const columns = Array.from({length:width},(_,i)=>selection ? '' : (rows[0][i] || '').slice(0,70));
    return {count:rows.length,columns};
  });
  return {
    choices,
    preview({table, columns, statusOnly}) {
      if (!Number.isInteger(table) || !choices[table] ||
          !Array.isArray(columns) || !columns.length || columns.length > choices[table].columns.length ||
          !columns.every((n,i)=>Number.isInteger(n) && n>=0 && n<choices[table].columns.length &&
            (!i || n>columns[i-1]))) throw Error('grade_columns');
      const lines = tables[table].map(r=>columns.map(i=>r[i] || ''));
      if (!lines.some(r=>r.some(Boolean))) throw Error('grade_columns');
      const content = lines.map(r=>r.map(value=>value || '—').join('\t')).join('\n');
      if (content.length > 24000) throw Error('grade_limit');
      return statusOnly === true ? 'נקראו נתונים ממערכת הציונים בסמארטסקול. התוכן נשאר במחשב.' : content;
    }
  };
}
// Standalone function for Chrome's isolated world. All actions are confined to
// one visible teacher grid, its add-event dialog and the approved numeric cells.
// No hidden API, login field, arbitrary selector or page-provided script is used.
async function assessmentPage(origin,request) {
  const {mode,sheet}=request;
  let submitted=false;
  const bad=code=>{throw Error(code);};
  const clean=s=>String(s ?? '').normalize('NFC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'')
    .replace(/\s+/gu,' ').trim();
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const visible=e=>!!e?.isConnected && e.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
    e.getClientRects().length>0 && !e.closest('[hidden],[inert],[aria-hidden="true"]');
  const all=(root,selector)=>Array.from(root.querySelectorAll(selector)).filter(visible);
  const unique=(list,code='batch_form')=>list.length===1 ? list[0] : bad(code);
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const started=Date.now();
  async function until(get,code,timeout=9000) {
    const until=Math.min(Date.now()+timeout,started+54000);
    do {
      const value=get();
      if (value) return value;
      await delay(65);
    } while (Date.now()<until);
    bad(code);
  }
  function documents(doc=document,depth=0) {
    if (!doc?.body || doc.location.origin!==origin || depth>5 ||
        /(?:login|logout|password|reset|authentication)/i.test(doc.location.pathname) ||
        all(doc,'input[type="password"]').length) return [];
    const result=[doc];
    for (const frame of all(doc,'iframe,frame')) {
      const inner=frame.contentDocument;
      if (inner) result.push(...documents(inner,depth+1));
    }
    return result;
  }
  const label=s=>clean(s).replace(/[*:：]/gu,'').trim();
  const buttonSelector='button,[role=button],a,input[type=button],input[type=submit],.btn,.k-button,span[onclick],div[onclick]';
  function buttons(root,titles,includeDisabled=false) {
    return all(root,buttonSelector).filter(b=>{
      if ((!includeDisabled && b.matches(':disabled,[aria-disabled=true]')) || b.parentElement?.closest(buttonSelector) ||
          (b.target && b.target!=='_self')) return false;
      if (b.tagName==='A' && b.href && !b.getAttribute('href')?.startsWith('#') &&
          !/^(?:javascript:(?:void\(0\);?|;?)?)$/i.test(b.getAttribute('href'))) return false;
      const text=label(b.innerText || b.value).replace(/^\+\s*|\s*\+$/g,'');
      return titles.includes(text) || (!text && titles.includes(label(b.getAttribute('aria-label') || b.title)));
    });
  }
  function click(e) {
    if (!visible(e) || e.ownerDocument.location.origin!==origin || e.matches(':disabled,[aria-disabled=true]'))
      bad('batch_stale');
    e.click();
  }
  // The same caption also appears in the navigation menu. Only the gradebook
  // toolbar opens the dialog for the currently selected teaching group.
  const toolbarRoot=table=>table.closest('[role=region],section,main') || table.ownerDocument;
  const onToolbar=b=>!b.closest('aside,nav,[role=navigation],[role=menu],dialog,[role=dialog],.modal,.sidebar');
  function openerFor(table) {
    const labels=['הוספת אירוע הערכה','הוספת אירוע הערכה חדש'];
    const controls=buttons(toolbarRoot(table),labels).filter(onToolbar);
    return unique(controls);
  }
  function saveFor(table) {
    const saves=buttons(toolbarRoot(table),['שמירה','שמירת ציונים','שמור'],true).filter(onToolbar);
    if (saves.length===1) return saves[0];
    // SmartSchool can repeat Save at the bottom. Require exactly one before
    // the table next to the add-event action and one after it.
    const precedes=(a,b)=>!!(a.compareDocumentPosition(b)&4);
    if (saves.length===2 && precedes(saves[0],table) && precedes(table,saves[1]) && precedes(openerFor(table),table))
      return saves[0];
    bad('batch_save');
  }
  function filterActive(table) {
    const root=toolbarRoot(table);
    const controls=all(root,'input[type=checkbox]:checked,[role=checkbox][aria-checked=true],[role=switch][aria-checked=true]');
    return controls.some(box=>{
      if (table.contains(box) || !onToolbar(box)) return false;
      const hints=[...labelsOf(box),box.parentElement?.innerText,box.parentElement?.nextElementSibling?.innerText];
      return hints.some(text=>/הצג(?:ת)? אירועי הערכה (?:החל|מתאריך|בין)|סינון (?:אירועים|לפי תאריך)/u.test(clean(text)));
    });
  }
  function valueOf(text) {
    const s=clean(text).replace(',','.');
    if (!s || s==='—' || s==='-') return null;
    return /^\d{1,3}(?:\.\d+)?$/.test(s) && Number(s)<=100 ? Number(s) : '?';
  }
  const inputSelector='input:not([type]),input[type=text],input[type=number],input[type=tel]';
  function cellGrade(cell) {
    const inputs=all(cell,inputSelector);
    if (inputs.length>1 || inputs[0]?.readOnly || inputs[0]?.matches(':disabled') ||
        cell.matches('[aria-readonly=true],[aria-disabled=true]')) return '?';
    return valueOf(inputs.length ? inputs[0].value : cell.innerText);
  }
  function eventOf(cell) {
    const text=clean(cell.innerText);
    if (/^(?:ציון (?:סופי|משוקלל|תקופתי|שנתי)|ממוצע|הערכה מילולית|קוד|בנק|העתקה)(?: |$)/u.test(text))
      return;
    const dates=[...text.matchAll(/(?:^|\s|\()([0-3]?\d)[/.]([01]?\d)(?:[/.](\d{4}|\d{2}))?(?=\s|$|[()])/gu)];
    const weight=[...text.matchAll(/\(?\s*(\d+(?:[.,]\d+)?)\s*%\s*\)?/gu)].at(-1);
    if (!dates.length) {
      if (weight || cell.hasAttribute('data-event-id') || cell.hasAttribute('data-eventid')) bad('batch_book');
      return;
    }
    const [stamp,day,month,year]=dates.at(-1);
    if (+day<1 || +day>31 || +month<1 || +month>12) bad('batch_book');
    const date=(year ? (year.length===2?'20':'')+year+'-' : '')+month.padStart(2,'0')+'-'+day.padStart(2,'0');
    if (weight && weight.index<dates.at(-1).index) bad('batch_book');
    const raw=clean(text.slice(0,dates.at(-1).index)+' '+text.slice(dates.at(-1).index+stamp.length,weight?.index)+
      (weight ? ' '+text.slice(weight.index+weight[0].length) : '')).replace(/\(\s*\)$/,'').trim();
    // The Hebrew gradebook prepends the assessment type and ordinal to the title.
    const name=clean(raw.replace(/^.{1,32}?\s+\d+\s+[-–—־]\s*/u,''));
    if (!name || name.length>300) bad('batch_book');
    const uid=cell.getAttribute('data-event-id') || cell.getAttribute('data-eventid') ||
      cell.getAttribute('data-evaluation-id') || '';
    return {title:name,raw,date,uid:/^[\w-]{1,100}$/.test(uid)?uid:'',
      weight:weight ? Number(weight[1].replace(',','.')) : null};
  }
  function grid() {
    const hits=[];
    for (const doc of documents()) for (const table of all(doc,'table')) {
      const rows=Array.from(table.rows).filter(visible);
      const headings=rows.filter(r=>Array.from(r.cells).some(c=>visible(c) &&
        /^(?:שם התלמיד|שם תלמיד|שם התלמיד\/ה|שם מלא)$/u.test(label(c.innerText))));
      if (!headings.length) continue;
      if (headings.length!==1 || rows.length>505 ||
          +table.getAttribute('aria-rowcount')>rows.length ||
          all(table,'[aria-busy=true],.pagination .next:not(.disabled),[aria-label="העמוד הבא"]:enabled').length)
        bad('batch_book');
      const head=headings[0], headers=Array.from(head.cells);
      const nameIndex=headers.findIndex(c=>visible(c) && /^(?:שם התלמיד|שם תלמיד|שם התלמיד\/ה|שם מלא)$/u.test(label(c.innerText)));
      if (headers.length>500 || headers.some(c=>c.colSpan!==1 || c.rowSpan!==1)) bad('batch_book');
      const events=[], columns=[];
      const identityEnd=headers.findLastIndex(c=>/^(מין|כיתה)$/u.test(label(c.innerText)));
      const summaryStart=headers.findIndex(c=>/^ציון (?:משוקלל|סופי|תקופתי)/u.test(label(c.innerText)));
      for (const [i,c] of headers.entries()) {
        if (i===nameIndex) continue;
        const between=identityEnd>=0 && i>identityEnd && i<summaryStart;
        if (!visible(c)) {
          if (between || /\d{1,2}\/\d{1,2}|%/.test(c.textContent)) bad('batch_book');
          continue;
        }
        const item=eventOf(c);
        if (!item && between) bad('batch_book');
        if (item) {events.push(item);columns.push(i);}
      }
      const students=[], cells=[];
      for (const r of rows.slice(rows.indexOf(head)+1)) {
        if (r.closest('tfoot') || !clean(r.innerText) || /^(?:ממוצע|סיכום|סך הכול)(?:\s|$)/u.test(clean(r.innerText))) continue;
        if (r.cells.length!==headers.length || Array.from(r.cells).some(c=>c.colSpan!==1 || c.rowSpan!==1) ||
            !visible(r.cells[nameIndex])) bad('batch_book');
        const name=clean(r.cells[nameIndex].innerText);
        if (!name || name.length>250) bad('batch_book');
        const gradeCells=columns.map(i=>r.cells[i]);
        if (gradeCells.some(c=>!visible(c))) bad('batch_book');
        cells.push(gradeCells);
        students.push({name,grades:gradeCells.map(cellGrade)});
      }
      if (students.length) hits.push({table,book:{events,students},cells,head,nameIndex,columns});
    }
    const result=unique(hits,'batch_book');
    if (filterActive(result.table)) bad('batch_filtered');
    return result;
  }

  const fieldLabels={
    group:['קבוצת לימוד','קבוצה'],period:['תקופת לימוד','תקופה'],type:['סוג האירוע','סוג אירוע'],
    title:['שם אירוע הערכה','שם אירוע ההערכה','שם האירוע','שם אירוע'],
    weight:['משקל (%)','משקל באחוזים','משקל','משקל %'],date:['תאריך ושעות','תאריך האירוע','תאריך אירוע','תאריך'],
    subject:['נושא','נושא האירוע'],year:['שנת לימוד','שנת לימודים','שנה']
  };
  function labelsOf(control) {
    const doc=control.ownerDocument;
    const names=[control.getAttribute('aria-label'),control.placeholder,control.title];
    for (const id of (control.getAttribute('aria-labelledby')||'').split(/\s+/)) {
      if (id) names.push(doc.getElementById(id)?.innerText);
    }
    for (const item of control.labels || []) {
      const title=item.cloneNode(true);
      title.querySelectorAll('select,input,textarea').forEach(c=>c.remove());
      names.push(title.textContent);
    }
    // The desktop teacher form also uses adjacent table cells instead of labels.
    for (let node=control,depth=0;depth<4 && node;depth++,node=node.parentElement) {
      if (node!==control && node.querySelectorAll('select,input,textarea').length>1) break;
      let previous=node.previousSibling;
      while (previous && !clean(previous.textContent)) previous=previous.previousSibling;
      if (previous?.nodeType===3) names.push(previous.textContent);
      else if (previous && !previous.querySelector?.('input,select,textarea') && visible(previous))
        names.push(previous.innerText);
    }
    return names.map(label).filter(Boolean);
  }
  function form(gradeTable) {
    const forms=[];
    for (const doc of documents()) {
      const inputs=all(doc,inputSelector+',input[type=date],select,textarea');
      const named=inputs.filter(e=>e.closest('table')!==gradeTable).map(e=>({e,names:labelsOf(e)}));
      for (const {e:title,names} of named.filter(i=>i.e.tagName==='INPUT')) {
        if (!names.some(n=>fieldLabels.title.includes(n))) continue;
        let container=title.closest('[role=dialog],dialog,.ui-dialog,.modal-content,.k-window,.modal,.popup');
        if (!container) {
          container=title.parentElement;
          while (container && !buttons(container,['ביטול','סגירה','סגור','שמירה','שמור','שמירה וסגירה','שמירה והזנת ציונים'],true).length)
            container=container.parentElement;
        }
        if (!container || !/הוספת אירוע הערכה|שם אירוע הערכה/u.test(clean(container.innerText))) continue;
        const fields={title,container};
        for (const [key,allowed] of Object.entries(fieldLabels)) {
          if (key==='title') continue;
          const matches=named.filter(i=>container.contains(i.e) && i.e!==title && i.names.some(n=>allowed.includes(n)));
          if (matches.length>1) bad('batch_form');
          fields[key]=matches[0]?.e;
        }
        forms.push(fields);
      }
    }
    return forms.length ? unique(forms) : null;
  }
  function choices(select) {
    if (select?.tagName!=='SELECT') bad('batch_form');
    return Array.from(select.options).filter(o=>!o.disabled && o.value!=='' &&
      !/^(?:[-–—.]+|בחר.*|ללא)$/u.test(clean(o.text))).map(o=>({value:o.value,label:clean(o.text)}));
  }
  function selected(control) {
    if (!control) bad('batch_form');
    if (control.tagName!=='SELECT') {
      if (!(control.readOnly || control.disabled) || !clean(control.value)) bad('batch_form');
      return {value:clean(control.value),label:clean(control.value)};
    }
    return unique(choices(control).filter(o=>o.value===control.value));
  }
  function context(f) {
    const types=choices(f.type), weights=f.weight?.tagName==='SELECT' ?
      choices(f.weight).map(o=>valueOf(o.label.replace('%',''))).filter(Number.isFinite) : [];
    if (!types.length || !f.date || !f.weight || (f.weight.tagName==='SELECT' && !weights.length)) bad('batch_form');
    const weight=f.weight.tagName==='SELECT' ? f.weight.selectedOptions[0]?.text : f.weight.value;
    return {group:selected(f.group),period:selected(f.period),year:f.year?selected(f.year).label:'',
      types,weights,defaultWeight:valueOf(clean(weight).replace('%','')),maxTitle:f.title.maxLength};
  }
  function closeButton(f) {
    const frame=f.title.ownerDocument.defaultView.frameElement;
    const scope=f.container.closest('[role=dialog],.modal,.ui-dialog,.k-window') ||
      frame?.closest('[role=dialog],.modal,.ui-dialog,.k-window,.popup') || f.container;
    for (const choice of ['ביטול','סגירה','סגור','Close','×','✕']) {
      const found=buttons(scope,[choice]);
      if (found.length) return unique(found);
    }
    return unique(all(scope,'.ui-dialog-titlebar-close,.btn-close,.k-window-action[aria-label="Close"],[data-dismiss="modal"],[data-bs-dismiss="modal"],[title="סגור"],[aria-label="סגור"]'));
  }
  async function openForm(table) {
    if (form(table)) bad('batch_form');
    click(openerFor(table));
    const f=await until(()=>{
      const active=form(table);
      if (active?.type?.options?.length && active.group?.value && active.period?.value && active.weight && active.date)
        return active;
    },'batch_form');
    if (clean(f.title.value) || clean(f.subject?.value)) bad('batch_form');
    return f;
  }
  async function inspect() {
    const {book:before,table}=grid();
    const f=await openForm(table);
    const scope=context(f);
    click(closeButton(f));
    await until(()=>!visible(f.title),'batch_form');
    const current=grid();
    if (!same(before,current.book)) bad('batch_stale');
    return {book:current.book,context:scope};
  }
  function set(control,value) {
    if (!visible(control) || control.readOnly || control.disabled || control.ownerDocument.location.origin!==origin)
      bad('batch_form');
    const input=String(value);
    if (control.maxLength>=0 && control.maxLength<input.length) bad('batch_form');
    const probe=control.cloneNode(true);
    probe.value=input;
    if (probe.value!==input || !probe.checkValidity()) bad('batch_form');
    control.focus();
    const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control),'value')?.set;
    if (!setter) bad('batch_form');
    setter.call(control,input);
    const EventCtor=control.ownerDocument.defaultView.Event;
    for (const type of ['input','change']) control.dispatchEvent(new EventCtor(type,{bubbles:true}));
    control.blur();
    if (!control.checkValidity()) bad('batch_form');
  }
  async function create() {
    const {book,table}=grid();
    if (!same(book,sheet.book)) bad('batch_stale');
    let f=await openForm(table);
    if (!same(context(f),sheet.context)) bad('batch_stale');
    const {event,settings}=request;
    set(f.type,settings.type.value);
    await delay(140);
    f=form(table);
    if (!f || !same(selected(f.group),sheet.context.group) || !same(selected(f.period),sheet.context.period))
      bad('batch_stale');
    set(f.title,event.title);
    const parts=event.date.split('-').reverse();
    const date=f.date.type==='date'?event.date:parts.join('/');
    set(f.date,date);
    const weight=f.weight.tagName==='SELECT' ? unique(choices(f.weight).filter(o=>
      valueOf(o.label.replace('%',''))===settings.weight)).value : String(settings.weight);
    set(f.weight,weight);
    if (f.subject?.required && !f.subject.value) set(f.subject,event.title);
    await delay(100);
    f=form(table);
    if (!f || clean(f.title.value)!==event.title || f.date.value!==date ||
        f.weight.value!==weight || !same(selected(f.type),settings.type) ||
        !same(selected(f.group),sheet.context.group) || !same(selected(f.period),sheet.context.period) ||
        !same(grid().book,sheet.book)) bad('batch_stale');
    // The teacher never authorizes disclosure by transferring grades.
    if (all(f.container,'input[type=checkbox]:checked,[role=checkbox][aria-checked=true],[role=switch][aria-checked=true]').length)
      bad('batch_published');
    let save;
    for (const text of ['שמירה וסגירה','שמירה','שמור','שמירה והזנת ציונים','אישור']) {
      const found=buttons(f.container,[text]);
      if (found.length) {save=unique(found);break;}
    }
    if (!save) bad('batch_form');
    submitted=true;
    click(save);
    await until(()=>!visible(f.title),'batch_save',14000);
    return until(()=>{
      try {
        const {book}=grid();
        if (book.events.length>sheet.book.events.length) return {book,context:sheet.context};
      } catch {}
    },'batch_verify',12000);
  }
  async function write() {
    const scanned=await inspect();
    if (!same(scanned.book,sheet.book) || !same(scanned.context,sheet.context)) bad('batch_stale');
    const {changes,column}=request;
    const expected=structuredClone(sheet.book);
    const index=new Set();
    for (const change of changes) {
      if (!Number.isFinite(change.value) || change.value<0 || change.value>100 ||
          index.has(change.row) || change.before===change.value ||
          expected.students[change.row]?.name!==change.name ||
          expected.students[change.row].grades[column]!==change.before) bad('batch_stale');
      index.add(change.row);
    }
    const initial=grid();
    if (!same(initial.book,expected)) bad('batch_stale');
    saveFor(initial.table);
    const currentCell=change=>{
      // Validate the live column and row identity per edit without rescanning
      // the whole class for each cell. Re-read the complete grid before Save.
      const cell=initial.cells[change.row][column], row=cell.closest('tr');
      if (!visible(cell) || !visible(initial.head) || !row || cell.closest('table')!==initial.table ||
          row.cells[initial.columns[column]]!==cell || clean(row.cells[initial.nameIndex]?.innerText)!==change.name ||
          !same(eventOf(initial.head.cells[initial.columns[column]]),expected.events[column])) bad('batch_stale');
      return cell;
    };
    for (const change of changes) {
      if (Date.now()-started>46000) bad('batch_save');
      const cell=currentCell(change);
      if (cellGrade(cell)!==change.before) bad('batch_stale');
      const fields=()=>all(cell,inputSelector);
      if (!fields().length) {
        if (all(cell,'a,button,[role=button],select,textarea').length) bad('batch_book');
        click(cell);
        await until(()=>fields().length,'batch_book',1800);
        currentCell(change);
      }
      const control=unique(fields(),'batch_book');
      if (valueOf(control.value)!==change.before) bad('batch_stale');
      set(control,change.value);
      expected.students[change.row].grades[column]=change.value;
    }
    const edited=grid();
    if (!same(edited.book,expected)) bad('batch_stale');
    const save=saveFor(edited.table);
    const doc=edited.table.ownerDocument;
    const acknowledged=()=>all(doc,'[role=status],[role=alert],.toast,.alert-success,.ui-notification,.success')
      .filter(e=>!/(?:שגיאה|כשל|לא )/u.test(clean(e.innerText)) &&
        /(?:נשמרו?|עודכנו?) בהצלחה|השמירה בוצעה|הנתונים נשמרו|הציונים נשמרו/u.test(clean(e.innerText)));
    const previous=new Set(acknowledged());
    const observer=new MutationObserver(updates=>{
      for(const e of previous) if (updates.some(u=>e.contains(u.target))) previous.delete(e);
    });
    for (const e of previous) observer.observe(e,{characterData:true,childList:true,subtree:true});
    try {
      click(save);
      // A DOM echo before Save is not a receipt. Require a fresh success
      // indication or replacement of the grid and then re-read every cell.
      await until(()=>{
        if (all(doc,'[role=alert],.alert-danger,.toast-error').some(e=>/שגיאה|נכשל|לא נשמר/u.test(clean(e.innerText))))
          bad('batch_save');
        return acknowledged().some(e=>!previous.has(e)) || !edited.table.isConnected;
      },'batch_save',12000);
    } finally { observer.disconnect(); }
    return await until(()=>{
      try { const {book}=grid(); if (same(book,expected)) return {book,context:sheet.context}; } catch {}
    },'batch_verify',6000);
  }
  try {
    if (document.location.origin!==origin) bad('batch_stale');
    if (mode==='batch-scan') return {data:await inspect()};
    if (mode==='batch-create') return {data:await create()};
    if (mode==='batch-write') return {data:await write()};
    bad('batch_book');
  } catch (err) {
    if (mode==='batch-create' && !submitted) return {error:'batch_before_save'};
    return {error:/^batch_[a-z]+$/.test(err.message)?err.message:'batch_book'};
  }
}
module.exports = { visibleGrades, snapshot, assessmentPage };
