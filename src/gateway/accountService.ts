import * as vscode from "vscode";

const callbackUri = "vscode://editorlm.editorlm/auth-callback";
const sessionSecretKey = "editorlm.accountSession";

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

  constructor(private readonly secrets: vscode.SecretStorage) {}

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
    const response = await fetch(`${configuration.url}/auth/v1/otp`, {
      method: "POST",
      headers: { apikey: configuration.publishableKey, "Content-Type": "application/json" },
      // This is the raw GoTrue HTTP API, which uses snake_case. The camelCase
      // spelling is only translated by supabase-js and otherwise falls back to
      // the project's Site URL (localhost during development).
      body: JSON.stringify({ email, create_user: true, options: { email_redirect_to: callbackUri } }),
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({})) as { msg?: unknown; message?: unknown };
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
    const values = new URLSearchParams(uri.fragment || uri.query);
    const accessToken = values.get("access_token");
    const refreshToken = values.get("refresh_token");
    const expiresIn = Number(values.get("expires_in") ?? 3600);
    if (!accessToken || !refreshToken || !Number.isFinite(expiresIn)) {
      throw new Error("EditorLM did not receive a valid sign-in session.");
    }
    await this.secrets.store(sessionSecretKey, JSON.stringify({
      accessToken,
      refreshToken,
      expiresAt: Date.now() + expiresIn * 1000,
    } satisfies AccountSession));
    return this.state();
  }

  private async accountStatus(accessToken: string): Promise<AccountStatusRow> {
    const configuration = requireGatewayConfiguration();
    const response = await fetch(`${configuration.url}/rest/v1/rpc/get_current_editorlm_account`, {
      method: "POST",
      headers: {
        apikey: configuration.publishableKey,
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({})) as { message?: unknown; hint?: unknown };
      const message = typeof detail.message === "string"
        ? detail.message
        : typeof detail.hint === "string"
          ? detail.hint
          : "unknown error";
      throw new Error(`EditorLM could not verify account status (${response.status}: ${message}).`);
    }
    const rows = await response.json() as unknown;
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

  private async refreshSession(session: AccountSession): Promise<AccountSession> {
    const configuration = requireGatewayConfiguration();
    const response = await fetch(`${configuration.url}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: configuration.publishableKey, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: session.refreshToken }),
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({})) as { msg?: unknown; message?: unknown };
      const message = typeof detail.msg === "string" ? detail.msg : typeof detail.message === "string" ? detail.message : "unknown error";
      if (response.status === 400 || response.status === 401) {
        await this.secrets.delete(sessionSecretKey);
        throw new Error("EditorLM sign-in expired. Sign in again to continue.");
      }
      throw new Error(`EditorLM could not renew the sign-in session (${response.status}: ${message}).`);
    }
    const values = await response.json() as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown };
    const accessToken = typeof values.access_token === "string" ? values.access_token : undefined;
    const refreshToken = typeof values.refresh_token === "string" ? values.refresh_token : undefined;
    const expiresIn = Number(values.expires_in);
    if (!accessToken || !refreshToken || !Number.isFinite(expiresIn)) {
      throw new Error("EditorLM received an invalid refreshed sign-in session.");
    }
    const refreshed = { accessToken, refreshToken, expiresAt: Date.now() + expiresIn * 1000 } satisfies AccountSession;
    await this.secrets.store(sessionSecretKey, JSON.stringify(refreshed));
    return refreshed;
  }

  private async readSession(): Promise<AccountSession | undefined> {
    const raw = await this.secrets.get(sessionSecretKey);
    if (!raw) return undefined;
    try {
      const session = JSON.parse(raw) as AccountSession;
      return typeof session.accessToken === "string" && typeof session.refreshToken === "string" ? session : undefined;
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
  return url && publishableKey ? { url, publishableKey } : undefined;
}

function requireGatewayConfiguration(): { url: string; publishableKey: string } {
  const configuration = getGatewayConfiguration();
  if (!configuration) throw new Error("The EditorLM account service is not configured yet.");
  return configuration;
}
