import { randomBytes, timingSafeEqual } from "node:crypto";

interface SecretStore {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}
const key = "editorlm.pendingSignIn.v1";
const callback = "vscode://editorlm.editorlm/auth-callback";

export class SignInState {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly secrets: SecretStore) {}

  async start(): Promise<string> {
    const state = randomBytes(32).toString("hex");
    await this.secrets.store(key, JSON.stringify({ state, expiresAt: Date.now() + 15 * 60_000 }));
    return `${callback}?state=${state}`;
  }

  async clear(): Promise<void> { await this.secrets.delete(key); }

  /** Serialize callbacks so a double delivery cannot consume the same state twice. */
  consume(uri: { scheme: string; authority: string; path: string; query: string; fragment: string }): Promise<{ accessToken: string; refreshToken: string; expiresAt: number }> {
    const consume = this.queue.then(async () => {
      if (uri.scheme !== "vscode" || uri.authority !== "editorlm.editorlm" || uri.path !== "/auth-callback") throw Error("editorlm_sign_in_state_invalid");
      const states = new URLSearchParams(uri.query).getAll("state");
      const raw = await this.secrets.get(key);
      const pending = raw ? JSON.parse(raw) : undefined;
      if (states.length !== 1 || !/^[a-f0-9]{64}$/.test(states[0]) || !pending || !/^[a-f0-9]{64}$/.test(pending.state)
        || !Number.isFinite(pending.expiresAt) || pending.expiresAt <= Date.now()
        || !timingSafeEqual(Buffer.from(states[0]), Buffer.from(pending.state))) throw Error("editorlm_sign_in_state_invalid");
      const tokens = new URLSearchParams(uri.fragment);
      const accessToken = tokens.get("access_token"), refreshToken = tokens.get("refresh_token");
      const expiresIn = Number(tokens.get("expires_in"));
      if (!accessToken || !refreshToken || accessToken.length > 16384 || refreshToken.length > 16384 || !Number.isFinite(expiresIn) || expiresIn <= 0 || expiresIn > 86400
        || tokens.getAll("access_token").length !== 1 || tokens.getAll("refresh_token").length !== 1) throw Error("editorlm_sign_in_session_invalid");
      await this.secrets.delete(key);
      return { accessToken, refreshToken, expiresAt: Date.now() + expiresIn * 1000 };
    });
    this.queue = consume.catch(() => {});
    return consume;
  }
}
