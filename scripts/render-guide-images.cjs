#!/usr/bin/env node
// Regenerates the in-app guide screenshots (resources/guide/*.png) and their marker
// positions (src/ui/guideMarkers.ts). Run after `npx tsc -p .` so out/ holds the current UI:
//   node scripts/render-guide-images.cjs
// EditorLM's own pages are rendered from the compiled UI code with sample data; the editor
// frame scenes come from scripts/guide-images/scenes.html.
'use strict';
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const repo = path.resolve(__dirname, '..');
const output = path.join(repo, 'resources', 'guide');
const markerFile = path.join(repo, 'src', 'ui', 'guideMarkers.ts');

// The UI modules import "vscode" for types only at render time.
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? new Proxy({}, { get: () => () => undefined }) : load.call(this, request, ...rest); };
const ui = name => require(path.join(repo, 'out', 'src', 'ui', name + '.js'));

// Dark editor theme variables, as the webviews receive them inside the editor.
const theme = ':root{--vscode-font-family:"Segoe UI",system-ui,sans-serif;--vscode-font-size:13px;--vscode-foreground:#cccccc;--vscode-descriptionForeground:#9d9d9d;--vscode-editor-background:#1f1f1f;--vscode-sideBar-background:#181818;--vscode-button-background:#0078d4;--vscode-button-foreground:#ffffff;--vscode-button-hoverBackground:#026ec1;--vscode-button-secondaryBackground:#313131;--vscode-button-secondaryForeground:#cccccc;--vscode-focusBorder:#0078d4;--vscode-input-background:#313131;--vscode-input-foreground:#cccccc;--vscode-widget-border:#3c3c3c;--vscode-panel-border:#2b2b2b;--vscode-textLink-foreground:#4daafc;--vscode-errorForeground:#f85149;--vscode-textBlockQuote-background:#2b2b2b;--vscode-dropdown-background:#313131;--vscode-dropdown-border:#3c3c3c;--vscode-dropdown-foreground:#cccccc;--vscode-testing-iconPassed:#73c991;--vscode-charts-blue:#3794ff;--vscode-progressBar-background:#0078d4}body{background:var(--vscode-editor-background);color:var(--vscode-foreground)}';

function pages() {
  const now = new Date(), later = new Date(Date.now() + 30 * 86400e3);
  const snapshot = { schemaVersion: 1, fetchedAt: now.toISOString(), expiresAt: later.toISOString(), accountStatus: 'active', model: 'text-embedding-3-large',
    pricingVersion: 'v1', planName: 'מנוי חודשי', planStatus: 'active', planActive: true, balanceUnit: 'microcredits',
    allowanceCreditUnits: '20000000000', usedCreditUnits: '2305642000', reservedCreditUnits: '0' };
  const panel = ui('panel').getEditorLmPanelHtml({ initialized: true, usageConsentAccepted: true, interfaceLocale: 'he', accountState: 'active',
    desktopInstallation: [{ name: 'Codex', phase: 'ready' }, { name: 'Claude Code', phase: 'ready' }],
    accountDisplay: { state: 'active', snapshot, stale: false },
    sourceInventory: { unprocessed: [], unsupported: [], needsPlacementReview: [], excludedCount: 0, pathCollisions: [] },
    basicProcessing: { registered: 3, failed: 0, pendingRegistration: 0 },
    sourceFeedback: { total: 3, textAvailable: 3, embedded: 2, processing: 0, visualReview: 0, failed: 0, ocrPages: 0, visualItems: 0, unknownReviews: 0, otherChecks: 0 } }, 1);
  const account = ui('accountPage').accountPageHtml('he', false, false);
  process.env.EDITORLM_DESKTOP_SESSION_FILE = path.join(repo, 'session.json');
  // The real desktop path: an existing project with the two installed assistants in the catalog.
  const providers = ['codex', 'claude-code'].map(host => ({ schemaVersion: 1, keyId: 'guide', id: `provider.${host}`, version: '1.0.0', category: 'provider',
    minimumClientVersion: '1.0.0', defaultLocale: 'en', locales: { en: { title: host === 'codex' ? 'Codex' : 'Claude Code', description: '' } }, targets: [], dependencies: [], components: [], assets: [] }));
  const settings = ui('capabilitySetup').capabilitySetupHtml(providers, '', 'he', { ids: providers.map(item => item.id), conversation: 'Hebrew', artifact: 'Hebrew', maintenance: true }, 'win32');
  delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
  const days = Array.from({ length: 10 }, (_, i) => ({ day: new Date(Date.now() - (9 - i) * 86400e3).toISOString().slice(0, 10), agent: 'Codex', model: 'gpt', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: [12, 30, 8, 0, 45, 60, 22, 38, 51, 27][i] * 1000 }));
  const messages = {
    account: [{ type: 'account-email', email: 'name@example.com' },
      { type: 'account-summary', summary: { available: '17,694.35', used: '2,305.64', plan: 'מנוי חודשי · בתוקף' } },
      { type: 'project-usage', summary: { project: 'My Project', updatedAt: now.toISOString(), timeZone: 'Asia/Jerusalem', first: days[0].day, last: days[9].day,
        agentTotals: [{ agent: 'Codex', model: 'gpt', input: 200000, output: 93000, cacheRead: 0, cacheWrite: 0, total: 293000 }],
        totals: [{ agent: 'Codex', model: 'gpt', input: 200000, output: 93000, cacheRead: 0, cacheWrite: 0, total: 293000 }], daily: days, warnings: [] } }],
  };
  return [
    { name: 'panel', html: panel, width: 340, height: 600, marks: [['א', '.agent-direction'], ['ב', '.sources-card'], ['ג', '.account-balance'], ['ד', '.footer-actions']] },
    { name: 'account', html: account, width: 900, height: 760, messages: messages.account, marks: [['א', '#account-stats'], ['ב', '.actions'], ['ג', '#usage-chart']] },
    { name: 'settings', html: settings, width: 900, height: 760, marks: [['א', 'section.choice'], ['ב', '#assistants'], ['ג', '#office-settings']] },
  ];
}

async function shoot(page, rootSelector, marks, file) {
  const root = await page.$(rootSelector);
  // A whole page is cut to its viewport; a scene is shot as its own element.
  const box = rootSelector === 'body' ? { x: 0, y: 0, ...page.viewportSize() } : await root.boundingBox();
  const found = [];
  for (const [label, selector] of marks) {
    const element = await page.$(rootSelector === 'body' ? selector : `${rootSelector} ${selector}`);
    if (!element) throw Error(`Marker ${label} not found: ${selector}`);
    const rect = await element.boundingBox();
    const percent = (value, size) => Math.round(value * 1000 / size) / 10;
    found.push({ label, x: percent(rect.x - box.x, box.width), y: percent(rect.y - box.y, box.height),
      w: percent(rect.width, box.width), h: percent(Math.min(rect.height, box.y + box.height - rect.y), box.height) });
  }
  if (rootSelector === 'body') await page.screenshot({ path: file }); else await root.screenshot({ path: file });
  return { width: Math.round(box.width), height: Math.round(box.height), marks: found };
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch();
  const result = {};
  for (const item of pages()) {
    const page = await browser.newPage({ viewport: { width: item.width, height: item.height }, deviceScaleFactor: 1.5 });
    const nonce = (item.html.match(/nonce-([A-Za-z0-9+/=_-]+)/) || [])[1] || '';
    const html = item.html.replace(/<head>/i, `<head><style nonce="${nonce}">${theme}</style><script nonce="${nonce}">window.acquireVsCodeApi=()=>({postMessage(){},getState(){},setState(){}});</script>`);
    await page.setContent(html, { waitUntil: 'load' });
    for (const message of item.messages || []) await page.evaluate(data => window.postMessage(data, '*'), message);
    await page.waitForTimeout(250);
    result[item.name] = await shoot(page, 'body', item.marks, path.join(output, item.name + '.png'));
    await page.close();
  }
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1.5 });
  await page.goto('file://' + path.join(__dirname, 'guide-images', 'scenes.html'));
  for (const id of await page.$$eval('section[id]', sections => sections.map(section => section.id))) {
    const marks = await page.$$eval(`#${id} [data-mark]`, items => items.map(item => item.dataset.mark));
    result[id] = await shoot(page, '#' + id, marks.sort().map(label => [label, `[data-mark="${label}"]`]), path.join(output, id + '.png'));
  }
  await browser.close();
  fs.writeFileSync(markerFile, `// Generated by scripts/render-guide-images.cjs. Do not edit by hand.\n` +
    `export interface GuideMarker { label: string; x: number; y: number; w: number; h: number }\n` +
    `export const guideImages: Record<string, { width: number; height: number; marks: GuideMarker[] }> = ${JSON.stringify(result, null, 2)};\n`);
  console.log(Object.keys(result).join(' '));
})().catch(error => { console.error(error); process.exit(1); });
