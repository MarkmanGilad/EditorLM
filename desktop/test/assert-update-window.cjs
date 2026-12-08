'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
assert.equal(process.env.GITHUB_ACTIONS,'true','Use an isolated native runner');
const file=path.join(os.tmpdir(),'editorlm-native-update-window.json');
if(process.argv.includes('--reset')){if(fs.existsSync(file))fs.unlinkSync(file);}
else{
 const result=JSON.parse(fs.readFileSync(file,'utf8'));
 assert.equal(result.passed,true);assert.equal(result.platform,process.platform);
 assert.equal(result.componentIconFontLoaded,true);
 assert.equal(result.isolatedSession,true);assert.equal(result.realEditorProtocolActive,true);assert.equal(result.percent,50);
 console.log('Actual update window rendered with the real editor protocol restrictions on '+process.platform);
}
