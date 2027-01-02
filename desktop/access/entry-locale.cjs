'use strict';
const path = require('node:path');
const {isLocale} = require('./languages.js');

// The opening screen has no account or project. Save only an explicit
// two-letter choice in the application profile. English is the initial
// interface on every computer, regardless of display language or region.
function openingLanguage(app, fs) {
  const file = path.join(app.getPath('userData'), 'opening-language');
  let locale;
  try {
    const stat = fs.lstatSync(file);
    if (stat.isFile() && stat.size === 2) locale = fs.readFileSync(file, 'utf8');
  } catch { /* A new profile normally has no preference. */ }
  if (!isLocale(locale)) locale = 'en';
  return {
    get current() { return locale; },
    choose(value) {
      if (!isLocale(value)) return false;
      locale = value;
      // Keep the choice in this session even on a read-only profile.
      const tmp = file + '.' + process.pid + '.tmp';
      let created = false;
      try {
        fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700});
        const fd = fs.openSync(tmp, 'wx', 0o600);
        created = true;
        try { fs.writeFileSync(fd, value); }
        finally { fs.closeSync(fd); }
        fs.renameSync(tmp, file);
        return true;
      } catch {
        if (created) { try { fs.unlinkSync(tmp); } catch { /* Best effort. */ } }
        return false;
      }
    }
  };
}

module.exports = {openingLanguage};
