import * as vscode from "vscode";
import { resolve } from "node:path";
import { agentHosts, copilotAgentHost, hostAvailableOnPlatform } from "../core/agentHosts.js";
import { copilotImageTransportEdit, copilotImageUploadSetting } from "./copilotImageTransport.js";

/** Edit only the current project's JSONC; the private Copilot key is not registered
 * for Configuration.update. No global settings or extension files are changed.
 */
export async function configureCopilotImageTransport(project: string, selected: boolean): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  if (!hostAvailableOnPlatform(copilotAgentHost, process.platform) || !vscode.workspace.isTrusted || folders?.length !== 1
    || folders[0].uri.scheme !== "file" || resolve(folders[0].uri.fsPath) !== resolve(project)) return;
  const uri = vscode.Uri.joinPath(folders[0].uri, ".vscode", "settings.json");
  let document: vscode.TextDocument;
  try { document = await vscode.workspace.openTextDocument(uri); }
  catch (error) {
    if ((error as { code?: string }).code === "FileNotFound") return; // Setup creates this file.
    throw error;
  }
  if (document.isDirty || vscode.languages.getDiagnostics(uri).some(item => item.severity === vscode.DiagnosticSeverity.Error)) return;
  const setting = vscode.workspace.getConfiguration(undefined, folders[0].uri).inspect<boolean>(copilotImageUploadSetting);
  const explicit = [setting?.globalValue, setting?.workspaceValue, setting?.workspaceFolderValue].some(value => value !== undefined);
  const inherited = setting?.globalValue !== undefined || Boolean(vscode.workspace.workspaceFile && setting?.workspaceValue !== undefined);
  const result = copilotImageTransportEdit(document.getText(), {
    selected, copilotVersion: vscode.extensions.getExtension(agentHosts[copilotAgentHost].extensionId)?.packageJSON.version,
    explicitValue: explicit, inheritedExplicitValue: inherited,
  });
  if (!result.changed) return;
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), result.text);
  if (!await vscode.workspace.applyEdit(edit) || !await document.save()) throw Error("copilot_image_transport_settings_not_saved");
}
