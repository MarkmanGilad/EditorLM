'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

test('workbench starts the existing trust participant before restore and rejects drift', () => {
  const original = [
    'const registry = {registerWorkbenchContribution2(id,ctor,phase){}};',
    'var Ab$=class extends x{constructor(o,e,t,i,n,r){super(),n.isWorkspaceTrustEnabled()&&',
    'r.workspaceTrustInitialized.then(()=>{let a=new class{async participate(c){',
    'if(c)await i.updateExtensionsEnablementsWhenWorkspaceTrustChanges();else e.reload()}};',
    'this._register(r.addWorkspaceTrustTransitionParticipant(a))})}};',
    'registry.registerWorkbenchContribution(Ab$,3);registry.registerWorkbenchContribution(Unrelated,3);'
  ].join('');
  const cases = [
    original,
    original.replace('Ab$,3','Ab$,4'),
    original.replace('updateExtensionsEnablementsWhenWorkspaceTrustChanges','changed'),
    original.replace('registerWorkbenchContribution2','other'),
    original + original,
    original + 'registry.registerWorkbenchContribution(Ab$,3);',
    original.replace('if(c)','if(x)')
  ];
  const script = [
    'import json, sys',
    'from build_gate import register_extension_trust_before_restore as adapt',
    'out=[]',
    'for source in json.load(sys.stdin):',
    '    try: out.append(adapt(source))',
    '    except ValueError: out.append(None)',
    'print(json.dumps(out))'
  ].join('\n');
  const [adapted,...invalid] = JSON.parse(execFileSync(process.platform==='win32'?'python':'python3',
    ['-B','-c',script],{cwd:path.resolve(__dirname,'..'),windowsHide:true,encoding:'utf8',input:JSON.stringify(cases)}));
  assert.equal(adapted,original.replace('registerWorkbenchContribution(Ab$,3)',
    'registerWorkbenchContribution2("editorlm.workbench.extensionEnablementTrust",Ab$,2)'));
  assert.equal(invalid.length,cases.length-1);
  assert.ok(invalid.every(value=>value===null));
});

test('the packaged editor retains each save, restart and trust hook exactly once', () => {
  const markers = ['vscode:editorlmSaveBeforeLock','vscode:editorlmSavedBeforeLock',
    'vscode:editorlmRestartForComponents','editorlm.workbench.extensionEnablementTrust',
    'EDITORLM_DESKTOP_SELECTED_AGENTS','editorlmAssistantViews.watch(this,t,ue)','function secondaryDelay(','_editorlm.waitForAssistantView',
    'r.editorlmAssistant="1"','editorlmInteractive:f.editorlmInteractive','editorlmAssistantViews.restore(',
    '!editorlmAssistantViews.selected(id)||','editorlmAssistantViews.selected("github.copilot-chat")?void 0:D.has("editorlm.copilotSelected")',
    'env.EDITORLM_DESKTOP_FIRST_AGENT'];
  const valid = require('node:fs').readFileSync(require.resolve('../access/workbench-save.js'),'utf8') +
    markers[3] + markers[4].repeat(2) + markers[5] + markers[8] + markers[9] + markers[10].repeat(3) + markers.slice(11).join(' ') +
    require('../provider-startup.cjs').toString() + ' EDITORLM_DESKTOP_BACKGROUND_AGENTS'.repeat(2);
  const cases = [valid, ...markers.flatMap(m=>[valid.replace(m,'disabled'),valid+m])];
  const script = [
    'import json, sys',
    'from build_gate import verify_workbench_hooks as check',
    'from io import BytesIO',
    'class Bundle(BytesIO):',
    '    def read_bytes(self): return self.getvalue()',
    'out=[]',
    'for source in json.load(sys.stdin):',
    '    try: check(Bundle(source.encode("utf-8"))); out.append(True)',
    '    except ValueError: out.append(False)',
    'print(json.dumps(out))'
  ].join('\n');
  const result = JSON.parse(execFileSync(process.platform==='win32'?'python':'python3',
    ['-B','-X','utf8','-c',script],{cwd:path.resolve(__dirname,'..'),windowsHide:true,encoding:'utf8',input:JSON.stringify(cases)}));
  assert.deepEqual(result,cases.map((_,i)=>i===0));
});
