'use strict';
// Offline. Protected release inputs, never checked-in rates, account data or signing material.
const {createHash} = require('node:crypto');
const day = 86_400_000;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isHash = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s) && !/^0+$/.test(s);
const providers = {
  'OpenAI': ['developers.openai.com', 'openai.com', 'platform.openai.com'],
  'Microsoft Azure': ['prices.azure.com', 'azure.microsoft.com', 'learn.microsoft.com'],
  'Paddle': ['www.paddle.com', 'paddle.com']
};
// One input meter covers both document and query embeddings. Extend this inventory
// with each new paid service. An extra current meter is itself a reportable change.
const required = {
  'embedding/input': ['OpenAI','1M_tokens'],
  'ocr/read': ['Microsoft Azure','1000_pages'],
  'ocr/read-volume': ['Microsoft Azure','1000_pages'],
  'transcription-openai/audio': ['OpenAI','minute'],
  'transcription-azure/fast': ['Microsoft Azure','hour']
};
const fields = ['service','meter','provider','model','region','currency','unit','route','tier',
  'amount','available','source','observedAt','validUntil','evidenceSha256'];
function requireCheck(ok, reason) {
  if (!ok) throw Error('service_costs_' + reason);
}
function exact(record, keys) {
  return record && typeof record === 'object' && !Array.isArray(record) &&
    Object.keys(record).length === keys.length && keys.every(k=>Object.hasOwn(record,k));
}
function parse(value, reason) {
  requireCheck(typeof value==='string' && value.length > 0 && value.length <= 65536, reason);
  try { return JSON.parse(value); }
  catch { throw Error('service_costs_'+reason); }
}
function utc(value) {
  requireCheck(typeof value==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString()===(value.includes('.') ? value : value.slice(0,-1)+'.000Z'), 'time');
  return Date.parse(value);
}
function price(value) {
  requireCheck(typeof value==='string' && /^(0|[1-9]\d{0,11})(?:\.\d{1,12})?$/.test(value), 'amount');
  const [whole, fraction=''] = value.split('.');
  return BigInt(whole+fraction.padEnd(12,'0'));
}
const key = row => row.service + '/' + row.meter;
// Byte-stable order on both OSes, regardless of local ICU collation.
const sorted = rows => [...rows].sort((a,b)=>key(a)<key(b)?-1:key(a)>key(b)?1:0)
  .map(row => fields.map(f=>row[f]));
const baselineDigest = rows => digest(sorted(rows));
const dimensions=['provider','model','region','currency','unit','route','tier'];
function validateRows(rows, fresh, now, full=true) {
  requireCheck(Array.isArray(rows) && rows.length && rows.length<=64, 'missing_rows');
  const index = new Map();
  for (const row of rows) {
    requireCheck(exact(row,fields),'row');
    requireCheck(['service','meter'].every(f=>typeof row[f]==='string' && /^[a-z][a-z0-9-]{0,62}$/.test(row[f])) &&
      ['model','region','unit','route','tier'].every(f=>typeof row[f]==='string' && /^[a-zA-Z0-9/][\w. /:+-]{0,95}(?:\?api-version=\d{4}-\d\d-\d\d)?$/.test(row[f])) &&
      typeof row.currency==='string' && /^[A-Z]{3}$/.test(row.currency), 'dimension');
    requireCheck(!index.has(key(row)), 'duplicate_meter');
    requireCheck(!/credit/i.test(row.unit), 'unit');
    requireCheck(row.available===true && isHash(row.evidenceSha256), 'unverified');
    price(row.amount);
    const observed = utc(row.observedAt);
    requireCheck(observed <= now && (!fresh || observed >= now-day), 'stale');
    if (row.validUntil!==null) requireCheck(utc(row.validUntil) > (fresh ? now : observed), 'expired');
    else requireCheck(!/promo|trial|discount/i.test(row.tier + '-' + row.meter), 'expiry_required');
    let url;
    try { url = new URL(row.source); } catch { throw Error('service_costs_source'); }
    const retail = url.hostname==='prices.azure.com' && url.pathname==='/api/retail/prices' &&
      [...url.searchParams.keys()].every(k=>['api-version','$filter','currencyCode'].includes(k));
    requireCheck(typeof row.source==='string' && row.source.length<=1024 && url.protocol==='https:' && !url.port &&
      (!url.search || retail) && !url.hash && !url.username && !url.password &&
      typeof row.provider==='string' && Object.hasOwn(providers, row.provider) &&
      providers[row.provider].includes(url.hostname), 'source');
    index.set(key(row), row);
  }
  if (full) for (const [name,[provider,unit]] of Object.entries(required)) {
    const row=index.get(name);
    requireCheck(row && row.provider===provider && row.unit===unit,'missing_or_wrong_meter');
  }
  return index;
}
function direction(old,row) {
  if (!old) return 'added';
  if (price(row.amount)!==price(old.amount)) return price(row.amount)>price(old.amount)?'increase':'decrease';
  if ((row.validUntil && utc(row.validUntil))!==(old.validUntil && utc(old.validUntil))) return 'validity';
  return 'same';
}
function compare(base,current,stage) {
  const changes=[];
  for (const k of base.keys()) requireCheck(current.has(k),'missing_meter');
  for (const [k,row] of current) {
    const old=base.get(k);
    if (old) requireCheck(dimensions.every(f=>old[f]===row[f]), 'incomparable');
    const change=direction(old,row);
    if (change!=='same') changes.push({stage,service:row.service,meter:row.meter,direction:change});
  }
  return changes;
}
// The operator obtains the decision independently through the existing protected
// release channel. Never read a decision out of the evidence, or manufacture it here.
function requireOwnerDecision(raw, version, reviewSha256, observedAt, now) {
  const record = parse(raw,'owner_decision_required');
  requireCheck(exact(record,['decision','version','reviewSha256','ownerDecisionSha256','approvedAt','expiresAt']) &&
    record.decision==='approve-service-cost-change' &&
    record.version===version && record.reviewSha256===reviewSha256 && isHash(record.ownerDecisionSha256) &&
    utc(record.approvedAt)>=observedAt && utc(record.approvedAt)<=now &&
    utc(record.expiresAt)>now && utc(record.expiresAt)<=utc(record.approvedAt)+day,'owner_decision_mismatch');
}
function currentCommit() {
  return require('node:child_process').execFileSync('git',['rev-parse','--verify','HEAD'],
    {cwd:__dirname,encoding:'utf8',windowsHide:true,timeout:5000,
      env:Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^EDITORLM_SERVICE_COST/i.test(k)))}).trim();
}
function check(phase, version, env, artifactSha256, head) {
  requireCheck(['package','review','release'].includes(phase), 'phase');
  const e = parse(env.EDITORLM_SERVICE_COSTS,'missing_evidence');
  requireCheck(exact(e,['sourceCommit','versions','baseline','packaging',...(e?.release===undefined?[]:['release'])]), 'schema');
  requireCheck(Array.isArray(e.versions) && e.versions.includes(version) && e.versions.length<=32 &&
    e.versions.every(v=>typeof v==='string' && /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(v)), 'version');
  const sourceCommit=e.sourceCommit;
  requireCheck(typeof sourceCommit==='string' && /^[a-f0-9]{40}$/.test(sourceCommit) && !/^0+$/.test(sourceCommit), 'source_commit');
  if (phase==='package') requireCheck(sourceCommit===(head??currentCommit()), 'source_commit');
  else requireCheck(isHash(artifactSha256), 'artifact_hash');
  const receipt=phase==='package' ? null : parse(env.EDITORLM_SERVICE_COST_RECEIPT,'package_pin');
  const buildId=phase==='package' ? env.EDITORLM_SERVICE_COST_BUILD_ID : receipt?.buildId;
  requireCheck(typeof buildId==='string' && /^[0-9a-f.-]{8,64}$/.test(buildId), 'build_id');
  const now = Date.now();
  const baseline = validateRows(e.baseline,false,now);
  const baselineSha256 = baselineDigest(e.baseline);
  requireCheck(baselineSha256===env.EDITORLM_SERVICE_COST_BASELINE_SHA256, 'baseline_pin');
  const packaging = validateRows(e.packaging,phase==='package',now);
  const packageSha256 = digest({version,sourceCommit,buildId,baselineSha256,rows:sorted(e.packaging)});
  const changes = compare(baseline,packaging,'package');
  const summary = {phase,version,sourceCommit,buildId,baselineSha256,packageSha256,changes};
  if (phase==='package') {
    if (Object.hasOwn(env,'EDITORLM_SERVICE_COST_SHARED_SHA256')) {
      requireCheck(packageSha256===env.EDITORLM_SERVICE_COST_SHARED_SHA256,'shared_pin');
    }
    return summary;
  }
  // A retry may reuse the successful shared VSIX within the same run.
  // Bind the final file to the actual native attempt as well as the shared input.
  const artifactBuildId=receipt.artifactBuildId;
  if (env.EDITORLM_SERVICE_COST_BUILD_ID!==undefined) {
    requireCheck(buildId===env.EDITORLM_SERVICE_COST_BUILD_ID,'build_run');
  }
  const run=/^([1-9]\d*)\.([1-9]\d*)$/.exec(buildId);
  const native=typeof artifactBuildId==='string' && /^([1-9]\d*)\.([1-9]\d*)$/.exec(artifactBuildId);
  requireCheck(artifactBuildId===buildId || (native && run && run[1]===native[1] &&
    BigInt(run[2])<BigInt(native[2])), 'artifact_build');
  // These come from the independently verified job for this platform, not from
  // price inputs or the latest run attempt (which may have rerun only the other OS).
  requireCheck(artifactBuildId===env.EDITORLM_SERVICE_COST_EXPECTED_BUILD &&
    sourceCommit===env.EDITORLM_SERVICE_COST_EXPECTED_SOURCE,'build_run');
  requireCheck(exact(receipt,['version','sourceCommit','buildId','artifactBuildId','artifactReadyAt','packageSha256','artifactSha256']) &&
    receipt.version===version && receipt.sourceCommit===sourceCommit && receipt.packageSha256===packageSha256 &&
    receipt.artifactSha256===artifactSha256,'package_pin');
  // Use the original build receipt, never timestamps of a downloaded or copied file.
  const artifactReadyAt=utc(receipt.artifactReadyAt);
  requireCheck(artifactReadyAt>=Math.max(...e.packaging.map(r=>utc(r.observedAt))) && artifactReadyAt<=now,'artifact_time');
  const release = validateRows(e.release,true,now);
  const first = Math.min(...e.release.map(r=>utc(r.observedAt)));
  requireCheck(first>artifactReadyAt, 'recheck_required');
  changes.push(...compare(packaging,release,'recheck'));
  const reviewSha256 = digest({packageSha256,artifactBuildId,artifactReadyAt,artifactSha256,rows:sorted(e.release)});
  if (phase==='release' && changes.length) {
    requireOwnerDecision(env.EDITORLM_SERVICE_COST_APPROVAL,version,reviewSha256,
      Math.max(...e.release.map(r=>utc(r.observedAt))),now);
  }
  return {...summary,artifactBuildId,artifactReadyAt:receipt.artifactReadyAt,artifactSha256,reviewSha256};
}
// Keep observations out of subprocesses (git, test runners, VSCE, signing helpers).
function isolatedGate() {
  const inputs = {};
  for (const k of Object.keys(process.env)) if (/^EDITORLM_SERVICE_COST/i.test(k)) {
    inputs[k.toUpperCase()]=process.env[k];
    delete process.env[k];
  }
  return function enforce(phase,version,artifactSha256) {
    const summary=check(phase,version,inputs,artifactSha256);
    const {changes,...safe} = summary;
    console.error(JSON.stringify({...safe, changeCount:changes.length}));
    return summary;
  };
}
const enforce=(...args)=>isolatedGate()(...args);
// The CLI always reads the artifact. An operator-supplied hash is never a file check.
function artifactDigest(file) {
  const fs = require('node:fs');
  requireCheck(typeof file==='string' && !isHash(file) && !/^[/\\]{2}/.test(file), 'artifact_file');
  const before=fs.lstatSync(file);
  requireCheck(before.isFile() && before.size>0 && before.size<=4*1024**3,'artifact_file');
  const fd=fs.openSync(file,'r');
  try {
    const hash=createHash('sha256');
    const buffer=Buffer.alloc(1024*1024);
    let count=0;
    while (count<before.size) {
      const bytes=fs.readSync(fd,buffer,0,Math.min(buffer.length,before.size-count));
      requireCheck(bytes>0,'artifact_changed');
      hash.update(buffer.subarray(0,bytes));
      count+=bytes;
    }
    for (const check of [fs.fstatSync(fd), fs.lstatSync(file)]) {
      requireCheck(check.isFile() && ['size','mtimeMs','dev','ino'].every(k=>check[k]===before[k]),'artifact_changed');
    }
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}
// Inspect the official sources captured offline by the operator. This digest
// never authorizes a baseline or a price change by itself.
function inspect(directory,historical=false) {
  const fs = require('node:fs');
  const path = require('node:path');
  const folder = privateDirectory(directory);
  function bytes(name, limit) {
    const file = path.join(folder,name);
    const stat = fs.lstatSync(file);
    requireCheck(stat.isFile() && stat.nlink===1 && stat.size>0 && stat.size<=limit,'invalid_capture');
    return fs.readFileSync(file);
  }
  const rows = parse(bytes('rows.json',65536).toString('utf8'),'invalid_rows');
  validateRows(rows,!historical,Date.now());
  const hashes = new Set(rows.map(row=>row.evidenceSha256));
  for (const hash of hashes) {
    requireCheck(createHash('sha256').update(bytes(hash+'.bin',16*1024*1024)).digest('hex')===hash,'evidence_mismatch');
  }
  return {phase:historical?'inspect-baseline':'inspect',rows:rows.length,captures:hashes.size,rowsSha256:baselineDigest(rows)};
}
// Only the operator opens this report. Never echo prices, URLs, source documents
// or approval text to a CI log. This command cannot authorize a release.
function privateDirectory(directory) {
  const fs = require('node:fs');
  const path = require('node:path');
  requireCheck(typeof directory==='string' && !/^[/\\]{2}/.test(directory), 'private_folder_required');
  const folder = fs.realpathSync(directory);
  requireCheck(!/[\\/][^\\/]*\bdropbox\b[^\\/]*(?:[\\/]|$)/i.test(folder) &&
    fs.statSync(folder).isDirectory(), 'private_folder_required');
  for (let dir=folder; ; dir=path.dirname(dir)) {
    requireCheck(!fs.existsSync(path.join(dir,'.git')), 'private_folder_required');
    if (path.dirname(dir)===dir) break;
  }
  return folder;
}
function privateReport(version, directory, artifactSha256, env=process.env) {
  const fs = require('node:fs');
  const path = require('node:path');
  const folder = privateDirectory(directory);
  const file = path.join(folder,'cost-comparison.json');
  requireCheck(/^\d+\.\d+\.\d+$/.test(version), 'version');
  const e = parse(env.EDITORLM_SERVICE_COSTS,'missing_evidence');
  const stage = artifactSha256 ? 'review' : 'package';
  const stages = stage==='review' ? ['baseline','packaging','release'] : ['baseline','packaging'];
  const meters = new Map(Object.keys(required).map(k=>[k,{}]));
  const problems = new Set();
  const captures = {};
  const instructions = [
    'לפני מסירת הקלט המוגן, פתחו עצמאית את מקור התעריף הרשמי בכל שורה מחוץ לסביבת הבנייה. שמרו את גוף התשובה המקורי ללא כותרות או פרטי חשבון ואת כתובת המקור ושעת הבדיקה ב־UTC.',
    'חשבו שוב SHA-256 על הבתים המקוריים עם Get-FileHash -Algorithm SHA256 -LiteralPath FILE או shasum -a 256 FILE. השוו ל־evidenceSha256 ולשם הקובץ בתיקיית השלב.',
    'השוו כל סכום וזמינות למסלול המשמש בפועל, כולל ספק, דגם, אזור, מטבע, מדרגה, יחידת חיוב ותוקף. תעריף זמני טעון תחולה מוכחת ותאריך סיום.',
    'אמתו שהגיבוב rowsSha256 של baseline תואם לאסמכתה המאושרת הנפרדת. הבדיקה האוטומטית מאמתת בתים, שלמות והשוואה בלבד. שינוי בסיס דורש החלטה נפרדת.',
    'אמתו בנפרד את הקומיט ואת ניסיון הבנייה המקורי של היעד לפני השחרור, ואת מועד השלמת הקובץ הסופי לאחר חתימה. עצרו בכל פער או מקור חסר. לפני השחרור קראו שוב את המחיר הרשמי והציגו כל שינוי להחלטת הבעלים לגבי הגרסה, ההרצה והקובץ המדויק.'
  ];
  const reason = error => /^service_costs_\w+$/.test(error.message) ? error.message : 'invalid_input';
  for (const step of stages) {
    if (!Array.isArray(e?.[step])) {
      problems.add(step+':missing');
      continue;
    }
    try {
      const dir=path.join(folder,step);
      requireCheck(fs.lstatSync(dir).isDirectory(),'invalid_capture');
      const receipt=inspect(dir,step!==stages.at(-1));
      requireCheck(receipt.rowsSha256===baselineDigest(e[step]),'rows_mismatch');
      captures[step]={rows:receipt.rows,captures:receipt.captures,rowsSha256:receipt.rowsSha256};
    } catch (error) {
      problems.add(step+':'+(error.code==='ENOENT'?'service_costs_missing_capture':reason(error)));
    }
    for (const row of e[step]) {
      try {
        validateRows([row],step===stages.at(-1),Date.now(),false);
        const name = key(row);
        if (!meters.has(name)) meters.set(name,{});
        const item = meters.get(name);
        requireCheck(!item[step],'duplicate_meter');
        const url = new URL(row.source);
        item[step] = {...row,source:url.origin+url.pathname};
      } catch (error) { problems.add(step+':'+reason(error)); }
    }
  }
  const details=[];
  for (const [meter,item] of meters) {
    const differences=[];
    for (const [i,s] of stages.entries()) {
      if (!item[s]) {
        if (s!=='baseline' || Object.hasOwn(required,meter)) problems.add(s+':missing:'+meter);
        continue;
      }
      if (i===0) continue;
      const previous = item[stages[i-1]];
      const current = item[s];
      const mismatches = previous ? dimensions.filter(f=>previous[f]!==current[f]) : [];
      differences.push({stage:s,direction:mismatches.length?'incomparable':direction(previous,current),mismatches});
    }
    details.push({meter,...item,differences});
  }
  let checked;
  try { checked=check(stage,version,env,artifactSha256); }
  catch (error) { problems.add(reason(error)); }
  const output = JSON.stringify({purpose:'comparison-only',version,stage,instructions,captures,checked:problems.size?undefined:checked,
    problems:[...problems],meters:details},null,2)+'\n';
  fs.writeFileSync(file,output,{mode:0o600,flag:'wx'});
  return {phase:'report',issues:problems.size,reportSha256:createHash('sha256').update(output).digest('hex')};
}
module.exports={check,enforce,isolatedGate,baselineDigest,inspect,privateReport};
if(require.main===module) {
  try {
    const [phase,version,file,reviewedFile] = process.argv.slice(2);
    const lengths={package:[3,4],inspect:[4],'inspect-baseline':[4],report:[5,6],review:[5],release:[5,6]};
    requireCheck(Object.hasOwn(lengths,phase) && lengths[phase].includes(process.argv.length), 'usage');
    if (phase==='inspect'||phase==='inspect-baseline') console.log(JSON.stringify(inspect(version,phase==='inspect-baseline')));
    else if (phase==='report') {
      const summary=privateReport(version,file,reviewedFile && artifactDigest(reviewedFile));
      console.log(JSON.stringify(summary));
      if (summary.issues) process.exitCode=1;
    } else if (phase==='package') enforce(phase,version ?? require('../package.json').version);
    else {
      const summary=enforce(phase,version,artifactDigest(file));
      if (phase==='release' && reviewedFile!==undefined) {
        // Private evidence for the separate catalog operator. No publishing authority.
        const target=require('node:path').join(privateDirectory(reviewedFile),'cost-release.json');
        const {changes,...pins}=summary;
        const record={...pins,changeCount:changes.length,checkedAt:new Date().toISOString()};
        require('node:fs').writeFileSync(target,JSON.stringify(record,null,2)+'\n',{mode:0o600,flag:'wx'});
      }
      console.log(summary.artifactSha256);
    }
  } catch (e) {
    console.error(/^service_costs_\w+$/.test(e.message)?e.message:'service_costs_invalid');
    process.exitCode=1;
  }
}
