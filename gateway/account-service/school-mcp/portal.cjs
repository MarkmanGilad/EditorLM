'use strict';
// Only known portal operations. No general URLs, file downloads or account mutation.
const mashov = 'https://web.mashov.info';
const sections = ['connection', 'grades_connection', 'teacher_grades', 'students', 'schedule', 'homework', 'exams', 'behavior', 'messages'];
const list = x => Array.isArray(x) ? x : [];
const field = x => typeof x === 'string' || typeof x === 'number'
  ? String(x).replace(/<[^>]{0,500}>/g, ' ').trim().slice(0, 4000) : '';
const line = (...items) => items.map(field).filter(Boolean).join(' · ');
const names = ['','ראשון','שני','שלישי','רביעי','חמישי','שישי','שבת'];

function rows(section, input) {
  const table = input?.dataTable ?? input;
  const data = table?.diciplineEvents ?? table?.disciplineEvents ?? table?.schedule ?? table?.hours ?? table;
  if (!Array.isArray(data)) throw Error('format');
  if (section === 'schedule') {
    return data.flatMap(entry => {
      if (!Array.isArray(entry.hoursData)) return [entry];
      return entry.hoursData.flatMap(h => list(h.scheduale ?? h.schedule).map(item =>
        ({ ...item, day: item.day ?? entry.dayIndex, hour: item.hour ?? h.hour })));
    }).map(entry => {
      const time = entry.timeTable ?? entry;
      const group = entry.groupDetails ?? entry;
      const day = Number(time.day ?? time.dayOfWeek ?? time.dayNum);
      const hour = Number(time.lesson ?? time.hour ?? time.hourNum ?? time.lessonNum);
      return { day, hour, text: line(names[day], 'שיעור ' + hour,
        group.subjectName ?? group.groupName ?? group.subject ?? group.lessonName,
        time.room ?? time.classRoom, group.groupTeachers?.[0]?.teacherName ?? group.teacherName ??
        group.teacher ?? line(group.teacherPrivateName, group.teacherLastName)) };
    }).filter(r => names[r.day] && Number.isFinite(r.hour))
      .sort((a,b) => a.day - b.day || a.hour - b.hour).map(row => row.text);
  }
  return data.slice(0, 250).map(item => {
    const subject = item.subjectName ?? item.subject;
    if (section === 'behavior') return line(item.timestamp ?? item.eventDate ?? item.lessonDate ?? item.date,
      subject, item.achvaName ?? item.eventName ?? item.eventType ?? item.title,
      item.justification ?? item.remark ?? item.justifiedReason);
    if (section === 'exams') return line(item.examDate ?? item.date ?? item.dueDate,
      subject, item.name ?? item.title, item.details ?? item.topics ?? item.remark);
    const task = item.homeworkData ?? item.homework ?? item.title ?? item.name ?? item.remark;
    return field(task) ? line(item.dueDate ? 'להגשה ' + item.dueDate : item.date ?? item.lessonDate,
      item.lesson ?? subject, task, item.description ?? item.details) : '';
  }).filter(Boolean);
}

async function request(send, url, headers, body) {
  const response = await send(url, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000)
  });
  if (!response.ok || !response.body) throw Error('portal');
  const chunks = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.byteLength;
    if (size > 4194304) throw Error('size');
    chunks.push(part);
  }
  const json = JSON.parse(Buffer.concat(chunks).toString());
  if (json?.status === false) throw Error('portal');
  return { json, headers: response.headers };
}

async function login(site, account, send = fetch, date = new Date()) {
  const { username, password, semel } = account;
  if (site !== 'mashov' || !username || !password ||
      typeof username !== 'string' || typeof password !== 'string' ||
      username.length > 256 || password.length > 512) throw Error('input');
  const year = date.getUTCFullYear() + Number(date.getUTCMonth() >= 8);
  const auth = { Origin:mashov, Referer:mashov + '/students/login' };
  const call = async route => (await request(send, mashov + '/api/' + route, auth)).json;
  if (!/^\d{1,9}$/.test(semel) || !Number(semel)) throw Error('semel');
  const version = '4.20250101';
  const { json, headers } = await request(send, mashov + '/api/login', auth, {
    semel: Number(semel), year, username, password, IsBiometric: false,
    appName: 'info.mashov.students', apiVersion: version, appVersion: version, appBuild: version,
    deviceUuid: 'editorlm-school', devicePlatform: 'chrome', deviceManufacturer: 'desktop',
    deviceModel: 'mcp-client', deviceVersion: require('./package.json').version
  });
  const cookies = headers.getSetCookie().map(value => value.split(';')[0]);
  if (!cookies.length) throw Error('session');
  auth.Cookie = cookies.join('; ');
  const csrf = headers.get('x-csrf-token') || cookies.find(v => v.startsWith('Csrf-Token='))?.slice(11);
  if (csrf) auth['X-Csrf-Token'] = csrf;
  return schoolSession(list(json.accessToken?.children), year, call);
}

async function connectWebtop(browser, date = new Date()) {
  const year = date.getUTCFullYear() + Number(date.getUTCMonth() >= 8);
  const smart = (operation, params) => browser.read(operation, params);
  const children = await smart('students', {});
  return schoolSession(list(children), year, undefined, smart);
}

function schoolSession(children, year, call, smart) {
  const isMashov = !smart;
  const kids = children.map((child, i) => ({
    id: String(child.childGuid ?? child.id ?? child.studentId ?? ''),
    name: line(child.privateName ?? child.firstName, child.familyName ?? child.lastName) || 'תלמיד ' + (i + 1),
    classCode: Number(child.classCode || 0), number: Number(child.classNum ?? child.classNumber ?? 0)
  }));
  if (!kids.length) throw Error('children');
  return {
    students: kids.map(k => k.name),
    async read(section, index) {
      if (['connection','grades_connection','teacher_grades'].includes(section) || !sections.includes(section) || !Number.isInteger(index) || !kids[index]) throw Error('section');
      const { id, classCode, number } = kids[index];
      if (section === 'students') return kids.map(k => k.name);
      if (section === 'messages') {
        // Inbox preview only. Avoid opening a thread or fetching attachments.
        const inbox = isMashov ? await call('mail/inbox/conversations') :
          await smart('messages', { PageId: 1, LabelId: 0, HasRead: null, Search: '' });
        if (!Array.isArray(inbox)) throw Error('format');
        return inbox.slice(0, 20).map(m => {
          const last = list(m.messages).at(-1) ?? m;
          return line(last.sendTime ?? m.sendingDate ?? m.sendTime,
            last.senderName ?? m.senderName ?? line(m.student_F_name, m.student_L_name),
            last.subject ?? m.subject, last.preview ?? m.preview);
        }).filter(Boolean);
      }
      if (isMashov ? !/^[A-Za-z0-9_-]{1,128}$/.test(id) : !id || id.length > 1024) throw Error('student');
      if (isMashov) {
        const day = n => new Date(Date.now() + 86400000 * n).toISOString().slice(0, 10);
        const route = { behavior: 'behave', schedule: 'timetable', exams: 'exams',
          homework: 'homework?from=' + day(-21) + 'T00:00:00&to=' + day(21) + 'T23:59:59&year=' + year };
        return rows(section, await call('students/' + id + '/' + route[section]));
      }
      if (section === 'exams') throw Error('unsupported');
      if (section === 'schedule') return rows(section, await smart('schedule', {
        weekIndex: 0, viewType: 0, studyYear: year, studentID: id, classCode, moduleID: 10
      }));
      if (section === 'behavior') return rows(section, await smart('behavior', { id }));
      return rows(section, await smart('homework', { id, ClassCode: classCode, ClassNumber: number }));
    }
  };
}
module.exports = { login, connectWebtop, sections };
