> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Windows Installer Baseline Verification — 23 September 2026

Status: **automated baseline passed; one native clean-Sandbox installation completed; remaining matrix outstanding.** This is evidence for [repair plan section 6](../../Installation/00_Windows_Installer_Repair_Plan.md), not completion of the repair or native acceptance matrix.

## Baseline and artifacts

- Repository HEAD: `c29f3a2f`; package version `2.5.13`. Tests compiled the current working tree, which already contained unrelated uncommitted changes. They are not asserted to represent the exact source used to build the existing candidate.
- Runtime: Node `v26.7.0`, Windows. TypeScript compilation completed successfully using the installed compiler; no dependency installation or release build was performed.
- Existing candidate EXE: `release/candidates/EditorLM-Setup-2.5.13.exe`, SHA-256 `FE246BDB574B9974933FF98BB39E003B7F5EE875B09F82AC2A74338BE8E51FFA`.
- Existing candidate VSIX: `release/candidates/editorlm-2.5.13.vsix`, SHA-256 `37ECD29EF254A482893DFE1DEFDAE165F1B53CCD3A82B209F4799439E482AE81`.
- Existing candidate macOS ZIP: `release/candidates/EditorLM-Setup-2.5.13-macOS.zip`, SHA-256 `65B6BAA0E968853123A965F4F5BB28BD86E0D0400E6976A489A8176E322F79FE`.
- Hashes identify the artifacts only. Embedded VSIX matching, package validation, publication readiness and native macOS behavior were not reverified in this run.

## Automated results

All **31 selected tests passed**, with zero failed, skipped or cancelled tests: 26 installer/authentication tests and 5 selected activation/installer tests. Commands run from the repository root:

```powershell
node node_modules/typescript/bin/tsc -p .
node --test out/test/installerProgress.test.js out/test/installerTrust.test.js out/test/installerProfile.test.js out/test/installerRenderer.test.js out/test/installerTabCleanup.test.js out/test/desktopCallback.test.js out/test/gatewaySecurity.test.js
node --test --test-name-pattern='installer activation|canonical Windows installer' out/test/projectWorkflow.test.js
```

Coverage includes progress formatting and a real supervisor with synthetic workers, failure exit codes, download byte reporting, renderer behavior with test doubles, profile preservation, installer-tab cleanup, mocked native Trust events, callback/PKCE validation and nonce/freshness receipt handling. Source assertions and test doubles do not verify actual foreground behavior, UAC, VS Code hot activation or email-link routing.

The existing callback tests confirm that a matching saved routing field is accepted, an omitted routing field is allowed with valid proof, mismatched/duplicate routing is rejected, and replay is rejected. Whether another live VS Code window can read the pending secret and receive a stale-window callback remains a native test.

## Native environment and observed state

- `Get-VM` was unavailable and no Hyper-V PowerShell module was returned. No usable prepared Hyper-V test guest was established by these checks. Hyper-V was not enabled/configured and no Windows ISO was downloaded.
- The existing `scripts/Start-Clean-Install-Test.ps1` launcher successfully opened Windows Sandbox using the explicit 2.5.13 candidate. It verified an immutable installer snapshot and maps only that input directory read-only; clipboard redirection is disabled and networking enabled.
- Run directory: `%LOCALAPPDATA%\EditorLM\SandboxRuns\44bbf0391c5c4bcb8b15d79f93c0849a`.
- Computer Use visibly confirmed the guest desktop and `Setup - EditorLM version 2.5.13` at the two usage acknowledgements, both unchecked. The user subsequently confirmed starting installation. At elapsed 0m46s the installer showed Python download 13.0/25.7 MB (50%); at 1m45s it showed Python installation with `Files present: 0 (0.0 MB)` and `Python core - 0 components completed`. These are observations, not completion evidence.
- No browser was opened in the guest. The related environment plan's browser-crash constraint still applies; Sandbox evidence alone cannot complete the email sign-in gate.

## Outstanding native evidence

| Check | Status |
|---|---|
| Baseline progress and actual focus handoff | Observed: long quiet phases and clipped instruction; VS Code Trust window reached the front; after user Trust, Finish returned to the front; closing Finish exposed EditorLM sign-in |
| Empty window trusted by default and untrusted-policy fallback | Not run; D1/D2 remain unconfirmed |
| Correct target among multiple VS Code windows | Not run |
| Existing-host activation and expected version | Not run |
| Native administrator prompt visibility/cancel/timeout | Not run; a normal UAC configuration is required in addition to Sandbox |
| Original/reloaded/closed-window email callback | Not run; requires a stable browser-capable guest and user authentication |
| Native macOS regression | Not run |

Next: prepare a stable clean guest for empty-window/Trust-policy and sign-in routing checks; the completed baseline does not approve D1/D2. Native Trust, permission and authentication interactions that the Computer Use instructions prohibit automating remain user actions. Do not mark the corresponding gates passed merely because the unit tests passed.

## Quiet-phase observation and user feedback

At elapsed 2m55s and 3m51s the UI still showed Python interpreter and one completed component while elapsed time advanced. At 5m14s it showed Python development files and two completed components. The user explicitly identified that the unchanged phase can look stuck. This establishes a usability defect, not a process hang. Repair-plan §4.2.1 now requires separate heartbeat/activity/completion semantics, an honest quiet-state explanation and a bounded in-place status check. These changes are planned, not implemented.

The user subsequently directed a conventional overall progress bar that visibly advances even when approximate. Repair-plan D5 and §4.1 now specify bounded, smoothly advancing estimated progress, pausing for user action and reserving 100% for actual success. This supersedes the earlier phase-boundary-only proposal; lack-of-activity messaging remains separate from the estimate.

## Further native observations

- 7m39s: Python standard library, three completed components.
- 9m10s through 10m59s: Python package manager, four completed components; the same generic running reassurance remained visible.
- 11m54s: phase 6 of 13, LibreOffice installation. The phase heading containing the permission instruction was visibly clipped at the right edge. No administrator prompt was visible in the captured desktop. This does not verify UAC behavior on a normally configured Windows machine.
- 12m54s: LibreOffice still displayed zero files and the generic running message. The clock continued, but the screenshot alone does not prove underlying installation activity.

- 14m21s: LibreOffice file count reached 8,680 (641.3 MB).
- At guest clock approximately 10:22, VS Code was visibly in front with Restricted Mode and the blue EditorLM approval panel, with WELCOME.md also open. No agent click or focus request was used to bring this window forward. This run therefore demonstrates successful initial handoff in one clean Sandbox scenario; it does not establish foreground behavior with competing windows or rule out the code-level risks. The user was asked to perform native Trust; return-to-installer and final handoff remain pending. VS Code's title displayed Administrator, reinforcing that this guest does not establish the standard-user UAC scenario.

## Completed native baseline

After the user reported approving Trust, the next screenshot (guest clock approximately 10:24) showed “Completing the EditorLM Setup Wizard” in front of VS Code and “Setup has finished installing EditorLM on your computer.” Restricted Mode and the approval panel were no longer visible. This observes successful completion and the wizard returning in front; the brief finishing-progress interval was not captured separately.

The agent clicked Finish. At approximately 10:25 the installer closed and the EditorLM welcome/sign-in page remained visible, with no installer or WELCOME.md tab covering it. No email was entered, no sign-in link was sent, and no browser was opened. Authentication, first-project setup and agent installation were not tested.

Result: the existing 2.5.13 candidate completed one clean-Sandbox installation with user-granted Trust. Initial Trust handoff, return of the Finish window and visibility after Finish passed in this observed scenario. Quiet-phase ambiguity and clipped status text were reproduced. This does not validate the proposed empty-window flow, normal-user UAC, multiple-window targeting, reinstallation, closed-window callbacks or native macOS.

## User-requested Edge stability experiment

After installation, the user requested continuing registration and trying Edge with reduced crash risk. Edge was opened inside the same Sandbox. Through Edge's System settings, the agent switched off “Use graphics acceleration when available”, “Continue running background extensions and apps when Microsoft Edge is closed”, and “Startup boost”. All three switches were visually observed off, then the Edge window was closed and a new launch was requested from its guest desktop shortcut. Sandbox vGPU was already disabled by this run's configuration.

This is an experiment, not a verified fix for the previously recorded guest crashes. No security protection was disabled, no account sync was enabled, and host browser settings were not changed. The user must perform authentication; no email address or credential was entered by the agent. Sign-in and sustained browser stability remain pending.

Edge visibly reopened and displayed its own 'Update complete' page. The agent did not initiate an update; this observed browser version change is an additional variable, so later stability cannot be attributed to disabling graphics acceleration alone. The update page was closed to leave the new tab ready for the user. No sign-in outcome has yet been observed.

## Edge experiment outcome: recurrence

The user reported another crash after Edge had been reopened with graphics acceleration, startup boost and background execution disabled; Sandbox vGPU was also disabled. A subsequent Computer Use window inventory returned no Windows Sandbox window. This attempt failed the browser-stability gate. The exact point in registration, error/bug-check code and root cause were not established; do not equate it automatically with the earlier 0x3B reports or attribute it to EditorLM authentication.

Read-only queries of recent Application error/report events and System error-report events returned no matching diagnostic entries. Event-channel discovery did not yield further usable diagnostics in this session. The older `output/sandbox-crash-read.txt` is historical and is not evidence for this recurrence. No current dump was obtained.

The completed installer baseline and its window-handoff observations remain valid. Registration, email callback and browser stability remain unverified. Do not repeat the same Sandbox configuration as the next end-to-end test. Next: the proposed Hyper-V pilot or another dedicated clean Windows machine with a working browser. Enabling Hyper-V, downloading an ISO and any host restart require the applicable explicit environment-change approval; none was performed here.
Recorded at host time: 2026-09-23 10:45:22 +03:00.
