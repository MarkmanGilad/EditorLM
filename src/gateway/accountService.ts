import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { trustedServiceUrl, transportOptions, boundedJson } from "./transportPolicy.js";
import { SignInState } from "./signInState.js";
import { accountRefreshResponse } from "./accountRefreshTransport.js";
import { editorLmApplicationDataRoot } from "../core/usageConsent.js";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";

const sessionSecretKey = "editorlm.accountSession";
const refreshContentionTimeoutMs = 15_000;
const refreshRequestTimeoutMs = 12_000;

export type EditorLmAccountState = "unconfigured" | "signed-out" | "active" | "pending" | "unavailable";

export interface EditorLmAllowanceSnapshot {
  schemaVersion: 1;
  fetchedAt: string;
  expiresAt: string;
  accountStatus: "active" | "pending";
  allowanceTokens: number;
  usedTokens: number;
  reservedTokens: number;
  model: string;
  pricingVersion: string;
  inputMicrousdPerMillionTokens?: number;
}

interface AccountStatusRow {
  status: "active" | "pending";
  allowanceTokens: number;
  usedTokens: number;
  reservedTokens: number;
  model: string;
  pricingVersion: string;
  inputMicrousdPerMillionTokens?: number;
}

interface AccountSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export class EditorLmAccountService {
  private lastStatusError: string | undefined;
  private readonly signInState: SignInState;
  private refreshQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly secrets: vscode.SecretStorage) { this.signInState = new SignInState(secrets); }

  get statusError(): string | undefined {
    return this.lastStatusError;
  }

  async state(): Promise<EditorLmAccountState> {
    if (!getGatewayConfiguration()) return "unconfigured";
    let session = await this.readSession();
    if (!session) return "signed-out";
    try {
      if (session.expiresAt <= Date.now()) {
        session = await this.refreshSession(session);
      }
      const status = await this.accountStatus(session.accessToken);
      this.lastStatusError = undefined;
      return status.status;
    } catch (error) {
      if (isUnauthorizedStatusError(error)) {
        try {
          session = await this.refreshSession(session);
          const status = await this.accountStatus(session.accessToken);
          this.lastStatusError = undefined;
          return status.status;
        } catch (refreshError) {
          this.lastStatusError = refreshError instanceof Error ? refreshError.message : "Unknown account-status error.";
          return "unavailable";
        }
      }
      this.lastStatusError = error instanceof Error ? error.message : "Unknown account-status error.";
      return "unavailable";
    }
  }

  async startPasswordlessSignIn(email: string): Promise<void> {
    const configuration = requireGatewayConfiguration();
    const redirectUri = await this.signInState.start();
    const response = await fetch(`${configuration.url}/auth/v1/otp`, {
      method: "POST", ...transportOptions(),
      headers: { apikey: configuration.publishableKey, "Content-Type": "application/json" },
      // This is the raw GoTrue HTTP API, which uses snake_case. The camelCase
      // spelling is only translated by supabase-js and otherwise falls back to
      // the project's Site URL (localhost during development).
      body: JSON.stringify({ email, create_user: true, options: { email_redirect_to: redirectUri } }),
    });
    if (!response.ok) {
      const detail = await boundedJson(response).catch(() => ({})) as { msg?: unknown; message?: unknown };
      const message = typeof detail.msg === "string" ? detail.msg : typeof detail.message === "string" ? detail.message : "unknown error";
      throw new Error(`EditorLM could not send the sign-in email (${response.status}: ${message}).`);
    }
  }

  /** Returns a current EditorLM token only for the narrow hosted gateway client. */
  async getActiveAccessToken(forceRefresh = false): Promise<string> {
    requireGatewayConfiguration();
    let session = await this.readSession();
    if (!session) {
      throw new Error("EditorLM sign-in is required for embeddings.");
    }
    // The gateway authenticates the token and atomically checks active account
    // status and allowance. Avoid a redundant account-status request here.
    if (forceRefresh || session.expiresAt <= Date.now() + 30_000) {
      session = await this.refreshSession(session);
    }
    return session.accessToken;
  }

  async getAllowanceSnapshot(): Promise<EditorLmAllowanceSnapshot> {
    let accessToken = await this.getActiveAccessToken();
    let status: AccountStatusRow;
    try {
      status = await this.accountStatus(accessToken);
    } catch (error) {
      if (!isUnauthorizedStatusError(error)) throw error;
      accessToken = await this.getActiveAccessToken(true);
      status = await this.accountStatus(accessToken);
    }
    const fetchedAt = new Date();
    return {
      schemaVersion: 1,
      fetchedAt: fetchedAt.toISOString(),
      expiresAt: new Date(fetchedAt.getTime() + 5 * 60_000).toISOString(),
      accountStatus: status.status,
      allowanceTokens: status.allowanceTokens,
      usedTokens: status.usedTokens,
      reservedTokens: status.reservedTokens,
      model: status.model,
      pricingVersion: status.pricingVersion,
      inputMicrousdPerMillionTokens: status.inputMicrousdPerMillionTokens,
    };
  }

  async completePasswordlessSignIn(uri: vscode.Uri): Promise<EditorLmAccountState> {
    requireGatewayConfiguration();
    const session = await this.signInState.consume(uri);
    await this.secrets.store(sessionSecretKey, JSON.stringify(session));
    return this.state();
  }

  async signOut(): Promise<void> {
    await Promise.all([this.secrets.delete(sessionSecretKey), this.signInState.clear()]);
    this.lastStatusError = undefined;
  }

  private async accountStatus(accessToken: string): Promise<AccountStatusRow> {
    const configuration = requireGatewayConfiguration();
    const response = await fetch(`${configuration.url}/rest/v1/rpc/get_current_editorlm_account`, {
      method: "POST", ...transportOptions(),
      headers: {
        apikey: configuration.publishableKey,
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    if (!response.ok) {
      const detail = await boundedJson(response).catch(() => ({})) as { message?: unknown; hint?: unknown };
      const message = typeof detail.message === "string"
        ? detail.message
        : typeof detail.hint === "string"
          ? detail.hint
          : "unknown error";
      throw new Error(`EditorLM could not verify account status (${response.status}: ${message}).`);
    }
    const rows = await boundedJson(response) as unknown;
    if (!Array.isArray(rows)) {
      throw new Error("EditorLM received an invalid account-status response.");
    }
    const row = rows[0] as Record<string, unknown> | undefined;
    const numberValue = (snake: string, camel: string): number => {
      const value = Number(row?.[snake] ?? row?.[camel] ?? 0);
      if (!Number.isSafeInteger(value) || value < 0) throw new Error("EditorLM received invalid account allowance values.");
      return value;
    };
    const inputPrice = row?.input_microusd_per_million_tokens ?? row?.inputMicrousdPerMillionTokens;
    const parsedInputPrice = inputPrice === undefined || inputPrice === null ? undefined : Number(inputPrice);
    if (parsedInputPrice !== undefined && (!Number.isSafeInteger(parsedInputPrice) || parsedInputPrice < 0)) {
      throw new Error("EditorLM received invalid server pricing metadata.");
    }
    return {
      status: row?.status === "active" ? "active" : "pending",
      allowanceTokens: numberValue("allowance_tokens", "allowanceTokens"),
      usedTokens: numberValue("used_tokens", "usedTokens"),
      reservedTokens: numberValue("reserved_tokens", "reservedTokens"),
      model: typeof row?.model === "string" ? row.model : "text-embedding-3-large",
      pricingVersion: typeof row?.pricing_version === "string" ? row.pricing_version : "beta-unpriced-v1",
      inputMicrousdPerMillionTokens: parsedInputPrice,
    };
  }

  private refreshSession(session: AccountSession): Promise<AccountSession> {
    const refresh = this.refreshQueue.then(async () => {
      const current = await this.readSession();
      if (!current) throw new Error("EditorLM sign-in expired. Sign in again to continue.");
      // Another caller may already have rotated the one-time refresh token.
      if (current.refreshToken !== session.refreshToken) return current;
      return this.refreshAcrossWindows(current);
    });
    this.refreshQueue = refresh.catch(() => {});
    return refresh;
  }

  private async refreshAcrossWindows(session: AccountSession): Promise<AccountSession> {
    const stateRoot = join(editorLmApplicationDataRoot(), "EditorLM", "state");
    await fs.mkdir(stateRoot, { recursive: true });
    const lockPath = join(stateRoot, "account-refresh.lock");
    const deadline = Date.now() + refreshContentionTimeoutMs;
    while (true) {
      const current = await this.readSession();
      if (!current) throw new Error("EditorLM sign-in expired. Sign in again to continue.");
      if (current.refreshToken !== session.refreshToken) return current;
      try {
        const lock = await acquireOwnedFileLock(lockPath, "account-refresh");
        try {
          const lockedCurrent = await this.readSession();
          if (!lockedCurrent) throw new Error("EditorLM sign-in expired. Sign in again to continue.");
          if (lockedCurrent.refreshToken !== session.refreshToken) return lockedCurrent;
          // Contention limits waiting for ownership, not the subsequent request.
          return await this.performRefresh(lockedCurrent, refreshRequestTimeoutMs);
        } finally { await lock.release(); }
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "editorlm_registration_busy") throw error;
        if (Date.now() >= deadline) throw new Error("editorlm_account_refresh_busy");
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
  }

  private async performRefresh(session: AccountSession, timeoutMs = refreshRequestTimeoutMs): Promise<AccountSession> {
    const configuration = requireGatewayConfiguration();
    const { response, values: payload } = await accountRefreshResponse(
      `${configuration.url}/auth/v1/token?grant_type=refresh_token`,
      { apikey: configuration.publishableKey, "Content-Type": "application/json" },
      JSON.stringify({ refresh_token: session.refreshToken }), timeoutMs);
    if (!response.ok) {
      if (response.status === 400 || response.status === 401) {
        const current = await this.readSession();
        if (current?.refreshToken === session.refreshToken) await this.secrets.delete(sessionSecretKey);
        throw new Error("EditorLM sign-in expired. Sign in again to continue.");
      }
      throw new Error(`EditorLM could not renew the sign-in session (${response.status}). Retry later.`);
    }
    const values = payload as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown };
    const accessToken = typeof values.access_token === "string" ? values.access_token : undefined;
    const refreshToken = typeof values.refresh_token === "string" ? values.refresh_token : undefined;
    const expiresIn = Number(values.expires_in);
    if (!accessToken || !refreshToken || !Number.isFinite(expiresIn) || expiresIn <= 0 || expiresIn > 86400) {
      throw new Error("EditorLM received an invalid refreshed sign-in session.");
    }
    const refreshed = { accessToken, refreshToken, expiresAt: Date.now() + expiresIn * 1000 } satisfies AccountSession;
    // Sign-out or a completed sign-in may have replaced this session while the
    // network request was running. Never restore or overwrite that newer state.
    const current = await this.readSession();
    if (!current) throw new Error("EditorLM sign-in expired. Sign in again to continue.");
    if (current.refreshToken !== session.refreshToken) return current;
    await this.secrets.store(sessionSecretKey, JSON.stringify(refreshed));
    return refreshed;
  }

  private async readSession(): Promise<AccountSession | undefined> {
    const raw = await this.secrets.get(sessionSecretKey);
    if (!raw) return undefined;
    try {
      const session = JSON.parse(raw) as AccountSession;
      return typeof session.accessToken === "string" && typeof session.refreshToken === "string"
        && Number.isFinite(session.expiresAt) ? session : undefined;
    } catch {
      return undefined;
    }
  }
}

function isUnauthorizedStatusError(error: unknown): boolean {
  return error instanceof Error && /\(401:/.test(error.message);
}

function getGatewayConfiguration(): { url: string; publishableKey: string } | undefined {
  const configuration = vscode.workspace.getConfiguration("editorlm");
  const url = configuration.get<string>("supabaseUrl", "").replace(/\/$/, "");
  const publishableKey = configuration.get<string>("supabasePublishableKey", "");
  return url && publishableKey ? { url: trustedServiceUrl(url, "account").origin, publishableKey } : undefined;
}

function requireGatewayConfiguration(): { url: string; publishableKey: string } {
  const configuration = getGatewayConfiguration();
  if (!configuration) throw new Error("The EditorLM account service is not configured yet.");
  return configuration;
}
