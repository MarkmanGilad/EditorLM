'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {checkForUpdate}=require('../access/manual-update.cjs');
test('manual checking paints first, refreshes the server catalog and never treats offline cache as current',async()=>{
  let current={version:'2.7.5'},painted=false,offered=0,events=[];
  const make=()=>{const abort=new AbortController();return {ready:Promise.resolve(),signal:abort.signal,update:e=>events.push(e.phase),close:()=>abort.abort()};};
  const opts={base:'2.7.6',release:()=>current,offer:async()=>{offered++;},progress:state=>{assert.equal(state.phase,'checking');painted=true;return make();},check:async()=>{assert.equal(painted,true);current={version:'2.7.7'};return true;}};
  await checkForUpdate(opts);assert.equal(offered,1);
  events=[];await checkForUpdate({...opts,check:async()=>false});assert.deepEqual(events,['unavailable']);assert.equal(offered,1);
  events=[];current={version:'2.7.6'};await checkForUpdate({...opts,check:async()=>true});assert.deepEqual(events,['current']);assert.equal(offered,1);
  const view=make();await checkForUpdate({...opts,progress:()=>view,check:async()=>{view.close();return true;}});assert.equal(offered,1);
});
