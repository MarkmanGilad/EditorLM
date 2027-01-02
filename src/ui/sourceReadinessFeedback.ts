import { sourceLocale, sourceNumber, sourceText } from "./sourceMessages.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import type { DesktopSourceFailures } from "./desktopSourceFailures.js";
import { readProjectLayoutVersion, type ProjectLayoutVersion } from "../core/projectLayout.js";
import { projectMigrationReady } from "../project/projectMigrationGate.js";
import { EmbeddingIndexStore, type SourceIndexReadiness } from "../embedding/indexStore.js";
import { collectSourceInventory } from "../sources/sourceDiscovery.js";
import { readSourceRegistry } from "../sources/sourceRegistry.js";
import { sourceFileStamp } from "../sources/sourceFileStability.js";
import { isFeedbackSource, projectSourceFeedback, sourceFeedbackTooltip, sourceFeedbackSummaryText,
  summarizeSourceFeedback, type ObservedSourceStats, type SourceFeedback, type SourceFeedbackSummary } from "../sources/sourceReadinessFeedback.js";

// The cloud workbench animates this stable badge with CSS; changing the
// decoration every frame recreates the native hover and prevents reading it.
const conversionBadge = "◜";

/** One read-only snapshot drives native Explorer badges, status bar and panel counts. */
export class SourceReadinessFeedback implements vscode.FileDecorationProvider, vscode.Disposable {
  private readonly changes = new vscode.EventEmitter<vscode.Uri[] | undefined>();
  readonly onDidChangeFileDecorations = this.changes.event;
  private status: vscode.StatusBarItem | undefined;
  private registration: vscode.Disposable | undefined;
  private root: string | undefined;
  private layout: ProjectLayoutVersion = 2;
  private paths = new Set<string>();
  private stats = new Map<string, ObservedSourceStats & { registration?: string }>();
  private sources = new Map<string, SourceFeedback>();
  private index = new Map<string, SourceIndexReadiness>();
  private indexDirty = true;
  private indexStamp: string | undefined;
  private pendingStats = new Set<string>();
  private rescan = true;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private reconcileTimer: ReturnType<typeof setTimeout> | undefined;
  private metadataStamp: string | undefined;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private batchTimer: ReturnType<typeof setTimeout> | undefined;
  private batch = new Set<string>();
  private batchFirstAt = 0;
  private batchStarted = false;
  private notice: { finished: boolean; count: number } | undefined;
  private loading = false;
  private dirty = false;
  private disposed = false;
  private generation = 0;
  private publishedDecorations = new Map<string, string>();
  private publishedSummary: string | undefined;
  summary: SourceFeedbackSummary | undefined;

  constructor(private readonly getRoot: () => vscode.Uri | undefined, private readonly locale: () => string,
    private readonly onChanged: () => void, private readonly failures?: DesktopSourceFailures) {}

  register(): void {
    this.registration = vscode.window.registerFileDecorationProvider(this);
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 20);
    this.status.name = sourceText(this.locale(), "statusName");
    this.refresh();
    this.scheduleReconciliation();
  }

  private scheduleReconciliation(): void {
    if (this.disposed) return;
    this.reconcileTimer = setTimeout(async () => {
      this.reconcileTimer = undefined;
      try {
        const root = this.root, generation = this.generation;
        if (!root) return;
        let registry;
        try { registry = await fs.stat(path.join(root, ".editorlm/state/source-registry.json")); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        const index = await this.readIndexStamp(root);
        const stamp = `${registry ? `${registry.ino}:${registry.size}:${registry.mtimeMs}:${registry.ctimeMs}` : "missing"}|${index}`;
        if (this.disposed || generation !== this.generation || root !== this.root) return;
        if (stamp !== this.metadataStamp) {
          this.metadataStamp = stamp;
          this.indexDirty = true;
          this.refresh();
        }
      } catch {
        // Retry transient filesystem failures on the next tick. Watcher updates remain primary.
      } finally { this.scheduleReconciliation(); }
    }, 5_000);
  }

  refresh(): void {
    if (this.disposed) return;
    this.dirty = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = undefined; void this.load(); }, 300);
  }

  changed(uri: vscode.Uri, kind: "create" | "change" | "delete"): void {
    const root = this.getRoot();
    if (!root || uri.scheme !== "file") return;
    const relative = path.relative(root.fsPath, uri.fsPath).split(path.sep).join("/").normalize("NFC");
    if (relative === "sources" || isFeedbackSource(relative, this.layout)) {
      // A previous batch's completion is no longer current, even during the
      // short interval used to group new file events.
      if (this.notice?.finished) {
        if (this.noticeTimer) clearTimeout(this.noticeTimer);
        this.noticeTimer = undefined;
        this.notice = undefined;
        this.renderStatus();
      }
      // Stat only changed originals; never read their text or hash their bytes.
      this.pendingStats.add(relative);
      if (kind === "delete") {
        for (const source of this.paths) if (source === relative || source.startsWith(relative + "/")) {
          this.paths.delete(source); this.stats.delete(source); this.batch.delete(source);
        }
      } else if (kind === "create" && this.root === root.fsPath && this.summary && !this.paths.has(relative)) {
        this.batch.add(relative);
        this.scheduleBatchStart();
      }
      this.refresh();
    } else if ([".editorlm/PROJECT_MAP.md", ".editorlm/state/source-registry.json", ".editorlm/index.sqlite",
      ".editorlm/index.sqlite-wal"].includes(relative)) {
      if (relative.startsWith(".editorlm/index.sqlite")) this.indexDirty = true;
      this.refresh();
    }
  }

  workspaceChanged(): void {
    this.generation++;
    this.reset();
    this.root = undefined;
    this.publishVisibleChanges();
    this.refresh();
  }

  localeChanged(): void {
    if (this.status) this.status.name = sourceText(this.locale(), "statusName");
    this.publishVisibleChanges();
    this.renderStatus();
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== "file" || !this.root) return;
    const relative = path.relative(this.root, uri.fsPath).split(path.sep).join("/").normalize("NFC");
    if (relative === "sources" && this.summary) {
      const s = this.summary;
      const color = s.unavailable ? "gray" : s.failed ? "red" : s.visualReview ? "orange"
        : s.processing || s.unknownReviews || s.otherChecks || !s.total ? "gray" : s.embedded < s.total ? "blue" : "green";
      return new vscode.FileDecoration("●", sourceFeedbackSummaryText(s, this.locale()), new vscode.ThemeColor(`editorlm.source.${color}`));
    }
    if (!isFeedbackSource(relative, this.layout) || !this.paths.has(relative)) return;
    if (this.pendingStats.has(relative)) return new vscode.FileDecoration("●",
      sourceText(this.locale(), "refreshing"), new vscode.ThemeColor("editorlm.source.gray"));
    if (this.summary?.unavailable) return new vscode.FileDecoration("●", sourceFeedbackSummaryText(this.summary, this.locale()),
      new vscode.ThemeColor("editorlm.source.gray"));
    const source = this.sources.get(relative);
    if (source) return new vscode.FileDecoration(this.converting(source) ? conversionBadge : "●",
      sourceFeedbackTooltip(source, this.locale()), new vscode.ThemeColor(`editorlm.source.${source.color}`));
  }

  private converting(source: SourceFeedback): boolean {
    return !source.textAvailable && source.automaticPending && !source.detail && source.color !== "red"
      && (source.extraction === "pending" || source.extraction === "processing");
  }

  private async load(): Promise<void> {
    if (this.loading || this.disposed) return;
    this.loading = true;
    const generation = this.generation;
    try {
      while (this.dirty && !this.disposed && generation === this.generation) {
        this.dirty = false;
        const root = this.getRoot();
        if (!root || root.scheme !== "file" || !await projectMigrationReady(root.fsPath)) {
          this.reset(); this.root = undefined; this.publishVisibleChanges(); continue;
        }
        try { await fs.access(path.join(root.fsPath, ".editorlm/PROJECT_MAP.md")); }
        catch { this.reset(); this.root = undefined; this.publishVisibleChanges(); continue; }
        if (generation !== this.generation || this.disposed) break;
        if (this.root !== root.fsPath) { this.reset(); this.root = root.fsPath; }
        this.layout = await readProjectLayoutVersion(root.fsPath);
        if (this.rescan) {
          const files = await vscode.workspace.findFiles(new vscode.RelativePattern(root, "sources/**"), null);
          if (generation !== this.generation || this.disposed) break;
          const inventory = collectSourceInventory(files.map(uri => path.relative(root.fsPath, uri.fsPath).split(path.sep).join("/")), this.layout);
          const previous = this.paths;
          this.paths = new Set([...inventory.unprocessed, ...inventory.unsupported].map(source => source.path));
          for (const collision of inventory.pathCollisions) this.paths.add(collision.path);
          if (this.summary) for (const source of this.paths) if (!previous.has(source)) { this.batch.add(source); this.scheduleBatchStart(); }
          this.pendingStats = new Set(this.paths);
          this.rescan = false;
        }
        const pending = this.pendingStats;
        this.pendingStats = new Set();
        for (const source of pending) {
          try {
            const stats = await fs.stat(path.join(root.fsPath, source));
            if (generation !== this.generation || this.disposed) break;
            if (stats.isDirectory()) { this.rescan = true; this.dirty = true; this.batch.delete(source); continue; }
            if (!stats.isFile() || !isFeedbackSource(source, this.layout)) continue;
            this.paths.add(source);
            this.stats.set(source, { size: stats.size, mtimeMs: stats.mtimeMs, stamp: sourceFileStamp(stats) });
          } catch (error) {
            this.stats.delete(source);
            if ((error as NodeJS.ErrnoException).code === "ENOENT") { this.paths.delete(source); this.batch.delete(source); }
            else if (isFeedbackSource(source, this.layout)) this.paths.add(source);
          }
        }
        try {
          const registry = await readSourceRegistry(root.fsPath);
          if (generation !== this.generation || this.disposed) break;
          // A registry publication may be the only indication of a replaced
          // source if the synchronizer dropped the original file event.
          for (const [source, observed] of this.stats) {
            const registration = registry.sources[source]?.sourceFileStamp;
            if (registration && observed.registration !== registration && observed.stamp !== registration && !pending.has(source)) {
              this.pendingStats.add(source);
              this.dirty = true;
            }
            observed.registration = registration;
          }
          if (this.indexDirty) {
            const stamp = await this.readIndexStamp(root.fsPath);
            if (stamp === undefined) this.index.clear();
            else if (stamp !== this.indexStamp) {
              const store = new EmbeddingIndexStore(root.fsPath, true);
              try { this.index = new Map(store.sourceReadinessMetadata().map(source => [source.sourcePath, source])); }
              finally { store.close(); }
            }
            // Ignore empty WAL creation/removal caused by SQLite readers.
            const after = await this.readIndexStamp(root.fsPath);
            this.indexStamp = stamp;
            this.indexDirty = after !== stamp;
            if (this.indexDirty) { this.index.clear(); this.dirty = true; }
          }
          this.sources = projectSourceFeedback(registry, this.paths, this.layout, this.stats, this.index);
          this.summary = summarizeSourceFeedback(this.sources.values());
        } catch {
          // Preserve the last counts, mark unavailable and remove every ready claim.
          this.summary = { ...(this.summary ?? summarizeSourceFeedback([])), unavailable: true };
        }
        if (generation !== this.generation || this.disposed) break;
        this.failures?.update(root.fsPath, this.sources, Boolean(this.summary?.unavailable));
        this.checkBatchFinished();
        this.renderStatus();
        this.publishVisibleChanges();
      }
    } catch {
      if (!this.disposed && generation === this.generation) {
        this.summary = { ...(this.summary ?? summarizeSourceFeedback([])), unavailable: true };
        if (this.root) this.failures?.update(this.root, this.sources, true);
        this.renderStatus(); this.publishVisibleChanges();
      }
    } finally {
      this.loading = false;
      if (this.dirty && !this.disposed) this.refresh();
    }
  }

  /** Registry heartbeats are not visible changes; invalidation closes native hover. */
  private publishVisibleChanges(): void {
    const next = new Map<string, string>();
    if (this.root) for (const relative of ["sources", ...this.paths]) {
      const uri = vscode.Uri.file(path.join(this.root, relative));
      const decoration = this.provideFileDecoration(uri);
      if (decoration) next.set(uri.fsPath, JSON.stringify([decoration.badge, decoration.tooltip, decoration.color?.id]));
    }
    const changed = new Set([...this.publishedDecorations.keys(), ...next.keys()]);
    const uris = [...changed].filter(file => this.publishedDecorations.get(file) !== next.get(file)).map(file => vscode.Uri.file(file));
    this.publishedDecorations = next;
    if (uris.length) this.changes.fire(uris);
    // Display changes already repaint the panel from its snapshot. Only new source data merits a refresh.
    const summary = JSON.stringify([this.root, this.summary, this.failures?.available]);
    if (summary !== this.publishedSummary) {
      this.publishedSummary = summary;
      this.onChanged();
    }
  }

  private scheduleBatchStart(): void {
    if (this.batchStarted) return;
    if (!this.batchFirstAt) this.batchFirstAt = Date.now();
    if (this.batchTimer) clearTimeout(this.batchTimer);
    this.batchTimer = setTimeout(() => {
      this.batchTimer = undefined;
      if (this.disposed || !this.batch.size) return;
      this.batchStarted = true;
      if (!this.checkBatchFinished()) this.showNotice(false);
    }, Math.min(2_000, Math.max(0, this.batchFirstAt + 5_000 - Date.now())));
  }

  private async readIndexStamp(root: string): Promise<string | undefined> {
    let database;
    try { database = await fs.stat(path.join(root, ".editorlm/index.sqlite")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    let wal;
    try { wal = await fs.stat(path.join(root, ".editorlm/index.sqlite-wal")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    return `${database.size}:${database.mtimeMs}:${wal?.size ? `${wal.size}:${wal.mtimeMs}` : ""}`;
  }

  private checkBatchFinished(): boolean {
    if (!this.batchStarted || !this.batch.size || !this.summary || this.summary.unavailable || this.pendingStats.size || this.rescan) return false;
    if ([...this.batch].some(source => !this.sources.has(source) || this.sources.get(source)!.automaticPending)) return false;
    this.showNotice(true);
    this.batch.clear(); this.batchFirstAt = 0; this.batchStarted = false;
    if (this.batchTimer) clearTimeout(this.batchTimer);
    this.batchTimer = undefined;
    return true;
  }

  private showNotice(finished: boolean): void {
    this.notice = { finished, count: this.batch.size };
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => { this.noticeTimer = undefined; this.notice = undefined; this.renderStatus(); }, 8_000);
    this.renderStatus();
  }

  private renderStatus(): void {
    if (!this.status) return;
    if (!this.summary) { this.status.hide(); return; }
    if (this.failures?.render(this.status)) return;
    const locale = sourceLocale(this.locale()), s = this.summary;
    const t = sourceText.bind(null, locale);
    const n = (count: number) => sourceNumber(locale, count);
    this.status.tooltip = sourceFeedbackSummaryText(s, locale);
    // Only unblocked text is being prepared. Review can still be required after indexing.
    const searchable = t("searchable", {embedded: n(s.embedded), total: n(s.total)});
    const waiting = [
      s.textAvailable > s.embedded + (s.searchStopped ?? 0) ? t("preparing") : "",
      s.processing ? t("processing", {count: n(s.processing)}) : "",
      s.visualReview ? t("review", {count: n(s.visualReview)}) : "",
      s.failed ? t("errors", {count: n(s.failed)}) : "",
    ].filter(Boolean).map(text => ` · ${text}`).join("");
    this.status.text = s.unavailable ? `$(question) ${this.status.tooltip}`
      : this.notice ? this.notice.finished
        ? `$(files) ${t("finishedBatch")}: ${n(this.notice.count)} · ${searchable}${waiting}`
        : `$(files) ${t("startedBatch")}: ${n(this.notice.count)}`
      : `$(files) EditorLM · ${searchable}${waiting}`;
    this.status.show();
  }

  private reset(): void {
    this.failures?.reset();
    this.paths.clear(); this.stats.clear(); this.sources.clear(); this.pendingStats.clear(); this.summary = undefined;
    this.index.clear(); this.indexDirty = true; this.indexStamp = undefined; this.metadataStamp = undefined;
    this.batch.clear(); this.batchFirstAt = 0; this.batchStarted = false; this.notice = undefined; this.rescan = true;
    if (this.batchTimer) clearTimeout(this.batchTimer);
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.batchTimer = this.noticeTimer = undefined;
    this.status?.hide();
  }

  dispose(): void {
    this.disposed = true; this.generation++;
    if (this.timer) clearTimeout(this.timer);
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer);
    this.reconcileTimer = undefined;
    this.reset(); this.registration?.dispose(); this.status?.dispose(); this.changes.dispose();
  }
}
