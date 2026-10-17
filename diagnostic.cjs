const a = require('node:assert/strict');
const fs = require('node:fs');
const original = a.deepEqual;
a.deepEqual = function(actual, expected, ...args) {
 if (actual?.assets && expected?.assets) {
  for (let i=0;i<actual.assets.length;i++) for (const key of new Set([...Object.keys(actual.assets[i]),...Object.keys(expected.assets[i])])) {
   if(actual.assets[i][key]!==expected.assets[i][key]) {
    const left=Buffer.from(actual.assets[i][key]||'', 'base64').toString();
    const right=Buffer.from(expected.assets[i][key]||'', 'base64').toString();
    console.log('ASSET DIFFERENCE',i,key,'lengths',left.length,right.length,'newlineOnly',left.replace(/\r\n/g,'\n')===right.replace(/\r\n/g,'\n'));
   }
  }
 }
 return original(actual, expected, ...args);
};
