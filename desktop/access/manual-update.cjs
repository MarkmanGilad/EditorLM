'use strict';

// A check returns metadata only. No update window, download, offer or installation.
async function checkForUpdate({base,check,status:readStatus}) {
  try {
    const online=await check();
    if(!online)return {state:'unavailable',currentVersion:base,busy:false};
    const status=readStatus();
    return {...status,state:status.availableVersion?'available':'current'};
  } catch { return {state:'unavailable',currentVersion:base,busy:false}; }
}
module.exports={checkForUpdate};
