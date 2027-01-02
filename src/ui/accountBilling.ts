import type * as vscode from "vscode";
import type { EditorLmAccountService } from "../gateway/accountService.js";
import type { CloudBillingStatus } from "../gateway/cloudBillingStatus.js";
import { formatSnapshotAmount, type EditorLmAllowanceSnapshot } from "../gateway/accountSnapshot.js";

export function cloudBillingLines(value: CloudBillingStatus, he: boolean): string[] {
  const text = (en: string, hebrew: string) => he ? hebrew : en;
  const power = {
    running: text("The environment is running.", "הסביבה פועלת."),
    deallocated: text("The environment is stopped and compute has been released.", "הסביבה כבויה ומשאבי החישוב שוחררו."),
    absent: text("No machine was found; this does not mean your documents were deleted.", "לא נמצאה מכונה; אין בכך קביעה שהמסמכים נמחקו."),
    "not-created": text("No environment has been created for this account.", "טרם הוקמה סביבה לחשבון זה."),
    unknown: text("Current machine state is unknown; a stop is not confirmed.", "מצב המכונה אינו ידוע; אין אישור שהיא כבויה."),
  };
  const lines = [power[value.power]];
  if (value.chargeMode === "reserved") {
    const units = BigInt(value.hourlyCreditUnits!), fraction = (units % 1000000n).toString().padStart(6, "0").replace(/0+$/, "");
    const amount = (units / 1000000n).toLocaleString("en-US") + (fraction ? "." + fraction : "");
    lines.push(text(`Current reserved hour: ${amount} credits per hour.`, `השעה השמורה הנוכחית: ${amount} קרדיטים לשעה.`));
  } else if (value.chargeMode === "operator-covered") {
    lines.push(text("Time beyond verified coverage is paid by EditorLM and does not create a debt.", "זמן שמעבר לכיסוי המאומת הוא על חשבון EditorLM ואינו יוצר חוב."));
  } else if (value.power === "running") lines.push(text("Current hourly rate unavailable.", "תעריף השעה הנוכחית אינו זמין."));
  if (value.funding === "grace" || value.fundingReason === "account_service_unavailable")
    lines.push(text("The account service cannot currently confirm continued funding.", "שירות החשבונות אינו יכול לאמת כרגע את המשך המימון."));
  if (value.fundingReason === "funding_denied")
    lines.push(text("Continued funding was not approved; existing work must finish safely.", "המשך המימון לא אושר; יש להשלים עבודה קיימת בבטחה."));
  if (value.power === "running") {
    const blockers = {
      operation: text("Shutdown is waiting for the current environment operation.", "הכיבוי ממתין לפעולה הנוכחית בסביבה."),
      editor: text("Editor activity or the remaining inactivity warning period prevents automatic shutdown.", "פעילות בעורך או יתרת חלון ההתראה מונעות כיבוי אוטומטי."),
      background: text("Background work must finish safely before shutdown.", "יש להשלים את עבודת הרקע בבטחה לפני כיבוי."),
      none: text("The last workload check found no blocker. Shutdown still requires fresh checks and saved edits.", "בבדיקה האחרונה לא נמצא חסם. כיבוי עדיין מחייב בדיקה חוזרת ושמירת עריכות."),
      unknown: text("Current editor and background activity has not been verified here.", "פעילות העורך והרקע הנוכחית טרם אומתה כאן."),
      "not-running": "",
    };
    lines.push(blockers[value.stopBlocker]);
    if (value.workloadObservedAtUs !== null) lines.push(text("Workload checked: ", "הפעילות נבדקה: ")
      + new Date(Number(BigInt(value.workloadObservedAtUs) / 1000n)).toISOString());
  }
  lines.push(text("Last checked: ", "נבדק לאחרונה: ") + new Date(Number(BigInt(value.observedAtUs) / 1000n)).toISOString());
  return lines;
}

export function accountBillingHtml(he: boolean): string {
  return `<section id="cloud-billing" hidden><h2>${he ? "מצב הסביבה" : "Environment status"}</h2>
    <div id="cloud-billing-status" role="status" aria-live="polite"></div>
    <button type="button" id="refresh-cloud-billing">${he ? "רענן מצב" : "Refresh status"}</button>
    <p>${he ? "כיבוי שומר עריכות ומנתק את העורך. עבודת רקע פעילה או לא מאומתת תמנע כיבוי." : "Shutdown saves edits and disconnects the editor. Active or unverified background work will prevent shutdown."}</p>
    <button type="button" id="stop-cloud-billing" disabled>${he ? "כבה את הסביבה" : "Shut down environment"}</button></section>`;
}

export function accountBillingScript(he: boolean): string {
  return `{
    const section=document.getElementById('cloud-billing'),output=document.getElementById('cloud-billing-status'),button=document.getElementById('refresh-cloud-billing'),stop=document.getElementById('stop-cloud-billing');
    button.onclick=()=>{button.disabled=true;api.postMessage({command:'refresh-cloud-billing'});};
    stop.onclick=()=>{stop.disabled=true;api.postMessage({command:'stop-cloud-billing'});};
    window.addEventListener('message',event=>{const m=event.data;if(m?.type==='cloud-billing-pending'){stop.disabled=true;button.disabled=true;return;}if(m?.type!=='cloud-billing')return;
      stop.disabled=m.canStop!==true;
      button.disabled=false;output.replaceChildren();section.hidden=m.enabled===false;if(section.hidden)return;
      const lines=Array.isArray(m.lines)&&m.lines.every(v=>typeof v==='string')?m.lines:[${JSON.stringify(he ? "מצב הסביבה אינו זמין כרגע. אין אישור לכיבוי." : "Environment status is unavailable. A stop is not confirmed.")}];
      for(const line of lines){const p=document.createElement('p');p.textContent=line;output.append(p);}
    });
    api.postMessage({command:'cloud-billing-ready'});
  }`;
}

export function attachAccountBilling(page: vscode.WebviewPanel, account: EditorLmAccountService, locale: () => string): vscode.Disposable {
  let disposed = false, busy = false, displayedScope: string | undefined;
  // Replacing the language document must not trigger a second status or balance lookup.
  // Keep only presentation text, never credentials, owner identifiers or a new stop authority.
  let ready = false;
  let display: { en: string[]; he: string[] } | false | undefined;
  const render = () => {
    if (disposed) return;
    if (!display) void page.webview.postMessage({ type: "cloud-billing", enabled: display !== false });
    else void page.webview.postMessage({ type: "cloud-billing", enabled: true,
      lines: locale() === "he" ? display.he : display.en, canStop: Boolean(displayedScope) });
  };
  const present = (lines: (he: boolean) => string[]) => {
    display = { en: lines(false), he: lines(true) };
    render();
  };
  const unknown = () => { displayedScope = undefined; display = undefined; render(); };
  const read = async () => {
    if (disposed || busy) return;
    busy = true;
    void page.webview.postMessage({ type: "cloud-billing-pending" });
    try {
      const result = await account.getCloudBillingStatus();
      if (disposed) return;
      if (!result) { displayedScope = undefined; display = false; render(); return; }
      let balance: EditorLmAllowanceSnapshot | undefined;
      try {
        const snapshot = await account.getAllowanceSnapshot();
        if (snapshot.balanceUnit !== "microcredits") throw Error("wrong unit");
        balance = snapshot;
      } catch { /* An unavailable balance is not zero. */ }
      const same = await account.isCurrentCreditWarningScope(result.scope);
      if (!disposed && same) {
        const canStop = result.value.power === "running" && result.value.operation === "none";
        displayedScope = canStop ? result.scope : undefined;
        present(he => [...cloudBillingLines(result.value, he),
          balance ? (he ? "קרדיטים זמינים: " : "Available credits: ") + formatSnapshotAmount(balance, "available")
            : he ? "היתרה אינה זמינה כרגע." : "Balance currently unavailable."]);
      } else unknown();
    } catch { unknown(); }
    finally { busy = false; }
  };
  const stop = async () => {
    if (disposed || busy || !displayedScope) return;
    const scope = displayedScope; displayedScope = undefined; busy = true;
    void page.webview.postMessage({ type: "cloud-billing-pending" });
    try {
      if (!await account.isCurrentCreditWarningScope(scope) || disposed) { unknown(); return; }
      const result = await account.requestCloudStop(scope);
      if (disposed) return;
      if (!result || result.scope !== scope || !await account.isCurrentCreditWarningScope(scope)) { unknown(); return; }
      if (disposed) return;
      present(he => [({
        accepted: he ? "בקשת הכיבוי התקבלה. שמירה ובדיקת כל העבודה נדרשות לפני כיבוי. רענן את המצב לקבלת אישור." : "Shutdown requested. Saving and work checks must complete before shutdown. Refresh status for confirmation.",
        busy: he ? "פעולה אחרת בסביבה מתבצעת כעת. לא נוספה בקשת כיבוי להמתנה. רענן את המצב לפני ניסיון נוסף." : "Another environment operation is in progress. No additional shutdown was queued. Refresh status before retrying.",
        unavailable: he ? "לא ניתן להתחיל ניסיון כיבוי. רענן את מצב הסביבה." : "A shutdown attempt could not start. Refresh environment status.",
      })[result.value]]);
    } catch {
      if (!disposed) present(he => [he ? "לא ניתן לאמת את תוצאת בקשת הכיבוי. רענן את המצב לפני ניסיון נוסף." : "The shutdown request could not be confirmed. Refresh status before retrying."]);
    } finally { busy = false; }
  };
  const messages = page.webview.onDidReceiveMessage(message => {
    if (message?.command === "cloud-billing-ready") {
      if (!ready) { ready = true; void read(); }
      else if (busy) void page.webview.postMessage({ type: "cloud-billing-pending" });
      else render();
    }
    if (message?.command === "refresh-cloud-billing") void read();
    if (message?.command === "stop-cloud-billing") void stop();
  });
  // Reads may themselves emit a balance change. Do not recursively refresh;
  // the final scope check rejects a different owner, and the timer can retry.
  const changes = account.onDidChangeAccount(() => { unknown(); void read(); });
  const timer = setInterval(() => { if (page.visible) void read(); }, 15_000);
  timer.unref();
  return { dispose: () => { disposed = true; clearInterval(timer); messages.dispose(); changes.dispose(); } };
}
