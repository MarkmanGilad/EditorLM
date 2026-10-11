import type { CreditUsageWarnings, MonthlyCreditUsage, EstimatedMachineBalance } from "../gateway/creditUsageWarnings.js";

export interface ScopedCreditWarnings { scope: string; value: CreditUsageWarnings }
type MachineCheckpoint = { signature: string; low: boolean };
type Checkpoint = { observedAtMs: number; events: string[]; machine: MachineCheckpoint | null };
interface Options {
  read(): Promise<ScopedCreditWarnings | undefined>;
  isCurrent(scope: string): Promise<boolean>;
  load(key: string): unknown;
  save(key: string, value: Checkpoint): PromiseLike<void>;
  notify(period: MonthlyCreditUsage): void;
  notifyMachine(balance: EstimatedMachineBalance, minutes: number): void;
}

/** Read-only notices; deduplication is scoped to owner, deployment, source and
 * threshold. An unrelated policy revision or a failed read never rearms one. */
export class CreditUsageWarningMonitor {
  private stopped = false;
  private busy = false;
  private recent = new Map<string, Checkpoint>();
  constructor(private readonly options: Options) {}
  async check(): Promise<void> {
    if (this.stopped || this.busy) return;
    this.busy = true;
    try {
      const result = await this.options.read();
      if (this.stopped || !result || !result.scope || result.scope.length > 2048
        || !await this.options.isCurrent(result.scope)) return;
      if (this.stopped) return;
      const key = "editorlm.creditWarnings." + result.scope, value = result.value;
      const saved: any = this.recent.get(key) ?? this.options.load(key);
      const valid = saved && Number.isFinite(saved.observedAtMs) && Array.isArray(saved.events)
        && saved.events.length <= 64 && saved.events.every((event: unknown) => typeof event === "string" && event.length <= 150)
        && (saved.machine === null || saved.machine && typeof saved.machine.signature === "string"
          && saved.machine.signature.length <= 300 && typeof saved.machine.low === "boolean");
      if (valid && saved.observedAtMs > value.observedAtMs) return;
      const events: string[] = valid ? [...saved.events] : [];
      const notices: MonthlyCreditUsage[] = [];
      for (const period of value.monthlyPeriods) {
        const event = JSON.stringify([period.sourceId, value.monthlyPercent]);
        if (period.thresholdReached && !events.includes(event)) { events.push(event); notices.push(period); }
      }
      const previousMachine: MachineCheckpoint | null = valid ? saved.machine : null;
      const balance = value.machineBalance;
      const machine = balance.status === "estimated"
        ? { signature: JSON.stringify([balance.resource, balance.hourlyUnits.toString(), value.remainingMinutes]), low: balance.thresholdReached }
        : previousMachine;
      const machineChanged = JSON.stringify(machine) !== JSON.stringify(previousMachine);
      const machineNotice = balance.status === "estimated" && machine?.low === true
        && (previousMachine?.signature !== machine.signature || previousMachine.low !== true);
      const next = { observedAtMs: value.observedAtMs, events: events.slice(-64), machine };
      this.recent.set(key, next);
      if (!notices.length && !machineChanged) return;
      try { await this.options.save(key, next); } catch { /* Retain in-session deduplication. */ }
      const current = !this.stopped && await this.options.isCurrent(result.scope);
      if (!this.stopped && current) {
        for (const period of notices) this.options.notify(period);
        if (machineNotice && balance.status === "estimated") this.options.notifyMachine(balance, value.remainingMinutes);
      } else if (notices.length || machineNotice) {
        // A sign-out/account switch during persistence must neither display
        // another owner's usage nor consume the warning on their next visit.
        const prior = { observedAtMs: value.observedAtMs, events: valid ? [...saved.events] : [], machine: previousMachine };
        this.recent.set(key, prior);
        try { await this.options.save(key, prior); } catch { /* Retry after return in this session. */ }
      }
    } catch { /* Warning availability never blocks editor work. */ }
    finally { this.busy = false; }
  }
  dispose(): void { this.stopped = true; this.recent.clear(); }
}

export function monthlyCreditWarningText(period: MonthlyCreditUsage, he: boolean): string {
  const percent = period.usedUnits * 100n / period.grantedUnits;
  return he ? `נוצלו ${percent}% מהקצאת הקרדיטים החודשית. פרטי השימוש זמינים בחשבון שלי.`
    : `${percent}% of your monthly credit allocation has been used. See My Account for usage details.`;
}

export function machineBalanceWarningText(balance: EstimatedMachineBalance, minutes: number, he: boolean): string {
  const whole = balance.hourlyUnits / 1000000n, remainder = balance.hourlyUnits % 1000000n;
  const rate = whole.toString() + (remainder ? "." + remainder.toString().padStart(6, "0").replace(/0+$/, "") : "");
  return he ? `היתרה הפנויה מספיקה לפחות מ־${minutes} דקות מכונה נוספות במחיר הנוכחי של ${rate} קרדיטים לשעה. זמן שכבר נשמר אינו כלול. תוקף הקרדיטים ושימוש נוסף עשויים לקצר את האומדן.`
    : `Your available balance funds less than ${minutes} additional machine minutes at the current rate of ${rate} credits per hour. Already reserved time is separate. Credit expiry and other usage can reduce this estimate.`;
}
