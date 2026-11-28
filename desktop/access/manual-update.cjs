'use strict';
const {compare}=require('./updates.cjs');

async function checkForUpdate({base,check,release,offer,progress}) {
  const view=progress({version:base,bytes:0,unsigned:false,phase:'checking'});
  try {
    await view.ready;
    const online=await check();
    if(view.signal.aborted)return;
    if(!online){view.update({phase:'unavailable'});return;}
    const current=release();
    if(!current || compare(current.version,base)<=0){view.update({phase:'current'});return;}
    view.close();
    await offer();
  } catch {
    if(!view.signal.aborted)view.update({phase:'failed'});
  }
}
module.exports={checkForUpdate};
