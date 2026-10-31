'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const spinner=require('../infrastructure/azure/cloud-source-spinner.cjs');
test('CSS animates only the conversion badge and keeps all hover data unchanged',()=>{
 const data={letter:'◜',color:'editorlm.source.gray',tooltip:'EditorLM: Text processing: In progress'};
 const rule={data:[data],itemBadgeClassName:'monaco-decoration-itemBadge-test'};
 const before=JSON.stringify(rule),rules=[];
 spinner.decorate(rule,{},(selector,css)=>rules.push([selector,css]));
 assert.equal(JSON.stringify(rule),before);assert.equal(rules.length,1);
 assert.match(rules[0][0],/itemBadge-test\.monaco-decoration/);
 assert.match(rules[0][1],/animation:codicon-spin/);assert.match(rules[0][1],/@media \(prefers-reduced-motion: reduce\)/);
 for(const other of [[{...data,letter:'●'}],[{...data,color:'editorlm.source.red'}],[{...data,color:'gitDecoration.modifiedResourceForeground'}],[data,{letter:'M'}]]){
  let calls=0;spinner.decorate({...rule,data:other},{},()=>calls++);assert.equal(calls,0);
 }
});
test('pinned decoration patch is reversible, idempotent and preserves native rendering',()=>{
 const original='class Decoration{'+spinner.anchor+'}};globalThis.Decoration=Decoration;';
 const patched=spinner.patch(original);assert.equal(spinner.strip(patched),original);assert.equal(spinner.patch(patched),patched);
 assert.throws(()=>spinner.patch('different bundle'),/Unknown pinned/);
 const calls=[],scope={Vf:(...args)=>calls.push(args)};vm.runInNewContext(patched,scope);
 const rule=new scope.Decoration();rule.data=[{letter:'◜',color:'editorlm.source.gray'}];rule.itemBadgeClassName='badge';
 let native=0;rule._appendForMany=()=>native++;rule.appendCSSRules({});assert.equal(native,1);assert.equal(calls.length,1);
});

test('source readiness colors win over Git decorations without replacing native badges or hover',()=>{
 for(const color of ['gray','blue','orange','green','red']) for(const git of ['ignored','modified','untracked']) for(const reverse of [false,true]) {
  const readiness={letter:'●',color:'editorlm.source.'+color,tooltip:'EditorLM current readiness'};
  const scm={color:'gitDecoration.'+git+'ResourceForeground',...(git==='ignored'?{}:{letter:git==='modified'?'M':'U',tooltip:'Git status'})};
  const data=reverse?[readiness,scm]:[scm,readiness];
  const rule={data,itemColorClassName:'itemColor',itemBadgeClassName:'itemBadge',bubbleBadgeClassName:'bubbleBadge'};
  const before=JSON.stringify(rule),rules=[];
  spinner.decorate(rule,{},(selector,css)=>rules.push([selector,css]));
  assert.equal(JSON.stringify(rule),before,'Native badges, tooltip and order must remain intact');
  for(const [name,suffix] of [['itemColor',''],['itemBadge','::after'],['bubbleBadge','::after']]) {
   const override=rules.find(([selector])=>selector===`.${name}.${name}${suffix}`);
   assert.ok(override,`${git} must not mask ${color} on ${name}`);
   assert.equal(override[1],`color:var(--vscode-editorlm-source-${color})`);
  }
 }
});

test('Git-only and unrelated decorations retain their native colors',()=>{
 for(const data of [[{color:'gitDecoration.ignoredResourceForeground'}],
  [{letter:'M',color:'gitDecoration.modifiedResourceForeground'},{letter:'!',color:'problemsErrorIcon.foreground'}],
  [{letter:'●',color:'editorlm.source.unknown'},{color:'gitDecoration.ignoredResourceForeground'}]]) {
  const rules=[];spinner.decorate({data,itemColorClassName:'color',itemBadgeClassName:'badge',bubbleBadgeClassName:'bubble'},{},(...args)=>rules.push(args));
  assert.equal(rules.length,0);
 }
});
