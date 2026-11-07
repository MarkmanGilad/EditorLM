// Native Workspace Trust persists the one user-approved Documents scope.
'use strict';
const marker=/\/\*EDITORLM-DOCUMENTS-TRUST\*\/[\s\S]*?\/\*EDITORLM-DOCUMENTS-TRUST-END\*\//g;
async function requestDocumentsTrust() {
  // In the new environment let VS Code honor trust for the opened workspace
  // and its saved startup prompt policy. Do not substitute a Documents-wide grant.
  if (globalThis.location?.href && new URL(globalThis.location.href).hostname.endsWith('.test-workspaces.editorlm.com')) return false;
  const env = await this.remoteAgentService.getEnvironment().catch(() => undefined);
  const home = env?.userHome;
  if (!this.environmentService.remoteAuthority || home?.path !== '/srv/editorlm/user' || typeof home.with !== 'function') return false;
  const selected = typeof globalThis.location?.href === 'string'
    ? new URL(globalThis.location.href).searchParams.get('folder') : undefined;
  let top = 'Documents';
  if (selected) {
    if (!selected.startsWith(home.path + '/')) return false;
    const parts = selected.slice(home.path.length + 1).split('/');
    if (parts.some(part => !part.trim() || part !== part.trim() || part.startsWith('.') || /[\\\x00-\x1f]/.test(part))) return false;
    top = parts[0];
  }
  const documents = home.with({ path: home.path + '/' + top });
  const info = await this.workspaceTrustManagementService.getUriTrustInfo(documents);
  if (info.trusted) return false;
  // Never expand to a canonical directory or authority outside this personal scope.
  const canonical = info.uri;
  if (!canonical || canonical.scheme !== documents.scheme || canonical.authority !== documents.authority
    || canonical.path.replace(/\/$/, '') !== documents.path) return false;
  if (this._editorlmDocumentsTrustPrompted === documents.path) return true;
  this._editorlmDocumentsTrustPrompted = documents.path;
  const he = typeof document !== 'undefined' && document.documentElement.lang?.startsWith('he');
  const { result } = await this.dialogService.prompt({
    type: 1,
    message: he ? 'אישור חד־פעמי לתיקיית ' + top : 'Trust your ' + top + ' folder once?',
    detail: he
      ? 'האישור מאפשר לתוספים, למשימות ולסוכנים לפעול בתיקייה ' + documents.path + ' ובכל תיקיות הפרויקטים שבתוכה, גם בעתיד. הוא יישמר בסביבה האישית שלך. אפשר לשנות אותו בהגדרות האמון.'
      : 'Allow extensions, tasks and assistants to run in ' + documents.path + ' and all project folders inside it, including future projects. This approval is saved for this environment. You can change it in Workspace Trust settings.',
    buttons: [{ label: he ? 'אשר את התיקייה ותת־התיקיות' : 'Trust this folder and its subfolders', run: () => true }],
    cancelButton: { label: he ? 'לא עכשיו' : 'Not now', run: () => false },
  });
  if (result === true) await this.workspaceTrustManagementService.setUrisTrust([documents], true);
  this.updateWorkbenchIndicators(this.workspaceTrustManagementService.isWorkspaceTrusted());
  return true;
}
function strip(text) { return text.replace(marker, ''); }
function patch(text) {
  text=strip(text);
  const anchor='async showModalOnStart(){';
  if(text.split(anchor).length!==2) throw Error('Unknown pinned native startup trust dialog; no files changed');
  return text.replace(anchor,anchor+'/*EDITORLM-DOCUMENTS-TRUST*/if(await ('+requestDocumentsTrust.toString()+').call(this))return;/*EDITORLM-DOCUMENTS-TRUST-END*/');
}
module.exports={requestDocumentsTrust,strip,patch};
