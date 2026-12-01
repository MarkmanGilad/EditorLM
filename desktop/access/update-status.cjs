'use strict';
const {compare} = require('./updates.cjs');

// Metadata only. The main process retains download URLs, hashes and credentials.
function updateStatus({base, release, platform, busy = false, installerReady = false}) {
  const status = {currentVersion: base, busy: Boolean(busy)};
  try {
    if (!['windows', 'macos'].includes(platform) || !release || compare(release.version, base) <= 0) return status;
    const file = 'EditorLM-Setup-' + release.version + (platform === 'windows' ? '.exe' : '.pkg');
    if (release.file !== file || release.path !== '/download?platform=' + platform
        || !/^[a-f0-9]{64}$/.test(release.sha256) || !Number.isSafeInteger(release.bytes)
        || release.bytes <= 0 || release.bytes > 4 * 1024 ** 3) return status;
    return {...status, availableVersion: release.version, ...(installerReady ? {installerReady:true} : {})};
  } catch { return status; }
}
module.exports = {updateStatus};
