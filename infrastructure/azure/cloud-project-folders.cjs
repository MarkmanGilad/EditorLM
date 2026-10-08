// Retired: this one-off deployment adapter opened Documents as a workspace.
// Deploy the compiled project-management implementation with the normal overlay.
'use strict';
function prepare() {
  throw Error('The Documents workspace adapter is retired. Build the current workspace overlay; no files changed.');
}
module.exports = { prepare };
if (require.main === module) prepare();
