import * as path from "node:path";
import * as vscode from "vscode";
import { isEvidenceSourcePath, readProjectLayoutVersion } from "../core/projectLayout.js";
import { prepareSourceRestart, restartProcessor } from "../sources/sourceReprocessing.js";
import { readSourceRegistry } from "../sources/sourceRegistry.js";

interface RestartHost {
  trustedRoot(): string | undefined;
  isReady(root: string): Promise<boolean>;
  hebrew(): boolean;
  submit(root: string, source: string, fingerprint: string): Promise<{ status: "started" | "queued" }>;
}

export function registerDocumentRestart(context: vscode.ExtensionContext, host: RestartHost): void {
  const restartDocument = async (uri?: vscode.Uri, selection?: readonly vscode.Uri[]) => {
    const root = host.trustedRoot();
    const he = host.hebrew();
    try {
      if (!root || !await host.isReady(root)) {
        void vscode.window.showInformationMessage(he ? "יש לפתוח פרויקט EditorLM פעיל ומהימן." : "Open a trusted, initialized EditorLM project.");
        return;
      }
      if (selection && selection.length > 1) {
        void vscode.window.showInformationMessage(he ? "יש לבחור מסמך אחד בלבד." : "Select one document at a time.");
        return;
      }
      let source: string | undefined;
      if (uri) {
        if (uri.scheme !== "file") return;
        source = path.relative(root, uri.fsPath).split(path.sep).join("/").normalize("NFC");
      } else {
        const layout = await readProjectLayoutVersion(root);
        const registry = await readSourceRegistry(root);
        const available = Object.keys(registry.sources).filter(name => {
          const record = registry.sources[name]!, published = record.lastProcessed;
          return isEvidenceSourcePath(name, layout) && restartProcessor(name)
            && published?.canonicalTextSha256 && published.locationMapSha256 && published.sourceSha256 === record.sourceSha256
            && !registry.unresolvedIdentities[name] && !record.migrationHold && !record.relocationRecovery
            && !record.extractionRequest && !record.activeOperations?.extraction && !record.activeOperations?.completion;
        });
        if (!available.length) {
          void vscode.window.showInformationMessage(he ? "אין מסמכים מעובדים זמינים." : "No processed documents are available.");
          return;
        }
        source = await vscode.window.showQuickPick(available.sort(), {
          title: he ? "בחירת מסמך לעיבוד מחדש" : "Choose a document to reprocess", canPickMany: false,
        });
      }
      if (!source || host.trustedRoot() !== root) return;
      const preview = await prepareSourceRestart(root, source);
      if (host.trustedRoot() !== root) return;
      const action = he ? "עבד מחדש" : "Reprocess";
      const cost = preview.processor === "ocr"
        ? (he ? "ייתכן חיוב נוסף על זיהוי טקסט (OCR) והטמעות." : "OCR and embeddings may incur additional charges.")
        : (he ? "ייתכן חיוב נוסף על הטמעות." : "Embeddings may incur additional charges.");
      const detail = he
        ? "רק העיבוד של מסמך זה יוחלף, לאחר הצלחה. תיקונים ובדיקות קודמים לא יחולו על התוצאה החדשה. קובץ המקור ושאר המסמכים יישמרו. "
        : "Only this document’s processing will be replaced on success. Previous edits and reviews will no longer apply. The original file and other documents will be preserved. ";
      const answer = await vscode.window.showWarningMessage(he ? "לעבד את המסמך מחדש?" : "Reprocess this document?",
        { modal: true, detail: "\u2066" + source + "\u2069\n\n" + detail + cost }, action);
      if (answer !== action || !await host.isReady(root) || host.trustedRoot() !== root) return;
      const result = await host.submit(root, source, preview.fingerprint);
      void vscode.window.showInformationMessage((result.status === "started"
        ? (he ? "העיבוד מחדש התחיל" : "Reprocessing started")
        : (he ? "המסמך נוסף לתור העיבוד מחדש" : "Queued for reprocessing")) + " · " + source
        + (he ? "\nאפשר לעקוב אחר מצב המסמך בסייר הקבצים." : "\nTrack the document’s status in Explorer."));
    } catch (error) {
      void vscode.window.showErrorMessage(he
        ? "לא ניתן להתחיל בעיבוד מחדש. יש לבחור מסמך מעובד במקורות ולוודא שלא חל בו שינוי ושאין עיבוד פעיל."
        : error instanceof Error ? error.message : String(error));
    }
  };
  context.subscriptions.push(vscode.commands.registerCommand("editorlm.reprocessSource", restartDocument),
    vscode.commands.registerCommand("editorlm.reprocessSourceHe", restartDocument));
}
