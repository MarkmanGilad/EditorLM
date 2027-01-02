import * as vscode from "vscode";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { readSourceRegistry, safeProjectFile } from "../sources/sourceRegistry.js";
import { resolveTranscriptRange } from "../transcription/mediaLink.js";
import { comparisonTranscriptPath, readRecordingMarker, sourceOfTranscriptPath, transcriptLineRanges } from "../transcription/visibleTranscript.js";
import { getInterfaceLocale } from "../ui/interfaceLocale.js";

function relativeTo(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join("/").normalize("NFC");
}

async function recordingStamp(root: string, source: string): Promise<string> {
  const file = await safeProjectFile(root, source);
  const info = await fs.stat(file, { bigint: true });
  return [file, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs, info.birthtimeNs].join(":");
}

// A title action must refer to this transcript, including its provider on comparison copies.
async function currentTranscript(root: string, relative: string, source: string): Promise<boolean> {
  const file = await safeProjectFile(root, relative);
  if (relativeTo(await fs.realpath(root), file) !== relative) return false;
  const text = await fs.readFile(file, "utf8");
  const marker = readRecordingMarker(text);
  const first = transcriptLineRanges(text)[0];
  if (!marker || !first || text.match(/^<!-- editorlm-recording /gm)?.length !== 1) return false;
  if (relative.startsWith("work/transcripts/compare/") && comparisonTranscriptPath(source, marker.provider) !== relative) return false;

  const registry = await readSourceRegistry(root);
  const record = registry.sources[source];
  if (record?.sourceId !== marker.sourceId || record.sourceSha256 !== marker.mediaSha256) return false;
  const before = await recordingStamp(root, source);
  const range = await resolveTranscriptRange(root, { ...marker, startMs: first.startMs, endMs: first.endMs }, registry);
  // Hashing a long recording can take time. Recheck both files before changing editors.
  return range.status === "current" && range.target.relativePath === source
    && await safeProjectFile(root, relative) === file && await fs.readFile(file, "utf8") === text
    && await recordingStamp(root, source) === before;
}

function playbackHint(uri: vscode.Uri): string {
  const custom = vscode.workspace.getConfiguration("editor", { uri, languageId: "markdown" }).get("multiCursorModifier") === "ctrlCmd";
  const mac = process.platform === "darwin";
  const key = custom ? (mac ? "Option" : "Alt") : (mac ? "Cmd" : "Ctrl");
  return getInterfaceLocale() === "he"
    ? "לניגון הקטע, החזיקו את " + key + " ולחצו על טווח הזמן בתחילת השורה."
    : "Hold " + key + " and click the time range at the start of a line to play the segment.";
}

/** Open this one saved transcript with the built-in text editor. Leave Markdown associations alone. */
export async function openTranscriptText(resource: vscode.Uri): Promise<void> {
  const group = vscode.window.tabGroups.activeTabGroup;
  const tab = group.activeTab;
  const folders = vscode.workspace.workspaceFolders;
  if (!tab || !(tab.input instanceof vscode.TabInputCustom) || tab.input.viewType !== "vscode.markdown.preview.editor"
      || !(resource instanceof vscode.Uri) || tab.input.uri.toString() !== resource.toString()
      || resource.scheme !== "file" || resource.authority || resource.query || resource.fragment
      || !path.isAbsolute(resource.fsPath) || path.normalize(resource.fsPath) !== resource.fsPath
      || folders?.length !== 1 || folders[0].uri.scheme !== "file" || folders[0].uri.authority) return;
  const root = folders[0].uri.fsPath;
  const relative = relativeTo(root, resource.fsPath);
  const source = sourceOfTranscriptPath(relative);
  if (!source) return;

  let stale = false;
  const current = () => !stale && vscode.workspace.isTrusted && vscode.window.state.focused
    && vscode.workspace.workspaceFolders?.length === 1 && vscode.workspace.workspaceFolders[0].uri.fsPath === root
    && vscode.window.tabGroups.activeTabGroup === group && group.activeTab === tab;
  if (!current()) return;
  const dirty = () => tab.isDirty || vscode.workspace.textDocuments.some(doc =>
    doc.isDirty && doc.uri.scheme === "file" && path.relative(resource.fsPath.normalize("NFC"), doc.uri.fsPath.normalize("NFC")) === "");
  const warn = () => {
    if (current()) void vscode.window.showWarningMessage(getInterfaceLocale() === "he"
      ? "בדקו שהתמליל שמור ומתאים להקלטה הנוכחית, ואז נסו שוב."
      : "Check that the transcript is saved and matches the current recording, then try again.");
  };
  const invalidate = () => { if (!current()) stale = true; };
  const listeners = [
    vscode.window.onDidChangeWindowState(invalidate),
    vscode.window.tabGroups.onDidChangeTabGroups(invalidate),
    vscode.window.tabGroups.onDidChangeTabs(invalidate),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { stale = true; }),
  ];
  try {
    if (dirty() || !await currentTranscript(root, relative, source) || !current() || dirty()) return warn();
    await vscode.commands.executeCommand("vscode.openWith", resource, "default", { viewColumn: group.viewColumn, preview: false });
    if (vscode.window.state.focused && vscode.window.activeTextEditor?.document.uri.toString() === resource.toString()) {
      vscode.window.setStatusBarMessage(playbackHint(resource), 10_000);
    }
  } catch { warn(); }
  finally { for (const listener of listeners) listener.dispose(); }
}
