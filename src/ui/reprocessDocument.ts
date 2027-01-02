import { isLocale, onInterfaceLocaleChanged } from "./interfaceLocale.js";
import { sourceActionText } from "./sourceActionMessages.js";
import * as path from "node:path";
import * as vscode from "vscode";
import { isEvidenceSourcePath, readProjectLayoutVersion } from "../core/projectLayout.js";
import { prepareSourceRestart, restartProcessor } from "../sources/sourceReprocessing.js";
import { readSourceRegistry } from "../sources/sourceRegistry.js";

interface RestartHost {
  trustedRoot(): string | undefined;
  isReady(root: string): Promise<boolean>;
  locale(): string;
  submit(root: string, source: string, fingerprint: string): Promise<{ status: "started" | "queued" }>;
}

export function registerDocumentRestart(context: vscode.ExtensionContext, host: RestartHost): void {
  const restartDocument = async (uri?: vscode.Uri, selection?: readonly vscode.Uri[]) => {
    const root = host.trustedRoot();
    const language = host.locale();
    const locale = isLocale(language) ? language : "en";
    const t = sourceActionText.bind(null, locale);
    const he = locale === "he";
    try {
      if (!root || !await host.isReady(root)) {
        void vscode.window.showInformationMessage(t("trustedProject"));
        return;
      }
      if (selection && selection.length > 1) {
        void vscode.window.showInformationMessage(t("oneDocument"));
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
          void vscode.window.showInformationMessage(t("noDocuments"));
          return;
        }
        source = await vscode.window.showQuickPick(available.sort(), {
          title: t("chooseToRestart"), canPickMany: false,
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
      // Never translate a binding confirmation opportunistically or submit a choice made on a stale prompt.
      if (language !== host.locale()) return;
      const guidance = he || locale === "en" ? "" : t("reviewRestart") + "\n\n";
      let changed = false;
      const subscription = onInterfaceLocaleChanged(() => { changed = true; });
      try {
        const answer = await vscode.window.showWarningMessage(he ? "לעבד את המסמך מחדש?" : "Reprocess this document?",
          { modal: true, detail: "\u2066" + source + "\u2069\n\n" + guidance + detail + cost }, action);
        if (answer !== action || changed) return;
        if (!await host.isReady(root) || changed || host.trustedRoot() !== root || language !== host.locale()) return;
      } finally { subscription.dispose(); }
      const result = await host.submit(root, source, preview.fingerprint);
      void vscode.window.showInformationMessage(sourceActionText(host.locale(), result.status === "started" ? "started" : "queued")
        + " · \u2066" + source + "\u2069\n" + sourceActionText(host.locale(), "track"));
    } catch {
      void vscode.window.showErrorMessage(sourceActionText(host.locale(), "restartFailed"));
    }
  };
  context.subscriptions.push(vscode.commands.registerCommand("editorlm.reprocessSource", restartDocument),
    vscode.commands.registerCommand("editorlm.reprocessSourceHe", restartDocument));
}
