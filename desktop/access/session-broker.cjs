// Share short-lived access with the bundled extension. The main process owns
// refresh rotation and checks entitlement on every request for a token.
const http = require('node:http');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {agentAction, startupAction} = require('./agent-selection.cjs');
const {issueCode} = require('./diagnostics.cjs');
const {isLocale} = require('./languages.js');

// The current project window can label only the local UI it is opening.
// Never include this hint in a lease, report, installer request or setting.
function viewLocale(route, value) {
  if (['/diagnostics', '/download-update', '/show-update'].includes(route) && isLocale(value)) return value;
}

async function startBroker(directory, handle) {
  const secret = randomBytes(32).toString('hex');
  const expected = Buffer.from('Bearer ' + secret);
  const server = http.createServer(async (req, res) => {
    const auth = Buffer.from(req.headers.authorization || '');
    const authorized = !req.headers.origin && auth.length === expected.length && timingSafeEqual(auth, expected);
    if (!authorized || req.method !== 'POST' || !agentAction(req.url) && !startupAction(req.url) && !issueCode(req.url) && !['/session', '/refresh', '/sign-out', '/ready', '/update', '/download-update', '/show-update', '/update-offer', '/update-status', '/diagnostics', '/agent-failed', '/agent-status', '/agent-retry', '/workspace-chat', '/workspace-ready', '/workspace-failed', '/workspace-preparing', '/workspace-trust', '/workspace-consent', '/workspace-agent-recovery'].includes(req.url)) {
      res.writeHead(403).end(); return;
    }
    try {
      const result = await handle(req.url, viewLocale(req.url, req.headers['x-editorlm-locale']));
      res.writeHead(result ? 200 : 401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(result || {}));
    } catch { res.writeHead(503).end(); }
  });
  server.requestTimeout = 5000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  server.unref();
  const locator = path.join(directory, 'session-' + process.pid + '.json');
  try {
    fs.writeFileSync(locator, JSON.stringify({ port: server.address().port, secret }), { mode: 0o600 });
  } catch (error) { server.close(); throw error; }
  process.env.EDITORLM_DESKTOP_SESSION_FILE = locator;
  process.on('exit', () => { try { fs.unlinkSync(locator); } catch {} });
}
module.exports = { startBroker, viewLocale };
