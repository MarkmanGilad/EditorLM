# 13. Cloud Edition

**2026-10-11 — Owner-approved legacy OCR triage and independent embedding repair:** Initial Azure OCR review now uses exactly the former Tesseract rules: empty output, more than 25% character noise, or strictly more than 20% of content words below 70% confidence. Raw recognized words supply the denominator. No five-percent cap, new threshold, or blanket layout/medication rule is applied. Independent image obligations, explicit agent vision and saved corrections remain. An explicit current-source republication reuses saved OCR output; zero queued OCR pages is valid and is not visual verification. A five-second registry-stat monitor wakes the existing automatic embedding coordinator; pending reviews never block usable text, and later corrections trigger incremental updates. TypeScript and 30 Azure/legacy-rule plus 71 embedding/monitor tests passed. Legacy activation and live acceptance are recorded separately; new Azure and unfinished OCR token billing are outside this release. See the [handoff](../Implementation_Plans/Legacy_Cloud_Recovery_New_Azure_Handoff_2026-10-11_HE.md).

Office web editing is implemented locally on `codex/office-web-wopi`, not yet deployed. The owner requested old-Azure availability for all active users first, without waiting for new billing, followed by the new environment. The native Explorer action **Edit in Office** copies a selected work/ file to the user’s connected OneDrive. Office autosaves there; users download/upload manually to return edits. Double-click retains the existing viewer. The [single Office plan](../Future_Plans/Office_Web_Personal_Connection_Plan_HE.md) records configuration and pending live Microsoft/SQL/three-format acceptance; future CSPP replaces the document path with direct Azure saving.

**Edition policy · 2026-11-25.** Cloud service continues alongside approved internal development and testing of the Windows and macOS desktop pilot. Files and the index reside in the personal Azure workspace in the cloud edition and on the user’s computer in the pilot. Desktop users own their backups. Customer distribution or a future choice of one edition requires a separate owner decision. [Desktop pilot plan](../Implementation_Plans/Desktop_Installation_and_Access_HE.md). Company-owned Azure deployment is not implemented.

[Book contents](00_README.md) · [Hebrew edition](../Project_Book_Hebrew/13_גרסת_הענן.md)

## Product role

The browser-based cloud edition is EditorLM's primary product direction and entry experience. Former Windows/macOS installers are retained as historical test assets; the new desktop edition is under internal pilot development. The cloud edition reuses VS Code through code-server, the EditorLM extension, existing agent extensions and the same authenticated managed skills. It does not introduce a second chat, document editor or workflow engine.

The service is implemented and deployed to an approved cohort. This does not mean unrestricted public access, verified capacity for every configured slot, or completion of all operational acceptance. [Chapter 11](11_Current_State_Verification.md) records deployment evidence and dates; [Chapter 9](09_Future_Planning_and_Known_Gaps.md) owns remaining work.

## User experience

1. Sign in to the EditorLM account website using the email code or the existing email link. Account registration, plan eligibility and cloud admission are separate checks.
2. Enter the personal cloud environment. Preparation or wake may take time; the account page polls readiness rather than sending the user to an unavailable editor.
3. Choose interface/document languages, agent integrations and optional capabilities. Codex, Claude Code and GitHub Copilot are preinstalled; none is selected by default. Provider authentication remains personal and separate from EditorLM authentication.
4. Approve the native Documents trust prompt and the applicable tools/token/host consents. Cloud defaults retain the user's choices. Reuse for a new project depends on the same account, selections, trust, consents and exact signed capability versions.
5. Create or open a project below `/srv/editorlm/user/Documents`. The native project tree and title-bar action expose New Project, Open, Rename and explicitly confirmed permanent Delete. The Documents library itself is not initialized as an EditorLM project. Project-folder deletion is not account or VM deletion.
6. Add originals to `sources/`, keep drafts and deliverables in `work/`, and ask the selected agent how to continue. Registration, conversion/OCR and eligible embedding operate inside the workspace. Required source checks, source protection and writing approvals remain unchanged.

Cloud project selection is restricted to Documents and nested organization folders beneath it, rejecting path/symlink escapes. The existing setup form now has an inline folder-only tree: click to select in blue, create subfolders and delete only empty folders. Display paths begin at Documents; server paths remain internal. Existing language fields and agent checkboxes are preserved. This is UI containment, not a filesystem sandbox for terminals, agents or ordinary file dialogs. HTML viewing delegates to Microsoft Live Preview; Markdown, Office and PDF work reuse the existing editors and viewers. The browser PDF print route opens the document through the authenticated editor proxy.

Setup's folder selection now routes to the same native Projects Explorer view used by the project-management button. Double-click/Open selects an existing folder; New Project creates a named folder and returns it to the waiting account/setup handoff. Closing the list cancels the selection. This route does not show the VS Code path-entry dialog. The cloud bootstrap package was updated on 2026-10-08 for newly created workspaces; existing workspaces require a separate component update. Chapter 11 records the build, automated checks and deployment; real-browser visual acceptance remains pending.

When a new cloud project is opened through native VS Code Open Folder, account-bound saved choices resume setup review even if this is the user's first installation. This does not grant installation approval. Folder trust, usage consent and the setup confirmation still apply. Saved choices do not mark an open uninitialized folder ready: its welcome surface offers continuation for that folder. The cloud folder-selection instructions name the Projects Explorer view and its + action. Existing initialized projects are preserved. See Chapter 11 for the 2026-10-11 bootstrap rollout and remaining browser acceptance.

The Projects pane opens automatically on each cloud project entry, including a switch to another project. A user can close it for the current session; refresh and language changes do not reopen it. Renaming the open project displays an error asking the user to open another project first; it does not close the project or start a rename dialog. Both corrections and the selected-assistant toolbar buttons are deployed to all five existing cloud environments and retained in the bootstrap package. Agent buttons follow saved selections independently of account-switch readiness. An already-open editor must reload to load the change; browser visual acceptance remains separate.

Codex uses the pinned extension's device-code flow. Claude uses its native manual authorization URL and code entry; Copilot uses its own GitHub login. Model and reasoning selection remain with the user and host. Browser RTL support is a pinned compatibility adapter, with native Auto/RTL/LTR control; it is not a fork of the agent workflow.

## Runtime and service boundaries

```text
Browser
  -> EditorLM account website (Render / Supabase identity and entitlement)
  -> Coder OIDC access + nginx HTTPS routing on the Azure control VM
      -> owner-only workspace application
          -> private Azure user VM
              -> code-server + EditorLM + selected agent extensions
              -> project files, conversion/OCR, MCP bridge and SQLite index

Control service -> verified identity + durable workspace binding
                -> Azure creation / reservations / deallocation / wake
User VM         -> EditorLM account, managed-skill and embedding services
Agent extension -> its own provider under the user's account
```

The Azure foundation uses a dedicated resource group in the existing subscription, separate control/workspace subnets, private workspace NICs and explicit egress. `cloud.editorlm.com` is the control origin; `*.workspaces.editorlm.com` supplies workspace routing. Coder and its PostgreSQL control state use the control host and persistent control disk. Nginx terminates HTTPS; native Coder authorization still decides editor access.

The controller verifies the current authenticated user, confirmed email, active account and approved cloud access before preparing a workspace. It binds that identity to the Coder owner, workspace and Azure tags. Its protected records and compute reservations prevent concurrent entry requests from creating another personal machine or oversubscribing configured slots. Multiple projects and browser tabs reuse one environment per account.

## Authentication and account continuity

The local account-service code permits provider-verified active accounts without pilot-list membership (`cloud_access.py`, covered by `test_new_active_account_can_enter_without_pilot_membership`). Historical pilot IDs/emails remain configuration metadata. The eight approved addresses in earlier deployment receipts are historical evidence, not the current local admission rule. This is not fresh verification of deployed service configuration, controller admission or isolated test-site restrictions. Billing is being implemented for the new Azure environment only; the old server remains unchanged pending new-environment acceptance and a separate cutover decision.

OIDC consent validates the configured client, user, callback and scopes, with the website's CSRF and Origin checks. The browser-to-extension handoff is single-use, short-lived and owner-bound. Each prepared workspace has a separate key; the account service holds its hash. Keys are not baked into the shared image. Redemption consumes the grant before external session issuance, rejects a different account and gives the extension a separate rotating account session.

The extension retains its EditorLM session in its VS Code profile's secret storage, outside project files. Confirmed sign-out and temporary service failure are distinct: the existing panel, visible notification and persistent reconnect action give the user a route back to the account. Provider logins are separate and are preserved during bounded product updates.

## Storage and privacy

“Local” in the shared source-processing architecture means **local to the active workspace runtime**. In the cloud edition that runtime and its persistent files are in Azure; in a desktop installation they are on the user's computer. The browser is a client, not the durable project store.

| Data | Cloud location / boundary |
| --- | --- |
| Original sources, canonical text, page locations, corpus navigation, drafts and deliverables | Personal workspace filesystem on retained storage; normal project layout is unchanged. |
| `.editorlm/index.sqlite`, vectors, processing/review state and local usage records | Within the same project; no shared hosted vector database is introduced. |
| EditorLM profile, selected agents and provider sign-in state | Personal workspace/profile; excluded from shared images and product overlays. |
| Account, plan, allowance, security and billing records | Existing account service and Supabase; not a source-document store. |
| Chunk text and semantic query text | Sent through the approved EditorLM embedding gateway; returned vectors remain in the workspace. |
| Agent conversation and selected evidence | Handled by the selected provider under its account and permissions; workspace locality is not a claim that model processing stays offline. |

Cloud hosting necessarily stores project data off the user's personal computer. Desktop-only statements that originals “never leave the computer” must not be applied to cloud use. Account services do not become the corpus store, but the cloud workspace is itself hosted storage. Retention of a disk through a stop/restart is not a verified backup or disaster-recovery service.

## Compute, persistence and cost controls

| Resource or limit | Implemented contract |
| --- | --- |
| Personal compute | `Standard_D4as_v5`, 4 vCPUs / 16 GiB RAM. |
| Document disk | Separate 16-GiB managed disk mounted through `/srv/editorlm`; retained on deallocation, detach-on-VM-delete in the template. |
| OS disk | 64-GiB image-based disk; not a substitute for the retained document disk. |
| Saved environments | At most 50 protected bindings. |
| Running / starting compute | At most 20 reserved slots; waiting users poll without receiving a stale ready URL. |
| Idle policy | One hour of suitable inactivity, checked by the two-minute reconciliation loop. |

Automatic deallocation requires no open editor connection, no OCR or ordinary/background worker activity, and known inactive native agent/scheduling state. Low CPU usage is insufficient. Unknown state, enabled/unknown scheduling and an unfenced user systemd manager keep compute running. The guest admission barrier, durable stop grant and Azure launch acknowledgement protect in-flight work and recovery.

A slot is released only after Azure confirms `deallocated`. Wake verifies current account access, reuses the same bound VM and waits for power and editor health. A sleeping bookmark returns through the bound account route. Disks, networking and other retained infrastructure can still incur charges while compute is deallocated.

Application limits are not an Azure quota guarantee. The last recorded 50-core regional/family quota does not cover 20 concurrent or 50 retained D4 environments; deallocated VMs still count toward quota. The prepared 210-core request is not recorded as submitted. No price or available capacity is inferred from these limits.

## Build, update and operation

A credential-free image supplies Linux runtimes, document/OCR dependencies, code-server and agent extensions. A bounded overlay carries current EditorLM code and pinned browser/login adapters. New-workspace bootstrap consumes the retained overlay, so both current environments and future provisioning must be checked after a cloud update; an old gallery image alone does not establish current behavior.

Adapters validate expected versions/hashes, preserve public asset readability and refuse unknown upstream bytes. Product updates preserve documents, account/agent sessions, language and setup choices. Controller deployment must respect active provisioning. Existing browser clients may need a reload after current agent work ends; a healthy service alone does not prove that a tab loaded the new assets.

Certificate renewal uses the control managed identity and scoped Azure DNS access; the recorded wildcard staging renewal succeeded. Workspace provisioning/power permissions are a separate resource-group concern. Do not reuse an earlier permission-blocked checkpoint as the current deployment status; consult the later verification entries and actual configuration before an operator action.

Cloud updates are separately verified from desktop installers. Updating an unpacked cloud extension does not publish a new Windows/macOS release. Desktop publication is retired; earlier paired-installer procedures are historical. Main-branch service deployment follows configured CI; avoid a duplicate manual deployment.

The designated sandbox component update and the requested (unimplemented) per-VM signed rollout design are recorded in [the exact update runbook](../Archive/Implementation_Plans/Cloud_Sandbox_Update_Runbook_2026-10-08_HE.md) and [self-update plan](../Implementation_Plans/Cloud_Self_Update_Rollout_Plan_HE.md). The design does not authorize production promotion.

## Requested institutional hosting design

The owner requested an [institutional Linux deployment plan](../Implementation_Plans/Institutional_Linux_Deployment_Plan_HE.md), explicitly including client servers outside Azure. It is not implemented support. The design places workspaces, documents, indexes and a site controller with the client; account/skill services stay central. Initial Linux installation, network reachability and trusted site enrollment are separate from self-update, while the signed application release and component installer are shared. Current fixed Azure scope/IMDS calls and the single control endpoint/workspace-domain checks must be adapted before such a package can work. Private-network reachability and provider/embedding data boundaries remain explicit acceptance conditions.

## Implementation map

| Files | Responsibility |
| --- | --- |
| `infrastructure/azure/foundation.py`, `bootstrap-control.sh`, `configure-coder-auth.py` | Control/network/storage foundation and Coder authentication. |
| `workspace.py`, `workspace_bootstrap.py`, `workspace-home.sh`, `workspace-editor.sh`, `workspace-*.service` | Personal VM, persistent home, runtime and service startup. |
| `workspace_control.py`, `workspace_lifecycle.py`, `workspace_nginx.py`, `idle_guard.py`, `idle-agent-status.cjs` | Identity-bound preparation, slots, safe idle stop, wake and routing. |
| `build-workspace-bundle.py`, `build-workspace-overlay.py`, `install-workspace*.sh`, `image-builder.py`, `prepare-image-capture.sh` | Image, bounded overlay and workspace installation. |
| `cloud-*.cjs`, `prepare-browser-rtl.cjs`, `codex-cloud-release.json`, `install-cloud-codex-update.py`, `install-cloud-html-preview.sh` | Version-bound browser navigation, trust, project controls, hover/RTL, login and viewers. |
| `automation-role.py`, `azure-dns-hook.py`, `install-certificate-automation.sh`, `prepare-control-https.sh` | Scoped infrastructure permissions and HTTPS renewal. |
| `gateway/account-service/cloud_access.py`, `cloud_account_bridge.py`, `cloud_workspace_client.py` | Website admission, preferences, extension handoff and preparation client. |
| `src/gateway/accountService.ts`, `src/project/projectInitializer.ts`, `src/capabilities/projectState.ts`, `src/extension.ts` | Extension account continuity, saved cloud setup and project integration. |
| `src/integrations/htmlPreview.ts`, `src/ui/`, `test/cloud*.test.*`, Azure `test_*.py`, account-service cloud tests | Native UI/viewer integration and focused regression coverage. |

Paths without a directory prefix in the table are under `infrastructure/azure/`. For evidence, remaining live acceptance, backup/restore, full tenant isolation, scale and proposed account/resource cleanup, use Chapters 9 and 11. Automatic idle compute release is delivered; inactive-user archival and coordinated account/data deletion remain future work.


Bootstrap-retention completion (2026-10-08): the active controller package now includes approved Codex 26.1002.51308, the five-file PDF recovery and local-default language repair. The retained overlay SHA-256 is 97fc6987b47cf1a854ce73bd4009a52db66f2fb4d02ea89ee0b1de75817e7e33; all 212 entries and 202 unchanged assets were independently verified. Yoav was updated with preserved settings and conversations. This is a bounded operator deployment, not an implemented self-updater or a promotion of the remaining sandbox candidates. Fresh-environment end-to-end acceptance and model-picker verification after browser reload remain separate. See [the verification register](11_Current_State_Verification.md).

### 2026-10-11 cloud runtime and provisioning correction

Fresh old-environment workspaces now receive the complete existing Azure OCR client and managed Python dependency set, paired spinner/hover modules and on-demand review images. Tesseract inherited from the old image is retired only after the Azure runtime is verified. New image source packaging excludes Tesseract; a new gallery image has not been built for this change. Python and PDF rendering remain required. OCR provider consent stays at first use, with no authorization badge in setup. Office/OneDrive remains the existing file-context integration for supported files under work/.

See [verified state](11_Current_State_Verification.md) and [new-Azure handoff](../Implementation_Plans/Legacy_Cloud_Recovery_New_Azure_Handoff_2026-10-11_HE.md) for precise rollout scope, hashes and outstanding acceptance.
