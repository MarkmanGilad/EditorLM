'use strict';
// Run only on the release signing machine. Do not pass private material as CLI arguments.
const {readFileSync} = require('node:fs');
const {execFileSync} = require('node:child_process');
const {sign,verify}=require('node:crypto');
const {join}=require('node:path');
const {loadProtectedKey}=require('./protected-signing-key.cjs');
if(process.argv.length!==3)throw Error('Expected the external protected key file path');
const key=loadProtectedKey(JSON.parse(readFileSync(process.argv[2],'utf8')));
const m=JSON.parse(execFileSync('python',['-B',join(__dirname,'../gateway/account-service/school_package.py'),'--manifest'],{windowsHide:true}));
const payload=Buffer.from([m.kind,m.version,m.sha256,m.bytes].join('\n'));
const signature=sign(null,payload,key);
if(!require('../resources/capability-trust.json').keys.some(k=>verify(null,payload,k.publicKey,signature)))throw Error('Untrusted signing key');
console.log('EDITORLM_SCHOOL_MCP_SIGNATURE='+signature.toString('base64'));
