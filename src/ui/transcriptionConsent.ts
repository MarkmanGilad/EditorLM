import * as vscode from "vscode";
import { basename } from "node:path";
import { hasUsageConsent } from "../core/usageConsent.js";
import { readProjectCapabilitiesOptional } from "../capabilities/projectState.js";
import type { EditorLmAccountService } from "../gateway/accountService.js";
import { desktopSessionFile } from "../gateway/desktopSession.js";
import { accountWebOrigin } from "../gateway/serviceDeployment.js";
import { isTranscriptionProvider } from "../transcription/transcriptModel.js";
import { isCurrentTranscriptionSource, type TranscriptionHooks } from "../transcription/transcriptionTools.js";
import { getInterfaceLocale } from "./interfaceLocale.js";

type ConsentRequest = Parameters<NonNullable<TranscriptionHooks["requestConsent"]>>[0];

function activeWindow(root: string): boolean {
  const folders = vscode.workspace.workspaceFolders;
  return !!desktopSessionFile() && vscode.window.state.focused && vscode.workspace.isTrusted &&
    folders?.length === 1 && folders[0].uri.scheme === "file" && folders[0].uri.fsPath === root;
}

// A native message box can briefly own focus after its promise resolves.
// Never activate a window or extend the original decision deadline.
async function returnedToEditor(signal: AbortSignal): Promise<boolean> {
  if (signal.aborted || vscode.window.state.focused) return !signal.aborted;
  return new Promise(resolve => {
    const finish = (focused: boolean) => {
      clearTimeout(timer);
      listener.dispose();
      signal.removeEventListener("abort", cancel);
      resolve(focused && !signal.aborted && vscode.window.state.focused);
    };
    const cancel = () => finish(false);
    const timer = setTimeout(cancel, 500);
    const listener = vscode.window.onDidChangeWindowState(state => { if (state.focused) finish(true); });
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted || vscode.window.state.focused) finish(!signal.aborted);
  });
}

/** Extension-host only. The bridge has no command or message carrying an approval decision. */
export function desktopTranscriptionConsent(account: EditorLmAccountService): NonNullable<TranscriptionHooks["requestConsent"]> {
  let presenting = false;
  return async (request: ConsentRequest) => {
    const { projectRoot, provider, sourcePath, authorized } = request;
    if (presenting || !isTranscriptionProvider(provider) || typeof authorized !== "function" ||
        !activeWindow(projectRoot) || request.signal.aborted) return false;
    presenting = true;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(120_000)]);
    const revision = account.transcriptionAccountRevision;
    const current = () => !signal.aborted && revision === account.transcriptionAccountRevision && activeWindow(projectRoot);
    const he = getInterfaceLocale() === "he";
    const name = provider === "openai" ? "OpenAI" : "Microsoft Azure Speech";
    const cancel = { title: he ? "ביטול" : "Cancel", isCloseAffordance: true };
    const allow = { title: he ? "אישור והמשך" : "Allow and continue" };
    const accountPage = { title: he ? "בדיקת הרשאות בחשבון" : "Review permissions in account" };
    const file = basename(sourcePath).replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, " ");
    let capabilities: string | undefined;
    const eligible = async () => {
      if (!current() || !await hasUsageConsent() || await authorized() !== true) return false;
      const project = await readProjectCapabilitiesOptional(projectRoot);
      if (!project || project.pendingReload) return false;
      capabilities ??= JSON.stringify(project);
      return current() && capabilities === JSON.stringify(project);
    };
    const sourceCurrent = async () => current() && await isCurrentTranscriptionSource(request) && await eligible();
    try {
      if (!await eligible()) return false;
      return await account.reviewTranscriptionConsent(provider, signal, current, sourceCurrent, async () => {
        const decision = await vscode.window.showWarningMessage(
          he ? `לאפשר תמלול באמצעות \u2066${name}\u2069?` : `Allow transcription by ${name}?`,
          { modal: true, detail: he
            ? `לתמלול ״\u2068${file}\u2069״, EditorLM תשלח ל־\u2066${name}\u2069 רק את השמע. האישור יחול בחשבון הזה גם על בקשות נוספות לספק הזה עד לשינוי המדיניות. EditorLM תשמור את התוצאה מוצפנת עד לאישור השמירה במחשב, ולכל היותר 72 שעות.`
            : `For “\u2068${file}\u2069”, EditorLM will send only the audio to ${name}. This permission covers future requests to this provider on this account until the policy changes. EditorLM keeps the result encrypted until the app confirms it is saved, for up to 72 hours.` },
          allow, cancel);
        return decision === allow && await returnedToEditor(signal) && current();
      });
    } catch {
      // Never send a source, identity, return address or approval flag through the browser.
      try {
        if (!await eligible()) return false;
        const choice = await vscode.window.showInformationMessage(he
          ? `אי אפשר לאמת את הרשאת התמלול ל־\u2066${name}\u2069 כרגע. אפשר לבדוק אותה בחשבון.`
          : `Could not verify transcription permission for ${name}. You can review it in your account.`, accountPage);
        if (choice === accountPage && await eligible()) {
          await vscode.env.openExternal(vscode.Uri.parse(accountWebOrigin() + "/account/transcription-consent"));
        }
      } catch { /* A missing or closed window cannot authorize anything. */ }
      return false;
    } finally {
      presenting = false;
    }
  };
}
