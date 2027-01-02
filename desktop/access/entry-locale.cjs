'use strict';
const path = require('node:path');
const {isLocale} = require('./languages.js');

// The opening screen has no account or project. Save only an explicit
// two-letter choice in the application profile. English is the initial
// interface on every computer, regardless of display language or region.
function openingLanguage(app, fs) {
  const file = path.join(app.getPath('userData'), 'opening-language');
  let choice;
  try {
    const stat = fs.lstatSync(file);
    if (stat.isFile() && stat.size === 2) choice = fs.readFileSync(file, 'utf8');
  } catch { /* A new profile normally has no preference. */ }
  if (!isLocale(choice)) choice = undefined;
  return {
    get current() { return choice ?? 'en'; },
    get choice() { return choice; },
    choose(value) {
      if (!isLocale(value)) return false;
      choice = value;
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

// Add a browser-only display hint at the moment of opening an already
// validated URL. Never rewrite the requested route, proof or any fragment.
function websiteDisplayUrl(value, origin, choice) {
  if (!isLocale(choice) || typeof value !== 'string' || value.includes('#')) return value;
  let url;
  try { url = new URL(value); } catch { return value; }
  if (url.origin !== origin || url.username || url.password ||
      (url.pathname !== '/auth/connect' && url.pathname !== '/account')) return value;
  return value + '#ui_lang=' + choice;
}

module.exports = {openingLanguage, websiteDisplayUrl};
