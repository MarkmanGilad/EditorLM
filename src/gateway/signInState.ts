import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { requireDesktopCallback } from "./desktopCallback.js";

interface SecretStore {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}
const key = "editorlm.pendingSignIn.v2";
export interface SignInProof { state: string; code: string; verifier: string }

export class SignInState {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly secrets: SecretStore) {}

  async start(callbackUri?: string): Promise<{ state: string; challenge: string }> {
    if (callbackUri !== undefined) requireDesktopCallback(callbackUri);
    const previous = await this.secrets.get(key);
    if (previous) {
      let createdAt: unknown;
      try { createdAt = (JSON.parse(previous) as { createdAt?: unknown }).createdAt; } catch { /* Replace corrupt state. */ }
      if (typeof createdAt === "number" && Number.isFinite(createdAt) && createdAt <= Date.now() && Date.now() - createdAt < 60_000) {
        throw Error("editorlm_sign_in_resend_wait");
      }
    }
    const state = randomBytes(32).toString("hex"), verifier = randomBytes(48).toString("base64url");
    await this.secrets.store(key, JSON.stringify({ state, verifier, callbackUri, createdAt: Date.now(), expiresAt: Date.now() + 15 * 60_000 }));
    return { state, challenge: createHash("sha256").update(verifier).digest("base64url") };
  }

  async clear(): Promise<void> { await this.secrets.delete(key); }

  /** The account service also holds the shared cross-window session lock. */
  consume<T>(uri: { scheme: string; authority: string; path: string; query: string; fragment: string },
    exchange: (proof: SignInProof) => Promise<T>): Promise<T> {
    const consume = this.queue.then(async () => {
      if (uri.scheme !== "vscode" || uri.authority !== "editorlm.editorlm" || uri.path !== "/auth-callback" || uri.fragment) {
        throw Error("editorlm_sign_in_state_invalid");
      }
      const params = new URLSearchParams(uri.query), states = params.getAll("state"), codes = params.getAll("code");
      let pending: { state?: unknown; verifier?: unknown; expiresAt?: unknown; callbackUri?: unknown } | undefined;
      try { const raw = await this.secrets.get(key); pending = raw ? JSON.parse(raw) : undefined; } catch { /* Fail closed on corrupt local state. */ }
      if (pending && typeof pending.expiresAt === "number" && pending.expiresAt <= Date.now()) {
        await this.clear();
        pending = undefined;
      }
      const windows = params.getAll("windowId");
      // VS Code may consume its routing parameter before invoking the handler.
      // If it is forwarded, it must match the URI saved for this exact flow.
      if (windows.length > 1 || windows.length === 1 && (typeof pending?.callbackUri !== "string"
        || requireDesktopCallback(pending.callbackUri) !== `vscode://editorlm.editorlm/auth-callback?windowId=${windows[0]}`)) {
        throw Error("editorlm_sign_in_state_invalid");
      }
      if (states.length !== 1 || codes.length !== 1 || [...params.keys()].some(name => !["state", "code", "windowId"].includes(name))
        || !/^[a-f0-9]{64}$/.test(states[0]) || !/^[A-Za-z0-9_-]{43}$/.test(codes[0])
        || !pending || typeof pending.state !== "string" || !/^[a-f0-9]{64}$/.test(pending.state)
        || typeof pending.verifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(pending.verifier)
        || typeof pending.expiresAt !== "number" || !Number.isFinite(pending.expiresAt)
        || !timingSafeEqual(Buffer.from(states[0]), Buffer.from(pending.state))) throw Error("editorlm_sign_in_state_invalid");
      const proof = { state: pending.state, code: codes[0], verifier: pending.verifier };
      // An uncertain exchange needs a new sign-in. Preserve any previous session.
      await this.clear();
      return exchange(proof);
    });
    this.queue = consume.catch(() => {});
    return consume;
  }
}
