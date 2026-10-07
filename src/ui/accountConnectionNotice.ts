import type { EditorLmAccountState } from "../gateway/accountSnapshot.js";

export type ConnectionProblem = "signed-out" | "unavailable";
interface ConnectionNoticeDependencies {
  readState(): Promise<EditorLmAccountState>;
  render(problem: ConnectionProblem | undefined): void;
  openPanel(): Promise<void>;
  announce(problem: ConnectionProblem): Promise<boolean>;
  signIn(): Promise<void>;
}

/** A connection episode gets one notice; account refreshes are coalesced. */
export class AccountConnectionNotice {
  private checking?: Promise<void>;
  private again = false;
  private disposed = false;
  private problem?: ConnectionProblem;
  private readonly announced = new Set<ConnectionProblem>();
  constructor(private readonly dependencies: ConnectionNoticeDependencies) {}

  check(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.checking) { this.again = true; return this.checking; }
    this.checking = this.read().finally(() => { this.checking = undefined; });
    return this.checking;
  }

  private async read(): Promise<void> {
    do {
      this.again = false;
      const state = await this.dependencies.readState().catch(() => "unavailable" as const);
      if (this.disposed) return;
      // A newer account event arrived while the request was in flight.
      if (this.again) continue;
      this.problem = state === "signed-out" || state === "unavailable" ? state : undefined;
      this.dependencies.render(this.problem);
      if (!this.problem) { this.announced.clear(); continue; }
      if (!this.announced.has(this.problem)) {
        this.announced.add(this.problem);
        void this.notify(this.problem);
      }
    } while (this.again && !this.disposed);
  }

  private async notify(problem: ConnectionProblem): Promise<void> {
    try {
      await this.dependencies.openPanel();
      if (this.disposed || this.problem !== problem) return;
      if (await this.dependencies.announce(problem) && !this.disposed && this.problem === problem)
        await this.reconnect();
    } catch { /* A closed view must not break account refresh or repeat notices. */ }
  }

  async reconnect(): Promise<void> {
    await this.check();
    if (this.disposed) return;
    await this.dependencies.openPanel();
    if (this.problem === "signed-out") await this.dependencies.signIn();
  }

  refreshLabel(): void { if (!this.disposed) this.dependencies.render(this.problem); }
  dispose(): void { this.disposed = true; }
}
