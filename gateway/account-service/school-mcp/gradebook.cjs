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
module.exports = { visibleGrades, snapshot };
