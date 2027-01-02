import { accountWebOrigin, protectedAccountConfiguration, serviceDeployment } from "./serviceDeployment.js";
import { isTranscriptionProvider, type TranscriptionProviderId } from "../transcription/transcriptModel.js";
import { cloudStarterHosts } from "../core/agentHosts.js";
import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { trustedServiceUrl, transportOptions, boundedJson } from "./transportPolicy.js";
import { readAccountSession } from "./accountSessionRead.js";
import { SignInState } from "./signInState.js";
import { requireDesktopCallback } from "./desktopCallback.js";
import { BrowserLinkState } from "./browserLinkState.js";
import { WorkspaceSignIn } from "./workspaceSignIn.js";
import { accountRefreshResponse } from "./accountRefreshTransport.js";
import { editorLmApplicationDataRoot, hasUsageConsent, acceptUsageConsent } from "../core/usageConsent.js";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";
import { parseBillingSnapshot, snapshotUnits, type EditorLmAccountState, type EditorLmAllowanceSnapshot, type EditorLmAccountDisplay } from "./accountSnapshot.js";
export type { EditorLmAccountState, EditorLmAllowanceSnapshot } from "./accountSnapshot.js";

import { readCloudAccountBinding, redeemCloudAccount } from "./cloudAccountConnection.js";
import { parseCreditUsageWarnings, type CreditUsageWarnings } from "./creditUsageWarnings.js";
import { parseCloudBillingStatus, parseCloudStop, type CloudStopAction, type CloudBillingStatus } from "./cloudBillingStatus.js";

import { desktopSession, desktopSessionFile } from "./desktopSession.js";
import { accessTokenSubject } from "./accountIdentity.js";
import { desktopWebsiteChoice } from "../ui/windowLocale.js";

const sessionSecretKey = "editorlm.accountSession";
const refreshContentionTimeoutMs = 15_000;
const refreshRequestTimeoutMs = 12_000;

function parseAccountOAuthSession(value: unknown): AccountSession {
  const result = value as Partial<Record<"accessToken" | "refreshToken" | "expiresIn" | "userId" | "refreshKind", unknown>> | null;
  if (!result || !validSessionToken(result.accessToken) || !validSessionToken(result.refreshToken)
    || typeof result.expiresIn !== "number" || !Number.isInteger(result.expiresIn) || result.expiresIn <= 0 || result.expiresIn > 86400
    || result.refreshKind !== "account-oauth" || !validUserId(result.userId)) {
    throw Error("EditorLM received an invalid sign-in session.");
  }
  return { accessToken: result.accessToken, refreshToken: result.refreshToken, expiresAt: Date.now() + result.expiresIn * 1000,
    refreshKind: "account-oauth", userId: result.userId, ...(serviceDeployment().id ? { deploymentId: serviceDeployment().id } : {}) };
}

interface AccountSession {
  deploymentId?: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  refreshKind?: "account-oauth";
  userId?: string;
  starterSetup?: true;
}

export class EditorLmAccountService {
  private cloudConnection?: Promise<void>;
  private cloudRetryAfter = 0;
  private lastStatusError: string | undefined;
  private readonly signInState: SignInState;
  private readonly browserLinkState: BrowserLinkState;
  private workspaceSignIn?: WorkspaceSignIn;
  private workspaceSignInGeneration = 0;
  private refreshQueue: Promise<unknown> = Promise.resolve();
  private lastSnapshot?: EditorLmAllowanceSnapshot;
  private snapshotOwner?: string;
  private displayRevision = 0;
  // Invalidate open decisions on session replacement without exposing an
  // account identifier or credential to the view.
  get displaySessionRevision(): number { return this.displayRevision; }
  /** Local preference lookup only. Never request a session in response to a display change. */
  get displayPreferenceSubject(): string | undefined {
    if (!this.snapshotOwner || this.lastSnapshot?.accountStatus !== "active") return undefined;
    try { return accessTokenSubject(this.snapshotOwner); } catch { return undefined; }
  }
  private statusRequestSequence = 0;
  private desktopStatusRead?: { owner:string; request:Promise<EditorLmAllowanceSnapshot> };
  private appliedStatusSequence = 0;
  private readonly accountListeners = new Set<() => void>();
  private readonly statusRefreshListeners = new Set<() => void>();
  private readonly secretSubscription?: vscode.Disposable;

  // The Desktop broker rotates tokens for one owner. Rotation alone must not retire a pending decision.
  private readonly transcriptionSession = desktopSessionFile();
  private readonly transcriptionOwner = this.transcriptionSession ? process.env.EDITORLM_DESKTOP_OWNER : undefined;
  private transcriptionRevision = 0;
  get transcriptionAccountRevision(): number { return this.transcriptionRevision; }

  private invalidateTranscription(): void {
    this.transcriptionRevision++;
    this.cancelTranscriptions?.();
  }

  constructor(private readonly secrets: vscode.SecretStorage, private readonly cancelTranscriptions?: () => void) {
    this.signInState = new SignInState(secrets);
    this.browserLinkState = new BrowserLinkState(secrets);
    this.secretSubscription = secrets.onDidChange?.(event => {
      if (event.key === sessionSecretKey) {
        this.invalidateTranscription();
        this.workspaceSignInGeneration++;
        this.workspaceSignIn?.cancel();
        this.clearSnapshot(false);
        this.notifyAccountChange();
      }
    });
  }

  dispose(): void {
    this.invalidateTranscription();
    this.workspaceSignInGeneration++;
    this.workspaceSignIn?.cancel();
    this.secretSubscription?.dispose();
    this.accountListeners.clear();
    this.statusRefreshListeners.clear();
    this.clearSnapshot(false);
  }

  get statusError(): string | undefined {
    return this.lastStatusError;
  }

  onDidChangeAccount(listener: () => void): vscode.Disposable {
    this.accountListeners.add(listener);
    return { dispose: () => { this.accountListeners.delete(listener); } };
  }

  onDidRefreshAccountStatus(listener: () => void): vscode.Disposable {
    this.statusRefreshListeners.add(listener);
    return { dispose: () => { this.statusRefreshListeners.delete(listener); } };
  }

  private notifyAccountChange(): void {
    // A view listener must not turn a successful account read into an error.
    for (const listener of this.accountListeners) { try { listener(); } catch { /* View refresh is best-effort. */ } }
  }

  async state(): Promise<EditorLmAccountState> {
    try {
      if (!getGatewayConfiguration()) { this.clearSnapshot(); return "unconfigured"; }
    } catch { this.clearSnapshot(); return "unconfigured"; }
    await this.connectCloudAccount();
    let session = await this.readSession();
    if (!session) { this.clearSnapshot(); return "signed-out"; }
    try {
      if (session.expiresAt <= Date.now()) {
        session = await this.refreshSession(session);
      }
      const status = await this.readStatusForDisplay(session.accessToken);
      this.lastStatusError = undefined;
      return status.accountStatus;
    } catch (error) {
      if (isUnauthorizedStatusError(error)) {
        try {
          session = await this.refreshSession(session);
          const status = await this.readStatusForDisplay(session.accessToken);
          this.lastStatusError = undefined;
          return status.accountStatus;
        } catch (refreshError) {
          return this.failedState(refreshError);
        }
      }
      return this.failedState(error);
    }
  }

  private async connectCloudAccount(): Promise<void> {
    // code-server can report Desktop from its Node extension host. The
    // protected, operator-owned binding identifies the managed cloud workspace.
    if (this.cloudRetryAfter && Date.now() >= this.cloudRetryAfter) {
      this.cloudConnection = undefined;
      this.cloudRetryAfter = 0;
    }
    this.cloudConnection ??= (async () => {
      const generation = this.workspaceSignInGeneration;
      const binding = await readCloudAccountBinding();
      if (!binding || await this.secrets.get("editorlm.cloudAutoSignInDisabled")) return;
      // On a prestarted editor the website may still be publishing its one-use
      // handoff. Retry only a pending reply, releasing the session lock between attempts.
      const delays = binding.deploymentId ? [0, 400, 900, 1800, 3500] : [0];
      for (const delay of delays) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        if (generation !== this.workspaceSignInGeneration) return;
        const pending = await this.withSessionMutationLock(async () => {
          if (generation !== this.workspaceSignInGeneration || await this.readSession()) return;
          if (await this.secrets.get("editorlm.cloudAutoSignInDisabled")) return;
          const value = await redeemCloudAccount(binding);
          if (!value) return true;
          if (generation !== this.workspaceSignInGeneration) return;
          const session = parseAccountOAuthSession(value);
          const consent = (value as { usageConsent?: { schemaVersion?: unknown; localToolsAccepted?: unknown; editorLmTokenCostsAccepted?: unknown } }).usageConsent;
          if (consent?.schemaVersion === 3 && consent.localToolsAccepted === true && consent.editorLmTokenCostsAccepted === true) {
            if (!await hasUsageConsent()) await acceptUsageConsent();
            const grant = (value as { starterSetup?: { version?: unknown; project?: unknown; hosts?: unknown; userId?: unknown } }).starterSetup;
            if (binding.deploymentId && grant?.version === 1 && grant.project === "project1" && grant.userId === binding.userId
              && JSON.stringify(grant.hosts) === JSON.stringify(cloudStarterHosts)) session.starterSetup = true;
          }
          if (generation !== this.workspaceSignInGeneration) return;
          await this.secrets.store(sessionSecretKey, JSON.stringify(session));
          this.clearSnapshot();
          await this.browserLinkState.clear();
        });
        if (!pending) return;
      }
      if (binding.deploymentId) this.cloudRetryAfter = Date.now() + 15_000;
    })().catch(() => { /* Keep ordinary sign-in available; never expose credentials in errors. */ });
    await this.cloudConnection;
  }

  async approvedStarterOwner(): Promise<string | undefined> {
    const session = await this.readSession();
    return session?.deploymentId && session.starterSetup === true ? session.userId : undefined;
  }

  private async failedState(error: unknown): Promise<EditorLmAccountState> {
    const code = error instanceof Error ? error.message : "";
    this.lastStatusError = ["editorlm_account_missing", "editorlm_account_configuration_invalid", "editorlm_account_response_invalid",
      "editorlm_account_refresh_busy", "editorlm_account_refresh_timeout"].includes(code) ? code : "editorlm_account_unavailable";
    if (!await this.readSession()) { this.clearSnapshot(); return "signed-out"; }
    if (code === "editorlm_account_missing") { this.clearSnapshot(); return "missing"; }
    return "unavailable";
  }

  private clearSnapshot(notify = true): void {
    const changed = this.lastSnapshot !== undefined;
    if (this.snapshotOwner !== undefined) { this.displayRevision++; this.invalidateTranscription(); }
    this.lastSnapshot = undefined;
    this.snapshotOwner = undefined;
    if (changed && notify) this.notifyAccountChange();
  }

  async getDisplayState(): Promise<EditorLmAccountDisplay> {
    const state = await this.state();
    const current = await this.readSession();
    // Memory-only, credential-bound display cache. No balance from a different
    // account can survive sign-out/replacement or be used as authorization.
    const snapshot = current?.accessToken === this.snapshotOwner && this.lastSnapshot ? { ...this.lastSnapshot } : undefined;
    return { state, snapshot, stale: Boolean(snapshot && (state === "unavailable" || Date.parse(snapshot.expiresAt) <= Date.now())) };
  }

  async startWebsiteSignIn(locale = "en"): Promise<void> {
    requireGatewayConfiguration();
    if (desktopSessionFile()) { await this.readSession(); this.notifyAccountChange(); return; }
    if (await readCloudAccountBinding()) {
      await this.secrets.delete("editorlm.cloudAutoSignInDisabled");
      this.cloudConnection = undefined;
      await this.connectCloudAccount();
      if (await this.readSession()) { this.notifyAccountChange(); return; }
      // Re-enter the fixed website route; its verified identity selects the workspace.
      if (!await vscode.env.openExternal(vscode.Uri.parse(accountWebOrigin() + "/cloud"))) {
        throw Error("EditorLM could not open the sign-in website. Try again.");
      }
      return;
    }
    if (vscode.env.uiKind === 2 /* vscode.UIKind.Web; extension host still runs Node on the server */) {
      const generation = ++this.workspaceSignInGeneration;
      await this.waitForAccountWeb(locale);
      if (generation !== this.workspaceSignInGeneration) throw Error("editorlm_workspace_sign_in_cancelled");
      this.workspaceSignIn ??= new WorkspaceSignIn({
        request: (path, body, signal) => {
          const options = transportOptions(15_000);
          return fetch(`${accountWebOrigin()}/api/workspace/${path}`, {
            ...options, method: "POST", signal: AbortSignal.any([signal, options.signal!]),
            headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
          });
        },
        open: async (value, state) => vscode.env.openExternal(vscode.Uri.parse(requireWebsiteSignInUrl(value, state))),
        accept: async (value, current) => {
          const session = parseAccountOAuthSession(value);
          await this.withSessionMutationLock(async () => {
            if (!current()) return;
            await this.secrets.store(sessionSecretKey, JSON.stringify(session));
            this.clearSnapshot();
            await this.browserLinkState.clear();
          });
          this.notifyAccountChange();
        },
        opened: code => { void vscode.window.showInformationMessage(`Confirm browser workspace ${code} on the EditorLM website. Keep this editor open.`); },
        failed: () => { void vscode.window.showWarningMessage("EditorLM sign-in did not finish. Choose Sign in again in this editor."); },
      });
      return this.workspaceSignIn.start(locale);
    }
    // Preserve query separators supplied by VS Code; the strict validator below
    // still permits only our fixed callback and a single numeric window ID.
    const callbackUri = requireDesktopCallback((await vscode.env.asExternalUri(
      vscode.Uri.parse("vscode://editorlm.editorlm/auth-callback"))).toString(true));
    await this.waitForAccountWeb(locale);
    const waitMessage = locale === "he" ? "המשך בדפדפן שנפתח, או המתן דקה לפני כניסה חדשה."
      : "Continue in the browser, or wait one minute before starting again.";
    const pending = await this.withSessionMutationLock(() => this.signInState.start(callbackUri)).catch(error => {
      if (error instanceof Error && error.message === "editorlm_sign_in_resend_wait") throw new Error(waitMessage);
      throw error;
    });
    const origin = accountWebOrigin();
    const response = await fetch(`${origin}/api/desktop/start`, {
      method: "POST", ...transportOptions(15_000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...pending, callback_uri: callbackUri, locale: locale === "he" ? "he" : "en" }),
    });
    if (response.status === 429) throw new Error(locale === "he" ? "המתן דקה לפני כניסה חדשה."
      : "Wait one minute before starting sign-in again.");
    if (!response.ok) {
      throw new Error("EditorLM could not start website sign-in. Try again later.");
    }
    const result = await boundedJson(response, 8192) as { url?: unknown };
    const url = requireWebsiteSignInUrl(result.url, pending.state);
    if (!await vscode.env.openExternal(vscode.Uri.parse(url))) throw new Error("EditorLM could not open the sign-in website. Try again.");
  }

  /** Returns a current EditorLM token only for the narrow hosted gateway client. */
  async getActiveAccessToken(forceRefresh = false): Promise<string> {
    requireGatewayConfiguration();
    let session = await this.readSession();
    if (!session) {
      throw new Error("Sign in to EditorLM to continue.");
    }
    // The gateway authenticates the token and atomically checks active account
    // status and allowance. Avoid a redundant account-status request here.
    if (forceRefresh || session.expiresAt <= Date.now() + 30_000) {
      session = await this.refreshSession(session);
    }
    return session.accessToken;
  }

  // Check the broker and token subject again at each request boundary, including PUT after admission.
  async getTranscriptionAccessToken(forceRefresh = false): Promise<string> {
    if (!this.transcriptionSession && !process.env.EDITORLM_DESKTOP_SESSION_FILE)
      return this.getActiveAccessToken(forceRefresh);
    const revision = this.transcriptionRevision;
    if (!this.transcriptionOwner || !this.transcriptionSession || this.transcriptionSession !== desktopSessionFile() ||
        !protectedAccountConfiguration()) throw Error("editorlm_account_unavailable");
    const token = await this.getActiveAccessToken(forceRefresh);
    await this.requireTranscriptionOwner(revision, token);
    return token;
  }

  private async requireTranscriptionOwner(revision: number, token?: string): Promise<void> {
    const session = await this.readDesktopSession("session");
    if (revision !== this.transcriptionRevision || this.transcriptionSession !== desktopSessionFile() ||
        !this.transcriptionOwner || session?.userId !== this.transcriptionOwner ||
        process.env.EDITORLM_DESKTOP_OWNER !== this.transcriptionOwner || session.expiresAt <= Date.now() ||
        token !== undefined && session.accessToken !== token || accessTokenSubject(session.accessToken) !== this.transcriptionOwner)
      throw Error("editorlm_account_changed");
  }

  /** Only the extension host's modal can make a decision. No public command accepts an approval flag. */
  async reviewTranscriptionConsent(provider: TranscriptionProviderId, signal: AbortSignal, current: () => boolean,
    sourceCurrent: () => Promise<boolean>, ask: () => Promise<boolean>): Promise<boolean> {
    const config = protectedAccountConfiguration();
    const revision = this.transcriptionRevision;
    if (!config || !isTranscriptionProvider(provider) || !this.transcriptionSession || !desktopSessionFile()) return false;
    const valid = () => !signal.aborted && revision === this.transcriptionRevision && current();
    const call = async (policy?: string): Promise<Record<string, unknown>> => {
      const rpc = policy ? "accept_editorlm_transcription_consent" : "get_editorlm_transcription_status";
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!valid()) throw Error("editorlm_account_changed");
        const token = await this.getTranscriptionAccessToken(attempt === 1);
        if (!valid()) throw Error("editorlm_account_changed");
        const options = transportOptions(15_000);
        const response = await fetch(`${config.url}/rest/v1/rpc/${rpc}`, {
          method: "POST", ...options, signal: AbortSignal.any([signal, options.signal!]),
          headers: { apikey: config.publishableKey, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: policy ? JSON.stringify({ p_provider: provider, p_policy: policy }) : "{}",
        });
        if (!response.ok) {
          await response.body?.cancel();
          // Only the read is safe to replay on token expiry. Never replay an uncertain grant.
          if (!policy && !attempt && response.status === 401) continue;
          throw Error("editorlm_account_unavailable");
        }
        const value = await boundedJson(response, 16384);
        if (!valid() || !value || typeof value !== "object") throw Error("editorlm_account_response_invalid");
        return value as Record<string, unknown>;
      }
      throw Error("editorlm_account_unavailable");
    };
    const status = async () => {
      const data = await call();
      const item = (data.providers as Record<string, Record<string, unknown>> | undefined)?.[provider];
      if (data.balanceUnit !== "microcredits" || item?.enabled !== true || typeof item.consented !== "boolean" ||
          typeof item.policy !== "string" || !new RegExp(`^audio-v1:${provider}:[1-9][0-9]{0,9}$`).test(item.policy))
        throw Error("editorlm_account_response_invalid");
      return { policy: item.policy, consented: item.consented };
    };
    const active = async () => {
      if (!valid()) return false;
      const snapshot = await this.getAllowanceSnapshot();
      return snapshot.accountStatus === "active" && snapshot.desktopEdition === true && valid();
    };
    if (!await active()) return false;
    const first = await status();
    if (!valid() || !await sourceCurrent() || !valid()) return false;
    await this.requireTranscriptionOwner(revision);
    if (!valid()) return false;
    if (first.consented) return true;
    if (await ask() !== true || !await active()) return false;
    const latest = await status();
    if (latest.policy !== first.policy || !valid() || !await sourceCurrent() || !valid()) return false;
    if (!latest.consented) {
      const result = await call(latest.policy);
      if (result.accepted !== true || result.provider !== provider || result.policy !== latest.policy) return false;
    }
    const confirmed = await status();
    if (!confirmed.consented || confirmed.policy !== first.policy || !await active() || !await sourceCurrent()) return false;
    await this.requireTranscriptionOwner(revision);
    return valid();
  }

  async getAllowanceSnapshot(): Promise<EditorLmAllowanceSnapshot> {
    let accessToken = await this.getActiveAccessToken();
    try {
      return await this.accountStatus(accessToken);
    } catch (error) {
      if (!isUnauthorizedStatusError(error)) throw error;
      accessToken = await this.getActiveAccessToken(true);
      return this.accountStatus(accessToken);
    }
  }

  async isCurrentCreditWarningScope(scope: string): Promise<boolean> {
    const deployment = serviceDeployment(), session = await this.readSession();
    return deployment.ledgerUnit === "microcredits" && !!deployment.id && !!session?.userId
      && session.deploymentId === deployment.id && scope === JSON.stringify([deployment.id, session.userId]);
  }

  async getCreditUsageWarnings(): Promise<{ scope: string; value: CreditUsageWarnings } | undefined> {
    const deployment = serviceDeployment();
    if (deployment.ledgerUnit !== "microcredits" || !deployment.id) return undefined;
    const configuration = requireGatewayConfiguration();
    let token = await this.getActiveAccessToken();
    for (let attempt = 0; attempt < 2; attempt++) {
      const session = await this.readSession();
      if (!session?.userId || session.accessToken !== token || session.deploymentId !== deployment.id)
        throw Error("editorlm_account_changed");
      const response = await fetch(`${configuration.url}/rest/v1/rpc/get_current_editorlm_credit_usage_warnings`, {
        method: "POST", ...transportOptions(), headers: { apikey: configuration.publishableKey,
          Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: "{}",
      });
      if (response.status === 401 && attempt === 0) {
        await response.body?.cancel();
        token = await this.getActiveAccessToken(true); continue;
      }
      if (!response.ok) { await response.body?.cancel(); throw Error("editorlm_account_unavailable"); }
      const value = parseCreditUsageWarnings(await boundedJson(response, 16384));
      const current = await this.readSession();
      if (current?.accessToken !== token || current?.userId !== session.userId || current?.deploymentId !== deployment.id)
        throw Error("editorlm_account_changed");
      return { scope: JSON.stringify([deployment.id, session.userId]), value };
    }
    throw Error("editorlm_account_unavailable");
  }

  async getCloudBillingStatus(): Promise<{ scope: string; value: CloudBillingStatus } | undefined> {
    return this.ownerControllerCall("billing-status", parseCloudBillingStatus);
  }

  async requestCloudStop(expectedScope: string): Promise<{ scope: string; value: CloudStopAction } | undefined> {
    if (!expectedScope) throw Error("editorlm_account_changed");
    return this.ownerControllerCall("owner-stop", parseCloudStop, expectedScope);
  }

  private async ownerControllerCall<T>(route: "billing-status" | "owner-stop", parse: (value: unknown, owner: string) => T,
    expectedScope?: string): Promise<{ scope: string; value: T } | undefined> {
    const deployment = serviceDeployment();
    if (deployment.name !== "credits-new-azure" || !deployment.id) return undefined;
    let token = await this.getActiveAccessToken(), owner: string | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      const session = await this.readSession();
      if (!session?.userId || session.accessToken !== token || session.deploymentId !== deployment.id
        || owner !== undefined && owner !== session.userId) throw Error("editorlm_account_changed");
      owner = session.userId;
      if (expectedScope !== undefined && expectedScope !== JSON.stringify([deployment.id, owner])) throw Error("editorlm_account_changed");
      // This protected deployment is assigned to the dedicated controller;
      // project settings and server replies cannot choose a bearer destination.
      const response = await fetch("https://test-cloud.editorlm.com/api/editorlm/workspace/" + route, {
        method: "POST", ...transportOptions(35_000), headers: {
          Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Cache-Control": "no-store" }, body: "{}",
      });
      if (response.status === 401 && attempt === 0) {
        await response.body?.cancel(); token = await this.getActiveAccessToken(true); continue;
      }
      if (!response.ok) { await response.body?.cancel(); throw Error("editorlm_account_unavailable"); }
      const value = parse(await boundedJson(response, 4096), owner);
      const current = await this.readSession();
      if (current?.accessToken !== token || current.userId !== owner || current.deploymentId !== deployment.id)
        throw Error("editorlm_account_changed");
      return { scope: JSON.stringify([deployment.id, owner]), value };
    }
    throw Error("editorlm_account_unavailable");
  }

  async completePasswordlessSignIn(uri: vscode.Uri): Promise<EditorLmAccountState> {
    requireGatewayConfiguration();
    await this.withSessionMutationLock(async () => {
      const session = await this.signInState.consume(uri, async proof => {
        const origin = accountWebOrigin();
        const response = await fetch(`${origin}/api/desktop/redeem`, {
          method: "POST", ...transportOptions(15_000), headers: { "Content-Type": "application/json" }, body: JSON.stringify(proof),
        });
        if (!response.ok) throw new Error("EditorLM sign-in could not finish. Choose Sign in again in this EditorLM window.");
        return parseAccountOAuthSession(await boundedJson(response, 65536));
      });
      await this.secrets.store(sessionSecretKey, JSON.stringify(session));
      this.clearSnapshot();
      await this.browserLinkState.clear();
    });
    return this.state();
  }

  async signOut(): Promise<void> {
    this.invalidateTranscription();
    if (desktopSessionFile()) await desktopSession("sign-out");
    this.workspaceSignInGeneration++;
    if (vscode.env?.uiKind === 2 || await readCloudAccountBinding().catch(() => true))
      await this.secrets.store("editorlm.cloudAutoSignInDisabled", "true");
    this.workspaceSignIn?.cancel();
    await this.withSessionMutationLock(() => Promise.all([this.secrets.delete(sessionSecretKey), this.signInState.clear(), this.browserLinkState.clear()]));
    this.lastStatusError = undefined;
    this.clearSnapshot();
  }

  async startBrowserLink(target: "account" | "admin" | "office" = "account", locale = "en"): Promise<string> {
    if (desktopSessionFile()) {
      await this.getActiveAccessToken();
      const url = accountWebOrigin() + ({ account: "/account", admin: "/admin", office: "/account/office" } as const)[target];
      const choice = target === "account" ? desktopWebsiteChoice() : undefined;
      return choice ? url + "#ui_lang=" + choice : url;
    }
    await this.getActiveAccessToken(); // Do not create pending state when signed out.
    await this.waitForAccountWeb(locale);
    await this.getActiveAccessToken(); // Sign-out may have happened during a cold start.
    const pending = await this.withSessionMutationLock(() => this.browserLinkState.start(target));
    const result = await this.browserRequest("start", { ...pending, target, locale: locale === "he" ? "he" : "en" });
    if (typeof result.url !== "string") throw Error("editorlm_browser_link_invalid");
    let url: URL;
    try { url = new URL(result.url); } catch { throw Error("editorlm_browser_link_invalid"); }
    if (url.origin !== accountWebOrigin() || url.pathname !== "/auth/browser" || url.hash || url.username || url.password
      || url.searchParams.getAll("state").length !== 1 || url.searchParams.get("state") !== pending.state
      || url.searchParams.getAll("code").length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get("code") ?? "")
      || [...url.searchParams.keys()].some(name => name !== "state" && name !== "code")) throw Error("editorlm_browser_link_invalid");
    return url.href;
  }

  async completeBrowserLink(uri: vscode.Uri,
    ask: (details: { number: string; email: string; locale: "en" | "he" }) => Promise<boolean>): Promise<boolean> {
    const pending = await this.withSessionMutationLock(() => this.browserLinkState.consume(uri));
    const { target, ...proof } = pending;
    const details = await this.browserRequest("inspect", proof);
    if (typeof details.number !== "string" || !/^[0-9]{6}$/.test(details.number)
      || typeof details.email !== "string" || details.email.length > 254 || /[\x00-\x1f\x7f]/.test(details.email)
      || details.target !== target || (details.locale !== "en" && details.locale !== "he")) throw Error("editorlm_browser_link_invalid");
    // Never hold refresh/sign-out ownership while waiting for the user. The
    // server binds both inspect and confirm to the original verified account.
    const approved = await ask({ number: details.number, email: details.email, locale: details.locale });
    const result = await this.browserRequest("confirm", { ...proof, approved });
    if (result.status !== (approved ? "approved" : "cancelled")) throw Error("editorlm_browser_link_invalid");
    return approved;
  }

  private async waitForAccountWeb(locale: string): Promise<void> {
    // The approved Free host may be asleep. Wait only for an explicit sign-in /
    // My Account action, before creating expiring proof or taking session locks.
    // This public read sends no account data; it is not an idle keep-alive job,
    // and never retries a mutation whose outcome might be uncertain.
    const origin = accountWebOrigin();
    try {
      const response = await fetch(`${origin}/healthz`, {
        method: "GET", ...transportOptions(90_000), credentials: "omit", headers: { "Cache-Control": "no-store" },
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw Error("account_web_not_ready");
      }
      const result = await boundedJson(response, 4096) as { status?: unknown; service?: unknown } | null;
      if (!result || result.status !== "ok" || result.service !== "editorlm-account") throw Error("account_web_not_ready");
    } catch {
      throw Error(locale === "he" ? "לא ניתן להתחבר ל־EditorLM כרגע. נסה שוב בעוד דקה."
        : "EditorLM could not connect. Try again in a minute.");
    }
  }

  private async browserRequest(action: "start" | "inspect" | "confirm", values: object): Promise<Record<string, unknown>> {
    const origin = accountWebOrigin();
    const send = async (refresh: boolean) => fetch(`${origin}/api/browser/${action}`, {
      method: "POST", ...transportOptions(action === "confirm" ? 60_000 : 15_000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await this.getActiveAccessToken(refresh)}` },
      body: JSON.stringify(values),
    });
    let response = await send(false);
    if (response.status === 401) response = await send(true);
    if (!response.ok) throw Error(response.status === 429 ? "editorlm_browser_link_wait" : "editorlm_browser_link_invalid");
    const result = await boundedJson(response, 8192);
    if (!result || typeof result !== "object" || Array.isArray(result)) throw Error("editorlm_browser_link_invalid");
    return result as Record<string, unknown>;
  }

  /** All session writers share refresh ownership, including other windows. */
  private async withSessionMutationLock<T>(action: () => Promise<T>): Promise<T> {
    const stateRoot = join(editorLmApplicationDataRoot(), "EditorLM", "state");
    await fs.mkdir(stateRoot, { recursive: true });
    const lockPath = join(stateRoot, "account-refresh.lock");
    const deadline = Date.now() + refreshContentionTimeoutMs;
    while (true) {
      try {
        const lock = await acquireOwnedFileLock(lockPath, "account-refresh");
        try { return await action(); } finally { await lock.release(); }
      } catch (error) {
        if (!accountLockBusy(error, lockPath)) throw error;
        if (Date.now() >= deadline) throw new Error("editorlm_account_refresh_busy");
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
  }

  // A newly opened window requests the same status for the panel, setup and
  // consent. Share only overlapping reads by that exact desktop session. The
  // allowance check before billable work still requests a fresh snapshot.
  private readStatusForDisplay(owner: string): Promise<EditorLmAllowanceSnapshot> {
    if (!desktopSessionFile()) return this.accountStatus(owner);
    if (this.desktopStatusRead?.owner === owner) return this.desktopStatusRead.request;
    const request = this.accountStatus(owner).finally(() => {
      if (this.desktopStatusRead?.request === request) this.desktopStatusRead = undefined;
    });
    this.desktopStatusRead = {owner, request};
    return request;
  }

  private async accountStatus(accessToken: string): Promise<EditorLmAllowanceSnapshot> {
    const configuration = requireGatewayConfiguration();
    const requestSequence = ++this.statusRequestSequence;
    const startedAt = Date.now();
    const unit = serviceDeployment().ledgerUnit;
    const rpc = unit === "microcredits" ? "get_current_editorlm_credit_billing" : "get_current_editorlm_billing_v2";
    const response = await fetch(`${configuration.url}/rest/v1/rpc/${rpc}`, {
      method: "POST", ...transportOptions(),
      headers: {
        apikey: configuration.publishableKey,
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    if (!response.ok) {
      if (response.status === 401) throw Error("editorlm_account_unauthorized");
      const detail = await boundedJson(response, 8192).catch(() => ({})) as { message?: unknown };
      const code = detail?.message === "account_not_found" ? "editorlm_account_missing"
        : detail?.message === "account_configuration_invalid" ? "editorlm_account_configuration_invalid" : "editorlm_account_unavailable";
      throw Error(code);
    }
    const values = await boundedJson(response, 16384), receivedAt = Date.now();
    const snapshot = parseBillingSnapshot(values, receivedAt, Math.max(0, receivedAt - startedAt), unit);
    const current = await this.readSession();
    if (current?.accessToken !== accessToken) throw Error("editorlm_account_changed");
    if (requestSequence < this.appliedStatusSequence && this.lastSnapshot && this.snapshotOwner === accessToken) return { ...this.lastSnapshot };
    const previous = this.lastSnapshot;
    const changed = this.snapshotOwner !== accessToken || !previous || snapshot.accountStatus !== previous.accountStatus
      || snapshot.balanceUnit !== previous.balanceUnit || snapshotUnits(snapshot, "allowance") !== snapshotUnits(previous, "allowance") || snapshotUnits(snapshot, "used") !== snapshotUnits(previous, "used")
      || snapshotUnits(snapshot, "reserved") !== snapshotUnits(previous, "reserved") || snapshot.planName !== previous.planName
      || snapshot.planStatus !== previous.planStatus || snapshot.planEndsAt !== previous.planEndsAt
      || snapshot.planActive !== previous.planActive || snapshot.managedSkillsAllowed !== previous.managedSkillsAllowed
      || snapshot.unmeteredAccess !== previous.unmeteredAccess || snapshot.desktopEdition !== previous.desktopEdition;
    if (snapshot.accountStatus !== "active" || this.transcriptionSession && !snapshot.desktopEdition)
      this.invalidateTranscription();
    this.lastSnapshot = snapshot;
    if (this.snapshotOwner !== accessToken) this.displayRevision++;
    this.snapshotOwner = accessToken;
    this.appliedStatusSequence = requestSequence;
    if (changed) this.notifyAccountChange();
    else for (const listener of this.statusRefreshListeners) { try { listener(); } catch { /* Maintenance wake is best-effort. */ } }
    return { ...snapshot };
  }

  private refreshSession(session: AccountSession): Promise<AccountSession> {
    if (desktopSessionFile()) return this.readDesktopSession("refresh").then(value => {
      if (!value) throw Error("EditorLM sign-in expired.");
      return value;
    });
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
        if (!accountLockBusy(error, lockPath)) throw error;
        if (Date.now() >= deadline) throw new Error("editorlm_account_refresh_busy");
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
  }

  private async performRefresh(session: AccountSession, timeoutMs = refreshRequestTimeoutMs): Promise<AccountSession> {
    const configuration = requireGatewayConfiguration();
    const oauth = session.refreshKind === "account-oauth";
    const { response, values: payload } = await accountRefreshResponse(
      oauth ? `${accountWebOrigin()}/api/desktop/refresh`
        : `${configuration.url}/auth/v1/token?grant_type=refresh_token`,
      oauth ? { "Content-Type": "application/json" } : { apikey: configuration.publishableKey, "Content-Type": "application/json" },
      JSON.stringify({ refresh_token: session.refreshToken, ...(oauth ? { user_id: session.userId } : {}) }), timeoutMs);
    if (!response.ok) {
      // An HTTP status alone does not prove the user's session was revoked:
      // a bad deployment/API key can also produce 400/401 responses.
      const code = payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as { error_code?: unknown }).error_code : undefined;
      if ([400, 401, 403].includes(response.status) && typeof code === "string"
        && ["refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired", "user_banned"].includes(code)) {
        const current = await this.readSession();
        if (current?.refreshToken === session.refreshToken) await this.secrets.delete(sessionSecretKey);
        throw new Error("EditorLM sign-in expired. Sign in again to continue.");
      }
      throw new Error(`EditorLM could not renew the sign-in session (${response.status}). Retry later.`);
    }
    const values = payload && typeof payload === "object" && !Array.isArray(payload)
      ? payload as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown } : {};
    const accessToken = typeof values.access_token === "string" ? values.access_token : undefined;
    const refreshToken = typeof values.refresh_token === "string" ? values.refresh_token : undefined;
    const expiresIn = values.expires_in;
    if (!validSessionToken(accessToken) || !validSessionToken(refreshToken)
      || typeof expiresIn !== "number" || !Number.isInteger(expiresIn) || expiresIn <= 0 || expiresIn > 86400) {
      throw new Error("EditorLM received an invalid refreshed sign-in session.");
    }
    const refreshed = { accessToken, refreshToken, expiresAt: Date.now() + expiresIn * 1000,
      ...(oauth ? { refreshKind: "account-oauth" as const, userId: session.userId } : {}),
      ...(oauth && session.starterSetup === true ? { starterSetup: true as const } : {}),
      ...(session.deploymentId ? { deploymentId: session.deploymentId } : {}) } satisfies AccountSession;
    // Sign-out or a completed sign-in may have replaced this session while the
    // network request was running. Never restore or overwrite that newer state.
    const current = await this.readSession();
    if (!current) throw new Error("EditorLM sign-in expired. Sign in again to continue.");
    if (current.refreshToken !== session.refreshToken) return current;
    await this.secrets.store(sessionSecretKey, JSON.stringify(refreshed));
    return refreshed;
  }

  /** Local display label only; never use decoded claims to authorize an action. */
  async getSignedInEmail(): Promise<string | undefined> {
    try {
      const session = await this.readSession();
      const parts = session?.accessToken.split(".");
      if (parts?.length !== 3) return undefined;
      const email: unknown = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"))?.email;
      return typeof email === "string" && email.length <= 254
        && /^[^\s@\x00-\x1f\x7f]+@[^\s@\x00-\x1f\x7f]+$/.test(email) ? email : undefined;
    } catch { return undefined; }
  }

  private async readDesktopSession(action: "session" | "refresh"): Promise<AccountSession | undefined> {
    const session = await desktopSession(action);
    // The native broker retains the refresh credential. All refresh requests
    // in this edition go through the broker.
    return session && { ...session, refreshToken: "", deploymentId: serviceDeployment().id };
  }

  private async readSession(): Promise<AccountSession | undefined> {
    if (desktopSessionFile()) return this.readDesktopSession("session");
    const raw = await readAccountSession(() => this.secrets.get(sessionSecretKey));
    if (!raw) return undefined;
    try {
      const session = JSON.parse(raw) as AccountSession;
      if (session.deploymentId !== serviceDeployment().id) return undefined;
      const binding = await readCloudAccountBinding();
      if (binding && session?.userId !== binding.userId) return undefined;
      return session && validSessionToken(session.accessToken) && validSessionToken(session.refreshToken)
        && Number.isFinite(session.expiresAt) && session.expiresAt > 0
        && (session.refreshKind === undefined && session.userId === undefined
          || session.refreshKind === "account-oauth" && validUserId(session.userId)) ? session : undefined;
    } catch {
      return undefined;
    }
  }
}

// A competing window may release its lock between read and stat. Retry the
// bounded ownership loop, never the refresh request without owning the lock.
function accountLockBusy(error: unknown, lockPath: string): boolean {
  const failure = error as NodeJS.ErrnoException;
  return error instanceof Error && error.message === "editorlm_registration_busy"
    || failure?.code === "ENOENT" && failure.syscall === "stat"
      && (failure.path === lockPath || failure.path === `${lockPath}.recovery`);
}

function validSessionToken(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 16384 && !/\s/.test(value);
}

function validUserId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
}

export function requireWebsiteSignInUrl(value: unknown, state: string): string {
  if (typeof value !== "string") throw Error("editorlm_sign_in_response_invalid");
  let url: URL;
  try { url = new URL(value); } catch { throw Error("editorlm_sign_in_response_invalid"); }
  if (url.origin !== accountWebOrigin() || url.pathname !== "/auth/connect" || url.username || url.password || url.hash
    || url.searchParams.getAll("state").length !== 1 || url.searchParams.get("state") !== state
    || url.searchParams.getAll("code").length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get("code") ?? "")
    || [...url.searchParams.keys()].some(key => key !== "state" && key !== "code")) throw Error("editorlm_sign_in_response_invalid");
  return url.href;
}

function isUnauthorizedStatusError(error: unknown): boolean {
  return error instanceof Error && error.message === "editorlm_account_unauthorized";
}

function getGatewayConfiguration(): { url: string; publishableKey: string } | undefined {
  const operator = protectedAccountConfiguration();
  if (operator) return operator;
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
