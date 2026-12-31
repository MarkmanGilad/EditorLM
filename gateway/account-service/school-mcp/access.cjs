'use strict';
// Public builds cannot authenticate a School session. The independently
// signed private release supplies its own verifier outside this repository.
async function schoolAccess() { return false; }
module.exports = { schoolAccess };
