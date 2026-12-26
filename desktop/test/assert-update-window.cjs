'use strict';
const assert=require('node:assert/strict');
module.exports=function assertUpdateWindow(result){
 assert.equal(result.passed,true);assert.equal(result.platform,process.platform);
 assert.equal(result.componentIconFontLoaded,true);
 assert.equal(result.componentRestartRetry,true);
 assert.equal(result.closeReleasedWait,true);assert.equal(result.retryDismissedResult,true);
 assert.equal(result.isolatedSession,true);assert.equal(result.realEditorProtocolActive,true);assert.equal(result.percent,50);
 console.log('Actual update window rendered with the real editor protocol restrictions on '+process.platform);
};
