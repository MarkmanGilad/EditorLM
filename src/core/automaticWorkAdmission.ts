/** Admission is scoped to one worker. Loss of funding never revokes a lease
 * already granted; normal cancellation/ownership checks remain independent. */
export interface AutomaticWorkAdmission {
  canStart(): boolean;
  begin(): (() => void) | undefined;
  /** Fence completion of a previously submitted job; never admission to submit. */
  beginRecovery?(): (() => void) | undefined;
}

export class FundingWorkAdmission implements AutomaticWorkAdmission {
  constructor(private readonly funding: () => { state: string },
    private readonly fence: () => (() => void) | undefined) {}
  canStart(): boolean {
    try { return ["funded", "grace"].includes(this.funding().state); }
    catch { return false; }
  }
  begin(): (() => void) | undefined {
    if (!this.canStart()) return undefined;
    return this.beginRecovery();
  }
  beginRecovery(): (() => void) | undefined {
    let release: (() => void) | undefined;
    try { release = this.fence(); }
    catch { return undefined; }
    if (!release) return undefined;
    let finished = false;
    return () => { if (!finished) { finished = true; release!(); } };
  }
}

/** Quota gates only new ingestion/conversion/embedding. Recovery of already
 * dispatched work retains its existing fence and never submits a new job. */
export class StorageWorkAdmission implements AutomaticWorkAdmission {
  constructor(private readonly work: AutomaticWorkAdmission, private readonly storage: () => { state: string }) {}
  canStart(): boolean {
    try { return this.storage().state === "available" && this.work.canStart(); }
    catch { return false; }
  }
  begin(): (() => void) | undefined {
    if (!this.canStart()) return undefined;
    const release = this.work.begin();
    if (!release) return undefined;
    if (!this.canStart()) { release(); return undefined; }
    return release;
  }
  beginRecovery(): (() => void) | undefined { return this.work.beginRecovery?.(); }
}
