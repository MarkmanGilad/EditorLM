> Archived on 2026-10-08. Historical document; the Project Book describes current behavior. Status wording below records the state when written and does not assert later acceptance.

# Windows Installer Repair Plan — progress, window order, Trust and sign-in

Status: **partially implemented; remaining native acceptance and unreconciled repair items stay open.** Agent-setup fixes (§4.6) shipped in 2.5.16; estimated phase-weighted progress (D5) and Hyper-V helpers shipped in 2.5.20. The original findings below describe the 2.5.13 baseline, not a claim that every defect persists. See Project Book chapters 8 and 11 for delivered behavior. Clean-install timing calibration and the remaining window/Trust/UAC scenarios require their own acceptance evidence. Scope: Windows installer (`installer/EditorLM.iss`, `installer/Install-EditorLM.ps1`, `installer/Install-Progress.ps1`) plus the minimum shared extension code it depends on. macOS installer redesign is out of scope; shared extension changes must preserve its flow. Release packaging and verification still cover both platforms at the same version. Conditional sign-in text changes also touch the existing account website; deployment is a separate action. No migrations are in scope.

Baseline reviewed: source `2.5.13` (commit `c29f3a2f`), 23 September 2026. The review read the code only; no installation was run. Revised after a second repository review on 23 September 2026. Native window, Trust, UAC and callback-routing behavior below remains unverified unless explicitly described as a code observation.

Native baseline follow-up: [verification record](02_Windows_Installer_Baseline_Verification.md) documents 31 passing local tests and one completed 2.5.13 clean-Sandbox installation with user Trust. Initial handoff, Finish returning to the front, and EditorLM visibility after Finish succeeded in that scenario. Quiet-phase ambiguity and clipped LibreOffice status were observed. Empty-window behavior, normal-user UAC and sign-in routing remain unverified; D1/D2 are not approved by this result.

## 1. Goals (user requirements)

1. Progress messages must tell the user, at every moment, what is happening, how far along setup is, and whether the user must act.
2. When VS Code needs the user (Trust), VS Code must be in front of the installer. Afterwards the installer must return to the front, because VS Code shows no installation progress.
3. The sign-in and email-verification flow must work, with as few Trust/confirmation clicks as possible.

## 2. Findings this plan fixes

### 2.1 Progress messages

| # | Finding | Location |
|---|---|---|
| P1 | `Set-WelcomeContent` publishes its five-phase `WELCOME.md` labels to the wizard under the *current* 13-step number, producing wrong combinations such as "Step 1 of 13: Preparing local processing tools (Python, OCR)", "Step 7 of 13: Installing supporting extensions", "Step 10 of 13: Installing EditorLM extensions". "Preparing VS Code" is overwritten immediately. | `Install-EditorLM.ps1` 84–85, 723–841 |
| P2 | Step numbers do not reflect time: Python and LibreOffice can dominate duration, while extension downloads and activation can also be slow; timings require measured logs. The progress gauge is a marquee for the whole run, so there is no visible overall advance. | `EditorLM.iss` 254 |
| P3 | "Files present" counts the whole destination, including pre-existing content (for extensions: the user's entire `%USERPROFILE%\.vscode\extensions`; for LibreOffice: an existing `Program Files\LibreOffice`). The number looks like progress but is not. | `Install-Progress.ps1` 125–144; call sites with `-InstallDirectory` |
| P4 | The file walk runs every 5 s on the same loop that emits the heartbeat. On a large tree (tens of thousands of files) it can take seconds, so "Elapsed" freezes and setup looks stuck. | `Install-Progress.ps1` 217–220 |
| P5 | The detail line concatenates elapsed / download / files / component into a two-line label; long values are clipped. "Python core – 2 components completed" has no total. | `EditorLM.iss` 161–168; `Install-Progress.ps1` 85–105 |
| P6 | The default warning "Installation is running…" is shown even when setup is actually waiting for the user (Windows administrator prompt for LibreOffice). | `Install-Progress.ps1` 43–46 |
| P7 | Runtime-repair mode shows internal names (`Preparing PythonRuntime`, `OcrRuntime`…). | `Install-EditorLM.ps1` 693–701 |
| P8 | The initial caption is longer than the single-line status label and is clipped. | `EditorLM.iss` 11, 253 |

### 2.2 Window order and Trust

| # | Finding | Location |
|---|---|---|
| W1 | On `EDITORLM_WAITING:1` the wizard minimizes itself **before** it tries to bring VS Code forward. A minimized, no-longer-foreground process is usually refused by Windows' foreground lock, so `SetForegroundWindow` can fail. VS Code was launched minimized at step 7, so both windows may end up minimized; the wizard's Trust notice is on a minimized window and invisible. | `EditorLM.iss` 105–134; `Install-EditorLM.ps1` 469 |
| W2 | The VS Code window is found through `Get-Process Code` → `MainWindowHandle`. The code inspects one MainWindowHandle per process rather than enumerating all top-level windows; it has no reliable binding to the target installer window. With another VS Code window open the correct window may never be found; a window whose title contains "EditorLM" (e.g. a folder of that name) can be focused instead. | `Install-EditorLM.ps1` 660–665 |
| W3 | On first installation the window is not re-opened at step 13; completion depends on the minimized step-7 window hot-activating the extension installed later at step 11. There is no test for the non-hot-activation case, which ends in a 10-minute timeout. | `Install-EditorLM.ps1` 842–847 |
| W4 | LibreOffice elevation (`-Verb RunAs`) is requested by a hidden background worker while the wizard is topmost. Windows may show the administrator prompt only as a flashing taskbar button; `Start-Process -Wait` then waits indefinitely while the wizard says "Installation is running". | `Install-EditorLM.ps1` 334–341 |
| W5 | The installer opens `%LOCALAPPDATA%\EditorLM\WELCOME.md`. Whether this causes Restricted Mode, and whether an empty window avoids it under the actual settings/policy, must be reproduced. Removing the file is a proposed reduction in prompts, not a proven root-cause fix. | `Install-EditorLM.ps1` 452–456 |

### 2.3 Sign-in and confirmations

Clicks a new user currently meets (items marked *verify* depend on VS Code behavior not visible in the repository):

1. Windows administrator prompt (LibreOffice).
2. Restricted Mode → Trust → confirm (VS Code setup window; potentially avoided under D1).
3. Email link → web page button → browser "Open Visual Studio Code?" → VS Code "Allow 'EditorLM' extension to open this URI?" (*verify*, first time only).
4. Agent installation: VS Code publisher-trust dialog for OpenAI/Anthropic (*verify*).
5. Project folder: VS Code folder Trust dialog.
6. The agent's own folder approval (*verify*).

Additional risk S1 (native reproduction required): the callback includes the requesting window's `windowId`; behavior after closure/reload must be checked. The current `SignInState` already persists pending proof in SecretStorage, and `accountService` holds a cross-window mutation lock. It does **not** compare the receiving window's identity: if a routing parameter is forwarded, it checks it against the saved callback; if omitted, it still validates the proof. Therefore, accepting a callback in another window may already work when the pending secret is accessible. Do not weaken validation based on an assumed routing failure.

### 2.4 Review corrections and additional gaps

| ID | Review comment | Required correction |
|---|---|---|
| R1 | The empty-window proposal is plausible, but neither native behavior nor product approval was established. | Keep D1/D2 conditional; distinguish an already-trusted window from a new explicit Trust grant. |
| R2 | Download completion is not phase completion; one phase can contain several downloads and installation steps. | Use the user-requested estimated overall progress with bounded phase/subactivity allocations; reserve 100% for verified completion. |
| R3 | A file-count delta does not measure replaced files or completed installation, and its baseline can block too. | Remove recursive file counts from the normal progress path. |
| R4 | The approval-panel title exists only on the fallback path; profile name/title presence is not guaranteed. | Prove target-window binding on both paths; never guess from a generic title. |
| R5 | The request is currently checked at activation, in a shared temporary location, without target version/window binding. | Test existing active hosts, wrong/old hosts, concurrent windows and stale receipts; bind completion to the intended run and installed version. |
| R6 | The proposed sign-in change duplicates part of the existing contract and may weaken callback validation. | Reproduce first; retain state, verifier, expiry, routing, locking and single-use checks. |
| R7 | A blocking elevated launch cannot implement a responsive ten-minute timeout; timeout does not prove MSI stopped. | Separate permission wait from installation, retain process ownership and truthful recovery status. |
| R8 | Sandbox browser instability and matched Windows/macOS release requirements were omitted. | Use the related clean-machine plan and the standard paired release gates. |

## 3. Decisions

These are proposed product/implementation choices, not approvals inferred from this document review.

| ID | Decision | Status |
|---|---|---|
| D1 | Prefer an empty EditorLM setup window on Windows, without opening `WELCOME.md`, if native checks prove the flow. The receipt still requires native `workspace.isTrusted`; no Trust setting is changed. This does not trust a future project folder. | Requires native evidence and product confirmation before changing the approved setup flow |
| D2 | Preserve a tested native Trust path when the empty window is untrusted. Verify whether Trust can actually be granted there; if not, propose a concrete alternative setup surface for approval. Never disable or grant Trust automatically. | Conditional on D1; unsupported policy must yield actionable failure |
| D3 | Move LibreOffice preparation earlier so its permission request occurs before the long remaining setup. Explain that the MSI must first be downloaded and verified, so permission cannot be guaranteed immediately after consent. | Proposed |
| D4 | If D1 is approved, stop generating/opening Windows `WELCOME.md`, including success/failure writers and dependent launch arguments. Preserve macOS behavior and existing narrowly scoped installer-tab cleanup. | Conditional on D1; no legacy migration work |
| D5 | Show a conventional, determinate overall progress bar that advances by an estimate during long unmeasured work. Exact measurement is not required; clearly identify the estimate and reserve completion for actual success. | User-directed, 23 September 2026; supersedes the phase-boundary-only proposal |

## 4. Changes

### 4.1 One progress model (P1, P2, P5, P7, P8, R2)

**Implementation note (23 September 2026, source after 2.5.16, not packaged or natively verified):** items 3–4 are implemented in a first form at Gilad's request after the Hyper-V pilot. `Install-Progress.ps1` adds `Get-InstallerEstimatedPermille` with per-phase expected seconds for the existing 13-step and 5-step catalogs (initial clean-run estimates from the baseline record); the supervisor restarts the phase clock on each published step, stops it while waiting for user action, keeps the value forward-only and below 99%, and lets a known download advance up to half of its phase. The detail line starts with `Estimated progress: NN%` and a separate `EDITORLM_PROGRESS:<permille>` record drives the wizard, which switches the gauge from marquee to a determinate 0–1000 bar and sets it to full only after the worker succeeds. Not yet done from this section: phase-name catalog changes (items 1–2, 6), separate bounded fields (item 5), the ceiling "taking longer than estimated" message and weight calibration from further native runs. Estimator and text tests added to `test/installerProgress.test.ts`; they were run under PowerShell 7 outside Windows only.

1. Define one ordered phase catalog for full installation and a subset for runtime-only repair. Derive displayed phase count, names and ordering from the actual run; runtime repair must not display VS Code phases. If D3 is adopted, put PDF-export preparation early in that same catalog.
2. Use readable phase names: checking this computer, PDF export, local document tools, text recognition, document conversion, VS Code extensions, opening EditorLM. Remove status publication from the separate welcome-phase model; remove Windows welcome writers only with D4.
3. Per D5, show a normal determinate bar and a numeric **Estimated installation progress** percentage from the start. Assign initial relative phase weights and expected durations, then refine them from clean/cached/repair runs. Initial estimates are allowed before calibration; their approximate nature must be explicit. During unmeasured work, advance smoothly with elapsed active-phase time, slowing as the phase approaches its reserved ceiling. Do not leave the bar fixed at the phase start for minutes, and do not use a looping marquee as the main progress indication.
4. Actual byte percentages apply only to the named current download and may drive its allocated subactivity share. Allocate separate shares for download, verification, extraction/installation and validation. For unmeasured work, use a deterministic elapsed-time estimate capped below the phase boundary (initial candidate: at most 90% of that phase share until verified completion); complete the share only on the real completion event. Retries never move the global bar backward. A verified existing component may complete immediately. The overall bar stays below 100% until the worker succeeds and the required activation receipt is validated. On Trust/admin waits, detected failure or loss of worker status, freeze the estimate and display the reason; do not reset and loop. A live but quiet worker may continue estimated movement while explicitly reporting that no fresh activity was observed. If the ceiling is reached, retain the value and show that this phase is taking longer than estimated with the status-check action; do not manufacture completion or promise continuous movement indefinitely.
5. Show a short phase heading, current activity, and elapsed time in separate bounded fields. Use machine-readable fields or separate output records for the two detail lines; embedded newlines cannot be assumed to survive the current line-based `ExecAndLogOutput` protocol. Sanitize text and test 100%, 150% and 200% scaling.
6. Show Python component names. Add a component total only after validating the selected installer options and this run's logs; log-file counts alone do not establish completion.

### 4.2 Keep the heartbeat independent of observation (P3, P4, R3)

1. Remove recursive destination-file counts from normal UI for all destinations. New-file deltas miss replacement work and offer no useful completion denominator.
2. Keep download bytes, bounded vendor-log activity and elapsed time. Ensure all observers, including Python component-log discovery/tailing, are bounded or outside the heartbeat path, with at most one outstanding observation and disposal at the end of the run.
3. Update elapsed time approximately every second under large-tree and slow-observer tests. A stale observer must not block the heartbeat or be interpreted as worker failure. Unknown download size shows bytes only in its download detail; the separate overall estimate may still advance under D5. Quiet activity is neither measured completion nor an automatic failure.

### 4.2.1 Explain quiet installation from the user's perspective

Native baseline observation and user feedback on 23 September: Python remained on the same displayed component from elapsed 2m55s to 3m51s while the clock and marquee kept moving. At 5m14s a later component appeared. This demonstrates a confusing quiet interval, not a confirmed hang. A responsive clock does not resolve the user's uncertainty.

1. Keep separate timestamps for supervisor heartbeat, observed installer activity and confirmed subactivity completion. Do not reset activity/completion timestamps just because the same status was republished, a file was read, or the elapsed clock advanced. Vendor-log writes indicate activity, not necessarily meaningful progress; say which was observed.
2. Show the current action in ordinary language, elapsed time in that phase and the age of the last observed activity. Use completion language only after a validated completion event. Do not show process IDs, internal runtime names or raw log text in the normal view.
3. After a configurable quiet interval (initial candidate: 120 seconds, to be calibrated from native runs), replace the unconditional “Installation is running” reassurance with explicit uncertainty: “Installing Python. No new installation activity has been detected for 2 minutes. Setup has not reported completion or an error.” When the phase reports no measurable progress, keep the overall estimated bar advancing under D5 and label it as estimated; say that fresh activity could not be confirmed. Estimated movement must not be presented as measured work or used to suppress the quiet-state explanation.
4. Provide an in-place “Check installation status” action using existing process ownership and bounded observations. It reports whether the owned worker/child has exited, whether an explicit user-action state is pending, and when activity was last detected. A running process alone yields “Still open; progress could not be confirmed”, not “Working normally”. Keep “Open installation log” as a secondary diagnostic action, not the only help for a nontechnical user. This is installer diagnostics, not a new general monitoring UI.
5. A longer unexplained quiet period keeps the uncertainty visible and offers the same check/help; it neither loops reassuring messages nor declares failure solely from silence. A detected failure or an operation-specific deadline uses the owned-process recovery rules, including §4.4 for MSI. Do not suggest starting a second installer while an owned installation may still be running.
6. Acceptance: simulate at least three minutes with a live worker but no new activity; the UI must switch to the quiet-state explanation and the diagnostic action must remain responsive. Repeated identical status records must not suppress this state. New real activity clears it; explicit permission waiting takes precedence. Update the existing progress test that currently requires a generic running message after 121 quiet seconds.
### 4.3 Activation, window order and Trust (W1–W3, W5, R4–R5)

1. Model explicit states: preparing, waiting for administrator permission, installing, activating, waiting for Trust, finishing, succeeded, failed. The monitor and wizard consume typed state, not translated text. Distinguish activation failure from Trust waiting, and reset waiting indicators on every transition and failure.
2. Under D1, create/open the empty named-profile window as needed. Existing-profile runs must also open or signal the intended host; they cannot depend on first-install hot activation. Keep the request available before activation, and prove that an already-active host notices a new request or that the bounded launch path reliably creates a fresh host. Never reload/close unrelated windows or discard unsaved work.
3. Extend the existing request/receipt contract minimally with the expected extension version and validated target/run binding. Retain schema, nonce, freshness checks and derived local paths. Claim one intended handler per run; an old extension, another profile/window or stale request must not complete the installation. Block overlapping installer runs that would overwrite the shared request, and make cleanup ownership-aware. This is a current-run contract change, not a migration.
4. Publish nonce-bound Trust-needed state only when `isTrusted` is false. Publish activation failure separately. Write state atomically and accept only complete, current records; ignore stale/malformed ones without granting success. Retain the existing receipt prerequisites: Trust, required registration, appropriate welcome/home preparation and installer-tab cleanup. Installation success does not mean the user is signed in.
5. Enumerate top-level windows of the resolved VS Code executable with pointer-width-safe handles. Establish a supported, run-specific way to associate the claimed activation host with its native window, and prove it for both trusted and untrusted paths. An approval webview title plus a presumed profile label is not sufficient: the normal path has no approval panel, titles can be customized, and several windows may match. If no unique target can be established, leave the installer visible and give a manual switch instruction; never focus an arbitrary window.
6. When user action is needed, drop topmost, attempt one restore/focus handoff while the wizard can still request foreground, and minimize only after success. If refused, keep a visible non-topmost instruction and a user-triggered “Show VS Code” action where a validated target exists. Do not repeatedly steal focus. Normal final handoff uses the same targeting even though there was no Trust wait.
7. After Trust succeeds, bring installation progress back only while work remains. Once successful, show Finish and let “Continue in VS Code” perform the final handoff. Ensure the current unconditional wizard restore in `finally` cannot cover VS Code after the final handoff.
8. After 60 seconds without a current activation state, allow at most one recovery launch within a single overall activation deadline. Do not reopen while the user is handling Trust or after success. Handle window closure, late receipts and duplicate handlers deterministically. A new launch is a candidate recovery mechanism until native tests prove it loads the expected version.
9. Test request expiry against the whole extension-install/activation interval; the existing 15-minute request lifetime must not expire unnoticed before the activation wait ends. Clean up only owned files on success/failure and prevent late completion of an abandoned run.

### 4.4 Administrator prompt for LibreOffice (W4, P6, D3, R7)

1. Check whether the renderer already works; skip elevation if so. Otherwise download and verify the MSI hash and signature before requesting permission. Keep these operations under the same early PDF-export phase.
2. Publish explicit administrator-wait state before elevation; drop wizard topmost and keep the instruction visible. Native tests must establish secure-desktop and ordinary prompt behavior, including a standard user entering another administrator's credentials. Do not assume a flashing taskbar icon always exists.
3. Evaluate a wizard-owned `runas` launch, but choose it only if progress callbacks remain responsive. A blocking `ShellExec`/`Start-Process -Wait` is not a timeout implementation. Define a narrow request/result contract bound to the run and the already-verified MSI, with correctly quoted fixed arguments, protected result ownership and process exit-code reporting; do not expose arbitrary elevated commands through the status channel.
4. Separate permission acquisition from MSI execution. After permission succeeds, switch to “Installing LibreOffice”, not continued permission instructions. Define bounded waiting and an actionable failure/recovery path. If elevation cannot be cancelled reliably or MSI is still running, report that fact, retain observation and prevent a conflicting retry; never claim timeout stopped it or kill unrelated `msiexec` processes.
5. Preserve existing handling of exit codes 0 and 3010 plus post-install renderer validation. Report restart-required status without automatic reboot. Test UAC cancellation, installation failure, occupied Windows Installer, and late completion.

### 4.5 Sign-in and confirmations (§2.3, S1, R6)

1. Stage 1 (Sandbox, no browser): observe VS Code's own confirmation for an EditorLM callback by starting a deliberately invalid `vscode://editorlm.editorlm/auth-callback` link from a guest command prompt (the extension must reject it; only VS Code's prompt is recorded), and observe any publisher-trust dialog by installing the Codex and Claude extensions directly in the guest's VS Code. Stage 2 (deferred, see §5.2): reproduce the complete flow in a clean native Windows environment, with the browser inside that environment. Record actual VS Code/browser versions, confirmation wording, available persistence checkboxes, agent publisher prompts and successful account state. “First time only” and specific checkbox labels are hypotheses until observed.
2. Update the existing English/Hebrew sign-in and web-handoff text only for confirmed prompts. Persistent permission is optional when the user trusts the named application/site; never instruct the user to bypass browser, VS Code, publisher or agent approval controls.
3. Test unchanged sign-in code with the original window open, reloaded and closed, plus two EditorLM windows and a default-profile window. Determine whether pending SecretStorage is available and whether VS Code strips, preserves or rejects stale routing parameters. Do not assume reopening the profile and clicking the same stale-window link fixes routing.
4. Fix only a demonstrated failure. Preserve exact callback scheme/authority/path, allowed parameter set, saved callback validation when `windowId` is forwarded, state comparison, PKCE verifier, expiry, consume-once semantics and cross-window session lock. Test missing/duplicate/mismatched routing, expired/replayed links, concurrent callbacks and resend replacing pending proof. Never log tokens, codes or verifier values.
5. If routing or proof recovery is unavailable, offer a fresh sign-in request from the desired EditorLM window, respecting resend limits and preserving a valid prior session. A web page cannot reliably detect whether a receiving VS Code window has EditorLM; word recovery help conditionally.
6. Keep project-folder Trust and the agent's own approval unchanged. Remove the parent-folder Trust proposal from this repair scope; it broadens trust beyond the installation problem.

### 4.6 Agent setup after sign-in — Hyper-V pilot findings (approved 23 September 2026)

Status: implemented in source `2.5.16` (23 September 2026), including the pre-release review corrections (readiness listeners registered before the first check with rerun on concurrent events; a background follower that completes setup after the page is closed; Chat hidden only over a value EditorLM wrote; second review: the installer no longer writes `chat.disableAIFeatures` and its profile helper was removed, ownership is recorded only when EditorLM wrote the value, and the automatic local check runs once per operation across page and follower). Windows packaging and native repeat pending.

Observed in the Hyper-V `EditorLM-Clean` guest with installer `2.5.15`: registration and sign-in succeeded; Codex and Claude Code were installed only after a manual reload and retry, and their panel did not open. Gilad approved all four fixes below.

| # | Finding (code-verified) | Fix |
|---|---|---|
| A1 | After a project folder is chosen, the window reloads and a fixed startup timer calls `openCapabilitySetup` for the saved pending setup. Its early checks (account `active`, `workspace.isTrusted`, usage consent, single local folder) can fail while the new folder's Trust prompt or account refresh is still pending. Nothing retries, so the saved setup (hosts, languages, packages) is silently stranded. | Resume pending setup when its preconditions become true: on `onDidGrantWorkspaceTrust`, on account change to `active`, and on startup when already satisfied. Bounded, one open panel at a time; never install without the user's confirmation in the panel. |
| A2 | Those early checks throw `Error(capabilityMessage(...))` — already translated text — and the startup catch translates again. Unknown text falls back to the generic "We couldn't finish the installation", hiding the real cause (e.g. Trust/consent required). | Throw codes (`CapabilityContractError`), translate exactly once at the display boundary. Add a test that every early-check failure shows its specific message. |
| A3 | `installHost` runs `workbench.extensions.installExtension` and immediately checks `vscode.extensions.getExtension`. The install succeeds, but the extension host registers the new extension asynchronously, so the check fails with `provider_installation_pending` ("Reload VS Code, then Try again"). Codex's local setup check failed in the same run; its exact cause must be confirmed during implementation (likely the same timing). | After a successful install command, wait for `vscode.extensions.onDidChange` until the extension is present (bounded, e.g. 30 s) before continuing. Ask for reload only if it is still absent. Apply the same wait before the automatic local setup check. |
| A4 | During installation the setup panel shows only **Close**. Closing does not stop the background transaction, but the user cannot know that and may think setup was cancelled. | While a transaction is running, replace Close with **Continue in background** plus one line stating that installation continues and that reopening Settings shows its status. Offer Close only in terminal states. |
| A5 | Nothing opens the agent panel after setup: `openCodexSidebar` is dead code, the new-profile default hides the secondary side bar, and first-install activation closes it. The Copilot **Chat** tab is also visible next to the agents. The 2.0.28 conclusion that `chat.disableAIFeatures: true` hides Codex/Claude was re-tested: with at least one agent installed, it removes only the Chat tab; Claude Code and Codex stay in the secondary side bar and work. The earlier failure most likely occurred because no agent was installed yet, leaving an empty side bar. | Keep the current behavior before any agent exists. After setup verifies at least one selected agent, set `chat.disableAIFeatures: true` in the named `EditorLM` profile only (same ownership guards as `configureEditorLmCopilotDefault`: never override an explicit user value; never touch default/shared profiles), then open the selected agent panel(s): Codex `chatgpt.openSidebar`, Claude Code `claude-vscode.sidebar.open` (both verified in the guest). If both are selected, open both; the last opened is shown. Replace the completion text that tells the user to open the panel manually. Note: this setting also disables Copilot inline suggestions in the EditorLM profile, which is intended. |

Tests: pending setup resumes after Trust/account readiness exactly once; early-check failures display their specific messages; install→registration wait succeeds without reload and falls back to the reload message on timeout; running-state panel exposes no destructive Close; completion sets the setting only in an EditorLM-owned profile, preserves an explicit user value, and invokes the correct open command(s). Native acceptance: repeat the clean Hyper-V run from the `Pre-EditorLM` checkpoint — sign-in, first project, agent selection — and record that no reload was required, no generic error appeared, the Chat tab is absent and the selected agent panel opened.

## 5. Tests and acceptance

Automated tests must exercise behavior rather than only search source strings. Update the relevant existing installer progress, Trust, profile, renderer, cleanup and publication tests; extend authentication and activation-contract coverage where needed.

- Correct phase ordering/count in full, cached and runtime-only runs; truthful skips; smoothly advancing estimated progress during unmeasured phases; monotonic values across multi-download phases and retry; per-phase ceiling and overrun explanation; freezing on user-action waits/failure/unavailable worker status; 100% only after all success gates. Use an injected clock to test estimate behavior without wall-clock waits.
- Heartbeat remains responsive during slow observation; unknown totals and stale status are handled without false completion.
- State transitions and protocol parsing include Trust/admin wait, focus refusal, malformed records, activation error and final success. No one-second polling dependency on a transient signal that can be overwritten before it is read.
- Trusted/untrusted receipt behavior, expected-version/target binding, stale nonce, competing handlers, repeated install, expiry, cleanup ownership and recovery launch at most once.
- Elevation declined, never answered, late result, process failure, 3010 and missing renderer; no concurrent retry or unrelated process termination.
- Matching persisted sign-in proof works wherever the supported host delivers it; all mismatched, expired, duplicate and replay cases remain rejected, including concurrent windows.
- Shared macOS activation/cleanup contracts remain compatible; Windows-only behavior is explicitly scoped.

Native acceptance is split into two stages (user decision, 23 September 2026). Stage 1 uses the existing Windows Sandbox launcher and never opens a browser in the guest; the Sandbox browser has crashed the guest repeatedly. Stage 2 covers browser-dependent checks and is deferred: the Hyper-V environment in [the clean-install environment plan](01_HyperV_Clean_Install_Test_Plan.md) is not being set up now, because enabling Hyper-V and running a full VM was judged too heavy for this computer's memory and disk. A guest crash is blocked evidence, not an installer pass or proven installer failure.

### 5.1 Stage 1 — Windows Sandbox, no browser (now)

Each scenario starts from a fresh Sandbox opened by `scripts/Start-Clean-Install-Test.ps1` with the explicit candidate. Preconditions (VS Code, other windows, settings, an earlier EditorLM install) are prepared manually inside the same Sandbox session before the installer runs.

| Scenario | Required evidence |
|---|---|
| Clean machine without VS Code | Full setup, readable progress in every phase, expected extension version and final handoff |
| VS Code already installed, with a default-profile window and a window of a folder named `EditorLM` open | Correct target or safe manual fallback; no unrelated focus/closure/settings change |
| Installer run a second time in the same Sandbox (existing EditorLM profile, same-version reinstall and candidate update) | Current-run receipt from the expected version; no hot-activation assumption |
| `security.workspace.trust.emptyWindow` left at default, then set to `false` before the run | Evidence for D1 (empty window trusted without a click) and for the D2 fallback |
| Target window closed during activation; focus refused | Bounded recovery, visible instructions, no duplicate takeover or false success |
| LibreOffice permission as it appears in Sandbox: accept, decline, unanswered | Visible prompt and correct waiting state; record Sandbox differences from a normal UAC configuration |
| Pre-existing runtimes (second run) and runtime-only repair | Correct skips and phase count; no fabricated advancement |
| Guest display scaling 100%, 150%, 200% | No clipped heading/details/action controls |
| Callback confirmation via an invalid command-line `vscode://` link; direct Codex/Claude extension installation | VS Code's actual prompt wording and persistence options; publisher-trust dialog present or absent |

Stage 1 is sufficient to decide D1/D2 and to implement and accept §4.1–§4.4. Slow or interrupted downloads are covered by automated tests only in this stage; the host network is not reconfigured to simulate them.

### 5.2 Stage 2 — browser-dependent checks (deferred)

Not run until the user chooses a browser-capable clean environment. The Hyper-V plan remains a proposal only.

| Scenario | Required evidence |
|---|---|
| Email sign-in with original window open/reloaded/closed and competing windows | Actual callback behavior, account result and confirmation count; no secret-bearing logs |
| Agent selection and first project (these follow sign-in) | Required native approvals remain intact; no implicit project Trust |
| Administrator prompt on a normal Windows UAC configuration, including standard-user credentials | Prompt visibility and truthful process outcome outside Sandbox |

Until Stage 2 runs, §4.5.3–§4.5.5 remain unimplemented and every report states that sign-in, agent selection, first-project creation and normal-UAC behavior are not natively verified.

Record artifact versions/hashes, OS/VS Code/browser versions, initial profile/Trust state, timings, observed focus transitions, redacted logs and pass/fail/block status. Add any new Markdown verification record to `Docs/Repository_Context.md`. Mock tests and archive validation do not establish native GUI behavior.

## 6. Order of work and completion gates

1. In Stage 1 Sandbox (§5.1), reproduce on the current baseline: empty-window Trust and its fallback, target-window binding, activation on existing hosts, the Sandbox permission prompt, and the browser-free confirmation checks. Obtain D1/D2 confirmation from those results; if behavior fails, retain the approved flow and request a product decision rather than weakening Trust. Sign-in routing waits for Stage 2 (§5.2).
2. Implement independent progress/heartbeat corrections (§4.1–4.2).
3. Implement the approved activation/handoff and administrator-prompt changes (§4.3–4.4); align the actual phase catalog with the chosen order.
4. Apply prompt text confirmed in Stage 1 (§4.5.1–§4.5.2). Sign-in routing fixes (§4.5.3–§4.5.5) wait for Stage 2 evidence. Hosted text changes require their own deployment/verification; a VSIX update alone cannot deliver them.
5. Run relevant tests and build checks, then Stage 1 native acceptance; report Stage 2 items as not run. Update Project Book chapters 8 and 11 and corresponding Hebrew documentation as affected, preserving the distinction between implemented, tested and still-blocked behavior.
6. For a release, increment `package.json` for every new local VSIX. Run `npm run package:release` to build the matched Windows EXE, macOS ZIP and shared verified VSIX at one version. Report native Windows/macOS checks separately from archive/build verification; retain outstanding clean-Mac and other release-evaluation gates explicitly.
7. After required live verification, promote/upload only the matched set with `npm run publish:installers -- --project <open-EditorLM-project>` under the release authorization. Keep the downloads repository private. Retain the published set until promotion, then remove superseded installers while preserving capability packages. Commit release source, version and verification-documentation changes; exclude binaries and private/generated operator data.

This review changes the plan only. It does not approve a product-flow change, install software, initialize a test project, deploy the website or publish a release.

### Follow-up: pre-existing source registration (23 September 2026)

After project initialization, scan and register supported files already present under `sources/`; filesystem events alone are insufficient. Opening an initialized project reconciles existing files before optional medical-source publication, so that a medical-package failure cannot block ordinary registration. Before explicit extraction or OCR, register the selected source if missing; preserve registered records and unresolved identity decisions, and return specific registration errors. Registry publication resumes the same trusted-project processing path as newly added files: conversion and OCR as needed run automatically, while RAG embedding still requires an existing standing embedding scope. No summary or embedding permission is invented. Regression coverage includes a new project containing two PDFs, repeat-scan preservation, and selected-source recovery before conversion. Implemented for client 2.5.18; initial registration regressions passed. Paired packaging passed 903 tests with four conditional skips; native acceptance remains separate.


Release follow-up (24 September 2026): the owner requested packaging all pending changes. The estimated-progress implementation and its tests are included in published 2.5.20. Windows PowerShell checks and the full 922-pass release suite succeeded; a fresh native installer/Hyper-V run and timing calibration remain unperformed.

### Agent installation guidance (24 September 2026)

The clean Hyper-V test exposed confusing timing: the getting-started guide and sidebar guidance can be visible while selected Codex/Claude extensions are still installing. The guide now puts a prominent English/Hebrew notice before assistant instructions: wait for setup to finish, allow several minutes, and use EditorLM Settings to inspect progress or resolve errors. Panel opening is described as an attempt after setup, not a guarantee of provider sign-in readiness. This change adds guidance only; installation scheduling and panel-opening behavior are unchanged. Native slow-install confirmation remains pending.

### Automatic Chat visibility correction (24 September 2026)

The user confirmed setup had completed without signing into either agent, and that `Chat: Disable AI Features` was unchecked. Checking it manually hid only Chat and retained both agent tabs. Local VS Code implementation inspection showed extension hosts receive the default profile's global storage directory, invalidating the profile-specific storage-path assumption in `copilotDefault.ts`. Fixed with a fresh-install, profile-local identity setting in both platform installers and explicit-global-value validation against the profile registry. Existing user settings are preserved; no migration or backfill is implemented. Regression fixtures now use the real shared storage shape and cover missing/wrong identities, shared settings, explicit choices, and successful setup completion. Source/build validation passed; automatic native clean-install verification and packaging remain pending.

## Owner clarification: manual window closure (2026-10-06)

The owner reported that an installation still marked as running could not be closed with X after an interrupted/retried installation. Code inspection found CancelButton explicitly disabled while the wizard waits for the PowerShell worker. The owner requires manual X closure to remain available; automatic closure must not replace this user choice. This clarification is not yet implemented or packaged. Define explicit close/cancel behavior and worker supervision so closing the window cannot silently leave a conflicting installation or kill unrelated installers/VS Code processes. Native testing must include interrupted downloads, retry, waiting for user action, manual X and completed/failed states. The active installed executable cannot be repaired by an account-service deployment.
