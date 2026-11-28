'use strict';
const {updateStatus}=require('./update-status.cjs');

// A check returns metadata only. No update window, download, offer or installation.
async function checkForUpdate({base,platform,check,release}) {
  try {
    const online=await check();
    if(!online)return {state:'unavailable',currentVersion:base,busy:false};
    const status=updateStatus({base,platform,release:release()});
    return {...status,state:status.availableVersion?'available':'current'};
  } catch { return {state:'unavailable',currentVersion:base,busy:false}; }
}
module.exports={checkForUpdate};
