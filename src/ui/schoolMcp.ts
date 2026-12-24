import * as vscode from "vscode";
import { readBuildTrust } from "../capabilities/trust.js";
import { desktopSession, desktopSessionFile } from "../gateway/desktopSession.js";
import { changeSchool, desktopSchoolHome, desktopSchoolNode, downloadSchool, launchClassroom, schoolVersion } from "../integrations/schoolMcp.js";

let busy=false;
export async function schoolStatus() {
  if (!desktopSessionFile() || !vscode.workspace.isTrusted) return undefined;
  try { return {version:await schoolVersion(desktopSchoolHome())}; }
  catch { return {conflict:true}; }
}
export async function connectClassroom(extensionPath:string,he:boolean) {
  if (busy || !desktopSessionFile() || !vscode.workspace.isTrusted) return;
  busy=true;
  try {
    if (!await desktopSession("session")) throw Error("session");
    await launchClassroom(desktopSchoolHome(),await readBuildTrust(extensionPath));
  } catch {
    void vscode.window.showWarningMessage(he?"לא ניתן לפתוח את Classroom. בדקו את הכניסה ל־EditorLM ועדכנו את חיבור בית הספר."
      :"Cannot open Classroom. Check your EditorLM sign-in and update School MCP.");
  } finally {busy=false;}
}

export async function manageSchool(extensionPath:string, disable:boolean, he:boolean) {
  if (busy || !desktopSessionFile() || !vscode.workspace.isTrusted) return;
  busy=true;
  try {
    const home=desktopSchoolHome();
    const result=await vscode.window.withProgress({location:vscode.ProgressLocation.Window,
      title:he?"עדכון חיבור בית הספר…":"Updating School MCP…"},async()=>{
      if (disable) return changeSchool(home);
      const session=await desktopSession("session");
      if (!session) throw Error("school_denied");
      const release=await downloadSchool(session.accessToken,await readBuildTrust(extensionPath));
      const command=await desktopSchoolNode();
      if ((await desktopSession("session"))?.userId!==session.userId) throw Error("school_denied");
      return changeSchool(home,{release,command});
    });
    if (!result.changed) {
      void vscode.window.showInformationMessage(result.classroomChanged
        ? (he?"הגדרות החיבור ל־Google Classroom עודכנו. השינוי יחול בפתיחת החיבור הבאה."
          :"Google Classroom settings updated. They apply the next time you connect.")
        : (he?"חיבור בית הספר כבר מעודכן.":"School MCP is up to date."));
      return;
    }
    const reload=he?"טעינה מחדש":"Reload window";
    const message=disable
      ? (he?"חיבור בית הספר נותק.":"School MCP disconnected.")
      : (he?"חיבור בית הספר הותקן והופעל.":"School MCP installed and enabled.");
    const note=result.classroomPreserved
      ? (he?" קובץ הגדרות Classroom המקומי נשמר.":" Local Classroom settings were preserved.") : "";
    const action=await vscode.window.showInformationMessage(message+note+(he
      ? " טען מחדש את חלונות EditorLM כדי להחיל את השינוי ב־Codex."
      : " Reload EditorLM windows to apply the change in Codex."),reload);
    if(action===reload) await vscode.commands.executeCommand("workbench.action.reloadWindow");
  } catch(error) {
    const code=(error as Error).message;
    void vscode.window.showWarningMessage(code==="school_denied"
      ? (he?"לחשבון אין כרגע הרשאה להורדת התוסף.":"This account cannot currently download School MCP.")
      : code==="school_conflict" ? (he?"הגדרה קיימת נשמרה. בדוק את editorlm_school ב־Codex.":"Existing settings preserved. Check editorlm_school in Codex.")
      : (he?"עדכון חיבור בית הספר נכשל. בדוק שהשירות זמין ושהחבילה תקינה.":"School MCP update failed. Check service availability and package integrity."));
  } finally {busy=false;}
}
