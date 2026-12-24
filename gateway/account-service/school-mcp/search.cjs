'use strict';

// The request is data, never a browser instruction. Only the local matcher uses it.
function validQuestion(value) {
  return typeof value === 'string' && value.length <= 400 && /[\p{L}]/u.test(value) &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]|:\/\/|www\.|סיסמ[אה]|קוד אימות|password|bearer\s|javascript:/iu.test(value);
}

// Also used in the isolated browser world to rank labels of visible report links.
function describe(text) {
  const clean = text.normalize('NFKC').toLowerCase().replace(/[\u0591-\u05c7"'׳״`’“”]/gu,'')
    .replace(/[-־]/gu,' ').replace(/\s+/gu,' ').trim();
  const tokens = clean.match(/[\p{L}0-9]+/gu) || [];
  const rules = {
    grades:/^(?:ציונ(?:ים|י|יהם|יו|יה)?|ציון|ממוצע(?:ים)?|הישג(?:ים|י)?|הערכ(?:ה|ות)|נכשל(?:ו|ים)?|grades?|scores?|marks?|average)$/,
    exam:/^(?:מבח(?:ן|נים|ני)|בחינ(?:ה|ות)|בחנ(?:ים|י)|בוחן|מב[דח]ק(?:ים)?|tests?|exams?|quiz(?:zes)?)$/,
    attendance:/^(?:נוכחות|חיסור(?:ים|י)?|היעדרו(?:ת|יות)|העדרו(?:ת|יות)|נעדר(?:ו|ים)?|החסיר(?:ו)?|attendance|absen(?:t|ces?))$/,
    late:/^(?:איחור(?:ים|י)?|איחר(?:ו)?|מאחר(?:ים)?|late|tardies)$/,
    homework:/^(?:מטל(?:ות|ה)|משימ(?:ה|ות)|שב|עבוד(?:ה|ות)|הגשות|הגיש(?:ו)?|homework|assignments?)$/,
    behavior:/^(?:התנהגות|משמעת|אירוע(?:ים|י)?|התנהלות|behavior|discipline)$/,
    feedback:/^(?:הער(?:ה|ות)|משוב|comments?|feedback)$/,
    student:/^(?:תלמיד(?:ים|ות|ה|י)?|חניכ(?:ים|י)|students?|pupils?)$/,
    group:/^(?:כית(?:ה|ות|ת)|קבוצ(?:ה|ות|ת)|class(?:es)?|groups?)$/,
    subject:/^(?:מקצוע(?:ות)?|שיעור|subject|course)$/,
    date:/^(?:תארי(?:ך|כים)|מועד(?:ים)?|יום|dates?)$/
  };
  const topics = new Set();
  const words = new Set();
  const stop = /^(?:מי|מה|כמה|איך|הצג|הראה|מצא|אתר|חשב|הבא|תן|קרא|שלוף|החזר|הכן|תציג|תמצא|תן|רוצה|מבקש|כולל|בלי|ללא|עם|בבקשה|עבור|לפי|על|עד|את|לי|של|שם|שמות|פרטי|משפחה|כל|אילו|אלו|שקיבלו|קיבל|קיבלו|שיש|יותר|פחות|נמוך|נמוכים|גבוה|גבוהים|מתחת|מעל|בין|אחרון|אחרונה|אחרונים|אחרונות|שני|שתי|רשימה|רשימת|נתוני|נתונים|טבלה|טבלת|טבלאות|דוח|דוחות|מערכת|סמארטסקול|show|give|find|get|list|names?|of|in|for|me|with|without|the|and|below|above|last|latest|who|report|table)$/;
  for (const word of tokens) {
    const forms = [word,word.replace(/^ו?[בלמהכ]/u,''),word.replace(/^ו?[בלמהכ]?ה/u,''),word.replace(/^ו/u,'')];
    const kind = Object.keys(rules).find(key=>forms.some(f=>rules[key].test(f)));
    if (kind) topics.add(kind);
    else if (word.length >= 3 && !/\d/u.test(word) && !forms.some(f=>stop.test(f))) {
      words.add(word);
      for (const variant of forms) if (variant.length >= 3) words.add(variant);
    }
  }
  if (/קיבל(?:ו|ה)?\s+(?:פחות|יותר|מתחת|מעל|\d)|ממוצע ציונים/.test(clean)) topics.add('grades');
  if (/שיעורי\s+בית|שיעור\s+בית/.test(clean)) topics.add('homework');
  const groups = [...clean.matchAll(/(?:^|\s)(?:ו?[בלמה]?כית[הת]\s*|[בל]?)(י[אב]?|[א-ט])\s*(\d{1,2})(?=\s|$|[,.?!])/gu)]
    .map(m=>m[1]+m[2]);
  const names = !/(?:ללא|בלי|הסר|אל תכלול|למעט|לא כולל|ללא ציון)\s+(?:את\s+)?(?:ה?(?:שמות|שם)|פרטים מזהים)|אנונימי|without names|anonymous/.test(clean) &&
    /(?:^|\s)(?:ו?[בוה]?(?:שמות|שם)|מי|איזה תלמיד|איל[וה] (?:מה|ה)?תלמיד|רשימת ה?תלמיד|names?|who|which students)(?:ים|ות|י)?(?:\s|$|[,.?!])/.test(clean);
  return {topics:[...topics],words:[...words],groups,names,latest:/אחרו[ןנ]|latest|last/.test(clean)};
}

function relevance(query, target) {
  const overlap = (a,b)=>a.filter(x=>b.includes(x));
  const groups = overlap(query.groups,target.groups).length;
  if (query.groups.length && target.groups.length && !groups) return -1;
  const specific = query.topics.filter(t=>!['student','group','subject','date'].includes(t));
  const matched = overlap(query.topics,target.topics);
  const terms = Math.min(3,overlap(query.words,target.words).length);
  let score = 12*groups + 4*terms;
  for (const tag of matched) score += specific.includes(tag) ? 7 : 1;
  if (query.topics.includes('exam') && target.topics.includes('grades')) score += 2;
  if (query.topics.includes('late') && target.topics.includes('attendance')) score += 2;
  if (query.topics.includes('grades') && target.topics.includes('exam')) score += 2;
  return score;
}

function isName(label) {
  return /^(?:שם(?: (?:ה?תלמיד(?:ה|\/ה)?|מלא|פרטי|משפחה|ושם משפחה|תלמידה|חניך|החניך))?|משפחה|פרטי|שם משפחה ו(?:שם )?פרטי|שם פרטי ו(?:שם )?משפחה|תלמיד(?:ה|\/ה)?|(?:student|first|last|full|pupil) name|name|student)$/iu
    .test(label.replace(/[:*]/gu,'').replace(/\s+/g,' ').trim());
}
function dateValue(label) {
  const match = label.match(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})\b/);
  if (!match) return 0;
  const [,d,m,y] = match.map(Number);
  const date = new Date(Date.UTC(y<100 ? y+2000 : y,m-1,d));
  return date.getUTCDate()===d && date.getUTCMonth()===m-1 ? date.getTime() : 0;
}
function rankTables(entries, question, includeNames) {
  const query = describe(question);
  const results = [];
  const explicitDate = dateValue(question);
  const requestedNumber = question.match(/(?:מבחן|בוחן|מטלה|עבודה|test|exam)\s*(?:מס(?:פר|['׳])?\s*)?([1-9]\d?)(?![\d./-])/iu)?.[1];
  for (const {title,rows,linked} of entries) {
    if (!Array.isArray(rows) || rows.length < 2 || rows.length > 500 ||
        !rows.every(r=>Array.isArray(r) && r.length <= 80 && r.every(v=>typeof v==='string'))) continue;
    // Some reports put the title in a merged row before the field names.
    const start = rows.findIndex(r=>r.filter(Boolean).length>1);
    if (start<0 || start>3 || start===rows.length-1) continue;
    const header = rows[start];
    const label = [title,...rows.slice(0,start).flat()].filter(Boolean).join(' · ').slice(0,180);
    const identity = [], useful = [], other = [];
    const context = describe([label,...header].join(' '));
    let score = relevance(query,context);
    let selectedRows = rows.slice(start);
    let groupFiltered = false;
    const groupColumn = header.findIndex(n=>/^(?:כיתה|כיתת אם|כתה|class)$/i.test(n));
    if (query.groups.length && groupColumn !== -1) {
      const groupRows = rows.slice(start+1).map(row=>({row,groups:describe(row[groupColumn] || '').groups}));
      if (groupRows.some(item=>item.groups.length)) {
        const selected = groupRows.filter(item=>item.groups.some(g=>query.groups.includes(g)));
        if (!selected.length) continue;
        selectedRows = [header,...selected.map(item=>item.row)];
        groupFiltered = true;
        if (score >= 0) score+=12;
      }
    }
    if (score < 0) continue;
    for (const [i,name] of header.entries()) {
      if (isName(name)) { identity.push(i); continue; }
      if (!name || /(?:^|\s)ש(?:ם|מות)(?:\s|$)|טלפון|נייד|תעודת|ת[.״"]?ז|כתובת|דוא[״"]?ל|מייל|מספר תלמיד|קוד תלמיד|מזהה|סיסמ|mail|phone|\bid\b/i.test(name)) continue;
      const desc = describe(name);
      if (desc.topics.includes('group') && (query.groups.length || query.topics.includes('group'))) {
        other.push(i);
        continue;
      }
      const exact = desc.topics.some(t=>query.topics.includes(t) && t!=='student');
      const grade = query.topics.includes('grades') || query.topics.includes('exam');
      const assessment = desc.topics.includes('grades') || desc.topics.includes('exam');
      const date = dateValue(name);
      const term = desc.words.some(w=>query.words.includes(w));
      const gradeValues = grade && selectedRows.slice(1,11).some(r=>/^(?:100|\d{1,2})(?:[.,]\d+)?%?$/.test(r[i] || ''));
      const subjectGrades = gradeValues && !desc.topics.length && query.topics.includes('grades') &&
        /^(?:מתמטיקה|אנגלית|עברית|היסטוריה|ספרות|אזרחות|מדעים|פיזיקה|כימיה|ביולוגיה|תנ[״"]?ך|גאוגרפיה|ערבית|מחשבים|לשון|מדעי המחשב)$/.test(name);
      if (exact || (grade && (assessment || (date && gradeValues))) || term || subjectGrades)
        useful.push({i,date,assessment,term,exam:desc.topics.includes('exam'),subjectGrades});
    }
    let fields = useful;
    if (query.topics.includes('exam') && useful.some(c=>c.exam)) fields=fields.filter(c=>c.exam || !c.assessment && !c.date);
    if (fields.some(c=>c.subjectGrades && c.term)) fields=fields.filter(c=>!c.subjectGrades || c.term);
    if (requestedNumber) {
      const matches=fields.filter(c=>!c.date && header[c.i].match(/\d+/)?.[0]===requestedNumber);
      if (matches.length) { fields=matches; score+=8; }
    }
    if (explicitDate && fields.some(c=>c.date===explicitDate)) {
      fields=fields.filter(c=>c.date===explicitDate);
      score+=8;
    }
    if (!requestedNumber && !explicitDate && query.latest && !/שני|שתי|אחרונים|אחרונות|last\s+\d|last two/i.test(question)) {
      const dates = fields.filter(c=>c.date);
      if (dates.length && fields.every(c=>!c.assessment || c.date)) {
        const latest = Math.max(...dates.map(c=>c.date));
        fields = fields.filter(c=>!c.date || c.date===latest);
      }
    }
    const columns = [...(includeNames ? identity : []),...fields.map(c=>c.i),...other].sort((a,b)=>a-b);
    const isRoster = !query.topics.some(t=>!['student','group'].includes(t));
    if (!fields.length && !(isRoster && includeNames && identity.length)) continue;
    if (!score && !fields.length && !query.topics.includes('student')) continue;
    const candidate = {
      score:score + (includeNames && identity.length ? 3 : 0) + (fields.length ? 2 : 0),
      title:label, rows:selectedRows, groupFiltered, columns, linked:!!linked,
      missingNames:includeNames && !identity.length,
      verifyGroup:query.groups.length>0 && !context.groups.length && !groupFiltered,
      verifyDate:query.latest || !!requestedNumber || !!explicitDate
    };
    results.push(candidate);
  }
  return results.sort((a,b)=>b.score-a.score).slice(0,24);
}
// Runs in Chrome. Do not send URLs to the client, synthesize endpoints, submit
// forms or activate event handlers. The query only ranks already-visible links.
async function findReports(expected, query, allowLinks, collect, describe, relevance) {
  if (location.origin !== expected) return {error:'grade_page'};
  const current = collect('search',expected);
  if (current.error && current.error!=='grade_tables') return current;
  const entries = current.data || [];
  const links = new Map();
  let documents=0, inspected=0;
  function inspect(doc, depth) {
    if (!doc || depth>5 || ++documents>32 || doc.location.origin!==expected ||
        /login|logout|password|reset|verify|authentication/i.test(doc.location.pathname) ||
        doc.querySelector('input[type=password],input[autocomplete=one-time-code]')) return;
    for (const a of doc.querySelectorAll('a[href]')) {
      if (++inspected>500) break;
      if (a.closest('[hidden],[aria-hidden=true],[contenteditable=true],[download],[onclick]') ||
          !a.checkVisibility({opacityProperty:true,visibilityProperty:true}) || !a.getClientRects().length) continue;
      let u;
      try { u = new URL(a.href); } catch { continue; }
      if (u.origin!==expected || u.username || u.password || u.hash || u.href.length>600 || u.href===doc.location.href) continue;
      // Only explicit read-only report/view names and simple report parameters.
      const segments = u.pathname.split('/').slice(1);
      const file=segments.pop();
      if (segments.length>3 || segments.some(t=>!/^(?:reports?|teachers?|grades?|students?|school|views?|smartschool)$/i.test(t))) continue;
      if (!/^[a-z_-]{1,72}\.aspx$/i.test(file) ||
          file.slice(0,-5).replace(/reports?|views?|lists?|grades?|marks?|tests?|exams?|attendance|absences?|late|homework|classes|students?|pupils?|behavior|discipline|summary|results?|scores?|achievements?|teachers?|groups?|subjects?|assessments?|card|by|[_-]/gi,'')) continue;
      if (!/(?:report|view|list|summary|results|grades|attendance|absences|marks|scores)/i.test(u.pathname)) continue;
      if ([...u.searchParams].some(([k,v])=>!/^(?:(?:class|subject|grade|group|report|term|year|period|exam|test|course|semester|teacher|school)(?:id|code|num|number)?|id|page)$/i.test(k) ||
          !/^[0-9]{1,10}$/.test(v))) continue;
      const label = a.innerText.trim().replace(/\s+/g,' ').slice(0,120);
      if (!label || /מחיק|ביטול|הסרה|עריכ|הוסף|הוספה|שמירה|שליח|שיגור|הורדה|הזנ|עדכון|פרסו|הדפס|יצוא|ייצוא|יציאה|delete|update|export|send|edit|save|print/i.test(label)) continue;
      const score = relevance(query,describe(label));
      if (score>0) links.set(u.href,{label,score});
    }
    for (const frame of doc.querySelectorAll('iframe,frame')) {
      if (frame.checkVisibility({opacityProperty:true,visibilityProperty:true})) inspect(frame.contentDocument,depth+1);
    }
  }
  if (allowLinks) inspect(document,0);
  const candidates=[...links.entries()].sort((a,b)=>b[1].score-a[1].score).slice(0,3);
  let unavailable=0;
  for (const [url,{label}] of candidates) {
    try {
      const res=await fetch(url,{method:'GET',credentials:'same-origin',mode:'same-origin',
        cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(4000)});
      const type=res.headers.get('content-type') || '';
      if (!res.ok || !res.body || !/^text\/html\b/i.test(type) || res.headers.has('content-disposition'))
        throw Error('unsupported');
      const decoder=new TextDecoder(/(?:windows-|cp)1255/i.test(type)?'windows-1255':'utf-8');
      const reader=res.body.getReader();
      let html='', size=0;
      for (;;) {
        const {value,done}=await reader.read();
        if (done) break;
        if ((size+=value.length)>1500000) { await reader.cancel(); throw Error('limit'); }
        html+=decoder.decode(value,{stream:true});
      }
      // Never attach the template, run its scripts or load embedded resources.
      const template=document.implementation.createHTMLDocument('').createElement('template');
      template.innerHTML=html+decoder.decode();
      const result=collect('search',expected,template.content,label);
      if (result.data) entries.push(...result.data); else unavailable++;
    } catch { unavailable++; }
  }
  return {data:{entries,checked:candidates.length,unavailable,limited:links.size>3}};
}
module.exports={validQuestion,describe,relevance,rankTables,findReports};
