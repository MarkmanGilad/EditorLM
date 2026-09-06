# Release Readiness

## Current owner-test VSIX — 2.0.23, 2026-09-06

Packaged and verified, not installed. Includes only the approved local UI fixes:
open Account/Help pages follow interface-language changes, welcome tab titles
follow the locale, and routine sidebar balance/count refreshes preserve controls,
focus and disclosure state. Account action locking survives language changes.
No processing, token calculation, account-service or installer behavior changes.

Compile, capability preflight, 70 focused tests, isolated VSIX module/tokenizer/
WASM loading, version verification and three changed-module byte-parity checks
passed. Prior isolated Chromium pointer/keyboard checks passed in English and
Hebrew. Full regression and native installed acceptance were not repeated.

- `release/editorlm-2.0.23.vsix`: 19,674,385 bytes; SHA-256
  `6855220fac246605ccfef5d75c04663b36e1e6cb0b0f2cfff0b76898d798ff92`.

VSIX only: no new EXE or Mac installer requested. Retired the superseded 2.0.22
VSIX after verification; kept the last verified EXE 2.0.22 (which does not include
these fixes) and independent capabilities-1.4.0. Source/version/verification
changes committed locally under the release policy; no push or live installation.

## Historical owner-test release — 2.0.22, 2026-09-06

Verified EXE/VSIX, not installed. The only new product change is the usage-refresh
button's primary filled styling instead of theme-dependent secondary styling.
The 2.0.21 folder-creation history migration remains included. No measurement,
account, embedding, source-processing or installer behavior was changed.

Compile, capability preflight, all 42 focused account/panel/usage/history/identity
tests, isolated VSIX module/tokenizer/WASM execution, version/four-module byte
parity and Inno Setup compilation passed. Full regression and native installed
visual acceptance were not repeated. The owner requested packaging, commit and push;
the push includes the previously local 2.0.21 commit.

- `release/editorlm-2.0.22.vsix`: 19,673,108 bytes; SHA-256
  `84a87129d7f51e1f3c58a444f6cff94ca612762bcb9ef4e909322de82a961766`.
- `release/EditorLM-Setup-2.0.22.exe`: 19,436,488 bytes; SHA-256
  `ff54b2f3156bed2be04e73965a3cb9dec35fc6c29bc1fa3842761f932198c4a5`.

Retire superseded 2.0.21 installer pair after verification; preserve capabilities-1.4.0.
No live project, extension installation or manual service deployment was performed.

## Historical owner-test release — 2.0.21, 2026-09-06

Packaged and verified; not installed by the development agent. Focused migration
fix for existing-project usage: the original history window can start at current
folder creation when unchanged physical identity and pre-UUID map/ledger creation
times establish eligibility. Missing or ambiguous evidence leaves it unchanged.
Cursor replay preserves existing measurements and deduplicates recovered history.
Account, source processing, embedding and installer operations are unchanged.

Compile, capability preflight, all 60 focused tests, isolated VSIX loading and
tokenizer/WASM execution, version/two changed-module byte parity, and Inno Setup
build passed. Full regression was not repeated for this focused patch; installed
VS Code acceptance remains pending. The actual case was checked read-only only.

- `release/editorlm-2.0.21.vsix`: 19,673,117 bytes; SHA-256
  `6746cbf34a74e7fe8f79f760a401e72b59856119ca5886cb94272b8262319aa8`.
- `release/EditorLM-Setup-2.0.21.exe`: 19,463,242 bytes; SHA-256
  `eba2a75e4b86a37b38a9094a7ff8234ac7afcb372d7c1db9cbf520f4b3927214`.

Superseded 2.0.20 installer pair retired after verification; capabilities-1.4.0
preserved. No live extension installation, project mutation or server deployment.

## Historical owner-test release — 2.0.20, 2026-09-06

Windows EXE/VSIX packaged and verified, not installed. This focused release adds
project-history prioritization and persistent local project identity. Reopening,
moves and complete backups retain collected totals; recreation at the same path
does not automatically inherit previous agent usage. Earlier path-only totals
are retained with a warning, and ambiguous pre-identity history is not imported.
Embedding calculations, account/authentication, source processing and installer
operations remain unchanged; project initialization only adds best-effort ID creation.

Verification: compile and capability preflight passed; full serial regression
passed **465 Node tests, zero failures, two optional skips (467 total)**, including
all **103 Python managed-service tests** using existing dependencies. Isolated VSIX
module/tokenizer/WASM execution, version and nine usage/initializer/account/query
module byte-parity checks, and Inno Setup compilation passed. No installer was run;
native installed-VS Code acceptance remains pending.

- `release/editorlm-2.0.20.vsix`: 19,672,293 bytes; SHA-256
  `86ef561f01e316efa0003891c29f163b405b9f40295bd84745363a53e5651992`.
- `release/EditorLM-Setup-2.0.20.exe`: 19,435,158 bytes; SHA-256
  `902cfad5f597dadaa0c5d8452528a8497929e3ea6b62baff03e2abc50c92612b`.

Superseded 2.0.19 EXE/VSIX files are retired after verification; the independent
`capabilities-1.4.0` package is preserved. The owner requested packaging, commit
and push; no live-project migration, extension installation or manual server
deployment is included. See [Local Project Token Usage](../Implementation/24_Local_Project_Token_Usage.md)
for identity and historical-coverage limitations.

## Historical owner-test release — 2.0.19, 2026-09-06

Windows EXE/VSIX packaged and verified, not installed. Adds local current-project
token summaries to the Account page (agent, model, day, cache and totals), including
source embedding and newly recorded semantic queries. No prices or cost estimates.
The local signed-in email header is included. Prior approved 2.0.18 changes remain.

Verification: TypeScript compilation; 449 Node tests passed, zero failures, two
optional skips (451 total), including all 103 Python managed-service tests. The
full suite ran serially using the existing `.test-runtime` Python interpreter and
normal Windows DPAPI access. The isolated VSIX import/tokenizer checks, byte parity
of packaged usage/worker/query-observation modules, and Inno Setup build passed.
Native installed-VS Code visual/acceptance testing remains pending.

- `release/editorlm-2.0.19.vsix`: 19,667,046 bytes; SHA-256
  `0102da9715bac0a739dc155bbca3b93b4f9fadb9d6de3d069bf9a1446dca554c`.
- `release/EditorLM-Setup-2.0.19.exe`: 19,460,401 bytes; SHA-256
  `b24b03d6c1efcc49c9d8fa44276cd12cb465f73c9788d72d21177e08330e8b39`.

Superseded 2.0.18 installers are retired after successful verification; the
independently versioned `capabilities-1.4.0` package is preserved. No live project,
installed extension, profile or account is changed by packaging. The owner requested
the pending main-branch commits be pushed; this also includes earlier account-service
and skill wording changes. Render auto-deploy is off in both Blueprints and the
repository's `EDITORLM_MANAGED_DEPLOY_ENABLED` variable was absent at preflight.
No manual server deployment is part of this release action.

## Historical owner-test release — 2.0.7, 2026-09-06

After the owner-confirmed reset, the installed client retained a shared VS Code
SecretStorage session even after profile deletion. The missing-account message
now directs the user to the sidebar sign-out/change-account action and then fresh
email sign-in. Both surfaces use the same English error guidance, preserve local
files, and no longer recommend contacting the beta owner or retrying the stale
connection. Logout remains sidebar-only. Other account/network states are unchanged.
The correction is packaged in the 2.0.7 Windows EXE/VSIX. Compilation and the full
suite passed: 388 tests, zero failures, two optional skips (390 total). Isolated
VSIX loading/tokenizer checks and Inno compilation passed. The installer was not
launched; native acceptance remains pending. Superseded 2.0.6 installers were
removed after verification; capabilities-1.4.0 was preserved. No deployment, sync,
account, profile or live MCP configuration was changed for this release.

## Historical owner-test release — 2.0.6, 2026-09-06

These changes are packaged in the verified 2.0.6 Windows EXE/VSIX pair, but were
not installed or launched by this release task:

Verification: TypeScript compilation and the full local regression suite passed
(387 tests passed, zero failures, two optional skips; the managed-service check
also passed all 103 Python tests). Native sign-out acceptance remains open.
VSIX isolated loading/tokenizer checks and Inno compilation passed. Superseded
2.0.5 installers were removed after verification; capabilities-1.4.0 was preserved.

- Preserve balance/account disclosure state across sidebar refreshes and skip
  identical panel renders. Keep Languages and add-ons available after initialization;
  completed/cancelled setup history no longer hides the editable settings page.
- Explain provider sign-in in each provider's own panel. Distinguish unverified
  EditorLM tool connections from account sign-in; show named provider diagnostics
  and installation failures in English for both interface languages.
- Sign-out now has a visible progress notification, coalesces duplicate clicks,
  reports lock contention/storage failures without exposing credentials, and
  distinguishes successful local sign-out from failure to open the sign-in page.
  Tests cover the actual sidebar script's English/Hebrew sign-out command and the
  command coordinator's success, failure and retry paths.

The owner's sign-out failure has **not been reproduced in the running application**.
No matching sign-out error was found in the inspected VS Code extension logs;
the previous command had no explicit progress/failure feedback. Native acceptance
must separately verify the sidebar click and `EditorLM: Sign Out` command, then
switch accounts through a fresh email form.

The owner separately requested and confirmed deletion of the unused test account.
Preview showed no EditorLM admin membership, paid history, embedding use or holds;
the guarded rehearsal passed and apply independently verified Auth deletion,
zero remaining credit balance and cleared account web records. Audit/closure
history was retained. A subsequent owner message called this identity "the admin";
clarification is pending because the pre-deletion EditorLM admin count was zero.
No Supabase/Render management identity, local profile or project file was deleted.

Read-only MCP diagnosis found an existing Codex EditorLM section without its
ownership receipt. The installer correctly preserved that unverified connection.
Repair remains pending explicit approval; do not delete or overwrite live MCP
settings. The separately versioned capabilities-1.4.0 packages remain untouched.

## Historical owner-test correction — 2.0.5, 2026-09-06

**Additional browser feedback change (not deployed):** Open EditorLM now has a
tested server-page enhancement that explains continuing setup inside VS Code
after submit and leaves an explicit retry button. It preserves the existing
POST/303 callback and does not claim success from a click. The account-service
suite passed 78 tests and the browser-script behavior test passed. Manual account
service publication and native visual acceptance remain pending; no new client
installer is required for that change.

Owner testing found a stuck Back to choices button, mixed English/Hebrew UI,
an unwanted main-page logout button, an awkward prefilled folder path, and a
second apparent freeze after native agent installation. Read-only inspection of
the local installation journal confirmed one cancelled operation and a later
failed operation with `registration_inventory_invalid`. The local ownership
inventory is valid legacy schema 1 from 1.4.0, not corrupt account data.

The client now:

- Observes transaction progress independently of optional host diagnostics.
  Cancellation returns to editable choices, and install failures show safe errors
  and retry instead of leaving the disabled approval screen visible.
- Reads validated schema-1 ownership entries without changing host configuration;
  the next inventory save adds schema-2 installation identities and keeps every
  old entry. Invalid entries still fail closed. No live inventory was changed
  during diagnosis/testing.
- Starts new setup in English, ignores the legacy global language, and shares an
  explicit interface choice across the wizard, sidebar and welcome page. A
  workspace-local choice survives reload; a folder handoff preserves languages
  and packages only for the selected folder/account. Chat/document choices stay
  separate from interface language.
- Keeps sign-out/change-account only in the sidebar. The separate folder step
  opens VS Code's native folder chooser for an existing folder or a new folder
  created there; `forceReuseWindow: true` keeps the selected EditorLM profile in
  the same window. No default My Project folder or full-path input remains.
- Reopens unfinished setup after reload and offers explicit resume. It does not
  automatically install/retry packages on startup.

Release verification passed: **379 Node tests, zero failures, two optional skips**
(381 total), including **103 managed-service Python tests**. VSIX isolation,
tokenizer/WASM checks and Inno compilation passed. The 2.0.5 EXE/VSIX pair is
in `release/` and has not been launched. The old 2.0.4 VSIX was deleted; the 2.0.4
EXE is still locked by its running installer and must be removed only after that
installer closes. It was not terminated. Artifact hashes and results are in the
execution evidence. Native post-fix acceptance remains **open**, including
same-window folder selection, visual language/layout checks, full selected-agent
installation/connection, cancellation/retry and logout/account switching. VS Code
and provider-owned dialogs follow their own language settings. No deployment or
automatic sync setting changed; capabilities-1.4.0 remains in use.

## Historical owner-test correction — 2.0.4, 2026-09-06

The owner's 2.0.3 screenshot confirms the EditorLM sidebar is selected and both
registration surfaces use English. Email submission instead displayed the generic
uncertain-send error. Installed VS Code's URI serializer was reproduced locally:
`toString()` encodes `windowId=7` as `windowId%3D7`, which the strict desktop callback
validator rejects before the first HTTP request. The corrected client uses
`toString(true)` while retaining the same exact callback allowlist. A regression
test with VS Code-style serialization failed before the fix and passes afterward.
Release verification passed: 372 Node tests, two optional skips, including 103
managed-service Python tests; isolated VSIX exclusion/loading/tokenizer checks and
Inno compilation passed. The 2.0.4 EXE/VSIX pair is in `release/`; the superseded
2.0.3 pair was deleted after verification and capabilities-1.4.0 preserved. The
new installer has not been run. No server update or account reset is needed.

Native email delivery/verification, original-window return, Continue Setup, folder
setup, selected-package installation and logout/account switching remain open.
The server is still on the previously verified `b306231` deployment, and signed
capability packages remain 1.4.0.

## Historical owner-test correction — 2.0.3, 2026-09-06

Owner testing of 2.0.2 showed the setup editor with Explorer selected and Hebrew
email labels before language selection. The delayed welcome path reopened Explorer
after initial EditorLM activation. All onboarding entry points now select EditorLM
and focus `editorlm.home` using its contributed view command. Registration uses
English for both the welcome page and sidebar, including email requests and
feedback, rather than inheriting a previous capability setup's saved language.
Language selection remains in capability setup. The 2.0.3 EXE/VSIX pair is built
and package-verified in `release/`: 371 Node tests passed, two optional skips,
including 103 managed-service Python tests. Isolated VSIX loading/tokenizer checks
and Inno compilation passed. The superseded 2.0.2 pair was removed after
verification. The new installer has not been run; native acceptance remains open.

The account service was manually deployed in this test session from `8e558d0` to
`b30623130ad6c6a05c3f9a45836bc2ea10e19316`. Render deployment
`dep-daeg1m1t0dsc73a2t630` reported **Deploy succeeded | Live** on 2026-09-06 at
08:58:42 GMT+3. Deployment/sync settings were not changed. No additional server
deployment is required for these client UI corrections. Native sidebar, email
return, Continue Setup, folder setup, packages and account switching remain to be
tested by the owner. The signed `capabilities-1.4.0` packages remain in use.

## Historical Accounts owner-test candidate — 2.0.2, 2026-09-06

The new EXE/VSIX pair is built and verified under `release/`; obsolete 2.0.0 and
2.0.1 installers were deleted. Current signed capability packages remain 1.4.0.
This update routes email return to the originating VS Code window, reuses the
setup tab, opens the EditorLM sidebar at activation, replaces the folder picker
with an explained inline step, and exposes **Sign out or change account**.

Verification: 370 Node passed, two optional skips; 103 managed-service Python and
77 account-service Python tests passed. The real local Auth/SMTP/PostgreSQL suite
passed 19 scenarios. Actual VSIX exclusion, isolated loading/tokenizer checks and
Windows installer compilation passed. The EXE is unsigned and was not run.

**Server-first gate:** account commit `934b86d` is pushed for deployment; live
deployment is not yet verified. The new client sends a field rejected by the old
strict server model, so do not begin installed-client registration until that
server is Live and checked. Native same-window return, inline folder creation,
immediate sidebar and account switching remain owner acceptance checks. No
database, managed-service, embedding, account reset or hosting-setting changes
belong to this patch. See [Windows installer](Windows_Installer.md) and
[execution evidence](../Accounts_and_Billing/04_Execution_Evidence.md).

## Historical Accounts owner-test candidate — 2.0.1, 2026-09-06

Tester handoff: [2.0.1 registration update](Release_2.0.1.md).

Windows VSIX and EXE are built and checked in `release/`. The release pipeline
passed 362 Node tests (2 optional skips), including the managed-service Python
suite and isolated Windows publisher checks. Actual package exclusion, isolated loading,
tokenizer/WASM, Windows PowerShell parsing and Inno compilation passed. The owner
requested major baseline **2.0.0**; patch **2.0.1** moves email entry into the
registration page and panel. Eight new regression tests and an isolated Chrome
preview cover validation, progress, retry, RTL, narrow layout and duplicate sends.
Published capability packages remain unchanged at 1.4.0. The EXE is unsigned and
has not been run. Only the latest client pair belongs in the active release folder.

The fresh Accounts baseline, account host,
embedding Edge version 13 and managed service catalog 25 are deployed. The owner
approved first signup and its 2,000,000-token grant; both are enabled. Checkout
is off, with no daily/weekly caps. No database reset or historical migration
replay is required. See [execution evidence](../Accounts_and_Billing/04_Execution_Evidence.md).

The owner received the first email in Junk, then encountered a Chromium
form-origin failure returning to EditorLM. Its server-only header correction is
Live at `8e558d0`; HTTPS health and the corrected header are independently verified.
The owner reached one verified hosted account and one 2M grant, then explicitly
requested closing the test account and removing its Auth identity. Its unused
grant was cancelled through the ledger; closure history is retained, not purged.
Zero Auth users/open accounts remain, so the owner can register again using a new
link. Complete installed-client sign-in, OAuth, admin/MFA and authenticated
embedding still need end-to-end testing. An email is requested inside EditorLM,
not by opening the account website. Local Playwright checks and packaging do not
establish installed-host or public-release acceptance. Mac and payments remain
deferred; the automatic deployment controller remains disabled.

## Historical Windows test candidate — 1.4.3, 2026-09-05

The user approved packaging the reviewed corrections for local testing. Matching
VSIX and EXE files are built in `release/`. The complete release run passed 298
Node tests, with 2 optional tests skipped (300 total), and all 48 Python service
tests. Package exclusion checks, isolated extension loading, tokenizer/WASM
execution, Windows PowerShell parsing and Inno Setup compilation passed. Hashes
are recorded in the implementation log. No installer was run in this release task.

**Blocker at that historical checkpoint, now resolved:** the public service
reported catalog 21 (local catalog 25), and a read-only REST check reported
`PGRST202` for `authorize_capability_transport_request`. Migration `202609040002`
had required separate approval. The subsequent verified fresh baseline and
coordinated deployment supersede this migration instruction; do not replay it.
No production database change was made by that packaging step.
Clients below 1.4.0 are intentionally unsupported. Verify state-query preservation
in the account redirect allowlist and real email sign-in before distribution.
Native host, French OCR, accessibility and uninstall checks remain open; macOS is
deferred. Independent managed body signatures remain a separate decision, not an
implemented security claim. Older candidate entries below are historical.

## Historical correction candidate — 1.4.2

The user-trial duplicate core-skill failure and the plan's three code-level review
findings are corrected. Final automated result: 256 Node passed, 2 skipped (258 total),
41 Python service tests passed. VSIX inspection/loading and Windows EXE packaging
passed. Local browser preview verified Hebrew switching, included OCR cards and
inline confirmation/cancellation. Native signed-in setup, French OCR and full
uninstall/reinstall remain release-evaluation gates. Visible custom skills and
project-independent onboarding remain planned work. Older status entries below are
historical; the production capability catalog is already published at 1.4.0.

## 1.4.0 preparation — 2026-09-04

The Windows VSIX and EXE are built, not distributed. Signed core/provider/medical/French
releases and publication SQL are prepared. Automated checks: 253 Node passed, 2 skipped;
41 Python service tests passed. The VSIX passed isolated loading and installation into
a separate VS Code profile; both agent extensions remained absent until user selection.
The local non-root read-only service image passed offline health and asset checks.
Still required: approved production capability migration, deployed catalog/assets/service,
authenticated end-to-end setup with each host selection, French scan OCR, and native
uninstall/reinstall evidence. Mac is deferred. See the implementation log for hashes.

## Purpose

The standing release gate for EditorLM. Implementation completeness is tracked in the
[implementation completion register](../Implementation/00_Overview.md); this document lists what must be
*verified* before a release is offered beyond the closed beta, and what is deliberately out of scope.

Detailed evaluation procedures live in [Stage 12 — Evaluation, Privacy, and Packaging](12_Evaluation_Privacy_and_Packaging.md).
Installer specifics live in [Windows Installer](Windows_Installer.md) and [macOS Installer](macOS_Installer.md).
Service deployment lives in [Managed Service Deployment](Managed_Service_Deployment.md).

This document replaces the evaluation half of the former Stage 15 tracker, which is archived.

## Current gate status

Current distribution targets Windows x64. The user deferred macOS because no test
machine is available; Mac requirements below are future gates, not Windows gates.
The capability signing key and five immutable 1.4.0 packages remain in place.
The verified fresh Accounts baseline includes capability transport authorization
and provisioning. All three services are deployed. Real sign-in and the hosted
account/embedding/admin and installed-host evaluations above remain open; local
test results do not close these gates.

## Consolidated release evaluations

These checks validate finished implementation; they are not additional user-facing workflow stages:

1. Run Project Definition from a clear user description after source registration; confirm immediate `work/PROJECT_SUBJECT.md` draft creation, file review, direct revision, agreement marking, and no redundant ask-before-drafting step. Confirm that a direct later-action request receives one brief recommendation and proceeds in the same response, Plan creation has no second approval marker, a user-supplied exact evidence-packet page list is not presented again for approval, and a user can end incremental document-edit approvals and request all remaining changes at once. Then run reproducible real-session source processing across readable and complex formats, including approval behavior, difficult CSV/HTML cases, and a long-document scenario above 30,000 tokens; verify exact coverage, source preservation, summaries, and fresh-task navigation.
2. Run the representative selectable/OCR/agent-vision corpus across supported platforms, including mixed Hebrew/English pages, rotation, columns, poor scans, interruption/resume, page provenance, and measured accuracy/cost/latency.
3. Measure page-aware retrieval on a human-labelled corpus, including coherent cross-page chunks and candidate-page recall.
4. Run reproducible DOCX/PPTX creation from starters and examples, source/reference verification, template preservation, rendered inspection, and proof that writing artifacts never enter the corpus. In the installed VSIX, click several links to different pages of the same short and long Unicode-named PDF in changing order; confirm each opens the exact requested page and that the local PDF-navigation channel records matching requested/applied page values.
5. Test evidence-PDF copying with scanned Hebrew/English pages, rotation, annotations, forms, layers, and digital signatures; compare every output page visually with its original.
6. Verify current VSIX-only setup, upgrade, uninstall, MCP cleanup, privacy, allowance, lost-response, and representative performance behavior. Run the canonical single-window Windows installer through fresh-install, existing-profile, runtime-only, controlled-failure (including useful-log and pre-log failure messages), prominent in-window Restricted Mode approval, EditorLM email send/receipt/link/callback registration (including Spam/Junk and resend guidance), Codex sign-in guidance, folder selection, automatic EditorLM-panel opening/focus, English/Hebrew selection, project creation from a folder without `.vscode/`, and existing-project upgrade cases. Confirm no startup mutation or registry error occurs in an uninitialized folder, no Command Prompt or Windows Terminal window appears or remains, and the English-only PowerShell payload parses under Windows PowerShell 5.1.
7. Run the unsigned single-window macOS installer on a clean Apple-silicon Mac and later an Intel Mac, covering activation receipt routing, checklist refresh, exactly one intended window, update/failure behavior, complete onboarding, and permissions. Complete [Stage 23 — macOS Feature Parity](../Implementation/23_macOS_Feature_Parity.md) as part of this gate: the provisioned native OCR runtime and the Word automation path must both pass on a clean Mac. macOS parity is a committed release requirement, not an optional extension.

8. Keep the current Accounts contract covered by `npm run test:accounts-db` and
   `npm run test:accounts-auth`: real isolated PostgreSQL, Auth, SMTP and PostgREST,
   without Docker. The latest runs passed 81 database and 19 Auth checks, including
   first activation, concurrent accounting and exactly-once grants. Historical
   allowance-contract tests are not an instruction to replay old migrations or
   test destructive fixtures against production. Hosted authenticated checks are
   separate and remain pending.

## Work intentionally outside the closed beta

- Stage 11 authenticated retrieval from third-party sites.
- Broader public-service security/performance evaluation beyond the owner pilot.
- Encrypted evidence-PDF input and generated evidence-packet index pages.
- Payment collection, subscriptions, Stripe, taxes, and paid top-ups. Access, credit
  accounting, and payment are now planned in
  [Accounts, Self-Signup, and Billing Plan](../Accounts_and_Billing/00_Accounts_Signup_and_Billing_Plan.md);
  its Phase A free-signup and manual-credit implementation is now entering owner
  acceptance; Phase B remains outside the closed beta.
- Automatic translation of managed default skills into arbitrary selected conversation languages.
- Standalone Code - OSS application.
- Windows installer code signing, Mac notarization, formal support and broader
  public distribution operations. Custom SMTP and basic operational controls
  are configured for this beta, with actual email/alert delivery still to verify.

## Not gates — housekeeping

These are opportunities, not release blockers. Nothing here can fail a release.

- **Replace the bundled PDF viewer.** EditorLM ships its own corrected Apache-2.0 viewer and copied PDF.js assets because the upstream extension mishandled exact-page links. [mathematic-inc/vscode-pdf PR #61](https://github.com/mathematic-inc/vscode-pdf/pull/61) merged on 2026-08-27 with commit `5eb70112a54b89644704579d6993d32cbefee053`, after v0.2.1 was published. As of 2026-09-04 no upstream release contains it. When one does, install it, verify EditorLM's exact-page links against it, and if it passes, remove the bundled viewer and its copied assets.

## Adding to this list

An item belongs here only if it verifies delivered behaviour before release. Unfinished *implementation*
belongs in a stage document; unplanned work belongs in `Docs/Future_Plans/`. Remove an item when it passes,
recording the result in the [Implementation Log](../Implementation/ImplementationLog.md).
