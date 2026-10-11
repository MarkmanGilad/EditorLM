import type { CloudStorageState } from "../gateway/cloudStorage.js";

/** Self-contained so the account webview uses the identical exact-byte rule. */
export function storageWarningLevel(value: any): 0 | 1 | 2 | 3 | undefined {
  const policy = value?.warningPolicy;
  if (!value || !["available", "full"].includes(value.state)
    || ![value.usedBytes, value.quotaBytes].every(v => typeof v === "string" && /^(0|[1-9][0-9]{0,29})$/.test(v))
    || !policy || Object.keys(policy).sort().join() !== "finalPercent,firstPercent,revision"
    || !Number.isInteger(policy.revision) || policy.revision < 1 || policy.revision > 2147483647
    || !Number.isInteger(policy.firstPercent) || !Number.isInteger(policy.finalPercent)
    || policy.firstPercent < 1 || policy.firstPercent >= policy.finalPercent || policy.finalPercent >= 100) return undefined;
  const used = BigInt(value.usedBytes), quota = BigInt(value.quotaBytes);
  if (quota <= 0n || value.state !== (used < quota ? "available" : "full")) return undefined;
  return used >= quota ? 3 : used * 100n >= quota * BigInt(policy.finalPercent) ? 2
    : used * 100n >= quota * BigInt(policy.firstPercent) ? 1 : 0;
}

export function storageWarningText(level: number, he: boolean): string {
  if (level === 3) return he
    ? "מכסת האחסון מלאה. קליטת חומר חדש מושהית; קריאה, עריכה ומחיקה של קבצים קיימים נשארות זמינות."
    : "Storage is at its limit. New source processing is paused; existing files remain available to read, edit or delete.";
  if (level === 2) return he
    ? "מכסת האחסון כמעט מלאה. פנה מקום או הרחב את המכסה דרך החשבון שלי."
    : "Storage is nearly full. Free up space or increase your limit through My Account.";
  if (level === 1) return he
    ? "ניצול האחסון הגיע לסף ההתראה. ניתן לפנות מקום או להרחיב את המכסה דרך החשבון שלי."
    : "Storage usage has reached the warning threshold. Free up space or increase your limit through My Account.";
  return he ? "יש מקום פנוי במכסה." : "Storage capacity is available.";
}

type Checkpoint = { signature: string; level: number };
interface WarningOptions {
  read(): CloudStorageState;
  load(key: string): unknown;
  save(key: string, value: Checkpoint): PromiseLike<void>;
  notify(level: number): void;
}

/** Notifications independent of the account webview. No files are traversed and
 * no service is contacted. Observations that cannot be verified cannot reset
 * a notification. Scope survives VM restoration, but changes for another disk. */
export class StorageWarningMonitor {
  private stopped = false;
  private busy = false;
  private recent = new Map<string, Checkpoint>();
  constructor(private readonly options: WarningOptions) {}
  async check(): Promise<void> {
    if (this.stopped || this.busy) return;
    this.busy = true;
    try {
      const value = this.options.read(), level = storageWarningLevel(value);
      if (level === undefined || typeof value.warningScope !== "string" || !value.warningScope
        || value.warningScope.length > 2048) return;
      const key = "editorlm.storageWarnings." + value.warningScope;
      const signature = JSON.stringify([value.quotaBytes, value.warningPolicy]);
      const previous: any = this.recent.get(key) ?? this.options.load(key);
      const same = previous?.signature === signature && Number.isInteger(previous.level)
        && previous.level >= 0 && previous.level <= 3;
      if (same && previous.level === level) return;
      const next = { signature, level };
      this.recent.set(key, next);
      try { await this.options.save(key, next); } catch { /* Keep this session's deduplication if persistence fails. */ }
      if (!this.stopped && level > 0 && (!same || level > previous.level)) this.options.notify(level);
    } catch { /* Unavailable metadata never interrupts editor work. */ }
    finally { this.busy = false; }
  }
  dispose(): void { this.stopped = true; this.recent.clear(); }
}
