// Native Workspace Trust persists the one user-approved Documents scope.
'use strict';
const marker=/\/\*EDITORLM-DOCUMENTS-TRUST\*\/[\s\S]*?\/\*EDITORLM-DOCUMENTS-TRUST-END\*\//g;
async function requestDocumentsTrust() {
  const env = await this.remoteAgentService.getEnvironment().catch(() => undefined);
  const home = env?.userHome;
  if (!this.environmentService.remoteAuthority || home?.path !== '/srv/editorlm/user' || typeof home.with !== 'function') return false;
  const documents = home.with({ path: '/srv/editorlm/user/Documents' });
  const info = await this.workspaceTrustManagementService.getUriTrustInfo(documents);
  if (info.trusted) return false;
  // Never expand to a canonical directory or authority outside this personal scope.
  const canonical = info.uri;
  if (!canonical || canonical.scheme !== documents.scheme || canonical.authority !== documents.authority
    || canonical.path.replace(/\/$/, '') !== documents.path) return false;
  if (this._editorlmDocumentsTrustPrompted) return true;
  this._editorlmDocumentsTrustPrompted = true;
  const he = typeof document !== 'undefined' && document.documentElement.lang?.startsWith('he');
  const { result } = await this.dialogService.prompt({
    type: 1,
    message: he ? 'אישור חד־פעמי לתיקיית Documents' : 'Trust your Documents folder once?',
    detail: he
      ? 'האישור מאפשר לתוספים, למשימות ולסוכנים לפעול בתיקיית Documents ובכל תיקיות הפרויקטים שבתוכה. הוא יישמר בסביבה האישית שלך. אפשר לשנות אותו בהגדרות האמון.'
      : 'Allow extensions, tasks and assistants to run in your personal Documents folder and all project folders inside it. This approval is saved for this environment. You can change it in Workspace Trust settings.',
    buttons: [{ label: he ? 'אשר את Documents והמשך' : 'Trust Documents and continue', run: () => true }],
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
