'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {checkForUpdate}=require('../access/manual-update.cjs');
test('manual checking refreshes metadata without opening a window, offering or downloading',async()=>{
  let fresh=0,current;
  const opts={base:'2.7.10',platform:'windows',check:async()=>{fresh++;current={version:'2.7.11',file:'EditorLM-Setup-2.7.11.exe',path:'/download?platform=windows',sha256:'a'.repeat(64),bytes:100};return true;},
    release:()=>current,offer:()=>assert.fail('Check must not offer installation'),progress:()=>assert.fail('Check must not open progress'),download:()=>assert.fail('Check must not download')};
  assert.deepEqual(await checkForUpdate(opts),{currentVersion:'2.7.10',availableVersion:'2.7.11',busy:false,state:'available'});
  assert.equal(fresh,1);
  assert.deepEqual(await checkForUpdate({...opts,check:async()=>false}),{currentVersion:'2.7.10',busy:false,state:'unavailable'});
  assert.deepEqual(await checkForUpdate({...opts,check:async()=>{throw Error('offline');}}),{currentVersion:'2.7.10',busy:false,state:'unavailable'});
  assert.deepEqual(await checkForUpdate({...opts,check:async()=>true,release:()=>undefined}),{currentVersion:'2.7.10',busy:false,state:'current'});
  assert.deepEqual(await checkForUpdate({...opts,check:async()=>true,release:()=>({...current,version:'2.7.10'})}),{currentVersion:'2.7.10',busy:false,state:'current'});
});
