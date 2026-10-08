const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('vendor/rtf-markdown-editor/src/utils/pdfExporter.ts','utf8');
const functions=source.slice(source.indexOf('function getChromePaths'), source.indexOf('// ---------------------------------------------------------------------------'));
const esbuild=require('../vendor/rtf-markdown-editor/node_modules/esbuild');
const code=esbuild.transformSync(functions+'\nmodule.exports=findChrome;', {loader:'ts',format:'cjs'}).code;
function resolve(platform,configured,files){
 const module={exports:{}};
 vm.runInNewContext(code,{module,process:{platform,env:{EDITORLM_CHROMIUM:configured,ProgramFiles:'C:\\Program Files',LOCALAPPDATA:'C:\\Users\\Test'}},path:platform==='win32'?path.win32:path.posix,os:{homedir:()=>'/home/test'},fs:{existsSync:p=>files.includes(p),statSync:p=>files.includes(p)?{isFile:()=>true}:undefined}});
 return module.exports();
}
assert.equal(resolve('linux','/private/chrome',['/private/chrome','/usr/bin/chromium']),'/private/chrome');
assert.throws(()=>resolve('linux','/missing',['/usr/bin/chromium']),/configured EditorLM/);
assert.throws(()=>resolve('linux','relative',['relative']),/configured EditorLM/);
assert.equal(resolve('linux',undefined,['/usr/bin/chromium']),'/usr/bin/chromium');
assert.equal(resolve('win32',undefined,['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe']),'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
assert.throws(()=>resolve('linux',undefined,[]),/PDF export requires Google Chrome/);
console.log('PDF browser discovery: 6 checks passed');
