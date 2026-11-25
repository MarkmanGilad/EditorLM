'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const version = value => typeof value === 'string' && /^\d{1,8}(?:\.\d{1,8}){1,3}$/.test(value) ? value : 'unknown';
const agentIds = {codex:'openai.chatgpt', claude:'anthropic.claude-code'};

async function collect({base, componentVersion, appRoot, extensionsRoot, accessState, events}) {
  let installed = [];
  try {
    const entries = JSON.parse(await fs.readFile(path.join(extensionsRoot, 'extensions.json'), 'utf8'));
    if (Array.isArray(entries)) installed = entries;
  } catch { /* A first launch has no user extensions yet. */ }
  const agents = {};
  for (const [name,id] of Object.entries(agentIds)) {
    const item = installed.find(entry => entry?.identifier?.id === id);
    agents[name] = item ? version(item.version) : 'missing';
  }
  const windows = process.platform === 'win32';
  const tools = {};
  for (const [name,relative] of Object.entries({
    python:windows ? 'python/python.exe':'python/bin/python3',
    node:windows ? 'node/node.exe':'node/node',
    pandoc:windows ? 'pandoc/pandoc.exe':'pandoc/pandoc',
    office:windows ? 'office/program/soffice.exe':'office/LibreOffice.app/Contents/MacOS/soffice'
  })) {
    tools[name] = await fs.stat(path.join(appRoot,'editorlm-runtime',relative)).then(s=>s.isFile(),()=>false);
  }
  return {schema:1,platform:windows?'windows':'macos', arch:process.arch, osVersion:version(os.release()),
    base:version(base), components:version(componentVersion || base), agents, tools, access:accessState,
    events:events.map(({code,time})=>({code,time})), time:Math.floor(Date.now()/1000)};
}

function diagnosticAction({collectReport,dialog,send}) {
  let busy = false;
  return async function showDiagnostics() {
    if (busy) return;
    busy = true;
    try {
      const report = await collectReport();
      const json = JSON.stringify(report,null,2);
      const save = async () => {
        const result = await dialog.showSaveDialog({defaultPath:'EditorLM-diagnostics.json',filters:[{name:'JSON',extensions:['json']}]});
        if (result.filePath && !result.canceled) await fs.writeFile(result.filePath,json+'\n',{mode:0o600});
      };
      const answer = await dialog.showMessageBox({type:'question',message:'שליחת דוח אבחון לתמיכת EditorLM',
        detail:json,buttons:['שלח לתמיכה','שמור במחשב','ביטול'],defaultId:2,cancelId:2});
      if (answer.response === 1) return await save();
      if (answer.response !== 0) return;
      let receipt;
      try {
        receipt = await send(report);
        if (!/^ELM-[A-Z2-7]{4}-[A-Z2-7]{4}$/.test(receipt?.supportNumber)) throw Error('Invalid receipt');
      } catch {
        const choice = await dialog.showMessageBox({type:'warning',message:'לא התקבל אישור קליטה מהתמיכה.',
          buttons:['שמור דוח במחשב','סגור'],cancelId:1});
        if (choice.response === 0) await save();
        return;
      }
      await dialog.showMessageBox({type:'info',message:'הדוח התקבל בתמיכה',detail:receipt.supportNumber});
    } catch {
      await dialog.showMessageBox({type:'warning',message:'לא ניתן להכין או לשמור את דוח האבחון.'});
    } finally { busy = false; }
  };
}
module.exports = {collect,diagnosticAction};
