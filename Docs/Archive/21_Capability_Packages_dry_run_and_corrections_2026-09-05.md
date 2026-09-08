> **Archived on 2026-09-06.** Historical sections removed from [Stage 21 — Capability Packages and Agent Selection](../Implementation/21_Capability_Packages_and_Agent_Selection.md) when it became a current-state description: the pre-release gate list at the 1.4.3 checkpoint, the chronological dry run of 2026-09-05, the corrections found during implementation review, and the review note. The remaining installed-host gates now live in [Release Readiness](../Operations/Release_Readiness.md) item 7. Read-only history.

# Stage 21 — Dry run, corrections and gates at the 1.4.3 checkpoint (2026-09-05)

## Remaining release work

### Release gates that are not code

1. **Packaging passed.** Matching 1.4.3 VSIX/EXE files are built; tests, PowerShell parsing, package exclusions and isolated VSIX loading pass. This is packaging evidence, not installed-host verification.
2. **Coordinated deployment.** The database replacement is verified. Deploy the context-aware managed service, account service, Edge gateway and new Windows client together; do not replay the historical transport migration. The current automatic controller needs an approved compatible baseline before activation.
3. **Supabase account-web configuration.** Complete the confidential OAuth client, account HTTPS domain and the distinct email/OAuth redirects in [Fresh Database Deployment](../Accounts_and_Billing/07_Fresh_Database_Deployment.md). The old direct VS Code email callback is replaced, not extended with wildcard rules. Verify actual email PKCE and desktop/browser round trips before the trial.
4. **Installed-host evaluation on Windows,** in an isolated profile using a dedicated clean test project and safely prepared registration state: Codex-only, Claude-only and both; native trust and sign-in; MCP connection through `/mcp`; exactly-once skill discovery per host — including whether the installed Claude Code also reads `AGENTS.md` in a both-host project; custom user-skill discovery; mid-session activation and reload; live optional-entitlement withdrawal and restoration; French scanned-source OCR; interruption recovery; VS Code update and uninstall hook ordering against the stable-identity inventory; two simultaneous project windows.
5. **Native visual/accessibility review** of the wizard in English and Hebrew RTL, keyboard-only and high-contrast VS Code themes, including the scan-language disclosure. The local Chrome preview passed English, Hebrew, 390-pixel narrow-layout and basic keyboard-focus checks; it does not replace this installed-host gate.
6. **macOS** remains deferred; its release matrix is retained for future work and is not a current gate.

## Chronological dry run — 2026-09-05

Executed local production logic with simulated external boundaries, not a real installation. Fixtures use temporary projects, in-memory secrets, simulated account responses and host readiness; no real emails, downloads, account changes, package publication or machine registrations were performed. Existing tests cover the failure branches alongside the new chronological scenarios.

| Order | Stage and verification | Result / boundary |
| --- | --- | --- |
| 1 | Installer acknowledgements, runtime/bootstrap ordering and activation request | Source review plus existing consent/bootstrap tests. Actual runtime downloads and EXE launch remain untested here. |
| 2 | Base-extension verification before account or agent selection | Executed the actual PowerShell verification loop extracted by its parser. No-agent, Codex-only, Claude-only and both inventories pass; a missing Office, Print or EditorLM extension fails. Bootstrap no longer requires Codex. |
| 3 | Signed out → email request → one-time callback → pending → active → temporary outage/recovery → sign out | Executed compiled account-service code with fake HTTP/SecretStorage. Sending an email does not sign in; replay is rejected; temporary outage preserves the session; sign-out clears it. Real email delivery and redirect allowlist remain release gates. |
| 4 | Language and agent choices before folder selection | Real webview-script tests plus account-bound draft tests cover persistence, cancelled folder selection, account switch and expiry. At least one host is required; English/Hebrew OCR remain distinct from output language. |
| 5 | Catalog, inline confirmation, authorization, signed resolution and local application | Existing service/manager tests cover cancellation without project effects, signatures/hashes, rejected authorization, rollback, retries and interruption. No real package download was made. |
| 6 | Core setup with Codex only, Claude only, or both | Executed actual service/manager code with published signed core/provider metadata and temporary projects. Verified independent host stubs and bundled OCR defaults. Native extension-install adapters are simulated. |
| 7 | Native MCP registration and host approval | Local configuration/ownership/runtime tests cover Codex and Claude entries, conflicts, cleanup and readiness records. Actual VS Code trust, agent sign-in and `/mcp` approval still need an installed-host trial. |
| 8 | Restart → readiness → completion | Recreated the service from disk state; completion is refused before connection and until every selected host is ready. Completion clears pending state; resume does not reinstall either host. Partial-provider failures cover retry or explicit deselection while preserving a ready host. |
| 9 | Later optional packages, OCR and user skills | Existing tests cover optional skill activation/disable, entitlement withdrawal/restoration, OCR integrity/idempotency/default preservation and independent user-skill stubs. Live entitlement enforcement and real-image French OCR remain release gates. |
| 10 | Expired account session and contention during continued use | Compiled account-service simulation waits 14 seconds before lock acquisition and verifies a full 12-second request allowance. Also covers sibling token rotation, 15-second busy failure, unchanged credentials on failure and lock release after a request error. |

All executed scenarios pass after the two source corrections below. This establishes local control-flow behavior, not an end-to-end installed release; the remaining live/native gates above are unchanged.

## Additional corrections identified during implementation review — 2026-09-05

These corrections were identified beyond the submitted review comments and are implemented in source:

- Refresh timeout handling now covers the complete HTTP response, including a stalled body after headers, for success and error responses. A regression test exercises both cases. The default refresh timeout is also 12 seconds, and refresh failures do not interpolate raw server error text.
- Known plain-error codes retain their identity and fixed recovery guidance through the bridge and MCP public-error boundary; arbitrary exception text remains hidden. This covers registration contention, refresh contention/timeouts and damaged project state.
- Asset rollback and cleanup validate receipt and backup ancestors against symlinks/junctions as well as validating the exact UUID backup path. A redirected backup directory cannot cause cleanup of the external target; a regression test verifies preservation.
- Invalid registration inventory guidance preserves ownership records instead of recommending blind deletion, which could strand existing MCP registrations.
- Optional-skill tests now exercise entitlement withdrawal and restoration on the same installed package, verifying that withdrawal denies use without deleting project state or the signed envelope.

- The reviewed late-lock-winner defect is corrected: refresh request time is independent of lock-wait time, with behavioral coverage for delayed ownership, rotation, timeout and release.
- The chronological installer review found an additional blocker not in the submitted comment: Windows bootstrap still verified `openai.chatgpt` before the user had chosen an agent. Its verification now requires only the generic installed extensions; capability setup remains responsible for installing and verifying the selected agent(s). An executable PowerShell-loop simulation guards this ordering.

## Review note — 2026-09-05, documents and dry run (Claude)

The dry-run table matches the code it describes: the Windows bootstrap verification loop now requires only the Office, Print and EditorLM extensions, and the late-lock winner receives the full 12-second request budget. Two items remain outside the UI simplification; neither affects the dry-run results. The stale installer step describing an automatically opened Codex sidebar has been corrected.

1. **Dead Codex-sidebar path in the extension** (`extension.ts` `openCodexSidebar`, `integrations/codexSidebar.ts` `ensureCodexSidebar`). Nothing calls it any more — the installer-activation handler opens the welcome view only — so it is unreachable code that still executes `chatgpt.openSidebar` and shows "Codex was installed and opened in the sidebar" if ever wired back. Remove it, or route it through the provider adapter so it can run only for a project that selected Codex.
2. **`Docs/Repository_Context.md` line 25 still calls A0H the repair of a live defect.** The missing skill-entitlement provisioning was fixed by the applied capability migration `202609040001` (this plan, "Database and entitlements"); A0H is now the billing-track owner of the provisioning model, not an open live defect. Reword it, and check the same statement in `Docs/Accounts_and_Billing/01_Overview.md`.
