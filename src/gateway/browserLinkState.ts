import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { SignInProof } from "./signInState.js";

interface SecretStore {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}
const key = "editorlm.pendingBrowserLink.v1";
export interface BrowserLinkProof extends SignInProof { target: "account" | "admin" | "office" }

/** Distinct purpose/key from sign-in. Callers hold the shared session lock. */
export class BrowserLinkState {
  constructor(private readonly secrets: SecretStore, private readonly now = Date.now) {}

  async start(target: "account" | "admin" | "office"): Promise<{ state: string; challenge: string }> {
    const state = randomBytes(32).toString("hex"), verifier = randomBytes(48).toString("base64url");
    await this.secrets.store(key, JSON.stringify({ state, verifier, target, expiresAt: this.now() + 120_000 }));
    return { state, challenge: createHash("sha256").update(verifier).digest("base64url") };
  }

  async clear(): Promise<void> { await this.secrets.delete(key); }

  async consume(uri: { scheme: string; authority: string; path: string; query: string; fragment: string }): Promise<BrowserLinkProof> {
    if (uri.scheme !== "vscode" || uri.authority !== "editorlm.editorlm" || uri.path !== "/account-browser-callback" || uri.fragment) {
      throw Error("editorlm_browser_link_invalid");
    }
    const params = new URLSearchParams(uri.query), states = params.getAll("state"), codes = params.getAll("code");
    let pending: { state?: unknown; verifier?: unknown; expiresAt?: unknown; target?: unknown } | undefined;
    try { const raw = await this.secrets.get(key); pending = raw ? JSON.parse(raw) : undefined; } catch { /* Invalid local state fails closed. */ }
    if (pending && typeof pending.expiresAt === "number" && pending.expiresAt <= this.now()) {
      await this.clear();
      pending = undefined;
    }
    if (states.length !== 1 || codes.length !== 1 || [...params.keys()].some(name => name !== "state" && name !== "code")
      || !/^[a-f0-9]{64}$/.test(states[0]) || !/^[A-Za-z0-9_-]{43}$/.test(codes[0])
      || !pending || typeof pending.state !== "string" || !/^[a-f0-9]{64}$/.test(pending.state)
      || typeof pending.verifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(pending.verifier)
      || typeof pending.expiresAt !== "number" || !Number.isFinite(pending.expiresAt)
      || (pending.target !== "account" && pending.target !== "admin" && pending.target !== "office")
      || !timingSafeEqual(Buffer.from(states[0]), Buffer.from(pending.state))) throw Error("editorlm_browser_link_invalid");
    const proof: BrowserLinkProof = { state: pending.state, code: codes[0], verifier: pending.verifier, target: pending.target };
    await this.clear(); // A duplicate callback cannot open a second confirmation.
    return proof;
  }
}
