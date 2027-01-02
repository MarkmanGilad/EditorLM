import * as vscode from "vscode";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { readSourceRegistry } from "../sources/sourceRegistry.js";
import { resolveMediaRangeLink, resolveTranscriptRange, type MediaRangeResolution } from "../transcription/mediaLink.js";
import { clipsDirectory, exportClip, ClipExportError } from "../transcription/clipExport.js";
import { ffmpegRunner } from "../transcription/audioExtraction.js";
import { managedFfmpegPath } from "../transcription/transcriptionTools.js";
import { readRecordingMarker, transcriptLineRanges } from "../transcription/visibleTranscript.js";
import { getInterfaceLocale } from "../ui/interfaceLocale.js";

/**
 * One integrated viewer tab for cited recording ranges. It uses the browser's own audio/video
 * element and its standard controls; EditorLM adds only replaying the range, continuing, and
 * (for a clip) adjusting the bounds and saving. It is not a general player or a media editor.
 */
interface PlayRequest { sourcePath: string; versionId: string; startMs: number; endMs: number; mode: "play" | "clip"; warning?: string }

const videoExtensions = new Set([".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi"]);

const labels = {
  en: { title: "EditorLM · Recording", replay: "Replay segment", continue: "Continue playing", start: "Start", end: "End", setStart: "Start here",
    setEnd: "End here", audioOnly: "Audio only", save: "Save segment as file", saved: "Saved", hint: "Adjust the bounds, play the selection, then save.",
    videoNotice: "The saved video may start a few seconds before your selection." },
  he: { title: "EditorLM · הקלטה", replay: "נגן שוב את הקטע", continue: "המשך בהקלטה", start: "התחלה", end: "סיום", setStart: "התחל כאן",
    setEnd: "סיים כאן", audioOnly: "שמע בלבד", save: "שמור קטע כקובץ", saved: "נשמר", hint: "כוונו את הגבולות, נגנו את הבחירה ושמרו.",
    videoNotice: "הסרטון השמור עשוי להתחיל כמה שניות לפני הבחירה." },
};

export class MediaRangePlayer implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private current: PlayRequest | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly projectRoot: () => string) {}

  dispose(): void { this.panel?.dispose(); for (const item of this.disposables) item.dispose(); }

  /** Opens a citation link (vscode://editorlm.editorlm/open-media?...), warning when the file was replaced. */
  async openLink(query: string): Promise<void> {
    await this.open(await resolveMediaRangeLink(this.projectRoot(), query), "play");
  }

  /**
   * Plays (or prepares a clip of) a range from a transcript line. The transcript names the media
   * version it was made from; if the recording was replaced since, the user is warned first.
   */
  async playRange(range: { sourceId: string; mediaSha256: string; startMs: number; endMs: number }, mode: "play" | "clip" = "play"): Promise<void> {
    await this.open(await resolveTranscriptRange(this.projectRoot(), range), mode);
  }

  private async open(result: MediaRangeResolution, mode: "play" | "clip"): Promise<void> {
    if (result.status === "current") {
      const target = result.target;
      return this.show({ sourcePath: target.relativePath, versionId: await this.versionOf(target.relativePath), startMs: target.startMs, endMs: target.endMs, mode });
    }
    const open = getInterfaceLocale() === "he" ? "פתח את הגרסה הנוכחית" : "Open current recording";
    const message = getInterfaceLocale() === "he" ? "ההפניה שייכת לגרסה קודמת של ההקלטה. הקובץ הוחלף, ולכן ייתכן שהרגע המצוטט נמצא במקום אחר." : result.reason;
    if (await vscode.window.showWarningMessage(message, open) !== open) return;
    const target = result.currentTarget;
    await this.show({ sourcePath: target.relativePath, versionId: await this.versionOf(target.relativePath), startMs: target.startMs, endMs: target.endMs, mode, warning: message });
  }

  /** "Save segment as file": the selected consecutive transcript lines define the initial bounds. */
  async clipFromEditor(editor: vscode.TextEditor | undefined): Promise<void> {
    const he = getInterfaceLocale() === "he";
    const root = this.projectRoot();
    const relative = editor ? path.relative(root, editor.document.uri.fsPath).split(path.sep).join("/") : "";
    const marker = editor?.document.uri.scheme === "file" && /^work\/transcripts\/.+\.md$/i.test(relative) ? readRecordingMarker(editor.document.getText()) : undefined;
    if (!editor || !marker) {
      void vscode.window.showWarningMessage(he ? "פתחו תמליל מתוך work/transcripts ובחרו בו שורות." : "Open a transcript in work/transcripts and select its lines.");
      return;
    }
    const { start, end } = editor.selection;
    // The ending column is exclusive. Keep the cursor line for an empty selection.
    const last = end.line > start.line && end.character === 0 ? end.line - 1 : end.line;
    const lines = transcriptLineRanges(editor.document.getText()).filter(item => item.line >= start.line && item.line <= last);
    if (!lines.length) {
      void vscode.window.showWarningMessage(he ? "בחרו לפחות שורת תמליל אחת עם טווח זמן." : "Select at least one transcript line with a time range.");
      return;
    }
    await this.playRange({ sourceId: marker.sourceId, mediaSha256: marker.mediaSha256,
      startMs: Math.min(...lines.map(item => item.startMs)), endMs: Math.max(...lines.map(item => item.endMs)) }, "clip");
  }

  private async versionOf(sourcePath: string): Promise<string> {
    const record = (await readSourceRegistry(this.projectRoot())).sources[sourcePath];
    if (!record?.currentVersion) throw new Error("The recording is not registered.");
    return record.currentVersion;
  }

  private async show(request: PlayRequest): Promise<void> {
    const root = this.projectRoot();
    const uri = vscode.Uri.file(path.join(root, ...request.sourcePath.split("/")));
    const locale = getInterfaceLocale() === "he" ? "he" : "en";
    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel("editorlm.mediaRange", labels[locale].title, vscode.ViewColumn.Beside, {
        enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.file(path.join(root, "sources"))],
      });
      this.panel.webview.html = html(this.panel.webview, locale);
      this.panel.onDidDispose(() => { this.panel = undefined; this.current = undefined; }, undefined, this.disposables);
      this.panel.webview.onDidReceiveMessage(message => void this.receive(message), undefined, this.disposables);
    } else this.panel.reveal(vscode.ViewColumn.Beside, true);
    this.current = request;
    // Each click moves the existing tab to the new range.
    await this.panel.webview.postMessage({ type: "open", src: this.panel.webview.asWebviewUri(uri).toString(),
      kind: videoExtensions.has(path.extname(request.sourcePath).toLowerCase()) ? "video" : "audio",
      label: path.posix.basename(request.sourcePath), startMs: request.startMs, endMs: request.endMs, mode: request.mode, warning: request.warning ?? "" });
  }

  private async receive(message: unknown): Promise<void> {
    if (!message || typeof message !== "object" || (message as any).type !== "saveClip" || !this.current) return;
    const { startMs, endMs, audioOnly } = message as { startMs: unknown; endMs: unknown; audioOnly: unknown };
    const he = getInterfaceLocale() === "he";
    try {
      if (typeof startMs !== "number" || typeof endMs !== "number" || typeof audioOnly !== "boolean") throw new ClipExportError("clip_range_invalid", "Invalid range.");
      const clip = await exportClip(this.projectRoot(), { sourcePath: this.current.sourcePath, versionId: this.current.versionId,
        startMs: Math.round(startMs), endMs: Math.round(endMs), audioOnly }, ffmpegRunner(managedFfmpegPath()));
      await this.panel?.webview.postMessage({ type: "saved" });
      const reveal = he ? "הצג בתיקייה" : "Reveal";
      const name = path.posix.basename(clip.path);
      if (await vscode.window.showInformationMessage(he ? `הקטע נשמר: ${name}, בתיקייה ${clipsDirectory}` : `Saved ${name} in ${clipsDirectory}`, reveal) === reveal) {
        await vscode.commands.executeCommand("revealInExplorer", vscode.Uri.file(path.join(this.projectRoot(), ...clip.path.split("/"))));
      }
    } catch (error) {
      void vscode.window.showErrorMessage(error instanceof Error ? error.message : "EditorLM could not save the clip.");
    }
  }
}

/**
 * Publishes the user's corrections whenever a visible transcript is saved, in the editor or by any
 * file tool, so search and citations never lag behind the saved wording. Nothing is sent to a provider.
 */
export function watchTranscriptEdits(projectRoot: () => string | undefined,
  apply: (root: string, relative: string) => Promise<Record<string, unknown>>): vscode.Disposable {
  const watcher = vscode.workspace.createFileSystemWatcher("**/work/transcripts/**/*.md");
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const running = new Map<string, Promise<void>>();
  const schedule = (uri: vscode.Uri) => {
    const root = projectRoot();
    if (!root) return;
    const relative = path.relative(root, uri.fsPath).split(path.sep).join("/");
    if (!/^work\/transcripts\/(?!compare\/).+\.md$/i.test(relative)) return;
    clearTimeout(timers.get(relative));
    timers.set(relative, setTimeout(() => {
      timers.delete(relative);
      const previous = running.get(relative) ?? Promise.resolve();
      const next = previous.then(() => apply(root, relative)).then(result => report(result), error => {
        void vscode.window.showErrorMessage(error instanceof Error ? error.message : "EditorLM could not apply the transcript corrections.");
      });
      running.set(relative, next);
      void next.finally(() => { if (running.get(relative) === next) running.delete(relative); });
    }, 600));
  };
  const report = (result: Record<string, unknown>) => {
    const he = getInterfaceLocale() === "he";
    if (result.status === "edits_rejected") {
      const lines = (result.rejectedEdits as Array<{ line: number }>).map(item => item.line).join(", ");
      void vscode.window.showWarningMessage(he
        ? `חלק מהתיקונים בתמליל לא נקלטו, כי הסוגריים בתחילת השורה שונו. שורות: ${lines}`
        : `Some transcript corrections were not applied because a line's bracket was changed. Lines: ${lines}`);
    } else if (typeof result.previousVersionCopy === "string") {
      void vscode.window.showInformationMessage(he
        ? `התמליל של ההקלטה הקודמת נשמר בצד: ${result.previousVersionCopy}`
        : `The transcript of the earlier recording was kept aside: ${result.previousVersionCopy}`);
    }
  };
  return vscode.Disposable.from(watcher, watcher.onDidChange(schedule), watcher.onDidCreate(schedule),
    { dispose: () => { for (const timer of timers.values()) clearTimeout(timer); timers.clear(); } });
}

/** Document links on each transcript line's time range. */
export function transcriptRangeLinks(projectRoot: () => string | undefined): vscode.DocumentLinkProvider {
  return {
    provideDocumentLinks(document) {
      const root = projectRoot();
      if (!root) return [];
      if (!/^work\/transcripts\/.+\.md$/i.test(path.relative(root, document.uri.fsPath).split(path.sep).join("/"))) return [];
      // Links name the recording version from the transcript itself, not from its file name.
      const marker = readRecordingMarker(document.getText());
      if (!marker) return [];
      return transcriptLineRanges(document.getText()).map(item => {
        const link = new vscode.DocumentLink(new vscode.Range(item.line, 0, item.line, item.prefixLength),
          vscode.Uri.parse(`command:editorlm.playRecordingRange?${encodeURIComponent(JSON.stringify([marker.sourceId, marker.mediaSha256, item.startMs, item.endMs]))}`));
        link.tooltip = getInterfaceLocale() === "he" ? "נגן את הקטע בהקלטה" : "Play this segment of the recording";
        return link;
      });
    },
  };
}

function html(webview: vscode.Webview, locale: "en" | "he"): string {
  const nonce = randomBytes(16).toString("base64");
  const text = JSON.stringify(labels[locale]);
  return `<!DOCTYPE html><html lang="${locale}" dir="${locale === "he" ? "rtl" : "ltr"}"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src ${webview.cspSource}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${nonce}">
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);padding:12px}
video,audio{width:100%;max-height:70vh;background:#000}audio{background:none}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px}
button{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:0;padding:5px 10px;cursor:pointer}
button.secondary{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
input[type=number]{width:7em}.warning{color:var(--vscode-editorWarning-foreground)}.time{font-variant-numeric:tabular-nums}
[hidden]{display:none!important}
</style></head><body>
<div id="label"></div><div id="warning" class="warning"></div><div id="media"></div>
<div class="row"><span class="time" id="range"></span><button id="replay"></button><button id="continue" class="secondary"></button></div>
<div id="clip" hidden><p id="hint"></p>
<div class="row"><label><span id="startLabel"></span> <input id="start" type="number" step="0.1" min="0"></label><button id="setStart" class="secondary"></button>
<label><span id="endLabel"></span> <input id="end" type="number" step="0.1" min="0"></label><button id="setEnd" class="secondary"></button></div>
<div class="row"><label id="audioOnlyRow"><input id="audioOnly" type="checkbox"> <span id="audioOnlyLabel"></span></label><button id="save"></button><span id="status"></span></div>
<p id="videoNotice" hidden></p></div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi(); const t = ${text};
const $ = id => document.getElementById(id);
for (const [id, key] of [["replay","replay"],["continue","continue"],["setStart","setStart"],["setEnd","setEnd"],["save","save"],["startLabel","start"],["endLabel","end"],["audioOnlyLabel","audioOnly"],["hint","hint"],["videoNotice","videoNotice"]]) $(id).textContent = t[key];
let player, startS = 0, endS = 0, stopAtEnd = true, kind = "audio";
const clock = s => { s = Math.max(0, s); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = (s % 60).toFixed(1).padStart(4, "0"); return String(h).padStart(2,"0") + ":" + String(m).padStart(2,"0") + ":" + r; };
const showRange = () => { $("range").textContent = clock(startS) + "–" + clock(endS); $("start").value = startS.toFixed(1); $("end").value = endS.toFixed(1); };
function playRange() { if (!player) return; stopAtEnd = true; player.currentTime = startS; void player.play(); }
function ensure(src, newKind) {
  if (player && player.dataset.src === src) return false;
  $("media").replaceChildren(); kind = newKind;
  player = document.createElement(newKind); player.controls = true; player.preload = "auto"; player.dataset.src = src; player.src = src;
  player.addEventListener("timeupdate", () => { if (stopAtEnd && player.currentTime >= endS) { player.pause(); stopAtEnd = false; } });
  $("media").append(player); return true;
}
function updateNotice() {
  $("videoNotice").hidden = $("clip").hidden || kind !== "video" || $("audioOnly").checked;
}
$("audioOnly").onchange = updateNotice;
window.addEventListener("message", ({ data }) => {
  if (data.type === "saved") { $("status").textContent = t.saved; return; }
  if (data.type !== "open") return;
  startS = data.startMs / 1000; endS = data.endMs / 1000;
  $("label").textContent = data.label; $("warning").textContent = data.warning; $("status").textContent = "";
  $("clip").hidden = data.mode !== "clip"; $("audioOnlyRow").hidden = data.kind !== "video"; $("audioOnly").checked = false;
  showRange();
  if (ensure(data.src, data.kind)) player.addEventListener("loadedmetadata", playRange, { once: true }); else playRange();
  updateNotice();
});
$("replay").onclick = playRange;
$("continue").onclick = () => { if (!player) return; stopAtEnd = false; void player.play(); };
$("start").onchange = () => { startS = Math.min(Number($("start").value) || 0, endS - 0.2); showRange(); };
$("end").onchange = () => { endS = Math.max(Number($("end").value) || 0, startS + 0.2); showRange(); };
$("setStart").onclick = () => { if (player) { startS = Math.min(player.currentTime, endS - 0.2); showRange(); } };
$("setEnd").onclick = () => { if (player) { endS = Math.max(player.currentTime, startS + 0.2); showRange(); } };
$("save").onclick = () => { $("status").textContent = ""; vscode.postMessage({ type: "saveClip", startMs: startS * 1000, endMs: endS * 1000, audioOnly: kind === "video" && $("audioOnly").checked }); };
</script></body></html>`;
}
