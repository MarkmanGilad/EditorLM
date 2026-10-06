import { createHash, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { boundedJson } from "./transportPolicy.js";

interface WorkspaceSignInDependencies {
  request(path: "start" | "poll", body: object, signal: AbortSignal): Promise<Response>;
  open(url: unknown, state: string): Promise<boolean>;
  accept(value: unknown, current: () => boolean): Promise<void>;
  failed(): void;
  opened(code: string): void;
  now?: () => number;
  wait?: (signal: AbortSignal) => Promise<void>;
}

/** An in-memory, bounded login attempt. Closing the host cancels it; retrying
 * creates a new proof. No provider credentials or redirect targets enter URLs. */
export class WorkspaceSignIn {
  private active?: AbortController;
  private lastStarted?: number;
  constructor(private readonly deps: WorkspaceSignInDependencies) {}

  cancel(): void { this.active?.abort(); this.active = undefined; }

  async start(locale: string): Promise<void> {
    const now = this.deps.now ?? Date.now;
    if (this.lastStarted !== undefined && now() - this.lastStarted < 60_000) {
      throw Error("Continue in the browser, or wait one minute before starting again.");
    }
    this.cancel();
    const controller = new AbortController();
    this.active = controller;
    this.lastStarted = now();
    const expires = now() + 15 * 60_000;
    const state = randomBytes(32).toString("hex"), verifier = randomBytes(48).toString("base64url");
    const current = () => this.active === controller && !controller.signal.aborted && now() < expires;
    try {
      const response = await this.deps.request("start", {
        state, challenge: createHash("sha256").update(verifier).digest("base64url"), locale: locale === "he" ? "he" : "en",
      }, controller.signal);
      if (!response.ok) throw Error("editorlm_workspace_sign_in_unavailable");
      const payload = await readReply(response);
      if (!current()) throw Error("editorlm_workspace_sign_in_cancelled");
      if (!await this.deps.open(payload.url, state)) throw Error("editorlm_workspace_browser_not_opened");
      if (!current()) return;
      this.deps.opened(state.slice(0, 8).toUpperCase());
      void this.poll(state, verifier, controller, current);
    } catch (error) {
      if (this.active === controller) this.cancel();
      throw error;
    }
  }

  private async poll(state: string, verifier: string, controller: AbortController, current: () => boolean): Promise<void> {
    try {
      while (current()) {
        await (this.deps.wait ?? (signal => delay(5000, undefined, { signal })))(controller.signal);
        if (!current()) break;
        const response = await this.deps.request("poll", { state, verifier }, controller.signal);
        if (!current()) return;
        if (response.status === 202) continue;
        if (!response.ok) throw Error("editorlm_workspace_sign_in_failed");
        await this.deps.accept(await readReply(response), current);
        return;
      }
      if (!controller.signal.aborted) this.deps.failed();
    } catch {
      // A response may have been redeemed even when transport/validation fails.
      // Do not replay an uncertain exchange or replace a previous good session.
      if (!controller.signal.aborted) this.deps.failed();
    } finally {
      if (this.active === controller) this.cancel();
    }
  }
}

async function readReply(response: Response): Promise<Record<string, unknown>> {
  const result = await boundedJson(response, 65536);
  if (!result || typeof result !== "object" || Array.isArray(result)) throw Error("editorlm_workspace_response_invalid");
  return result as Record<string, unknown>;
}
