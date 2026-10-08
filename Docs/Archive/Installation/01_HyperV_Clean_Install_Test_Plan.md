> Archived on 2026-10-08. Historical document; the Project Book describes current behavior. Status wording below records the state when written and does not assert later acceptance.

# Hyper-V Clean-Install Test Environment Plan

Status: **partially implemented — VM, checkpoint, delivery/reset helpers and installation/sign-in/first-project pilot completed; sustained browsing and remaining acceptance scenarios are open.** Gilad reactivated this plan after the Windows Sandbox crashed again during the baseline verification run, and asked for it to be carried out. Earlier deferral (same day, "too heavy for this computer") is superseded; host headroom is checked by `scripts/hyperv/Test-HyperV-Host.ps1` before anything is created.

Implemented tooling and pilot evidence (do not rerun completed setup merely because historical phase labels remain below):

| Script | Purpose | Rights |
|---|---|---|
| `scripts/hyperv/Test-HyperV-Host.ps1` | Read-only inventory: edition/build, RAM, CPUs, firmware virtualization, Hyper-V state, group membership, free disk, switches, name/folder collisions. Saves a record under `%LOCALAPPDATA%\EditorLM\HyperV\`. Exit 2 when blocked. | normal user |
| `scripts/hyperv/Enable-HyperV.ps1` | Enables `Microsoft-Hyper-V-All` with `-NoRestart`; optional `-AddCurrentUserToHyperVAdministrators` (by SID `S-1-5-32-578`). Never restarts. | administrator |
| `scripts/hyperv/New-Clean-Test-VM.ps1 -IsoPath <iso>` | Creates the dedicated Gen 2 VM (Secure Boot, vTPM, fixed 8 GB, 4 vCPU, 80 GB dynamic VHDX, existing switch, Standard checkpoints, automatic checkpoints off, Guest Service Interface by fixed id, Notes marker). Refuses existing VM/non-empty folder/synced path/missing switch/<50 GB free; writes `editorlm-vm-record.json` (VM id, ISO SHA-256, settings). `-Start` boots and opens the console. | Hyper-V Administrators or administrator |
| `scripts/hyperv/Deliver-Latest-Installer.cmd` / `.ps1` | Non-destructive delivery: selects the newest `EditorLM-Setup-X.Y.Z.exe` (release + candidates, published wins ties), checks SHA-256 against `release/verified-X.Y.Z.json` when present, requires the VM Notes marker, starts the VM only if Off, waits for heartbeat, copies with `Copy-VMFile` (retries) to `C:\EditorLM-Test-Input\`, opens the console. Never restores checkpoints or deletes guest files. Log: `%LOCALAPPDATA%\EditorLM\HyperV\hyperv-deliver.log`. | Hyper-V Administrators |
| `scripts/hyperv/Start-Clean-Test.cmd` / `.ps1` | One-step clean run (Gilad's request, 2026-09-23): checks VM marker and a single `Pre-EditorLM` checkpoint; read-only preview of the owner test account (`reset-owner-test-account.cjs --preview`); after ONE typed `START` confirmation deletes the test account if present (existing rehearse + apply), turns the VM off if needed, restores `Pre-EditorLM`, then runs `Deliver-Latest-Installer.ps1`. Log: `%LOCALAPPDATA%\EditorLM\HyperV\hyperv-start-clean.log`. First native run (20:55) stopped before any change because Dropbox locked the log under `output/`; logs moved outside Dropbox and log writes made non-fatal. Second/third runs stopped at the account preview parse (PS 5.1 handling of the lookup JSON); parsing now accepts `[]`, `{"rows":null}`, `{"rows":[...]}` and bare arrays. Gilad then reported a successful run (2026-09-23, evening): account check, `Pre-EditorLM` restore and delivery of 2.5.16 completed. The same empty-result parse weakness likely exists in `scripts/Reset-Test-Account.ps1` (not changed).
- 2026-09-23 evening — Pilot step: `EditorLM-Setup-2.5.16.exe` installed successfully in the Hyper-V guest (Gilad). Observed again: no percentage for component installation phases (only download bytes are shown); this is the unimplemented §4.1 / D5 item of the installer repair plan, not a VM issue. Remaining pilot steps: in-guest e-mail sign-in, first project, ~30 min Edge browsing.
- 2026-09-23 evening — Gilad reported in-guest e-mail sign-in through Edge and the first project working, with no guest crash. The ~30-minute browsing check was not performed. Pilot result: **pass for installation, in-guest `vscode://` sign-in callback and first project; sustained-browsing stability not tested.** | Hyper-V Administrators + account-reset credentials |

Native execution of these scripts is recorded in §5 as it happens.

Native record:

- 2026-09-23 11:15 — `Test-HyperV-Host.ps1`: Windows 11 Pro build 26200; 63.7 GB RAM (35.5 GB free); 24 logical processors; hypervisor running; Hyper-V management service not installed; user not in Hyper-V Administrators; 417.2 GB free on C:. Result: ready. Host headroom is sufficient for an 8 GB / 4 vCPU / 80 GB VM.
- 2026-09-23 — `Enable-HyperV.ps1 -AddCurrentUserToHyperVAdministrators` (administrator, approved by Gilad): Hyper-V feature enabled, `GILAD-DESKTOP\Gilad` added to Hyper-V Administrators; restart required and left to the user.
- 2026-09-23 — ISO: Evaluation Center form looped without downloading, so Gilad chose the standard Windows 11 multi-edition ISO from microsoft.com/software-download/windows11: `C:\HyperV\ISO\Win11_25H2_English_x64_v2.iso` (25H2, English). Edition: Windows 11 Pro installed without a product key (activation left open, D2); local account via `Set up for work or school` → `Sign-in options` → `Domain join instead`. SHA-256 is recorded by `New-Clean-Test-VM.ps1`.
- 2026-09-23 13:33 — `New-Clean-Test-VM.ps1 -Start` created and started `EditorLM-Clean`. First DVD boot missed the key prompt (PXE fallback, then "boot loader failed"); `Action > Reset` plus immediate key press booted the ISO with Secure Boot template `MicrosoftWindows` unchanged. Windows 11 Pro installed without a key; region Israel, US keyboard; privacy options off; local user `Tester` reached the desktop. The Enhanced Session prompt appeared (host enhanced-session policy is on) and was declined; basic session is used (D3).
- 2026-09-23 13:49 — Guest prepared: kernel memory dump set (`CrashDumpEnabled = 2`, verified; a mistyped `CtashControl` key was created and deleted), display resolution raised inside the guest. Guest shut down; powered-off checkpoint `Pre-EditorLM` created in Hyper-V Manager. VM restarted; `Copy-VMFile` delivered `release/EditorLM-Setup-2.5.15.exe` to `C:\EditorLM-Test-Input\` (30,936 KB, verified in guest Explorer). Guest Service Interface file delivery works. Next: manual pilot run (install, in-guest e-mail sign-in, first project, ~30 min Edge browsing).

Original status: **plan only — not implemented.** Reviewed 23 September 2026 against source `2.5.13`, the current Sandbox launcher/helper/tests, local crash records and Project Book chapter 8. This review changes documentation only; no environment setup, downloads, VM operation, installer run or tests were performed.

Scope: host-side clean-machine test harness (`scripts/Start-Clean-Install-Test.*`, `scripts/sandbox/Start-Guest-Test.ps1`) and a proposed Hyper-V variant. Versioned Windows/macOS installer payloads are unchanged. Related: [Windows installer repair plan](00_Windows_Installer_Repair_Plan.md), especially §5. No legacy migrations are included.

## 1. Why and what is known

The clean-install sign-in flow needs a browser inside the test machine: its email link returns through `vscode://` to VS Code in that Windows instance. A host browser does not test the guest callback.

Local records show three Sandbox guest crashes on 23 September 2026 (00:19, 01:00, 01:26), with `0x3B`, `0xC0000005` and the same faulting address `0xFFFFF80415CA800A`. `output/sandbox-dump-inventory.txt` contains those events and a zero-byte dump; `output/sandbox-crash-read.txt` also contains host diagnostic events, including a `LiveKernelEvent 141`. The original investigation associated the crashes with Edge use. These observations establish a repeated failure signature, **not** a proven guest-OS or GPU root cause; they do not exclude host driver or hardware involvement. No usable stack analysis establishes causality.

The original plan linked [microsoft/Windows-Sandbox #131](https://github.com/microsoft/Windows-Sandbox/issues/131) as a similar report. Its contents, current status and available fixes were not rechecked in this local review. Verify external platform guidance and issue status with approval before relying on them. Do not claim that no workaround exists or that only a host OS update can fix the problem.

The recorded host build is `26200`; the current Sandbox harness offers no independent guest ISO. A full Hyper-V VM permits a separately selected Windows installation and a configuration without GPU-PV. Whether that avoids the crash is a hypothesis to test in the manual pilot, before writing harness code.

**Follow-up, 23 September 2026:** the user reported another Sandbox crash in the [baseline verification run](02_Windows_Installer_Baseline_Verification.md) after a successful installer test and after Edge graphics acceleration, startup boost and background execution were disabled (Sandbox vGPU was already disabled). The current error code/root cause was not captured. The experiment did not establish a stable registration environment; Hyper-V remains a proposed pilot, not a tested remedy.

## 2. Goals and boundaries

1. Complete installation, in-guest email callback, signed-in EditorLM state and first-project creation on a clean Windows machine.
2. Repeatably restore a known baseline; measure reset-to-ready time rather than promise seconds.
3. Expose only explicit installer/test inputs. No host projects, credentials, profile sync, writable folder shares or clipboard/drive redirection.
4. Prepare independent scenarios for the installer repair matrix.
5. Configure crash-dump prerequisites and preserve available evidence before reset. Dump production is not guaranteed.

Networking remains necessary for downloads and sign-in; this is not an air gap. VM disks and saved-memory checkpoints retain guest state and may contain test credentials. Keep them local, private and outside Dropbox/OneDrive. SHA-256 detects byte changes; it does not establish publisher authenticity or make a writable snapshot immutable.

## 3. Resources and decisions to resolve

| Item | Proposed starting point / constraint |
|---|---|
| VM | Generation 2; Secure Boot and virtual TPM; no GPU-PV assignment |
| CPU / memory | 4 vCPU, fixed 8 GB; verify host headroom before creation |
| Storage | Dynamic 80 GB VHDX under a dedicated local root, e.g. `C:\HyperV\EditorLM-Clean`; allow additional space for updates, dumps, differencing disks and saved memory |
| Network | Available `Default Switch` if suitable; record actual switch; do not reconfigure host networking automatically |
| Setup effort | Allow several hours for approved download, OS setup, updates, restarts and pilot; record actual duration |
| Reset | Running Standard checkpoint for convenience, plus a powered-off clean recovery baseline; benchmark readiness |

| ID | Decision | Recommendation / gate |
|---|---|---|
| D1 | Retain Sandbox? | Keep for installer-only checks where usable. Prefer Hyper-V for browser-dependent checks only after pilot pass. |
| D2 | Windows edition, license and local account | Owner-approved licensed image, or evaluation with expiry/rebuild date recorded. Installation without a key is not evidence of a license or unrestricted use. Verify a supported local-account setup route for the selected edition; no OOBE bypasses. Resolve before pilot. |
| D3 | Console mode | Basic session; verify no clipboard/drive/device redirection. Enhanced session only by explicit choice if basic display/input is unusable, with redirection disabled and checked. |
| D4 | Updates | Bounded pause with recorded expiry; check before every run. Refresh a clean baseline monthly or sooner when expiry/security requires; record a new base ID after updates/reboot and smoke verification. |

All decisions are proposed, not execution authorization. Keep Sandbox available, but verify coexistence during approved setup rather than assert it has been tested.

## 4. Implementation sequence

### Phase 0 — Preconditions and execution approval

- Obtain approval for host feature/group changes and restart, ISO download, VM/storage creation, installer downloads and test sign-ins. This document review grants none of those. Server-account reset, public issue submission and publication are separate actions.
- Inventory host edition/build, virtualization support, Hyper-V availability, disk/RAM headroom and available switch. Enable `Microsoft-Hyper-V-All` only if needed, with approved elevation; restart only as required.
- Any Hyper-V Administrators membership requires approval: it grants host virtualization-management rights. Verify the intended launcher account can manage the dedicated VM without silently elevating.
- Record official ISO origin, SHA-256, edition/build, acquisition date and licensing/evaluation choice. Resolve supported local-account setup before proceeding.
- Reserve dedicated VM/disk paths outside synced folders. Fail on existing name/path collisions; never overwrite an unrelated VM or disk. Record VM ID, disk root and owner.
- Use a dedicated test identity; keep browser, Windows and VS Code sync off. Never import host credentials or personal browser data.

### Phase 1 — Manual go/no-go pilot (no harness code)

1. Create the dedicated VM with the approved settings in §3. Disable automatic checkpoints; select Standard checkpoints explicitly. Enable Guest Service Interface for one-way input copying. Record configuration and console mode.
2. Install Windows with the approved account route. Apply selected updates, finish reboots and record exact guest build.
3. Configure kernel memory dumps (`CrashControl\CrashDumpEnabled = 2`), a suitable pagefile, dump path and free disk space; reboot and verify. Do not deliberately crash the host or guest.
4. Capture a pre-EditorLM checkpoint before any installer or test sign-in. Prove input delivery and the evidence-export route in §5.
5. Manually run a checksum-recorded current installer; complete its consent prompts, test-account registration/sign-in and first-project flow. Open webmail and the verification link **inside the VM**. Record all confirmation dialogs and test English/Hebrew input. Browse for approximately 30 minutes.
6. Preserve evidence, restore the pre-EditorLM checkpoint and repeat installation/sign-in/first-project creation. Check time synchronization, network/service recovery and reset-to-ready duration. Treat the second sign-in as an existing-account case unless a separate identity is used.

**Pass:** both flows succeed, the browsing period has no guest crash, console/input is usable, and input delivery, evidence export and reset are demonstrated. **Fail:** any guest crash blocks harness implementation; preserve evidence before reset. Network/auth failures are recorded separately and do not prove a Hyper-V crash, but unresolved required steps leave the pilot blocked. Missing dumps remain an explicit gap. Do not automatically post to the linked issue. Phases 2–4 start only after a recorded pass.

Server accounts, grants and usage persist across restores. First-ever registration requires a separate identity or separately approved `scripts/Reset-Test-Account.ps1`; reset is never automatic.

### Phase 2 — Reproducible clean baseline

Discard pilot state by restoring the verified pre-EditorLM checkpoint or reinstalling. Proposed `scripts/hyperv/Prepare-Guest-Base.ps1` performs guest-only preparation. Machine settings require guest administrator elevation; keyboard/desktop configuration must target the actual test user, not a different elevation account.

1. Create an administrator-owned structured marker at `C:\ProgramData\EditorLM-Test\guest.marker` with schema version, base ID and guest machine identity. A marker alone is not proof of isolation.
2. Configure built-in `en-US` and `he-IL` layouts, English default; verify both. No language-pack download is needed for keyboard configuration.
3. Create empty `Desktop\EditorLM Test Project` and a **Start EditorLM Test** shortcut that explicitly invokes PowerShell on `C:\EditorLM-Test-Input\Start-Guest-Test.ps1` with correctly quoted arguments.
4. Verify dump settings, bounded update pause/expiry and disabled sync. Do not suppress installer acknowledgements or security approvals.
5. Check absence of EditorLM installation/profile/runtime caches, test inputs, browser sessions and provider credentials; finish pending reboots. Store a base inventory outside the guest.
6. Save a powered-off clean recovery baseline and then a distinct logged-in Standard checkpoint `Clean-Base`. Record exact checkpoint IDs and parentage. Validate restore behavior before using either.

Set VM Notes to `EditorLM clean-install test VM`, but pair that label with the recorded VM ID, approved disk root, checkpoint ID and base ID. Names/Notes alone must not authorize destructive restore. Saved-memory checkpoints may become unusable after environmental changes; retain the powered-off recovery route.

Create scenario checkpoints independently from `Clean-Base`, recording precisely what differs: `VSCode-Installed`, `VSCode-Other-Window-Open`, `Folder-Named-EditorLM-Open`, `EditorLM-Profile-Present`, `TrustEmptyWindow-False`. The profile-present case is a same-version reinstall test, not migration work. Never refresh the clean baseline from a signed-in test state.

### Phase 3 — Host launcher

Proposed files: `scripts/Start-HyperV-Install-Test.ps1` and `.cmd`. Parameters: `-VMName` (default `EditorLM-Clean`), `-Checkpoint` (default `Clean-Base`), `-InstallerPath`, `-OutputRoot`, `-PrepareOnly`, and an explicit reset acknowledgement such as `-Reset`.

1. Extract installer selection/snapshot logic into `scripts/clean-test/InstallerSnapshot.psm1`, shared with Sandbox. Preserve numeric version ordering across `release/` and `release/candidates/`, published-copy preference on equal versions, explicit override, cloud-placeholder support and link/junction rejection. Do not install anything on the host.
2. Create a unique run under `%LOCALAPPDATA%\EditorLM\HyperVRuns\<guid>\input\` (or validated local `-OutputRoot`). Snapshot the EXE, helper and `installer.json`; keep the existing installer-name/SHA-256 contract. Keep run metadata and diagnostic logs outside `input`. Record source and snapshot hashes; never recursively copy the repository.
3. `-PrepareOnly` stops after preparation: no Hyper-V requirement, VM inspection/mutation, file delivery, console, elevation or installer execution.
4. Normal launch acquires a per-VM lock and checks permissions, registered VM/checkpoint identity, approved disk paths, free space and Guest Service Interface configuration. Use stable service identifiers where available rather than assuming English display names. A concurrent launcher fails without touching the VM.
5. Show the exact target and that restore discards guest state. Require explicit reset acknowledgement, or interactive confirmation after evidence is saved; noninteractive execution without acknowledgement refuses. Restore only that checkpoint. Inspect resulting state: start only if Off, accept Running, and fail clearly on unsupported/transitional states with bounded waits.
6. Wait for heartbeat **and** file-copy service readiness, initially up to three minutes with bounded retries. Heartbeat alone does not establish readiness for copying or sign-in. Log timeout/failure without automatic restore or deletion.
7. Copy the EXE and helper first, then `installer.json` last, into the verified clean fixed input directory with `Copy-VMFile -FileSource Host -CreateFullPath`. The final manifest signals completed delivery. Partial delivery must not launch anything; preserve failure diagnostics and require an explicit fresh reset for retry. Guest helper verifies the allowlisted filename and EXE hash before execution.
8. Open the requested interactive console using the resolved VM identity and validated session settings. The user clicks the guest shortcut; restoring a logged-in checkpoint must not depend on logon tasks running again.

Reset means another explicitly acknowledged launcher run or deliberate Hyper-V Manager restore, after evidence preservation. Never reset cloud accounts, modify host profiles, kill host applications or delete VM evidence automatically.

### Phase 4 — Guest guard, tests and documentation

Keep Sandbox mode (`WDAGUtilityAccount` and fixed input path) working. VM mode additionally validates the structured marker, expected VM identity/context and fixed input path before side effects. A copied marker on a host-like context must be rejected. These are accidental-execution guards, not a security boundary against a malicious administrator.

Keep checksum validation mandatory, ordinary installer consent unchanged and optional keyboard failure nonblocking. Skip keyboard preparation only when the base record and actual settings agree. Diagnostics and reset instructions identify the active environment; the VM retains state until reset, unlike a closed Sandbox.

Automated checks must exercise behavior with mocked Hyper-V boundaries:

- Existing selection/snapshot regressions, including equal-version preference, explicit override, independent runs, spaces/Hebrew paths, cloud placeholders and rejected links/junctions. Update isolated fixtures to include the new shared module.
- Both `-PrepareOnly` paths without Hyper-V; synthetic installers are never executed.
- Missing/mismatched VM/checkpoint, absent permissions/service, localized service names, concurrent launches and refusal before any destructive call when reset approval is missing.
- Restored Running versus Off, readiness timeout, partial copy, manifest-last delivery and failure without automatic cleanup/reset.
- Guest context refusal before side effects, invalid manifest/path traversal, hash mismatch and keyboard failure preserving installer launch order.

Run relevant existing tests and TypeScript build checks after implementation. Mocked success does not establish native VM readiness. Repeat a native launcher install/reset and record scenarios from the repair plan, including declined/unanswered elevation, slow guest networking and interrupted download. Do not change host networking to simulate guest failures.

Update Project Book chapter 8 (EN/HE), chapter 11 verification records, script map and `Docs/Repository_Context.md`. During implementation, update the repair plan §5 to a clean-machine matrix with Hyper-V for browser-dependent steps. Chapter 8 currently says Sandbox vGPU enabled while the launcher defaults to disabled; reconcile the documentation with the actual tested configuration. Do not mark proposed harness work delivered before verification.

## 5. Evidence and acceptance record

Before the first pilot, demonstrate an approved local-only guest-to-host export route without writable host-folder sharing, for example a dedicated evidence VHDX attached only to the guest during collection, then detached before host inspection. Record the actual procedure and destination. `Copy-VMFile` input delivery is not a reverse export mechanism. Screenshots cannot replace dumps.

On failure, retain VM disks/checkpoints until collection finishes; reboot only as needed to complete dump writing. Collect available `MEMORY.DMP`/minidumps, guest System events, bootstrap/installer logs and relevant host Hyper-V events. Record missing or zero-byte dumps truthfully. Before ordinary reset, preserve required observations and diagnostics. Store private evidence outside synced folders with restricted access; no automatic upload, publication or deletion.

Each result records run ID/time, source revision, installer version/path/SHA-256, host/guest builds, Edge/VS Code versions, VM/checkpoint/base IDs, scenario, new/existing account type, observed dialogs, elapsed/reset times, Pass/Fail/Blocked/Not run, and sanitized evidence paths. Repository records must omit email links, tokens, account identifiers and private screenshots/dumps.

| Gate | Current result |
|---|---|
| Prerequisites / execution approval | Not performed / not granted by this review |
| Manual pilot / repeat after reset | Not run |
| Clean base / evidence export | Not prepared or validated |
| Harness / automated and native checks | Not implemented / not run |
| Installer repair matrix / native macOS acceptance | Separate gates; no new result here |

A pilot pass authorizes proceeding within approved harness scope; it does not pass the installer repair matrix. Completion requires a recorded pilot pass, validated baseline/export route, automated checks, repeatable native launcher run/reset, scenario results and documented gaps.

## 6. Release and archive boundary

Harness-only changes do not require packaging a new VSIX/installer. If payload changes are separately approved, follow the existing version increment, matched Windows/macOS packaging and verified promotion rules. This Windows VM does not replace native macOS checks or authorize publishing installers.

After verified implementation, reconcile the book/index and archive this plan according to repository documentation policy. Preserve unresolved scope explicitly; do not turn planned tests into claimed results.
