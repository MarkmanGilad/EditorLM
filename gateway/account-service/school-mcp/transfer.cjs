'use strict';
// Only explicit local controls can select a destination or approve writing.
function propose(records, grid, nameColumn, gradeColumn, maxPoints, replace) {
  if (nameColumn === gradeColumn || ![nameColumn,gradeColumn].every(n=>Number.isInteger(n) && n>=0 && n<grid.headers.length)
      || !grid.headers[gradeColumn] || /(?:תעודת|זהות|טלפון|נייד|מזהה|\b(?:id|phone)\b)/i.test(grid.headers[gradeColumn]) || !(maxPoints > 0 && Number.isFinite(maxPoints))) throw Error('columns');
  const key = s=>String(s || '').normalize('NFC').replace(/[\u200e\u200f]/g,'').trim().replace(/\s+/g,' ').toLowerCase();
  const rows = grid.rows.map(r=>key(r.cells[nameColumn]));
  const names = records.map(r=>key(r.name));
  const changes = [], skipped = [];
  for (const [n,record] of records.entries()) {
    const name = names[n], index = rows.indexOf(name);
    const reject = why=>skipped.push((record.name || '—') + ' · ' + why);
    if (!name || index<0 || rows.lastIndexOf(name)!==index || names.indexOf(name)!==names.lastIndexOf(name)) {
      reject('אין התאמה יחידה'); continue;
    }
    const row = grid.rows[index], before = row.cells[gradeColumn];
    if (!row.editable.includes(gradeColumn)) { reject('תא לא ניתן לעריכה'); continue; }
    if (!Number.isFinite(record.grade) || record.grade<0 || record.grade>maxPoints) { reject('ציון חסר או מחוץ לטווח'); continue; }
    const value = String(Math.round(record.grade / maxPoints * 10000)/100);
    if (before!=='' && Number(before)===Number(value)) { reject('ללא שינוי'); continue; }
    if (before!=='' && (!replace || !/^\d{1,3}(?:\.\d+)?$/.test(before))) { reject('ציון קיים'); continue; }
    changes.push({index,name:record.name,before,value});
  }
  return {changes,skipped,gradeColumn};
}

// Runs inside Chrome's isolated world on the single official teacher tab.
// Never execute selectors or scripts supplied by a tool, a file or a web page.
function gradeEditor(origin, plan, root = document) {
  if (root.location.origin !== origin) return {error:'origin'};
  const grids = [], targets = [];
  const visible = el=>el.checkVisibility({opacityProperty:true,visibilityProperty:true});
  const clean = text=>text.replace(/\s+/g,' ').trim().slice(0,300);
  function scan(doc, depth) {
    if (depth>4 || doc.location.origin!==origin) return;
    for (const table of doc.querySelectorAll('table')) {
      if (!visible(table) || table.rows.length>501 || table.rows.length<2 || table.querySelector('table')) continue;
      const inputs = [], rows = [];
      const trs = [...table.rows].filter(visible);
      if (!trs.length) continue;
      const headers = [...trs[0].cells].map(c=>clean(c.innerText));
      if (headers.length>80 || trs.some(r=>r.cells.length!==headers.length ||
          [...r.cells].some(c=>c.colSpan!==1 || c.rowSpan!==1))) continue;
      for (const tr of trs.slice(1)) {
        const editable = [], elements = [];
        const cells = [...tr.cells].map((cell,i)=>{
          if (!visible(cell)) return '';
          const fields = [...cell.querySelectorAll('input')].filter(visible);
          if (!fields.length) return clean(cell.innerText);
          const field = fields[0];
          if (fields.length!==1 || field.matches(':disabled') || field.readOnly || !['number','text','tel'].includes(field.type)
              || !/^(?:\d{1,3}(?:\.\d+)?)?$/.test(field.value)) return '';
          elements[i]=field; editable.push(i);
          return field.value;
        });
        rows.push({cells,editable}); inputs.push(elements);
      }
      if (!rows.some(r=>r.editable.length)) continue;
      if (grids.length>=12) throw Error('limit');
      grids.push({headers,rows,title:clean(table.caption?.innerText || doc.title),page:doc.location.pathname});
      targets.push(inputs);
    }
    for (const frame of doc.querySelectorAll('iframe,frame')) {
      if (visible(frame) && frame.contentDocument) scan(frame.contentDocument,depth+1);
    }
  }
  scan(root,0);
  if (!plan) return {data:grids};
  const {target,grid,changes,gradeColumn} = plan;
  if (!grid || JSON.stringify(grids[target])!==JSON.stringify(grid)) return {error:'stale'};
  const fields = changes.map(c=>targets[target][c.index][gradeColumn]);
  if (!fields.length || new Set(fields).size!==fields.length || fields.some((f,i)=>{
    if (!f || f.value!==changes[i].before || !/^\d{1,3}(?:\.\d{1,2})?$/.test(changes[i].value)) return true;
    const clone=f.cloneNode(); clone.value=changes[i].value;
    return !clone.checkValidity() || clone.maxLength>=0 && clone.value.length>clone.maxLength;
  })) return {error:'invalid'};
  let count=0;
  for (const [i,field] of fields.entries()) {
    const change=changes[i];
    if (!field.isConnected || field.value!==change.before || !visible(field) ||
        clean(field.closest('tr').cells[plan.nameColumn].innerText)!==grid.rows[change.index].cells[plan.nameColumn]) break;
    field.value=change.value;
    for (const type of ['input','change']) field.dispatchEvent(new Event(type,{bubbles:true}));
    if (!field.isConnected || field.value!==change.value) break;
    count++;
  }
  // Site-specific persistence stays under teacher control. Never click Submit.
  return {data:{count,total:fields.length}};
}
module.exports = {propose,gradeEditor};
