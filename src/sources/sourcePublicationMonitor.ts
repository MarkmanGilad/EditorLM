import * as fs from "node:fs/promises";
import * as path from "node:path";

/** Recover missed native watcher events without rereading source contents.
 * This schedules existing automatic work, never agent checks or a new workflow.
 */
export class SourcePublicationMonitor {
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private stamp?: string;
  constructor(private readonly root: () => string | undefined,
    private readonly published: (root: string) => Promise<void>,
    private readonly report: (error: unknown) => void = () => {}) {}

  start(): void { if (!this.stopped && !this.timer) this.schedule(); }
  dispose(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); }
  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.check().catch(this.report).finally(() => this.schedule());
    }, 5_000);
    this.timer.unref();
  }
  async check(): Promise<void> {
    if (this.stopped) return;
    const root = this.root();
    if (!root) { this.stamp = undefined; return; }
    let stat;
    try { stat = await fs.stat(path.join(root, ".editorlm/state/source-registry.json")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") { this.stamp = undefined; return; } throw error; }
    const stamp = JSON.stringify([root,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs]);
    if (this.stopped || this.root() !== root || stamp === this.stamp) return;
    await this.published(root);
    if (!this.stopped && this.root() === root) this.stamp = stamp;
  }
}
