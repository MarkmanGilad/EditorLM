import type { DesktopStartStage } from "../integrations/desktopStartup.js";

export type InstallationPhase = "queued" | "connecting" | "downloading" | "installing" | "ready" | "failed";
export interface AgentInstallation {
  name: string;
  phase: InstallationPhase;
  received?: number;
  total?: number;
  reason?: "store" | "checksum" | "registration" | "setup";
}

// A Copilot registration problem must not keep an otherwise usable desktop
// workspace behind the account screen. Codex and Claude Code remain required.
export function requiredDesktopAgentsReady(rows: readonly AgentInstallation[] | undefined): boolean {
  return ["Codex", "Claude Code"].every(name => rows?.some(row => row.name === name && row.phase === "ready") === true);
}

interface InstallationElement {
  textContent: string | null;
  hidden: boolean;
  dataset: Record<string, string | undefined>;
  max: number;
  value: number;
  removeAttribute(name: string): void;
}
declare const document: { getElementById(id: string): InstallationElement | null };
declare const window: { addEventListener(type: "message", listen: (event: {data?: {type: string; rows: AgentInstallation[]}}) => void): void };

// This function runs inside the isolated welcome webview, with no extension-host dependencies.
export function mountAgentInstallation(he: boolean, initial: AgentInstallation[], startup?: DesktopStartStage): void {
  const text = (en: string, hebrew: string) => he ? hebrew : en;
  const el = (id: string) => document.getElementById(id)!;
  const render = (rows: AgentInstallation[]) => {
    const done = rows.filter(row => row.phase === "ready").length;
    const busy = rows.some(row => row.phase !== "ready" && row.phase !== "failed");
    const complete = done === rows.length;
    el("install-title").textContent = complete ? text("Your assistants are installed", "הסוכנים הותקנו")
      : busy ? text("Installing your AI assistants", "מתקינים את סוכני ה־AI שלך")
      : text("Assistant installation needs attention", "התקנת הסוכנים דורשת טיפול");
    el("install-help").textContent = complete ? text("Open a project, then sign in to the assistant you want to use.", "אפשר לפתוח פרויקט ולהתחבר לסוכן שאיתו רוצים לעבוד.")
      : busy ? text("Keep EditorLM open and wait for installation to finish. This can take a few minutes.", "כדאי להמתין לסיום ההתקנה ולהשאיר את EditorLM פתוח. ההתקנה עשויה להימשך כמה דקות.")
      : done ? text("You can work with the installed assistant or retry the other one.", "אפשר לעבוד עם הסוכן שהותקן או לנסות להתקין שוב את הסוכן השני.")
      : text("An assistant must finish installing before you can use it. Retry to continue.", "כדי לעבוד עם סוכן צריך להשלים את התקנתו. אפשר לנסות שוב.");
    for (const [i, row] of rows.entries()) {
      const stage = {
        queued: text("Waiting", "ממתין"), connecting: text("Connecting to the extension store…", "מתחבר לחנות ההרחבות…"),
        downloading: text("Downloading", "בהורדה"), installing: text("Installing and checking…", "מתקין ובודק…"),
        ready: text("Installed", "הותקן"), failed: ({
          store: text("Extension store unavailable", "חנות ההרחבות אינה זמינה"),
          checksum: text("Downloaded file could not be verified", "אימות הקובץ שהורד נכשל"),
          registration: text("The editor could not load the extension", "טעינת ההרחבה בעורך לא הושלמה"),
          setup: text("Installation did not finish", "ההתקנה לא הושלמה")
        })[row.reason || "setup"]
      }[row.phase];
      const progress = el("install-progress-" + i);
      progress.hidden = row.phase !== "downloading" && row.phase !== "installing" && row.phase !== "connecting";
      let detail = stage;
      if (row.phase === "downloading" && row.received !== undefined) {
        if (row.total) detail += " · " + Math.min(99, Math.floor(row.received * 100 / row.total)) + "%";
        // Isolated so "4 / 8 MiB" keeps its order inside a Hebrew line.
        detail += " · \u2068" + Math.floor(row.received / 1048576) + (row.total ? " / " + Math.ceil(row.total / 1048576) : "") + " MiB\u2069";
      }
      if (row.phase === "downloading" && row.total) { progress.max = row.total; progress.value = row.received || 0; }
      else progress.removeAttribute("value");
      el("install-state-" + i).textContent = detail;
      el("install-row-" + i).dataset.phase = row.phase;
    }
    if (startup && complete) {
      const stageText = {
        trust: [text("Confirm your project folder", "אישור תיקיית הפרויקט"), text("Assistants run only in folders you trust. Choose Trust in the editor’s window if you recognize this folder.", "הסוכנים עובדים רק בתיקייה שאישרת. בחר Trust בחלון של העורך אם אתה מזהה את התיקייה.")],
        consent: [text("Finish setting up this computer", "השלמת ההגדרה במחשב"), text("Continue to enable the installed assistants’ tools, local processing and semantic search using EditorLM credits. Agent usage is billed by your provider.", "המשך ההגדרה מאשר את הכלים של הסוכנים המותקנים, עיבוד מקומי וחיפוש סמנטי בחיוב נקודות EditorLM. השימוש בסוכן מחויב אצל הספק.")],
        preparing: [text("Preparing your workspace", "מכינים את סביבת העבודה"), text("Your project and assistant panel will open automatically.", "הפרויקט ופאנל הסוכן ייפתחו אוטומטית בסיום.")],
        failed: [text("Workspace setup did not finish", "הכנת סביבת העבודה לא הושלמה"), text("Retry to continue preparing this project.", "אפשר לנסות שוב כדי להשלים את הכנת הפרויקט.")],
        ready: [text("Your workspace is ready", "סביבת העבודה מוכנה"), text("Opening your assistant panel…", "פותחים את פאנל הסוכן…")]
      }[startup];
      el("install-title").textContent = stageText[0];
      el("install-help").textContent = stageText[1];
    } else if (busy && startup) {
      el("install-help").textContent = text("Keep EditorLM open. Your project and assistant panel will open automatically when setup finishes.", "השאר את EditorLM פתוח. בסיום ההתקנה הפרויקט ופאנל הסוכן ייפתחו אוטומטית.");
    }
    el("install-trust").hidden = !complete || startup !== "trust";
    el("install-approve").hidden = !complete || startup !== "consent";
    el("install-retry").hidden = busy || (complete && startup !== "failed");
    el("desktop-next").hidden = Boolean(startup) || !complete && (busy || !done) && el("desktop-next").dataset.required !== "true";
  };
  window.addEventListener("message", event => { if (event.data?.type === "agent-installation") render(event.data.rows); });
  render(initial);
}
