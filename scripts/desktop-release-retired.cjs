'use strict';
const message = 'EditorLM is cloud-only. Desktop installer build and publication are retired. Use the cloud release process.';
function rejectDesktopRelease() { throw new Error(message); }
module.exports = { message, rejectDesktopRelease };
if (require.main === module) { console.error(message); process.exitCode = 1; }
