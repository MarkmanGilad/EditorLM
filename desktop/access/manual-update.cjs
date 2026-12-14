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
// Closing a progress window must release its wait even if a native dialog,
// stream, or Windows helper has not yet returned. Discard late completions.
async function waitForUpdateStep(signal, operation) {
  let onAbort;
  const cancelled = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, {once:true});
  });
  try { return await Promise.race([cancelled, operation]); }
  finally { signal.removeEventListener('abort', onAbort); }
}

module.exports={checkForUpdate, waitForUpdateStep};
