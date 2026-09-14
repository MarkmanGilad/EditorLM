# EditorLM Implementation Log

## 2026-09-12 — Local registry replacement recovery and image routing

- Follow-up: managed process errors now distinguish missing files, unsupported extraction, dependency/runtime failures, access errors, terminated processes and output limits. Messages include the operation and an actionable next step; unknown failures retain the exit code when available. Background OCR and unstructured rendering failures use the same diagnostics. Secondary corpus-refresh failures no longer replace the original processing cause, and raw source text/tracebacks are not exposed through public errors. Compilation and 56 focused tests passed, with two optional evidence-rendering tests skipped; a real Python failure test verified preservation through both refresh failure and the public error boundary. This remains a local source change, not an installed release.

- User-project diagnostic logs showed repeated EPERM failures replacing the source registry, plus EBUSY failures opening sources. A subsequent read-only reproduction with the installed tools returned `FileNotFoundError` for all three reported PDF/PPTX paths: `SGD - Cognition.pptx`, `חזרה למבחן.pptx`, and `Exsercize.pdf`. Those paths remain in the registry but the files are currently absent; this establishes the current failure, not when or why the files disappeared. The installed JPG extractor failed on an isolated copy with `ValueError: This source format has no local extractor.`
- All nine pending converted OU notebooks registered successfully on isolated copies using the installed 2.2.4 registration code, without the local fixes. Original hashes/content were preserved. Their absence from the live registry is confirmed; the original watcher/reconciliation failure remains undetermined. The logged access failures do not identify which process held the files, so Dropbox causation is not established.
- Both registry writers now retry transient replacement failures for a bounded interval without deleting the current file. Images receive OCR/agent-vision guidance instead of being routed to the unsupported image extraction path. Python access failures receive a bounded diagnostic without exposing raw stderr.
- Validation: TypeScript compilation and 47 focused Node tests passed; the Python atomic-publication test passed transient, persistent and non-retryable failure cases. No user-project files or managed tools were modified; no installer was built or installed. Live recovery and registration of pending sources remain unverified.

## 2026-09-10 — Release 2.1.9

- Packaged workflow approval-boundary changes and verified VSIX, Windows installer and macOS bundle; retained verified viewer packages. Full suite: 568 passed, four optional skips; all 110 service tests passed.
- Catalog 51 remains undeployed; behavioral and installed-app acceptance remain open. Package hashes and checks are in [Release 2.1.9](../Operations/Release_2.1.9.md).


## 2026-09-10 — Clarify source-scope approval during requested writing

- Writing permission retains the requested document but does not expand processing/classification scope. The workflow now requires one explicit approval for a proposed unapproved scope, then continues to writing without renewed writing approval.
- Aligned stage 09 and its overview, separated the two acceptance cases and expanded the served-content assertions. All 110 service tests passed; catalog 51 / workflow 1.0.11. Skill bodies and minimum client versions are unchanged; no deployment or behavioral acceptance performed.


## 2026-09-10 — Restore and shorten stage 09 guidance after review

- Reproduced two failing skill-store tests after source-processing and classification lost their approval-boundary edits. Restored only those changes; no parallel-summary experiment was restored.
- Removed repeated shared rules from task skills, clarified unprocessed evidence, and retained content checks at the canonical workflow and skill locations. Catalog 50 / workflow 1.0.10 and all seven affected skill versions now identify the corrected guidance.
- Fresh validation: 110 service tests and 100 focused client tests passed; TypeScript compiled. The earlier passing result predates the regression and is not evidence for the reverted state. Stage 09 section D records the corrected file hashes; behavioral acceptance and deployment remain open.

## 2026-09-10 — Document stage 09 approval boundaries (local development)

- Implemented the requested processing/writing boundary in the shared workflow, seven skills and the evidence-review legal reference. Medical processing updates the evidence index; impairment-summary writing requires explicit permission, and an argument can proceed from complete indexed evidence without an extra summary file.
- Preserved automatic embedding, direct writing without unrequested plans, existing writing approval on resumption and latest-user-instruction precedence. Added inquiry continuation records with actual readiness/coverage checks.
- Incremented guidance catalog/workflow and affected skill versions without changing minimum client versions. Clarified the generated project map and repository medical-document guidance; no new tool, UI gate, installer or deployment.
- Validation: 110 service tests passed with the existing isolated Python runtime, TypeScript compiled, and 100 focused project-workflow/gateway tests passed. The default Python lacked httpx; no dependencies were installed. Agent behavioral acceptance remains open and is explicitly separate from loading tests in [stage 09](../Document_plan/implementation/09_Workflow_Approval_Boundaries.md).


## 2026-09-09 — Release 2.1.2: shared lock recovery and HTML viewing

- Implemented the owner's lock review requirements in Node and Python: 10-second empty-directory grace, atomic empty-directory recovery, bounded retry of transient owner/directory deletion errors, and cleanup that preserves the action outcome. Added `registry_busy` routing and neutral fallback bridge guidance.
- Confirmed automatic initialized-project activation refresh installs the new Python helper; added old-helper replacement coverage. Includes the previously approved HTML/HTM editor associations, preserving explicit user settings.
- All nine lock tests, including actual concurrent Node/Python writes, passed. Full suite: 562 passed, three optional skipped, no failures; Python service: 107 passed. Final code passed 3,000 Dropbox lock cycles. Verified VSIX and EXE 2.1.2; details are in [Release 2.1.2](../Operations/Release_2.1.2.md). The owner subsequently closed the old installer and all superseded installers were removed.
- No service deployment or capability version change. Osmo 6 processing and project files remain untouched; owner will review and resume after installation/reload.

## 2026-09-09 — Default HTML viewer (next release)

- Added `*.html` and `*.htm` workspace associations to VS Code's built-in browser editor during project initialization and refresh. Explicit existing associations remain unchanged.
- TypeScript compilation and all 96 project-workflow tests passed, including default association and user-setting preservation checks. Not packaged or released yet.
- Read-only Osmo 6 diagnosis found a failed OCR job with `Source registry is busy; retry after current operation.` during registry saving. The lock was absent when inspected; its previous owner and the reported bridge disconnection cause remain unconfirmed. No OCR or bridge implementation changes were made for this report.

### Follow-up diagnosis — registry lock cleanup failure

- Subsequent inspection confirmed an empty lock directory, no owner file and no active OCR process; the live bridge answered status requests. The earlier absence observation does not describe the current state.
- At 2026-09-08 21:15:41 UTC, the Osmo 6 session called `editorlm_update_source_record` for the regulations summary. Registry and corpus files were written at 21:15:41.792–.794; the remaining lock directory changed at .795; the call returned `bridge_error`. OCR artifacts were written at 21:16:49, then both OCR registry saves timed out, followed by the completion callback's corpus-refresh timeout.
- Reproduced using the unchanged compiled `withRegistryLock` with an empty action in isolated scratch directories: an initial workspace run failed on iteration 19; three elevated runs in the Dropbox workspace failed on iterations 8, 29 and 47 with `EBUSY` from `rmdir`, each leaving an empty lock. Three control runs in Windows Temp each passed 1,000 cycles. No OCR, source content or live-project mutation was needed to reproduce the defect.
- Cleanup removes `owner` before removing the directory, with no retry for a transient directory-removal failure. Recovery only handles a readable owner PID belonging to a dead process, so an ownerless directory blocks future writers indefinitely through repeated 30-second timeouts. The generic public-error mapper converts uppercase filesystem error codes into the misleading `bridge_error` reopen guidance.
- Evidence strongly links the trigger to the synchronized-directory environment, but does not identify which process or filesystem filter held the transient handle. The original raw filesystem exception was not retained. The reproducible product defect is non-resilient lock cleanup plus missing ownerless-lock recovery and misleading error reporting. No product code or Osmo 6 state was changed; scratch failures were retained for diagnosis.

## 2026-09-08 — Document plan: registry and corpus only (local development)

- Implemented [document stage 1](../Document_plan/implementation/01_Registry_and_Corpus.md): one-source MCP read/update, version-checked navigation fields, shared atomic registry commits and automatic corpus generation in TypeScript/Python, including OCR completion/failure refresh.
- Readiness now uses registered completion plus source/canonical/product fingerprints, with one-time marked baseline adoption for eligible legacy records. Existing embedding fingerprints and vectors are unchanged. Unprocessed sources appear in the map without being counted as processed.
- Updated only related managed skill sources/references and the tool guide. Both current summaries and the long-source workflow remain; no later document stage was implemented. Added registry migration/concurrency/version/failure tests and updated affected MCP/runtime/readiness fixtures.
- No VSIX, installer, live service publication or trial-project changes. Skill versions and the matching minimum-client release gate must be set when publishing the tested tools and guidance together. Validation results are recorded in the linked stage document.
- Follow-up review: scoped live-version status with lightweight unscoped OCR polling; unresolved-page correction and republication without another OCR run; bounded background stderr and actionable source-change diagnostics; readiness invalidation refreshes stale map rows. Preserved immediate Python-save refresh, strict fingerprint validation and damaged registries. Corrected the obsolete completion-marker instruction in `CLAUDE.md`. All 143 focused registry/processing/MCP/embedding tests passed.
- Follow-up completion: both registry writers preserve the previous valid bytes in `source-registry.json.bak` before atomic replacement, refuse to overwrite it with damaged JSON, and provide explicit recovery guidance. OCR status exposes unresolved-page count and the resolution tool. Compile and all 145 focused tests passed; strict source fingerprinting remains unchanged.

- Approved metadata policy: routine registration skips hashing when size/time and the stored source baseline match. Full processing/read/update/embedding/search checks remain. Detected changes refresh registry/map without relabelling historical products, and force the next registration to verify content. A metadata-only change updates its verified stat baseline once.

- Approved simplification: removed the document-stage-1 registry migration, historical completion-marker parsing, adoption fields and legacy-baseline tests. Embedding fixtures now register and report completion through current APIs. Registry backups, validation and unrelated migration mechanisms remain unchanged. Compile and all 145 focused tests passed. The unrelated settings lock failure in the broad run passed on isolated retry (5 tests); known DPAPI/httpx environment failures remain.

## 2026-09-06 — New Windows profile hides built-in Copilot Chat (development)

- Owner clarified that the unwanted tab is Chat alongside Claude Code and Codex.
  Added only a fresh-profile installer default, `chat.disableAIFeatures: true`,
  after creating the named EditorLM profile. No shared sidebar close, agent
  removal, existing profile overwrite or active-installation changes.
- Local VS Code source supplies defaultProfile.globalStorageHome to extension
  hosts; the older extension-startup guard expects a profile-specific storage
  path and can therefore skip this default. The installer uses the actual named
  profile registry instead, with strict location/shared-settings safeguards and
  atomic CreateNew. Existing/ambiguous/portable configurations stay untouched.
- Compile and all 11 focused Copilot/installer/agent-selection/progress/renderer/
  tab-cleanup tests passed. The new PowerShell fixture executes the actual helper,
  verifies only one setting, preserves user JSONC and default-profile settings,
  and rejects shared, ambiguous, unsafe-location and portable cases. Initial test
  harness escaping was corrected; no live installer was run. Packaging and clean
  Sandbox UI acceptance remain pending. No Mac installer or VSIX changes.

## 2026-09-06 — Release 2.0.23 (VSIX only)

- Packaged the approved interface-language and sidebar live-refresh fixes below;
  no additional product changes. Incremented package and lockfile to 2.0.23.
- Compile, capability preflight, 70 focused tests, isolated packaged extension/
  tokenizer/WASM loading and version/three changed-module byte parity passed.
  Full regression and native installed acceptance remain separate.
- VSIX size/hash recorded in Release Readiness. Superseded 2.0.22 VSIX retired;
  last verified EXE 2.0.22 and capabilities-1.4.0 retained. No new EXE/Mac package,
  active extension installation, project changes or remote push. Release source,
  version and verification documentation committed locally per release policy.

## 2026-09-06 — Preserve sidebar controls during live data refresh (development)

- After owner approval, changed only sidebar presentation updates: routine
  source counts, balance amounts and snapshot times now patch text through
  webview messages instead of replacing the document. Buttons and Balance
  details retain their DOM nodes, focus and disclosure state. Layout, locale,
  sign-in and account-state transitions still use the existing full renderer.
- Document identifiers reject stale updates; a ready handshake recovers the
  latest counters if an update arrives while the document loads. Snapshot expiry
  retains one rearmed timer; stale snapshots are not repeatedly polled.
- No source-processing, usage calculation, account-service, settings action,
  installer or managed-skill changes. Earlier approved locale fixes remain.
- Verification: compile and 70 focused account/display/panel/locale/help/sign-in/
  usage-history/setup tests passed, including four new live-update tests.
  Isolated Chromium: nine English text/icon/edge clicks and three Hebrew clicks
  succeeded with a data update between mouse-down and mouse-up. Balance details
  opened under the same interleaving in both languages and stayed open through
  subsequent updates. Enter/Space and DOM identity checks passed; English run
  reported no page errors. These are fixture checks, not live VS Code acceptance.
- Diagnostic server/browser closed and temporary harness removed. Source only:
  no live installation, release packaging, commit or push in this change.

## 2026-09-06 — Interface-language refresh and panel click diagnosis (development)

- Audited English local Help, Settings, Account/usage, welcome/consent/sign-in
  and sidebar copies across account states. Existing translations were present;
  open Help and Account tabs retained their original language after a change.
  They now update their content and tab titles on the existing locale event.
  Welcome titles follow the same choice. Native language names in selectors
  intentionally retain their own spelling. No browser authentication changes.
- Account language replacement preserves its in-flight action lock, ignores old
  email reads and handles action completion before the replacement document is
  ready. Locale listeners detach when tabs close. No duplicate usage attachment,
  remote action or new tab is triggered by changing language.
- Separate read-only click diagnosis: all nine tested text/icon/edge clicks on
  Help/Settings/Account succeeded in an isolated Chromium panel. Reloading the
  document between mouse-down and mouse-up lost all three commands; Balance
  details opened normally but not with that interleaving. This reproduces a
  mechanism consistent with full webview replacement in the existing renderer,
  not proof of the owner's live VS Code failure. An initial document.write
  harness was invalidated by CSP; the final fresh-navigation run had no errors.
  No click behavior, panel refresh policy or live installation changed.
- Source only; packaging and native acceptance remain separate. Mac installer
  work was paused at the owner's request without product changes.
- Verification: compile and 67 focused tests passed (44 language/account/help/
  sign-in/usage and 23 setup/connection/modular-project tests). Chromium confirmed
  English headings and body text for Account, Help,
  Settings and Welcome; language-option native names were excluded deliberately.
  The diagnostic browser/server were closed; the active user project was untouched.

## 2026-09-06 — Release 2.0.22

- Made Refresh usage use the normal filled primary-button style before hover,
  in both languages. Removed only its secondary class; event handling and usage
  calculations are unchanged. Added a focused default-style regression test.
- Compile, capability preflight and all 42 focused account/panel/usage/history/
  identity tests passed. Isolated VSIX loading/tokenizer/WASM, version/four-module
  byte parity and Inno Setup compilation passed. Full regression not repeated;
  installed visual acceptance remains pending.
- Owner requested packaging, commit and push, including the previously local
  2.0.21 history-start correction. Verified 2.0.22 EXE/VSIX hashes in Release
  Readiness; superseded 2.0.21 pair retired, capabilities-1.4.0 preserved. No live
  project changes, extension installation or manual service deployment.

## 2026-09-06 — Release 2.0.21

- Focused correction for existing projects whose usage UUID was created after
  their work: safely eligible history starts at current folder creation, not the
  later UUID timestamp. Guarded by unchanged physical identity, original location,
  and pre-existing map/ledger creation-time ordering. No account, embedding,
  source-processing or installer behavior changes.
- Replays cursors inside the existing transaction; preserves UUID and existing
  events, excludes earlier same-path history, and deduplicates repeated refreshes.
- Compile and 60 focused tests passed, including the Windows file-tunneling
  new-initialization regression, replay/deduplication, account/panel independence,
  embedding and modular initialization. A read-only real-project eligibility
  check selected 2026-09-06T15:06:27.283Z without updating its ledger or identity.
- Built EXE/VSIX 2.0.21; compile, capability preflight and all 60 focused tests
  passed again. Isolated VSIX module/tokenizer/WASM loading, changed-module byte
  parity, version verification and Inno Setup compilation passed. Hashes recorded
  in Release Readiness. Full regression not repeated; native acceptance pending.
- Retired the verified 2.0.20 installer pair; preserved capabilities-1.4.0. No live
  installation, project mutation or service deployment performed.

## 2026-09-06 — Release 2.0.20

- Owner-authorized packaging, commit and push of the focused project-usage
  discovery/identity fixes. Incremented package/lockfile versions; no additional
  product changes during packaging and no live installation or project migration.
- Compile/capability preflight and full serial regression passed: **465 Node
  passed, zero failures, two optional skips (467 total)**; all **103 Python
  managed-service tests passed**. Used existing dependencies and temporary projects.
- Offline cached vsce packaging, isolated VSIX loading/tokenizer/WASM, version and
  nine-module byte parity, and Inno Setup build passed. Native installed acceptance
  remains pending. Hashes/sizes are recorded in Release Readiness.
- Keep only the verified 2.0.20 EXE/VSIX pair; retire 2.0.19 installers and preserve
  the independent capabilities-1.4.0 package. Do not commit installer binaries or
  private project diagnostics. No manual service deployment is part of this action.

## 2026-09-06 — Usage discovery and persistent project identity (development only)

- Fixed history-import starvation: project-matching headers get priority and one
  large session cannot spend the whole pass before other agents. Unknown and
  mixed-folder histories retain a bounded fallback scan. No host logs are modified.
- Added a local immutable project UUID, ledger binding, hashed location/time
  windows and generation-aware usage caching. Reopening is duplicate-safe; moves
  and complete backups preserve collected usage; recreation at the same path is
  a new identity and does not automatically inherit old agent history.
- Migration retains existing ledger totals with an explicit legacy-attribution
  warning. Pre-identity/unobserved-gap agent activity is not guessed. Local
  embedding measurements, account allowance, authentication and source-processing
  operations are unchanged. A best-effort identity creation hook is the only
  project-initialization addition; identity failure cannot fail setup.
- Verification: compile passed. Full serial regression passed **464 Node tests,
  zero failures, two optional skips (466 total)** and all **103 Python service
  tests**. After the final worker-coalescing guard, recompiled and passed all
  **52 focused identity/history/usage/account/panel/embedding tests**. The new
  coalescing fixture verifies that first-time ID creation does not start a second
  background worker. Tests use temporary projects only; no dependency installation.
  No live project, installed extension, account, provider settings,
  server or release binaries were changed. Package remains 2.0.19.

## 2026-09-06 — Release 2.0.19

- Incremented package/lockfile versions and built the Windows installer/VSIX pair
  from the approved local account-email and project-token-usage changes. No further
  product behavior changes were made during packaging.
- Compile and full serial release regression passed: **449 Node passed, 0 failed,
  2 optional skips (451 total)**; all **103 Python managed-service tests passed**.
  Used the existing `.test-runtime` interpreter; no dependency installation.
- Capability-publication preflight, isolated VSIX module/tokenizer/WASM checks,
  packaged usage-module byte parity and Inno Setup compilation passed. Used cached
  vsce 3.9.2 offline. Native installation/visual acceptance remains pending.
- Installer hashes and sizes are in [Release Readiness](../Operations/Release_Readiness.md).
  Only the newest verified installer pair remains; `capabilities-1.4.0` is preserved.
- Owner-authorized commit/push includes the 26 earlier unpushed approved commits;
  repository main had no divergent remote commits at preflight. No manual server
  deployment, account mutation, installed extension update or active-project changes.

## 2026-09-06 — Local project token usage (development only)

- Added the Account page's independent current-project usage section: daily and
  cumulative counts by agent/model, agent subtotals, update timestamp, fixed local
  timezone and explicit partial/unavailable coverage. No prices or cost estimates.
- Added a bounded incremental background worker and separate `.editorlm/usage.sqlite`
  ledger. Codex and Claude host logs remain read-only. Imported metadata excludes
  conversation/source text and credentials. Existing embedding source-batch usage
  is read through a separate read-only index connection, without modifying its schema.
- With the owner's subsequent approval, added one observation call after successful
  semantic-query responses. The metadata-only append journal preserves the original
  request ID for deduplication. Cache hits and failed requests add no records; a
  recording failure cannot fail the search. No request, ranking, cache or recovery
  logic was replaced. Only the newly owned usage files bypass the general UI/source
  watcher, avoiding observation-triggered panel refreshes.
- Verification: compile and 60 focused usage/embedding/account regression tests
  passed. A serial full-suite run with the existing `.test-runtime` Python environment
  reported 442 passed, 2 skipped and 3 Windows DPAPI environment failures (447 total),
  including all 103 Python managed-service tests passing. The three failing DPAPI
  cases passed when rerun outside the restricted runner (all 11 tests in those files
  passed). An earlier parallel run used the wrong Python interpreter and hit unrelated
  timing-sensitive setup-lock failures; the serial rerun resolved those without code
  changes. Final edge-case and watcher tests are included in the focused result.
- No installed extension, live user project, account, agent configuration, server or
  installer was changed. Package version stays 2.0.18; packaging/native acceptance
  is a separate next step. See [Local Project Token Usage](24_Local_Project_Token_Usage.md)
  for the data model, limits and honest coverage constraints.

## 2026-09-06 — Optional excluded folder and profile-scoped Copilot default

- Removed `sources/excluded` from the automatic project-folder list. New project
  initialization and restore leave `sources/` empty; a manually created excluded
  folder and its files are preserved. Its existing processing/index exclusion is
  unchanged. Getting Started labels it optional and says to create it only when
  needed, alongside starter/examples/templates.
- On extension activation, set `chat.disableAIFeatures=true` only when the current
  file-based VS Code profile is identified as EditorLM and has independent
  settings. Default/other profiles, inherited settings, the apply-to-all-profiles
  list, unknown profile metadata and explicit existing true/false choices are
  preserved. No assistant extension is uninstalled; no sidebar-wide close command
  is issued. This uses VS Code's Copilot setting, not EditorLM's MCP configuration.
- Focused verification passed 103 project-layout/workflow/help/Copilot tests.
  This is isolated local verification; no owner profile was changed and native
  installed-host visual acceptance is still pending.
- Release 2.0.18: `npm run package:release` completed successfully, including
  its test/build gates, isolated VSIX extension-module and tokenizer/WASM checks,
  and Inno Setup compilation. No live installation or server deployment was run.
  Superseded 2.0.17 installer binaries were removed after verification; the
  independently versioned capabilities package was preserved.
  - EXE: 19,446,132 bytes; SHA-256
    `0d31d2ca29dd68d4d43ded41a30a61ef1ce6aee7df33c3fd566bf5388b66fcba`.
  - VSIX: 19,652,186 bytes; SHA-256
    `49776fd894c769460b9406fde61056d13c5bcd80ee3515b9ab4ea178d30f35f5`.

## 2026-09-06 — Existing-project sign-in opens the general guide

- After an active sign-in with usage consent in an initialized project, replace
  the open legacy welcome/setup page with the existing Getting Started guide.
  Detach the old panel before dispatch so concurrent refreshes open the guide once.
- Keep consent, account-error and uninitialized-project screens unchanged; do not
  automatically open the guide on ordinary background refreshes without a welcome tab.
- Verification: TypeScript compilation and 12 focused welcome, guide, panel and
  account-page tests passed, including English/Hebrew re-sign-in, concurrent refresh,
  form-focus preservation and negative routing cases. No installed-host visual test.
- Source-only change: installer 2.0.16 was not rebuilt or installed. Other pending
  settings changes and the separate browser account-link investigation are not
  covered by this verification.

## 2026-09-05 — Windows 1.4.3 test-candidate build

- User approved release files, commit and push for testing; advanced `package.json`
  and `package-lock.json` from 1.4.2 to 1.4.3.
- Built matching VSIX and EXE with `npm run package:release`. All 298 runnable Node
  tests passed in one permitted run, including Windows DPAPI; two optional
  live-database/Word tests were skipped. All 48 Python service tests passed using
  the existing `.test-runtime` interpreter.
- Verified VSIX exclusions, isolated extension loading and tokenizer/WASM execution.
  Windows PowerShell parsing and Inno Setup compilation passed. The standard
  packaging warning about an absent license file remains; no license was invented.
- Rebuilt service schedule metadata without a diff and checked Python compilation.
- Kept the published signed 1.4.0 capability packages unchanged; these remain
  separate from the client patch version. No Mac package or local installation.
- The live service returned catalog 21, while source contains catalog 25. A
  read-only REST check returned `PGRST202` for the required
  `authorize_capability_transport_request` function. Requested separate approval
  for migration `202609040002`; hold the auto-deploying main push until it is
  applied and verified. No database mutation or server deployment in this build.
- Updated the plan, completion register, installer guide, release-readiness record
  and repository index to distinguish built files from live-test readiness.

| Local artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `release/editorlm-1.4.3.vsix` | 19,610,134 | `f8a2faf5a500794ff123a8ae43a342538d8c7d349d81065145829e9cbe6295f7` |
| `release/EditorLM-Setup-1.4.3.exe` | 19,402,255 | `ad7190a5222f157c83e2609e8bd245a556d879630618e74eeec629e504082339` |

## 2026-09-05 — Managed-skill next-action audit, source only

- Audited all 14 catalogued skills against the project workflow and host guide.
- Added short bullet instructions for each stopping point.
- Strengthened the shared rule in the workflow and generated `AGENTS.md`/`CLAUDE.md` guide.
- Kept automatic processing continuations automatic; preserved approvals, partial status and explicit pauses.
- Versioned all changed skills, catalog 25 and workflow 1.0.4. No deployment or client release.

Manual handoff review (instruction audit, not an independent model execution):

| Skill | User handoff / continuation |
| --- | --- |
| Project Subject | Review subject; after approval, approve the exact processing scope. |
| Source Processing | Continue approved work and embedding; otherwise request the missing page or a new scope approval. |
| Resolve Unclear Sources | Supply the named clearer page/transcription; then resume approved processing automatically. |
| Embedding | Return to the calling action; direct requests report readiness or the supported recovery action. |
| Corpus | Return to the calling action; direct requests identify the next unfinished workflow action. |
| Evidence Review | Resolve one blocking gap, or recommend planning. |
| Plan | Review/approve the plan, then draft. |
| Draft | Review the current section, or recommend Review and Verify for a complete draft. |
| Review | Approve corrections, supply missing evidence, or choose final output. |
| Finalize | Review the named output; disclose missing visual checks. |
| Research | Address one remaining evidence need or return to the requested document work. |
| Evidence Packet | Approve the exact page list or review the completed PDF. |
| Medical Classification | Review the impairment summary, or continue an already-approved argument. |
| Medical Argument | Review a partial section or verify the complete argument before finalization. |

All 14 catalogued skills pass the skill validator. An initial directory-based scan
encountered an uncatalogued directory without `SKILL.md`; validation was rerun against
the actual manifest. All 48 Python service tests pass, including exact full-body,
version and digest checks for every skill. Compile passes; Node tests: 298 passed,
2 optional skips (300 total), including the permitted isolated DPAPI rerun after its
sandbox-only failure. These checks verify delivery and structure, not a guarantee
that an agent always follows the handoff rule. Live agent checks remain pending.

## 2026-09-05 — Simplified installation UI for non-technical users, source only

Reworked setup labels and layout without changing installation authorization: three
clearly named language roles, one included English/Hebrew scan-language line, optional
additional scan languages behind a disclosure, account-labelled assistant cards and
explicitly optional specialist add-ons. Confirmation hides the choice form; visible
consent, package names, project folder and readable download amount are separated from
expandable exact IDs/versions/bytes. Assistant-download size is explicitly additional.
Progress/failure shows the current action, with technical recovery effects collapsed.
Retry applies the saved operation; editable checkboxes are not misleadingly shown on
that screen. Added Done, retained the all-selected-host readiness gate and simplified
email registration/resend/pending-access screens. Windows trust guidance is conditional
and sentence-case. Corrected the stale documentation about opening Codex automatically.

With user approval, fetched the Playwright CLI into the npm cache; no app dependency
or package-lock change was needed. `scripts/preview-setup.cjs` serves only a loopback
preview using simulated messages and local catalog metadata. Inspected English,
Hebrew RTL at 390px, confirmation, connection/completion, failure and email screenshots;
verified no horizontal overflow at 390px and Tab focus on the first language control.
Browser inspection caught a footer overlapping lower cards; removed sticky positioning.
Preview artifacts are ignored by Git and excluded from VSIX. No real installer,
native sign-in or account/service mutation was run. Native high-contrast and complete
keyboard/screen-reader evaluation remain release gates.

Compile passes. Full suite reports 297 Node passes, 2 skips and only the sandboxed
DPAPI permission failure; isolated permitted DPAPI test passes: 298/300 passed total.
All 47 Python service tests pass using the existing test interpreter. Updated the
focused UI and welcome assertions, including pending access, and reran them after
the final edits. No version bump, release build, deployment, commit or push.

## 2026-09-05 — Chronological installation/registration dry run, source only

Fixed the new review comment: waiting for the cross-window refresh lock no longer
consumes the HTTP request's 12-second budget. Added compiled-account-service
simulations for delayed lock acquisition, sibling rotation, bounded contention,
request failure/release and the complete signed-out/email/callback/pending/active/
outage/recovery/sign-out sequence. All HTTP and secret-storage boundaries are fixtures.

The chronological review found a separate clean-install blocker: Windows bootstrap
still required `openai.chatgpt` even though agent selection follows account setup.
Removed that requirement; an executable simulation extracts the actual PowerShell
verification loop with the parser and checks no-agent, single-agent, dual-agent and
missing-base-extension inventories without executing the installer. Expanded published
core/provider setup tests across all three host selections through restart, connection
gating, completion and idempotent resume. Corrected the installer's documentation link
and stale Codex/reset wording in the operational overview.

The active plan now has a chronological evidence/boundary table; the completed comment
was removed and its fix incorporated. It separately records the additional installer
correction. Compilation passes. Full suite: 295 Node passed, 2 skipped and only the
sandbox DPAPI permission failure; isolated permitted DPAPI rerun passes, giving
296 passed of 298 total. All 47 Python service tests pass without skips with the
existing `.test-runtime` interpreter. Initial added setup assertions expected the
wrong error name; corrected them to the actual connection-required contract, without
changing that production gate. No release, deployment, live email, native installation,
version change, commit or push was performed.

## 2026-09-05 — Current-plan review and additional corrections, source only

Removed superseded review notes after checking their claims. The obsolete recovery
code has no executable or test references; the active registration-busy code now keeps
its identity and safe guidance across the bridge. Documented that entitlement withdrawal
does not change local activation: a tool may stay advertised even after reload, but
its server call is denied; explicit disable removes it from the next tool list.

Additional fixes cover timeout during refresh-response body consumption, a consistent
12-second refresh default, no interpolation of raw refresh-server errors, symlink and
junction checks for receipt/backup cleanup, and preservation of invalid registration
ownership data instead of advice to delete it blindly. Tests cover stalled success/error
bodies, redirected backup cleanup, public error propagation and entitlement withdrawal/
restoration without local deletion. The active plan incorporates the resulting behaviour
and ends with the requested list of additional corrections.

Verification: compilation succeeded; **293 Node tests passed and 2 optional tests were
skipped (295 total)**, counting the isolated DPAPI rerun with Windows permission.
**All 47 Python service tests passed without skips** using the existing `.test-runtime`
interpreter. Earlier default-interpreter runs reported `OK (skipped=21)` and therefore
did not support the earlier claim that all 47 passed; this run closes that verification
gap. No release build, deployment, version bump, commit or push was performed.

## 2026-09-05 — Final capability correction-diff review, source only

Reviewed the reorganized Stage 21 plan and its remaining comments against the current
implementation. Corrected receipt-controlled backup deletion and moved managed asset
state under `.editorlm/state/`; closed owner-publication, shared-journal and stale
recovery-guard races; serialized account refresh across VS Code windows; preserved
curated EditorLM recovery guidance while redacting arbitrary exceptions; and made
runtime pruning best-effort during ordinary multi-window contention.

Core managed skill delivery now relies on the base skill entitlement rather than an
exact core-release authorization. Missing owned core declarations fail before envelope
retirement. Dropped optional capabilities are returned to the agent with repair
guidance, provider-pending limitations are documented, router-collision messages point
to the visible user-skill folder, and provider aliases are hidden when the matching VS
Code extension is absent. Capability status also reports enabled and retained versions
with their declared asset footprint. The schema-1 inventory migration was deliberately
omitted because the product has not been distributed and old projects are out of scope.

The final comment pass limits refresh-token network calls to 12 seconds while the
machine-wide refresh lock is held, localizes refresh contention and timeout, and
surfaces an actionable reset instruction for an invalid pre-release registration
inventory without adding legacy migration code. It also records the installed-package
behaviour when optional entitlement is withdrawn. Stage 21 itself was reduced to the
current implemented design and remaining release work; review comments and completed
correction tables now live only in history rather than in the active plan.

Compile and the full Windows suite passed: **290 Node tests passed, 2 optional tests
skipped (292 total), and 47/47 Python tests passed**. The restricted run denied the
DPAPI fixture; its isolated rerun passed with local Windows permission. No version
bump, release build, installation, signing, deployment, commit or push was performed.

## 2026-09-05 — Project-independent capability choices, source only

Moved the initial language, agent and optional-capability choices ahead of project
folder selection. The authenticated signed catalog can now populate the full setup
page in an empty VS Code window. Continuing requires at least one agent, stores only
an account-bound two-hour setup draft, then opens the native folder picker. The new
project window resumes that draft automatically; package resolution, the inline
transaction summary, host consent, downloads and project creation remain inside the
selected project context. Existing configured projects ignore and clear a stale draft.

The final review also prevents duplicate setup panels, restores the setup page when
folder selection is cancelled, retires stale discovery stubs when a user skill becomes
incomplete, and treats a damaged user-skill ownership receipt as recoverable without
deleting existing native files. Explicit user Explorer exclusions are preserved.

Compile and the full Windows suite passed: **285 Node tests passed, 2 optional tests
skipped (287 total), and 46/46 Python tests passed**. The restricted run denied the
DPAPI fixture; its isolated rerun passed with local Windows permission. No version
bump, release build, installation, signing, deployment, commit or push was performed.
Native installed-flow evaluation remains open.

## 2026-09-04 — Visible user skills and dual-host discovery stubs, source only

Exposed the canonical `.editorlm/skills/user/` subtree in the normal Explorer while
retaining clean-view exclusions for managed state, tools, law, processed content and
managed native envelopes. A valid user-owned `SKILL.md` now produces independent,
hash-owned discovery stubs under `.agents/skills/` and `.claude/skills/` for the
selected hosts; the editable body is not duplicated. Workspace changes resynchronize
the stubs. Incomplete skill bodies are preserved but excluded from native discovery;
foreign native-name collisions are preserved and reported without blocking discovery
on the other host. Removal retires only unchanged
EditorLM-owned stubs, and managed refresh/reset continues to preserve user content.

Compile and the full Windows suite passed: **282 Node tests passed, 2 optional tests
skipped (284 total), and 46/46 Python tests passed**. The restricted run denied the
DPAPI fixture; its isolated rerun passed with local Windows permission. No version
bump, release build, installation, signing, deployment, commit or push was performed.
Project-independent onboarding and native installed-host evaluation remain open.

## 2026-09-04 — Review rounds four through thirteen corrected, source only

Post-review correction: the setup page had begun requiring the project capability
record before requesting its catalog, so a genuinely new folder displayed a catalog
failure and no agent choices. Setup defaults now read the capability record
optionally: absence means an empty first-run selection, while malformed state still
fails closed. The final review narrowed this exception to folders without canonical
EditorLM shell markers; an initialized shell with missing state requires repair, and
a catalog with no provider is rejected. Added an empty-folder/missing-state/
malformed-state regression that verifies whether the catalog was called. Updated verification:
**279 Node tests passed, 2 optional tests skipped (281 total), and 46/46 Python tests
passed**; the Windows DPAPI test passed with local Windows permission. No release
artifact was built or installed.

Worked through the plan comments one topic at a time and recorded a disposition
after each audit group. Implemented account-session compare-and-set protection;
strict response parsing and cache/readiness integrity; explicit managed-content
ownership and per-skill minimums; protected capability transport authorization;
database publication/status guards; stable cross-version registration ownership;
transaction cleanup; explicit project/host state; equal `AGENTS.md`/`CLAUDE.md`
ownership; signed skill-declaration reconciliation; safe OCR language handling;
public error filtering and bounded search; Claude activation reconciliation; and
conservative pruning of unreferenced private MCP runtimes.

The service minimum is now 1.4.0 because there are no delivered legacy clients to
support. Source migrations and service/client changes were not deployed. Existing
1.4.2 binaries still predate all source-only corrections. Independent managed-body
signatures remain the previously recorded design decision, not an implied fix.

Verification before the post-review correction above: `npm test` passed on Windows
with approved DPAPI access: **278 passed, 2 optional tests skipped, 0 failed
(280 Node tests total)**. The managed service suite
passed **46/46 Python tests**. Focused OCR, MCP/bridge, registration and capability
tests also passed. No VSIX/EXE, signing, installation, live database action,
publication, deployment, commit or push was performed.

## 2026-09-04 — Round-three service and account corrections, source only

Pinned account/service origins and machine-scoped their settings; added shared
redirect refusal, timeouts and bounded response reads. Sign-in now requires a
SecretStorage-backed expiring, single-use callback state. Managed body expiry is
enforced when accepting a response. Capability errors preserve only known codes
and display localized messages.

Optional skill authorization derives from manifest ownership. Workflow/tool-guide
requests carry host and enabled release metadata only; the service authorizes it,
filters optional medical guidance, and echoes context for client validation.
An older unfiltered service fails closed. Shared guidance changes followed
skill-creator. Included OCR entries now use informational rows.

The round-three plan disposition retains track 13's approved request-time/TLS
trust model: independent body signatures need a separate design decision. It also
corrects the migration comment: the earlier approved capability migration already
includes the A0H skill-entitlement trigger/backfill. No live check was repeated.

Verification: compile and full Windows suite passed: **267 Node passed, 2 skipped,
0 failed (269 total); 44 Python service tests passed**. DPAPI fixtures ran with
approved local access; live-database and installed-Word opt-ins stayed disabled.
Native sign-in (including query-bearing callback allowlist and multiple windows),
paired service/client deployment, native agents and fresh OCR visual QA remain
evaluation gates. Visible custom skills and folder-independent onboarding remain
unfinished. No release, version bump, installation, deployment, commit or push.

## 2026-09-04 — Round-two setup corrections, source only

Implemented host-neutral schema-3 consent in Windows bootstrap/welcome and explicit
per-host consent at installation confirmation. Removed obsolete panel language and
initializer paths; both live commands retain the account/consent gate. Codex's
automatic registration checks its own consent and enabled-package state.

Recoverable extension-install/reload failures retain successfully applied packages
and expose per-host pending state. Retry runs as a distinct transaction, preserving
the partial commit across rollback and dead-owner recovery. Explicit deselection
requires another ready agent; configured-host removal uses transactional disable.
Unknown/integrity/ownership failures remain fail-closed, not partial success.

Added bilingual safe status/error and native-confirmation messages, per-host
readiness polling, informational included OCR cards, canonical-state verification,
and revision-scoped webview drafts. Removed static step chips and redundant Codex
registration success notification. No user-skill folder was moved or exposed.

Verification: `npm test` (including compile) on Windows with
`EDITORLM_TEST_SERVICE_PYTHON=.test-runtime/Scripts/python.exe`: **262 Node passed,
2 skipped, 0 failed (264 total); 41 Python service tests passed**. Live-database and
installed-Word opt-ins remained disabled. The initial restricted run exposed three
obsolete test assertions plus DPAPI access denial; assertions were updated to the
live paths, dead CSS removed, and the full suite passed with approved DPAPI access.
New coverage exercises either failed host, retry/deselection, fatal retry rollback,
zero-ready-host refusal, partial-commit crash recovery, host consent and the actual
webview script in a minimal DOM. Native VS Code and visual QA are not claimed.

Version remains 1.4.2. No VSIX/EXE build, installation, signing, deployment, database
change, commit or push. Existing binaries predate this correction. Next: code
review; visible user skills and project-independent onboarding remain planned.

## 2026-09-04 — User-trial corrections, 1.4.2 candidate

Release SHA256: VSIX `dade0f42f5a2fafedb6f1c0892ca7e316979fd675fe5f685c9ab9ffc54118659`;
Windows EXE `e3d29e2abcbb599572854e955d7b640066caaa5ddbeae4a379afa7823acdb034`.
Prior 1.3.21 EXE/Mac ZIP and 1.4.0/1.4.1 binaries were preserved in
`C:/Users/Gilad/AppData/Local/Temp/editorlm-superseded-1e726c7eec2643038a7f8b42d2e85d46/`.

Reproduced the 1.4.0 setup failure with its actual signed core metadata:
`capability_skill_collision` occurred when the manifest repeated bundled core skills.
Preserved one bundled envelope per core skill per selected host; foreign-package
collisions still fail. Regression setup now uses the published core/provider releases
for Codex-only, Claude-only and dual-host selections. Native provider callbacks in
these tests are simulated, not signed-in discovery evidence.

Implemented visible included English/Hebrew OCR cards, immediate persisted Hebrew
interface switching/RTL with retained selections, language-role explanations,
contextual Retry/Resume/Verify buttons and collapsed maintenance actions only for
configured projects. Setup confirmation is now an exact resolved-package summary
on the same page, with an unguessable confirmation ID and account recheck; disposing
the page cancels pending approval. Agent-requested changes keep native confirmation.

Addressed the independent review: exclude repository `.agents`/`.claude` trees from
VSIX and reject medical envelopes anywhere in the archive; defer the medical client
import until after capability/consent checks; authorize skills by verified signed
membership rather than naming prefix, including forged/disabled/non-prefixed tests.
The visible custom-skill folder was added to track 21 as a planned requirement only.
Project-independent onboarding remains unfinished and explicitly documented.

Verification: **256 Node passed, 2 skipped (258 total); 41 Python service tests passed**.
1.4.1 was an intermediate local VSIX build; the final candidate is 1.4.2 to comply
with per-build version increments. VSIX archive/module/tokenizer checks passed and
the Windows EXE compiled. No server change, user-project patch, commit or push was
performed during this correction.

The attempted Playwright CLI download was denied by auto-review; used the already
available in-app browser with a localhost-only preview instead, without installing
browser software. Confirmed immediate Hebrew switching, preserved Codex selection,
included OCR cards, one initial button, inline summary and cancellation restoring
choices; inspected the RTL screenshot. The preview simulates installation and is
not an installed VS Code end-to-end test. `scripts/preview-capability-setup.cjs` is
a developer-only harness with no real installation or service calls.

## 2026-09-04 — Approved production capability catalog

After explicit approval, applied capability migration `202609040001` to EditorLM
Supabase project `kggaqypblwbpttlovtns` using an explicit transaction through the
Management API. Prerequisite account/skill tables existed; capability tables did
not. No migration-history table existed, so no general `db push` or history repair
was performed. No billing migration was applied. Reverified production signatures
and all local release bytes, then applied publication SQL for all five 1.4.0
releases; a subsequent query confirmed each is published. A rollback-only check
under `authenticated` found five visible releases and all authorization results
allowed for an eligible existing account, without returning personal identifiers.
CI run 33885276031 succeeded; live `/healthz` is ok and `/v1/capabilities/catalog`
returns the expected unauthenticated 401. Authenticated HTTP downloads and native
host setup remain unverified. The Windows build may now enter a supervised trial;
do not represent it as fully release-verified.

## 2026-09-04 — 1.4.0 release preparation (not deployed)

Set package and lockfile versions to 1.4.0. Signed all five initial releases (core,
both providers, medical, French OCR) with the approved DPAPI-protected production
key, verified signatures and assets, and generated `release/capabilities-1.4.0/publication.sql`.
Added exclusive, signature-checked Docker asset staging with rejection/allowlist tests.
The service image includes root-owned read-only assets, avoiding a paid storage change.
Local Docker build and network-disabled read-only health/asset/user checks passed.
Updated the authenticated smoke command/task to require the exact medical release version.

Verification: 253 Node passed, 2 skipped (255 total), 41 Python service tests passed;
VSIX isolated module/tokenizer check passed. Built `release/editorlm-1.4.0.vsix`
(SHA256 `3b95e3937fffc2f94f59d06fe0dae7eb6250c36da818cdbf54d4f50f7712a879`)
and `release/EditorLM-Setup-1.4.0.exe`
(SHA256 `f2779241d524fb7be090fb3f4e71b9a3c25c5923789ad23b98cec145f4d10eed`).
Moved the previous VSIX, without deleting it, to
`C:/Users/Gilad/AppData/Local/Temp/editorlm-previous-release-13df1ac33dd54c32b88dc04933aef9c3/`.

Installed the new VSIX successfully using isolated VS Code user-data and extension
directories under `C:/Users/Gilad/AppData/Local/Temp/editorlm-140-install-82dbbe99f957417297fe528bf04e9ca8/`.
Inventory: EditorLM 1.4.0, vscode-print 1.6.0, office-open-xml-viewer 0.85.3; neither
agent was installed implicitly. This is extension installation evidence, not a
completed setup wizard, native agent connection, French OCR or EXE execution test.
The normal VS Code installation and development project shell were not changed.

Production health returned ok (catalog 21, dataset 1.0.0). GitHub authentication and
Docker are available. No commit/push, production migration or deployment occurred.
There is an unrelated unpushed local commit; a release push must isolate it.
Deployment remains pending the separately required approval for capability-only
production migration `202609040001_editorlm_capabilities.sql` and subsequent catalog
publication. No billing migration or Mac release is included. Repository-wide
whitespace checks reported pre-existing extra EOF blank lines in three unrelated
implementation documents; the files changed in this continuation passed.

## 2026-09-04 — Capability foundations (unreleased)

Implementation resumed after backup: serialized dead-owner recovery inspection/removal to prevent concurrent resumes from removing a newly acquired installation lock. Added transactional existing-project language-setting updates with exact rollback, preservation of user notes and rejection of customized-rule conflicts. Capability additions preserve existing OCR defaults, including French data installed during Hebrew work; output-only changes no longer reset French source defaults. Full verification: 252 Node passed, 2 skipped (254 total); 41 Python service tests passed. No production signing, publication, installation, version bump or database change occurred. The key and verified portable backup already exist; remaining release actions need authorization and Windows native evidence, not a replacement key.

Portable backup completed: the user ran the console launcher and supplied the password locally. Its output reported `verified: true` after disk-read decryption and a signing/verification challenge. Independently recomputed the encrypted file's SHA256: `e8e05fca098dd5eef625faee5f797d63af66b9e581055a9dcf74fa72dbe62913`, matching the user's output. Location: `EditorLM Backups/Signing Keys/editorlm-capabilities-20260904.backup.json` under the user's Dropbox root, outside the repository. No password or plaintext key was supplied in chat. This supersedes the pending/absent-backup notes from the earlier attempts below. Dropbox cloud synchronization, sharing permissions and password-manager storage have not been verified. No package publication or installation occurred.

Backup visibility follow-up: user still could not see the separate dialog. Added `--console` with local hidden readline input and confirmation; changed the user launcher to use it. Compilation and both targeted backup tests passed, including no-echo and terminal-mode restoration. Confirmed the intended backup file is still absent; user password entry and actual backup completion remain pending. No claim is made about the underlying Windows window-launch cause.

Backup UI follow-up: the user could not see the tool-launched password dialog. The specific Node/dialog processes were identified and stopped; the target backup file was absent. Added `scripts/Create-Signing-Key-Backup.cmd` for direct interactive Windows execution and made the password form topmost/taskbar-visible. No production backup is claimed; user-run password entry and subsequent completion verification remain pending.

Portable-backup continuation: user approved a separate Dropbox backup. Added local masked password/confirmation dialog and password-encrypted scrypt/AES-256-GCM backup utility with disk-read signature verification, no plaintext key file and no overwrite. Automated tests passed: 247 Node, 2 skipped (249 total), 41 Python service tests. At this update the production backup command is waiting for user password entry; do not claim that a backup exists or has synchronized. Intended target: `EditorLM Backups/Signing Keys/editorlm-capabilities-20260904.backup.json` under the user's Dropbox root, outside the repository. No password is requested through chat. Cloud synchronization/sharing and actual production recovery remain unverified until the operation completes.

Approved production-key continuation: created Ed25519 key `editorlm-capabilities-20260904` under `%LOCALAPPDATA%/EditorLM/release-signing/capabilities-2026-09-04`, outside the repository. Private PKCS8 bytes are Windows CurrentUser DPAPI-protected; only the public key enters `resources/capability-trust.json`. Inspected folder/file ACLs: inheritance disabled at the directory, only `GILAD-DESKTOP/Gilad` allowed. Decrypt/sign/verify self-test passed. Added reusable protected-key creation/loading and signer support; creation refuses existing targets or repository paths. An isolated test verifies round-trip, mismatch rejection and overwrite protection. The initial PowerShell module-loading failure was fixed using the .NET ACL API, without weakening protection. Sandboxed ACL testing is denied; the full suite passed with approved escalation: 246 Node passed, 2 skipped (248 total), and 41 Python service tests passed. Metadata release prerequisites pass, but no packages were signed/published and no installation/deployment occurred. Windows-account DPAPI recovery or a separately approved portable backup remains operational follow-up.

Windows-only continuation (latest): the user explicitly deferred Mac implementation/evaluation because no test machine is available. Package builders now target Windows x64 and normal release packaging omits Mac; existing Mac code is retained. Added serialized registration inventory plus standalone/retained ownership-aware cleanup for both hosts, including cross-installation lease preservation, user-edit conflicts, retry records and isolated no-VS-Code hook tests. Fixed committed-operation journal recovery, unchanged dependency reapplication during OCR addition, separate atomic per-host readiness observations, confirmation account-switch checks, and the older panel initialization bypass. Added offline signature/asset-verified publication SQL preparation with immutable retry semantics and active-account eligibility provisioning (no silent project activation). Latest full suite: 245 Node passed, 2 skipped (247 total), 41 Python service tests passed; 5 Python bootstrap tests and Windows installer PowerShell parsing passed. No VSIX was built, installed or deployed; production trust remains empty. Required next inputs are the approved publication key and authorization for publication/native Windows evaluation. Mac is no longer a current release blocker.

Approved runtime audit continuation: pinned Node 24.20.0 Windows x64/arm64 and macOS arm64/x64 from the official SHASUMS256 listing; downloaded all four archives and verified their SHA256 and regular executable/license members without running them. The bootstrap now retains the license and atomically publishes hashed receipts. Downloaded pinned official French tessdata and license; added an offline integrity-checking OCR package builder and successfully built an unsigned audit package. Nothing was installed, signed, published or deployed. Tesseract Windows archive SHA256 matched; Authenticode returned `UnknownError`, not a verified signature. The official 5.5.3 release has no Mac binary; private Mac OCR packaging remains open. Latest tests: 237 Node passed, 2 skipped; 41 Python service tests passed; 5 new offline Python bootstrap tests passed. Native runtime execution and Mac evidence remain pending.

Completion continuation: added exact-version repair with verified replacement/quarantined cache, owned-asset pending receipts/backups/rollback, OCR receipt rollback, provider-side-effect journaling, serialized resume recovery, last-ready-provider guards and unified manager aliases. Added Codex project/profile ownership leases and medical-permission union, a cross-profile bridge registry, saved-operation UI resume/repair/update/disable, operation-bound readiness completion and one build version source. Removed compiled medical extraction code from core/runtime; the optional signed/authorized handler is loaded from the verified capability cache. Added an unsigned package builder (core/two providers/medical), component-specific validation, private-engine OCR language checks and source language-data provenance. These changes do not constitute a released or end-to-end validated installer.

Verification for this continuation: 236 Node tests passed, 2 skipped (238 total); all 41 Python service tests passed. Python syntax and Windows installer parsing passed. Added package separation, damaged-cache repair, asset rollback/recovery, provider-disable readiness and shared Codex ownership/conflict tests. Existing SQL evidence remains 41 assertions; no new database run occurred.

The earlier runtime-metadata permission blocker was resolved by explicit user approval. The approved audit above supplies private Node archive hashes; macOS OCR artifact selection/provisioning, production signing keys and release/uninstaller integration remain open. No provider/runtime package was installed, no release built, and nothing was deployed.

Latest product correction: the application has not been delivered to customers. The user removed old-client compatibility and beta-user migration from scope. Deleted the 1.3.x authorization exception and legacy medical state/detection/selection logic; all medical requests now require an exact package release and current authorization. Removed superseded migration requirements and the approval blocker from the active plan. No existing source or law files were deleted.

Latest verification: 228 Node tests passed, 2 skipped (230 total); all 40 Python service tests passed. New authorization coverage includes missing/malformed release headers, base denial, exact-release decisions, revocation and core independence. Prior isolated database evidence is unchanged (41 assertions). No installer, deployment or native-agent/Mac verification was performed.

Setup continuation: moved project initialization/host selection behind confirmation, verified downloads and authorization; selections are persisted with the operation and readiness observations must be newer than that operation. Removed unconditional VS Code reload. Already-installed OCR languages are checked against signed local envelopes and actual file hashes without contacting the catalog. Added end-to-end disposable-project setup cancellation/Claude-only and offline-language tests. Hardened capability journal, envelope and state writes using staged atomic replacement with bounded Windows sharing-violation retries, never live-file copying.

Extended continuation: wired a dedicated capability view and initial service/bridge/MCP operations; added project activation state, twelve core-only stubs with dual-host rendering and owned-file retirement; removed unconditional law provisioning and provider dependencies in bootstrap. Added settings schema 2 and source-only OCR language propagation, finalizer locale compatibility, private Node bootstrap scaffolding, signed-envelope retention, cache reuse and initial resume/managed rollback. Tests: 226 Node passed, 2 skipped; 35 Python passed. Python syntax and PowerShell parsing passed. The packaging prerequisite check correctly fails on absent approved publication keys; Node release metadata is also intentionally unfilled. No downloads, packaging, installation or deployment occurred.

The earlier compatibility approval issue is superseded by the no-legacy-users decision above. Significant integration code remains, detailed in the plan; the feature is not finished or released.

Claude setup command continuation: added explicit Enable/Remove Tools in Claude Code commands, trust/project/consent/extension guards and native modal confirmation. Extracted shared `mcpRuntime.ts`: retained version directories, staging publication and no deletion of runtimes referenced by older registrations. Claude uses existing system Node, resolved to an absolute executable with SQLite support, without probing Codex. Four new tests cover setup effects, concurrent publication, preservation/failure and provider-independent Node discovery. Updated copied-runtime regression test to execute the real publisher. Full suite: 222 Node passed, 2 skipped; 35 Python passed. No VSIX or user-project registration was performed. Clean-machine private Node, onboarding provider choices, native stubs and actual Claude connection remain open; existing automatic Codex setup is not yet removed.

Claude persistence continuation: added `claudeMcpRegistration.ts` with project-local ownership receipts, exclusive locking, atomic replacement, recoverable pending writes and receipt-owned removal. Preserves unrelated configuration and rejects edited entries and unknown receipt schemas. Tests use temporary projects only. Full suite: 218 Node passed, 2 skipped (220 total); 35 Python passed. Native Claude connection and setup wiring remain pending; stale-lock recovery is deliberately not automatic. No provider configuration on the user's projects was changed.

Claude registration correction: replaced the planned mandatory standalone CLI/user-global registration with EditorLM-managed project `.mcp.json`, as clarified by the user. Added safe merge/removal helpers and explicit project-bound MCP startup; four new tests include a spawned MCP process rejecting another project. Full suite now passes 216 Node tests (2 skipped) and 35 Python tests. Actual discovery/connection inside the Claude VS Code panel remains unverified; no user registration was changed or CLI installed.

Latest continuation: after explicit Docker approval, started isolated `editorlm-capability-tests` (Supabase CLI 2.116.0, Postgres image 17.6.1.165), applied all migrations and passed 41 pgTAP assertions, including 18 capability tests. Stopped this test stack with backup retained. No remote DB was changed. Added cache/state promotion with failure/schema-preservation tests, and removed the initialized-panel hidden-file toggle with owned-key clean-view migration. Latest full run: 212 Node tests passed, 2 skipped, and 35 Python tests passed without skips. VS Code inventory confirmed both agent extensions; standalone Claude CLI remains unavailable at checked locations. Production deployment, actual host/project tests, manager recovery/rollback and remaining package/OCR/setup implementation are still open.

Continuation after explicit Python-dependency approval: created ignored `.test-runtime`, installed service requirements there and ran all 35 Python tests successfully, including HTTP tests previously skipped. Added `/resolve`, authenticated declared-asset delivery, verified client dependency resolution/staging, an Ed25519 signing CLI and asynchronous manager foundations. Latest full Node suite: 210 passed, 0 failed, 2 skipped. `EDITORLM_TEST_SERVICE_PYTHON` lets the suite select the isolated service interpreter without changing global Python. Docker daemon was unavailable; local database setup approval was requested separately. No server deployment, database migration or provider installation occurred.

Stage 21 implementation started with isolated modules; the existing installation and runtime are unchanged.

- Added `src/capabilities/contracts.ts`, `signatures.ts` and `resolver.ts`: preliminary release contract validation, localized labels, exact versions, portable asset paths, exact-byte Ed25519/SHA-256 verification and dependency compatibility/order checks.
- Added eight unit tests in `test/capabilities.test.ts` for valid signatures, tampering, malformed encoding, path collisions, unsupported handlers, target compatibility and dependency failures.
- Added draft `gateway/supabase/migrations/202609040001_editorlm_capabilities.sql`. It defines catalog/release/eligibility storage, access RPCs and additive active-account provisioning without replacing invitation/signup/embedding policy. It is not applied, deployed or database-tested; schema hardening and coordination with the A0H entitlement fix remain open.
- Baseline `npm test`: 194 passed, 0 failed, 2 skipped. After changes: 202 passed, 0 failed, 2 skipped, including successful TypeScript compilation. The nested Python suite skips four service tests because local service dependencies are absent. SQL correctness and actual host/platform operation are not established by this suite.
- Read-only PATH probe found `code` and `codex`, but no `claude` command. No conclusion was drawn about whether the Claude VS Code extension is installed. No disposable-host/account integration probe was completed.
- Updated the active plan and status register and removed incorporated historical review appendices at the user's request. All approved requirements and open acceptance gates remain.

Production signing keys/publication, manager crash recovery/rollback, concrete install handlers, UI/MCP wiring, complete provider adapters, package split, OCR-language integration and onboarding remain open. Installed-state promotion and Claude persistence foundations are implemented, not a finished installer. No version bump, VSIX, provider installation, account mutation or deployment was performed. P0–P3/P6 are partial; P4–P5/P7 remain open. Earlier baseline figures above are historical; the newest continuation records the latest verification.

## Contents

- [2026-09-04 — Capability foundations (unreleased)](#2026-09-04--capability-foundations-unreleased)
- [2026-08-31 — Packaged managed skill assets and static project guidance 0.3.18](#2026-08-31--packaged-managed-skill-assets-and-static-project-guidance-0318)
- [2026-08-28 — Project-folder profile pinning repair](#2026-08-28--project-folder-profile-pinning-repair)
- [2026-08-28 — Installer MCP registration sequencing repair](#2026-08-28--installer-mcp-registration-sequencing-repair)
- [2026-08-28 — Windows OCR language-data installer repair](#2026-08-28--windows-ocr-language-data-installer-repair)
- [2026-08-26 — Claude review of an activation-time MCP registration race](#2026-08-26--claude-review-of-an-activation-time-mcp-registration-race)
- [2026-08-25 — Simplified project structure release 0.2.9](#2026-08-25--simplified-project-structure-release-029)
- [2026-08-25 — Stage 10 release 0.2.8](#2026-08-25--stage-10-release-028)
- [2026-08-25 — Consolidated completion ledger](#2026-08-25--consolidated-completion-ledger)
- [2026-08-23 — First working closed beta 0.1.0](#2026-08-23--first-working-closed-beta-010)
- [2026-08-22 — Stage 9 writing and delivery workflow](#2026-08-22--stage-9-writing-and-delivery-workflow)
- [2026-08-22 — Installation consent and automatic embedding](#2026-08-22--installation-consent-and-automatic-embedding)
- [2026-08-22 — Code and structured-text sources](#2026-08-22--code-and-structured-text-sources)
- [2026-08-22 — Stage 8 local embedding and semantic retrieval core](#2026-08-22--stage-8-local-embedding-and-semantic-retrieval-core)
- [2026-08-22 — Stage 7 second hardening review](#2026-08-22--stage-7-second-hardening-review)
- [2026-08-21 — Stage 7 gateway hardening](#2026-08-21--stage-7-gateway-hardening)
- [2026-08-21 — Codex-led long-document decomposition](#2026-08-21--codex-led-long-document-decomposition)
- [2026-08-21 — Compact Project Subject contract](#2026-08-21--compact-project-subject-contract)
- [2026-08-21 — Initialization-only application UI](#2026-08-21--initialization-only-application-ui)
- [2026-08-21 — Document-led Project Definition](#2026-08-21--document-led-project-definition)
- [2026-08-21 — Source watcher reconciliation fix](#2026-08-21--source-watcher-reconciliation-fix)
- [2026-08-21 — Windows installer exit-code fix](#2026-08-21--windows-installer-exit-code-fix)
- [2026-08-16 — Stages 1–3 foundation](#2026-08-16--stages-13-foundation)
- [2026-08-16 — Stage 2 Project Subject](#2026-08-16--stage-2-project-subject)
- [2026-08-16 — Stage 3 Add Sources](#2026-08-16--stage-3-add-sources)
- [2026-08-16 — Stage 4 Source Discovery and Status](#2026-08-16--stage-4-source-discovery-and-status)
- [2026-08-17 — Stage 5 Basic Source Processing](#2026-08-17--stage-5-basic-source-processing)
- [2026-08-17 — Evidence-gap workflow rule](#2026-08-17--evidence-gap-workflow-rule)
- [2026-08-17 — Stage 6 format plan and PDF viewer setup](#2026-08-17--stage-6-format-plan-and-pdf-viewer-setup)
- [2026-08-18 — User-facing workflow language](#2026-08-18--user-facing-workflow-language)
- [2026-08-18 — RTF local conversion](#2026-08-18--rtf-local-conversion)
- [2026-08-18 — PDF extraction selection fix](#2026-08-18--pdf-extraction-selection-fix)
- [2026-08-18 — Workflow-default restoration](#2026-08-18--workflow-default-restoration)
- [2026-08-17 — Stage 12 Windows installer foundation](#2026-08-17--stage-12-windows-installer-foundation)
- [2026-08-18 — Stage 7 gateway foundation](#2026-08-18--stage-7-gateway-foundation)
- [2026-08-19 — Stage 7 end-to-end verification](#2026-08-19--stage-7-end-to-end-verification)
- [2026-08-19 — Development handoff](#2026-08-19--development-handoff)

## 2026-08-31 — Packaged managed skill assets and static project guidance 0.3.18

- Moved the root project router, Project Map, managed tools guide, all 14 default skills, and their four references out of TypeScript string builders into packaged Markdown under `resources/project-shell/`. Asset rendering is limited to explicit layout and platform placeholders.
- Added canonical `.editorlm/PROJECT_SETTINGS.md` frontmatter for conversation language, artifact language, and layout version. Existing JSON settings migrate once and are removed; UI-only reserved-folder notices now use separate machine state.
- New projects, existing-project upgrades, and workflow-default restoration replace all managed guidance as complete files or trees while preserving `.editorlm/skills/user/`, project settings, sources, knowledge, work, and workspace settings. A legacy root `AGENTS.md` is archived once before migration; an already-current router is not archived.
- The static router gives relevant user skills precedence over overlapping defaults while retaining source-protection, truthful-verification, external-action approval, and source-processing completion safeguards.
- Replaced obsolete merge/generated-string tests with packaged-asset, refresh, migration, settings, and user-skill preservation coverage. All 146 runnable tests pass; one optional external-database test is skipped. The standalone skill validator could not run because its host Python lacks the pre-existing `yaml` module, so repository tests enforce frontmatter, envelope, and word budgets without changing the environment.

## 2026-08-28 — Project-folder profile pinning repair

- Replaced the profile-implicit native folder picker path with explicit folder selection followed by `vscode.openFolder` using `forceReuseWindow` and `forceProfile: "EditorLM"`. Added a functional command-contract regression test and wiring checks for both onboarding surfaces; the former test had verified only window reuse and could not detect a default-profile association.
- Released the repair as EditorLM `0.3.9`. All 140 runnable tests passed and one optional live-database test was skipped; the packaged VSIX contains the profile-pinning module, the Windows installer reports product version `0.3.9`, and the macOS archive contains the byte-identical VSIX. SHA-256: VSIX `F0D9489B48B04BA595D6C0AB560DCAF8D57C5B89652AC12CEFE9030ADC71E2EE`; Windows `2BD39B476CD916E508C71FE7704B9E581ED8CF585658D993187F54E73B6AD74D`; macOS `C582D190D23B789818E2A8ADD1AAC9BFF4F678DDB4ABA7AB8CBCD43E6F26814E`.

## 2026-08-28 — Installer MCP registration sequencing repair

- Fixed the activation-time MCP registration race. EditorLM now completes automatic tool registration before opening Codex or acknowledging installer activation; if Codex was already active with changed registration, it performs one guarded window reload per extension version so the fresh task reads the updated tool configuration.

## 2026-08-28 — Windows OCR language-data installer repair

- Fixed the clean-machine Windows installer failure after Tesseract setup. The installer now downloads the pinned `tessdata_fast` English, Hebrew, and orientation files from the recorded commit, verifies each SHA-256 hash, and installs them before validating OCR.

## 2026-08-25 — Stage 10 release 0.2.8

- Promoted the completed universal page-provenance, mixed OCR/agent-vision routing, page-aware semantic retrieval, and original-page evidence-packet implementation to EditorLM `0.2.8`.
- Ran the full release pipeline: 121 runnable tests passed and the optional external database integration test was skipped as designed.
- Built and inspected matching `editorlm-0.2.8.vsix`, `EditorLM-Setup-0.2.8.exe`, and unsigned `EditorLM-Setup-0.2.8-macOS.zip`; verified the embedded VSIX and Windows product versions and removed the superseded `0.2.7` artifacts.
- Native macOS OCR support is not advertised until the Stage 15 clean-Mac runtime gate passes.

## 2026-08-23 — First working closed beta 0.1.0

- Promoted EditorLM from the `0.0.x` development sequence to `0.1.0` as the first working closed beta release.
- Built matching VSIX, Windows setup, and unsigned macOS beta packages from the verified source tree.
- Reserved version `0.2.0` for completion, testing, and approval of Stage 10 OCR.

## 2026-08-22 — Stage 9 writing and delivery workflow

- Manually verified DOCX and PPTX creation, retained-base copy editing, English/Hebrew preservation, rendered inspection, and source-file hash preservation with isolated temporary artifacts. PowerPoint overflow and template-fidelity checks passed; a reproducible fixture and evidence report remain a Stage 12 release requirement.
- Added concise managed Plan, Draft, combined Review and Verify, compatibility Verify, and Finalize skills. Shared base/example/evidence rules live once in generated `AGENTS.md`.
- Excluded optional `base/`, `examples/`, `draft/`, and `deliverables/` folders from source discovery without creating them during initialization; generated and migrated project maps link to them as optional writing artifacts.
- Existing-project refresh and default restoration preserve user skills, sources, base files, examples, plans, drafts, verification records, and deliverables.
- Ran `npm test`: 93 tests passed; the external Supabase integration test remained intentionally skipped. Real rendered deliverables remain Stage 12 release gates.
- Packaged matching `editorlm-0.0.117.vsix` and `EditorLM-Setup-0.0.117.exe` release artifacts, verified their embedded/product versions and required compiled workflow files, and removed the superseded `0.0.116` pair.

## 2026-08-22 — Installation consent and automatic embedding

- Consolidated MCP trust into the same installation/first-run consent gate. Accepting it now registers all five local EditorLM tools with Codex tool approval, removing the later registration modal and repeated per-tool permission cards while preserving explicit removal and recovery commands.
- Packaged the change as matching `editorlm-0.0.112.vsix` and `EditorLM-Setup-0.0.112.exe` artifacts after 93 tests passed; the external Supabase test remained intentionally skipped.
- Added two mandatory Windows-installer acknowledgements for ChatGPT-account usage and EditorLM token costs, plus the same first-run gate for VSIX-only installation. Both write one user-level consent record, and project setup/provider calls fail closed when it is missing.
- Closed the installer's silent-mode bypass: `/SILENT` and `/VERYSILENT` now fail during setup initialization instead of writing consent without an interactive acknowledgement.
- Ran the full package flow: 93 tests passed, the external Supabase test was skipped as expected, and matching `editorlm-0.0.111.vsix` and `EditorLM-Setup-0.0.111.exe` artifacts compiled successfully.
- Removed per-source embedding approval and timed semantic-query authorization. Managed skills now embed each completed source through internal quotes and use semantic search without repeat prompts.
- Added one-time allowance warnings at 75% and exhaustion. Installation acknowledgement is not purchase authorization; any future top-up requires separate transaction confirmation.
- Updated the product summary, lifecycle, retrieval, source-processing, architecture, glossary, implementation plan, and generated project guidance to the new boundary.

## 2026-08-22 — Code and structured-text sources

- Added a shared source-format registry for common source-code and text-configuration extensions. The watcher now registers them as directly readable text, validates UTF-8 content, and records character, line, and estimated-token metrics without a conversion tool.
- Source Processing and Project Definition guidance now tell Codex to read approved code/configuration sources normally. After Source Processing completes, the same files can enter the existing local embedding flow and retain line-based locations.
- Binary program outputs such as executables, libraries, compiled classes, and bytecode remain unsupported.

## 2026-08-22 — Stage 8 local embedding and semantic retrieval core

- Implemented deterministic multilingual chunking, SHA-256 source/chunk fingerprints, local `.editorlm/index.sqlite` persistence with Float32 vector BLOBs, incremental vector reuse, bounded query caching, and exact cosine ranking without a native vector extension.
- Implemented the narrow stdio MCP surface for project status, local quotes, approved embedding execution, embedding status, semantic search, and query-authorization revocation.
- Added an authenticated local named-pipe bridge that validates the active VS Code workspace and keeps EditorLM account tokens inside SecretStorage. The installation consent now covers scoped registration and approval of all five local tools; Command Palette enablement remains only a recovery path, removal stays explicit, and the project-initialization panel does not manage tools.
- Implemented five-minute server-versioned allowance snapshots, 15-minute local quote expiry, quote/source fingerprint revalidation, stable request IDs, eight-hour disclosed/revocable query authorization, and local reuse of identical normalized query vectors.
- Added one bounded EditorLM-funded lost-response recovery keyed only by request UUIDs and aggregate usage. It neither reserves nor settles against the user's allowance and stores no project/source/query/vector data on the server.
- Added the recovery and server-controlled model/pricing migrations, revised the Edge Function contract, and expanded the managed embedding skill and project map/tool guidance.
- Closed the implementation-review gaps: each successful provider batch now transactionally persists its stable chunk membership, vectors, usage, and completion before the next batch; initialized and upgraded projects preserve existing `.gitignore` rules while adding `.editorlm/`; and the local bridge uses a constant-time digest comparison for its secret.
- Also closed the older Stage 1 account-gate review: both the panel and Command Palette setup paths now revalidate an active EditorLM account inside the shared initializer before writing project files.
- Corrected MCP project status for partially processed corpora: it now reports registered, corpus-mapped, canonical-completion, embeddable, and indexed counts separately. The legacy `processedSources` field remains an alias of the corpus-mapped count, so existing clients no longer receive a misleading zero merely because the completion marker is absent.
- Resolved the follow-up readiness review by making project status and quote creation call the same per-source validator. Whitespace-only canonical text and malformed versioned location maps now reduce `embeddableSources` and fail quotes consistently.
- Added a versioned, status-only readiness cache in `.editorlm/index.sqlite`. Its signature covers registry processing fields and original, canonical, and location-map stats; changed inputs force real validation, while quotes and embedding always bypass the cache and validate authoritatively.
- Added per-source incremental embedding before corpus-wide completion. A new exact `editorlm_source_processed: sources/...` corpus-map record is the canonical eligibility signal, with compatibility for existing `## Processed Sources` maps; incomplete corpora require explicit quote paths and partial-coverage disclosure. Tests prove partial quote/embed/search, rejection of mere mentions and unprocessed scopes, and unchanged-vector reuse when the ready scope expands.
- Ran the final release test/package flow: 87 tests passed, with the intentionally external Supabase concurrency test skipped. Built and inspected `release/editorlm-0.0.110.vsix`; it contains the MCP, embedding, bridge, shared source-format registry, extension-initiated registration, uninstall-cleanup, SQLite-runtime verification, privacy hardening, exact readiness validation, and per-source incremental embedding. The multi-batch interruption test proves a durable first batch is not submitted again on resume. Removed superseded VSIX files while retaining the existing `EditorLM-Setup-0.0.101.exe`.
- Remaining acceptance work: deploy the Stage 7/8 migrations and matching Edge Function, run the pgTAP/concurrent database tests, verify the packaged installation-consent MCP registration, and complete one approved real-corpus embedding/retrieval evaluation.

## 2026-08-22 — Stage 7 second hardening review

- Added eight tokens of reservation padding per chunk on top of the UTF-8 byte upper bound so very short inputs remain safely settleable if provider usage includes bounded input overhead.
- Added a pgTAP lifecycle test for the real reserve/release/retry/duplicate/settlement/rate-limit functions and an opt-in authenticated integration test that sends two concurrent reservation RPCs and requires exactly one executable result.
- Made stable request-ID reuse an explicit Stage 8 requirement for retries of the same logical embedding batch.
- Retained rate limiting before the reservation-state check: authenticated duplicate calls still consume service/database capacity, and moving the separate throttle afterward would require a compensating reservation release.
- Ran `npm test`: 62 tests passed and the external concurrent-database test was skipped because this workspace has neither a local Supabase/PostgreSQL runtime nor disposable hosted-test credentials. The pgTAP and concurrent-RPC tests must pass before the hardening deployment is approved.

## 2026-08-21 — Stage 7 gateway hardening

- Corrected released-request retries so they obtain a fresh atomic reservation, while concurrent in-flight and completed duplicates return before any provider call.
- Replaced the Latin-biased `characterCount / 4` reservation with a conservative UTF-8 byte upper bound and added database constraints preventing actual settlement from exceeding the request reservation or total allowance. The 2026-08-22 follow-up added bounded per-chunk padding.
- Added a server-side fixed beta throttle of 30 authenticated embedding attempts per account per minute.
- Removed the redundant account-status request before every embedding call while preserving secure-session refresh and exactly one retry after HTTP `401`.
- Added a forward Supabase migration, revised Edge Function handling, and regression tests for multilingual reservation, retry-state handling, rate limiting, and client token reuse.
- Ran `npm test` successfully with 60 passing tests. The hardening migration and matching Edge Function revision remain pending deployment because no scoped Supabase deployment credential is present in this workspace; deploy and reverify both before Stage 8 uses real source chunks.

## 2026-08-21 — Codex-led long-document decomposition

- Added readable-text character, line, estimated-token, and structural-unit metrics to registration/extraction records so byte size remains only a preliminary long-document signal.
- Updated the managed Source Processing skill to make Codex inspect exceptionally long sources incrementally and choose coherent boundaries instead of adding a smart EditorLM splitting algorithm.
- Physical exact-text section files are created by default under the source's processed folder, linked through `DOCUMENT_MAP.md`, validated for complete ordered coverage, and retained as children of one registered source.
- Section-level neutral and active-context summaries now precede document-level synthesis, preventing the complete long document from being loaded before decomposition.
- Assigned the real-project long-document behavioral evaluation and its release-blocking pass conditions to the evaluation and packaging stage rather than treating generated-skill assertions as end-to-end validation.
- Updated product and implementation documentation, added regression coverage, and bumped the release version to `0.0.101`.

## 2026-08-21 — Compact Project Subject contract

- Limited the `PROJECT_SUBJECT.md` prose body to exactly one paragraph of 3–5 complete sentences and no more than 120 words.
- Restricted it to the intended output, central question or thesis, relevant perspective or audience, and the role of the sources; headings, lists, source summaries, background narrative, and detailed requirements are excluded.
- Updated document-led Project Definition to distill only this directional context instead of copying the proposal's structure or detail.
- Updated downstream Source Processing and Plan skills so they never expand the Project Subject; developed requirements and decisions belong in the original source, `PLAN.md`, or the relevant working artifact.
- Added managed-guidance migration markers, documentation, and regression coverage, and bumped the release version to `0.0.100`.

## 2026-08-21 — Initialization-only application UI

- Narrowed the EditorLM panel and welcome surface to EditorLM account registration, folder/language initialization, and automatic local file-registration status.
- Removed application-side inspection of `PROJECT_SUBJECT.md` and `CORPUS_MAP.md`, stage selection, named Codex prompts, prompt-copy controls, automatic source-folder reveal, automatic workflow-log writes, workflow explanations, and the panel workflow-default restoration action.
- After initialization, the panel now shows a large colored **Ask the agent how to continue** direction and concise source, registered, pending, failed, unsupported, excluded, and possible-misplacement counts.
- The setup welcome page no longer contains a workflow roadmap and opens automatically only for uninitialized folders. Codex derives and explains later workflow steps from generated `AGENTS.md`, managed skills, and canonical project artifacts.
- Updated product and implementation documentation, agent-routing guidance, UI regression coverage, and the release version to `0.0.99`.

## 2026-08-21 — Document-led Project Definition

- Corrected the Project Subject workflow so a proposal, assignment, brief, or other document can supply the subject instead of forcing the user to paste or restate it in chat.
- A request to use one named or clearly identified registered source now authorizes only that narrow local reading/conversion; ambiguous or broader scope still requires an explicit smallest-scope approval.
- Kept the boundary between this limited Project Definition intake and normal subject-directed Source Processing: it creates no corpus-wide/context summaries, embeddings, or completion marker, and external material still requires separate permission and placement under `sources/`.
- Updated the managed `project-subject` skill, generated project guidance, upgrade/reset path, product documentation, and regression coverage.
- Bumped the release version to `0.0.98`.

## 2026-08-21 — Source watcher reconciliation fix

- Confirmed that moving a populated folder into `sources/` could emit only a directory event, which the previous file-only watcher path ignored, and that delete events refreshed the panel without removing registry records.
- Kept VS Code's file watcher as the change source: single-file create/change events now process only that file, folder create/move events recursively process only that folder, and delete/move-out events remove the exact file or folder-prefix records.
- Serialized and debounced watcher work so bulk copies cannot race while rewriting `.editorlm/state/source-registry.json`; startup remains the one full-corpus reconciliation point.
- Added regression coverage for a nested folder moved in, a single file changed, a single file deleted, and a folder moved out.
- Bumped the release version to `0.0.97`.

## 2026-08-21 — Windows installer exit-code fix

- Reproduced the automatic installer failure under Windows PowerShell 5.1: `Start-Process -PassThru` left `ExitCode` empty after a timed `WaitForExit`, even though the VS Code CLI process completed successfully.
- Replaced only the extension-install process launcher with a direct .NET process runner through `cmd.exe`. The three-minute timeout, process-tree cleanup, hidden installation, transcript output, isolated `EditorLM` VS Code profile, and private Python runtime remain unchanged.
- Added regression assertions that prevent the installer from returning to the unreliable `Start-Process` path for profile extension installs.
- Bumped the release version to `0.0.96`.

## 2026-08-19 — Development handoff

### Current position

- Stages 1–6 are implemented and covered by automated tests.
- Stage 7 is **implemented for the invite-only beta**. Its local account UI, secure local session storage, Supabase schema, invitation/allowance model, request contract, deployed Edge Function, server secret, and one explicit active-account embedding test all succeeded.
- The local account client now silently refreshes an expired Supabase access token using the secure refresh token. If refresh is no longer valid, it removes only the expired local session and tells the user to sign in again.
- EditorLM now suppresses VS Code's standard Welcome page by default, closes a restored built-in Getting Started tab, and uses the EditorLM welcome page for an uninitialized project instead. The user can opt out through `editorlm.suppressMicrosoftWelcome`.
- The EditorLM setup page now opens automatically only for uninitialized projects; initialized projects use the compact panel and Codex guidance.
- Stage 7 now includes a tested extension-side embedding gateway client. It validates the fixed chunk-only contract before calling the single Edge Function endpoint, uses only the secure EditorLM account token, validates returned vectors and usage, and has no automatic invocation or UI control.
- Stages 8–12 remain planned. In particular, local embedding/index work and the detailed Research, Plan, Draft, Review, and Verify workflows are not yet implemented.

### Recent product-code decisions

- EditorLM default workflow skills are now concise managed files under `.editorlm/skills/defaults/`; the generated project `AGENTS.md` is a short router to those skills and `.editorlm/PROJECT_MAP.md`.
- User-created or user-customized skills belong under `.editorlm/skills/user/` and are preserved by upgrades and **Restore EditorLM Workflow Defaults**.
- Source Processing writes the authoritative `editorlm_source_processing: complete` marker in `CORPUS_MAP.md`. After that marker exists, Codex must direct the user to **Review Evidence Gaps**, rather than proposing processing again.
- Codex maintains `WORK_LOG.md` for meaningful project-artifact changes, but it is not the source of truth for processing completion.

### Last verified state

- `npm test` passed: **49 tests**, 0 failures.
- The current local distribution is `release/editorlm-0.0.68.vsix`.
- `.vscodeignore` now keeps development-only material out of the VSIX. The package contains only `package.json` and the compiled `out/src` extension runtime.

### Resume order

1. Refine and approve Stage 8 before implementing local embedding storage and semantic retrieval.
2. Design the detailed Research, Plan, Draft, Review, and Verify skills before treating them as implemented workflows.

## 2026-08-19 — Stage 7 end-to-end verification

- Deployed `embedding-gateway` to the EditorLM Supabase project using a short-lived, project-scoped Edge Functions deployment token.
- Confirmed the OpenAI provider key remains a Supabase Edge Function secret, not an extension or repository value.
- Installed EditorLM 0.0.77 and ran the explicit **EditorLM: Test Embedding Gateway (Developer)** command from an active invited account.
- The gateway returned a valid embedding vector and input-token usage for the fixed harmless test sentence. Stage 7 is complete for the invite-only beta.

## 2026-08-18 — Stage 7 gateway foundation

- Added a strict, tested gateway request contract: it accepts only normalized chunks, a UUID retry ID, and the fixed EditorLM embedding model. It rejects source paths/identifiers, arbitrary model names, empty input, and unsafe batch sizes.
- Added a tested active-account/free-beta allowance decision rule. It is designed for later billing entitlements without changing the embedding request contract.
- Added the first Supabase migration for account status, allowances, aggregate request/usage metadata, billing-ready fields, and atomic reservation lifecycle functions. It contains no corpus, source, path, summary, vector, or Codex-data storage.
- Added the invite-only beta migration and deployable Edge Function source. The function validates only approved text chunks, uses a server-side OpenAI secret, and returns vectors without persisting chunk text or vectors. The new Supabase project has the first migration applied; deployment remains pending.
- Reordered the product flow: EditorLM passwordless account access comes before local project initialization and managed skill creation. The real hosted sign-in, email configuration, provider secret, Edge Function, and deployment remain pending an owner-created Supabase project.
- Ran `npm test` successfully with 47 passing tests.

## 2026-08-16 — Stage 1 foundation

Implemented the initial VS Code extension foundation for Stage 1 only.

### Completed

- Standard TypeScript VS Code extension manifest, build configuration, and native Explorer-sidebar integration.
- EditorLM workflow section below the native Explorer tree, with one action: **Process Sources**; Explorer remains the only file tree.
- The EditorLM panel is the primary place to initialize an opened folder; the welcome page offers initialization only as an optional shortcut.
- The EditorLM panel uses a Webview View so initialization, Project Subject, and later processing controls render as real buttons rather than Tree View text rows.
- EditorLM welcome tab for uninitialized folders, with setup guidance explaining Explorer and the EditorLM workflow section below its file tree.
- Persistent local VS Code installation verified from `editorlm-0.0.1.vsix`; `npm run install:local` now tests, packages, and force-reinstalls later local updates.
- Codex IDE extension dependency (`openai.chatgpt`) with automatic install/activation and opening of Codex's existing sidebar.
- Native no-op source-scope Quick Pick with the approved four choices: new/changed sources, all sources, a folder, and selected files.
- Safe project initialization that creates `sources/`, `excluded/`, `knowledge/`, `planning/`, `draft/`, `skills/`, `.editorlm/`, and `docs/`, plus root `AGENTS.md`, user-editable `docs/PROJECT_MAP.md`, and default skill folders.
- Independent conversation and artifact language capture, recorded in generated `AGENTS.md`.
- Initial workflow guidance that directs an initialized project to the future Project Subject step.

### Deliberately not implemented yet

- Codex App Server integration was removed from the plan. The VS Code MVP does not create a second Codex client, programmatically send prompts to Codex's existing sidebar, or communicate with a Codex server protocol.
- Any source extraction, summarization, hashing, SQLite work, embeddings, provider request, or source processing: Stage 5 and later.
- General translation of default skill instructions into arbitrary selected conversation languages. The current templates record and direct the selected conversation language; supported automated translation is deferred with Codex integration.

### Verification

Ran `npm test` successfully:

- project-folder layout includes `excluded/`;
- Process Sources exposes exactly the four approved scopes;
- initialized projects guide the user to the future Project Subject step;
- initialization writes the language policy, excluded-documents rule, navigation file, and default skill files.
- an installed or missing Codex IDE extension is respectively opened or installed, activated, and opened.
- EditorLM contributes its workflow panel below the native Explorer tree without a duplicate file tree.

## 2026-08-16 — Stage 2 Project Subject

### Completed

- `project-subject` skill guidance now directs Codex and the user to create or revise `planning/project_subject.md` and add the agreement marker only after explicit approval.
- EditorLM recognizes `editorlm_project_subject: agreed` in the Project Subject Markdown frontmatter as the active-subject state.
- The EditorLM panel removes the misleading Project Subject button and instead shows the exact prompt **Start Project Definition** for the user to type in Codex.
- Generated project `AGENTS.md` maps **Start Project Definition** to `skills/project-subject/SKILL.md`, so Codex reads the skill and begins by asking: **What are you writing, and what will be your sources?**
- Project Subject definition is deliberately limited: Codex asks at most one focused follow-up at a time only when the subject remains unclear, and it does not begin planning or give the user a long questionnaire.
- Startup already verifies the Codex extension, installs it if absent, and opens its sidebar. The EditorLM welcome page now explains that any sign-in is completed securely in Codex's own panel; EditorLM does not inspect or manage the user's ChatGPT account.
- Before initialization, the Welcome page shows a prominent Codex-setup card and the uninitialized EditorLM panel repeats the short instruction: complete Codex onboarding with **Next** and **Sign In** before creating the project.
- The Project Subject guidance now requires Codex to ask for context before creating a draft; an agreement marker counts only in top Markdown frontmatter.
- Existing initialized projects receive the clarified Project Subject-start rule as an appended, one-time `AGENTS.md` update that preserves their existing text.
- The navigation map moved from the project root to `docs/PROJECT_MAP.md`, leaving root `AGENTS.md` as the only required root Markdown instruction file. Existing root `PROJECT_MAP.md` and legacy `PROJECT_CONTEXT.md` files migrate only when the new destination does not already exist.
- The panel view is explicitly declared as a VS Code Webview View, so VS Code renders its workflow actions as buttons instead of requesting a Tree View data provider.
- The panel shows **Add sources** after agreement and withholds **Process Sources** until agreement exists; the command also rejects premature processing attempts.
- The generated `docs/PROJECT_MAP.md` explains the active-subject agreement marker.

### Verification

Ran `npm test` successfully with 16 passing tests, including the exact opening question, generated and upgraded project instruction mapping, safe Project Map migration, strict frontmatter agreement detection, agreed-subject workflow advancement, Source Processing gating, and agreement-marker generation.

## 2026-08-16 — Stage 3 Add Sources

### Completed

- Once a Project Subject is agreed, EditorLM tells the user to add documents under `sources/` using Windows File Explorer or VS Code Explorer, including subfolders.
- EditorLM reveals the existing `sources/` folder in the native Explorer once when the Add Sources stage becomes active.
- **Process Sources** remains the only EditorLM action and is the later explicit processing confirmation. Stage 3 adds no upload, file-move, file-reading, or source-processing behavior.

### Verification

Ran `npm test` successfully with 17 passing tests, including Add Sources guidance and native `sources/`-folder reveal behavior.

## 2026-08-16 — Stage 4 Source Discovery and Status

### Completed

- EditorLM uses VS Code workspace file discovery and watcher events to refresh the local source inventory whenever files are created, changed, deleted, or moved in the open workspace.
- The panel shows the count of supported, unprocessed files under `sources/` and of unsupported files found there. It never opens or reads their contents in this stage.
- Supported possible-source files in unclassified folders or at the project root remain visible as a persistent warning. The warning explains that they are outside the processing corpus and can be moved by the user or through Codex's normal proposal flow.
- Root `AGENTS.md` and generated Markdown artifacts in `docs/` or `knowledge/` are deliberately not placement alerts. Source-style files such as PDFs placed in either generated-artifact folder are flagged for placement review.
- **Process Sources** now resolves the chosen scope to an on-screen list of supported candidate paths. Folder selection is validated under `sources/`; selected files use a native multi-select Quick Pick. A zero-candidate scope explains the outcome. No files are read, changed, or processed.

### Verification

Ran `npm test` successfully with 19 passing tests, including supported/unsupported classification, excluded-folder handling, placement-review classification, panel warning rendering, source-folder reveal, and the existing no-processing boundaries.

## 2026-08-17 — Stage 5 Basic Source Processing

### Completed

- Added automatic, debounced local processing for Markdown, Markdown variants, and plain-text files created or changed under `sources/` in an initialized project, plus a local scan of those files already present under `sources/` when a project is initialized or opened.
- Each successful local attempt records modification time, size, character count, line count, and format in `.editorlm/source-registry.json`, and appends a content-free history entry to `.editorlm/processing-log.jsonl`.
- The original source is never changed. The processing path makes no Codex, embedding, provider, SQLite, or other network request.
- **Process Sources** remains a user-controlled AI-processing scope preview until the later AI integration stage; it does not trigger this automatic local work.

### Verification

Ran `npm test` successfully with 21 passing tests, including local registry/log creation and original-source preservation for a Markdown input.

### Deliberately not implemented yet

- Automatic special-format extraction for HTML, PDF, DOCX, PPTX, and images.
- Rich per-file local-processing results in the EditorLM panel.
- Codex summaries, embeddings, vectors, and semantic retrieval.

## 2026-08-17 — Evidence-gap workflow rule

- Added the `source-processing` skill rule requiring Codex to assess material gaps after AI Source Processing and before planning.
- Codex must explain a likely missing source, then ask the user to add it, explicitly authorize a web search, or proceed without it.
- The same rule applies when a material gap appears during research, planning, drafting, review, or verification. Codex never searches, downloads, or relies on external material without explicit permission.
- Existing project `source-processing/SKILL.md` files receive the marked rule without replacing user-authored instructions.

## 2026-08-17 — Stage 6 format plan and PDF viewer setup

- Split Stage 6 into independently approved and tested sub-stages for HTML, CSV, Excel, PDF, DOCX, PPTX, and images.
- Added CSV, `.xls`, and `.xlsx` to supported source discovery; format extraction remains planned Stage 6 work.
- Added the read-only `KunalPathak.safe-pdf-viewer` VS Code extension as an EditorLM dependency for local viewing of original PDFs. It is not part of source processing and does not send documents to Codex or another provider.

## 2026-08-18 — Stage 6.1 HTML/HTM extraction

- Added pinned development extraction dependencies in `python-requirements-dev.txt` and installed them into the current development Python environment. Final packaging must provision equivalent pinned packages in an EditorLM-owned private Python runtime.
- Made `.html` and `.htm` supported Stage 4 source formats for metadata-only registration; RTF remains unsupported.
- Added the generated project-local `tools/extract-html.py` command. It extracts one user-approved static HTML/HTM source under `sources/` with Beautiful Soup, without network access or JavaScript execution; it writes `parsed-text.txt` and a tag/row-to-line `location-map.json` beneath `.editorlm/processed/<source-id>/`.
- The extractor preserves original sources and updates the existing source registry and processing log. Generated source-processing guidance tells Codex to assess the smallest useful HTML scope, wait for approval, run only the documented command, then use the normal Level A–C summary workflow.
- Existing projects receive the HTML tool and a marker-based addition to `tools/README.md`; the upgrade preserves any user-written README text while adding the documented command.
- Ran `npm test` successfully with 28 passing tests, including static HTML registration and extraction coverage for headings, links, tables, script removal, malformed HTML, source preservation, locations, registry, and log entries.

## 2026-08-18 — Stage 6.2–6.7 local source extraction and image guidance

- Added `tools/extract-source.py` to initialized projects. It processes one explicitly approved HTML/HTM, CSV, XLSX, XLS, selectable-text PDF, DOCX, or PPTX source at a time, creates local parsed text and location maps, preserves the original, and updates the existing registry/log.
- Added `xlrd` for legacy `.xls` extraction and `xlwt` for development test fixtures. The pinned Python development environment now covers every deterministic Stage 6 extractor.
- Added generated source-processing and tool guidance for all Stage 6 commands, including the no-network/no-browser/no-install boundary.
- Added image policy: after approval Codex vision may describe visual content or short labels, marked as AI-derived; it must stop for a long/dense text image until a later OCR stage. A PDF with no selectable text reports the same deferred path and does not invoke OCR.
- Ran `npm test` successfully with 34 passing tests. The tests exercise HTML/HTM, CSV, XLSX, XLS, selectable-text PDF, empty-text PDF failure without OCR, DOCX, PPTX, generated skill/tool guidance, parsed text, location maps, registry/log updates, and source preservation.

## 2026-08-18 — User-facing workflow language

- Removed internal implementation stage numbers from generated project-facing `AGENTS.md`, source-processing skills, and local tool documentation.
- Codex now describes the work to users as source processing, local source conversion, visual description, summarization, or embedding. Internal numbered implementation documents remain unchanged.
- Existing initialized projects upgrade their generated guidance on activation without replacing user-authored instructions; legacy generated references to Stage 6 are rewritten.

## 2026-08-18 — RTF local conversion

- Added `.rtf` to automatic source registration and to the generated, approval-gated local source-conversion guidance.
- Added dependency-free RTF conversion to `tools/extract-source.py`, producing parsed text and paragraph-level locations while preserving the original source.
- Existing generated project instructions are upgraded so RTF is no longer described as unsupported.

## 2026-08-18 — PDF extraction selection fix

- Corrected the managed PDF extractor: it now evaluates both `pypdf` layout and plain-text results, then keeps the richer cleaned text for each page. This handles PDFs where layout extraction yields only page numbers while regular extraction contains the document text.
- `tools/extract-source.py` is now an EditorLM-managed script refreshed by EditorLM updates, rather than a project artifact Codex may patch. Generated project guidance directs Codex to report a tool defect and request a product update instead.

## 2026-08-18 — Workflow-default restoration

- Added the initialized EditorLM panel's **EditorLM Settings** action: **Restore EditorLM Workflow Defaults**.
- A modal confirmation makes clear that the action restores `AGENTS.md`, default skills, and managed tools, while preserving sources, excluded documents, knowledge, summaries, planning, drafts, and `skills/user/`.
- Project setup now creates `skills/user/` for user-created or user-customized skills. The restoration action preserves that folder and restores only known EditorLM workflow defaults.
- `docs/PROJECT_MAP.md` now explicitly links default skills and `skills/user/`; existing maps receive that marked navigation section without replacing their content.

## 2026-08-17 — Stage 12 Windows installer foundation

### Completed

- Added a release-folder launcher, `Install-EditorLM.cmd`, for a user to double-click after extracting a Windows release archive.
- Added a PowerShell installer that finds VS Code or downloads the official Windows x64 User Installer, validates its Windows signature, installs the adjacent EditorLM VSIX, and opens VS Code.
- Added `npm run package:installer`, which creates a versioned release folder and ZIP containing the launcher and its matching VSIX.
- The installer keeps credentials out of scope. Codex account sign-in remains in Codex's own panel.

### Verification

Ran `npm test` successfully with 20 passing tests, including the installer launch, VS Code discovery/bootstrap URL, adjacent VSIX, force-install, and launch behavior checks.

### Deliberately not implemented yet

- Code signing, macOS/Linux installers, offline installation, enterprise-managed installation, automatic updates, and a standalone Code - OSS app.

## 2026-08-17 — Agent-led workflow controls

- Removed EditorLM panel workflow buttons except **Set Up EditorLM Project**. Setup opens local choices for English or Hebrew conversation and artifact language; the panel otherwise reports status and the exact short phrase that starts the next Codex session.
- Strengthened Hebrew setup: generated `AGENTS.md` and every default skill now state in Hebrew that every Codex response—including questions and next actions—must be in Hebrew. Existing initialized Hebrew projects receive the same additive instruction on activation.
- Extended Basic Source Processing to register every supported source format—including PDFs—automatically after creation/change and during project setup. PDF and other special-format records store only path, format, size, and modification time; no content is read or extracted.
- Excluded Microsoft Office temporary files beginning with `~$` from source discovery and registry records; an existing temporary record is removed on the next local project scan.
- Reframed the implementation stages: Stage 4 now owns all automatic source registration and status; Stage 5 is the planned, user-approved Codex processing of Markdown and plain-text sources into summaries and corpus-navigation artifacts; Stage 6 remains special-format extraction.
- Added an explicit assessment safety boundary: `Assess Source Processing` cannot authorize package installation, extraction, generated artifacts, provider calls, or undocumented tools. Codex must recommend a scope first and obtain separate approval for any dependency installation.
- Added generated project guidance requiring Codex to recommend the smallest useful source-processing or embedding scope, wait for approval unless an editable skill waives it, and end every response with one clear next action.
- Added generated `skills/embedding/SKILL.md` and `tools/README.md`. The tools document is an honest contract only: AI-processing and embedding commands are not implemented yet.

## 2026-08-20 — Isolated profile and private extraction runtime

- The Windows installer now creates or reuses an empty `EditorLM` VS Code Profile, installs the VSIX into that profile, and always opens VS Code with `--profile EditorLM`.
- The installer provisions signed Python 3.12.10 once per Windows user under `%LOCALAPPDATA%\EditorLM\runtime`, installs a pinned production-only extraction package set, and verifies every required import.
- Generated and upgraded project tool guidance invokes the private runtime explicitly. No Python environment or package set is duplicated inside writing projects, and the user's global Python and normal VS Code profile remain unchanged.
- Replaced the extract-then-run ZIP delivery with a single Inno Setup executable. Its embedded payload is used from a temporary directory and removed after installation; the beta executable remains unsigned pending production code signing.
- Corrected private-runtime provisioning after an end-to-end test showed that an existing Python 3.12 installation makes the official bootstrapper ignore a custom target directory. The installer now finds or installs signed Python 3.12.10, creates an EditorLM-owned virtual environment with `venv --copies`, verifies `Scripts\python.exe`, and only then installs the pinned libraries.
- Corrected first-run profile provisioning after an end-to-end test showed that `code --install-extension --profile EditorLM` requires the named profile to exist already. The installer now detects the profile, launches it once to create it when missing, waits for VS Code to register it, and then installs the VSIX into that isolated profile.
- Removed the visible CMD window from the Inno Setup user flow. PowerShell now runs hidden while the wizard displays installation progress, writes a persistent log under `%LOCALAPPDATA%\EditorLM\logs`, and offers to open that log from a clear failure dialog.
- Corrected the missing-profile probe after the hidden-install transcript showed that PowerShell's strict error preference promoted VS Code's expected `Profile 'EditorLM' not found` stderr into a terminating error. The probe now temporarily treats that command as a normal exit-code check, restores strict handling immediately, and proceeds to create the profile.
- Provisioned the production Supabase project URL and publishable client key as extension defaults, so a fresh EditorLM profile offers account sign-in without manual VS Code settings. Secret and service-role credentials remain excluded.
- Corrected the unconfigured-account panel markup so a failed boolean condition cannot render the word `false` in the user interface.
- Corrected first-time profile creation so the final EditorLM launch reuses the profile-bootstrap window instead of leaving it open and creating a second VS Code window.
- Replaced profile-window reuse with explicit bootstrap-window tracking: the installer records the exact VS Code window it creates, closes only that temporary window after installing all dependencies, waits for it to exit, and then opens one fully loaded EditorLM window. This also removes the first-run dependency reload prompt.
- Reworked first-run onboarding into one account-first sequence: connect Codex, connect EditorLM, then open a project folder. The welcome page now provides the EditorLM sign-in action directly, keeps project creation unavailable until the EditorLM account is active, and automatically opens Explorer with the EditorLM section focused.
- Made the EditorLM Explorer section explicitly visible in the extension manifest and expand itself when its webview resolves, while preserving focus on the welcome page.
- Added explicit first-run guidance for VS Code installations that restore the EditorLM Explorer section as collapsed: scroll to the bottom of Explorer and click the arrow next to EditorLM.
- Synchronized the no-folder state across the welcome page and EditorLM panel: both now offer **Open or Create Project Folder**, and project setup appears only after a folder is open.
- Documented the supported integration boundary that Codex exposes no public authentication/readiness state to EditorLM; EditorLM verifies installation and opens Codex, while the user completes Codex onboarding in its own panel.
- Hardened first-install window cleanup by recording the full set of pre-existing VS Code windows and closing every new bootstrap handle after dependency installation, rather than tracking the first transient handle (which could be a splash window).
- Replaced the static welcome checklist with a live stage guide synchronized to the EditorLM panel. It now shows only the current action for account connection, folder selection, language setup, Project Subject, source processing, or evidence review; refreshes on account and project changes; and provides the matching setup or Codex-prompt action.
- Renamed the welcome surface to **EditorLM Help** and added the complete user workflow from account connection and project initialization through Project Subject, sources, approved processing, evidence review, planning, drafting, verification, revision, and finalization. The live current action remains at the top.
- Reordered the product workflow so source collection and automatic local registration occur immediately after initialization, before Project Subject definition. EditorLM now waits for a supported registered source, warns about likely misplaced sources, then guides subject approval and subject-directed Source Processing.
- Fixed a VS Code CLI hang observed during clean installation: dependencies are now installed and verified one at a time before the EditorLM VSIX, implicit dependency resolution is disabled for each transaction, and every install has a three-minute timeout with a clear failure instead of waiting indefinitely.
- Corrected Windows PowerShell 5.1 process-result handling after installer transcripts showed a completed VS Code CLI process could expose an empty exit code after the timed wait. The installer now uses the direct .NET process API through `cmd.exe`, preserving the timeout while returning the real exit code.
- Fixed watcher-driven source registration for file and folder moves, changes, and deletions while preserving efficient single-path updates and serializing bulk events.
- Added document-led Project Definition so an explicitly requested proposal or brief can be read locally to define the subject without prematurely completing normal Source Processing.

## 2026-08-22 — Idempotent profile dependency installation

- Corrected a clean-profile installer failure at the Codex step. Marketplace dependencies are now installed without `--force`, allowing VS Code to reuse an already available extension instead of unnecessarily forcing a download or reinstall; only the bundled EditorLM VSIX is force-updated.
- An isolated CLI probe confirmed that installing a local VSIX cannot create a missing named profile. The required GUI bootstrap now uses an actual ten-second deadline, continuously re-hides every new VS Code handle through all extension installs, and closes/stops the hidden bootstrap in a `finally` block before presenting the final EditorLM window.
- Added a prominent first-screen and progress notice that VS Code may open and close during setup and that the user should wait for the final EditorLM window.
- Verified the change with the full local suite: 93 tests passed and the explicit external Supabase integration test remained skipped.

## 2026-08-22 — Stage 7/8 production gateway deployment

- Ran all three pending Stage 7/8 migrations plus the 23-assertion pgTAP suite inside a rollback transaction against the production schema; all assertions passed before any persistent update.
- Applied the hardening, bounded-recovery, and service-policy migrations in one transaction and deployed the matching `embedding-gateway` Edge Function. Post-deployment schema checks passed, and the deployed function code exactly matched the repository revision.
- Verified the live path through the installed EditorLM bridge in `C:\Users\ASUS\EditorLm - Test`: semantic search returned three current results, and two concurrent requests with one request ID produced exactly one execution and one `request_in_progress` response.
- Confirmed from the VS Code installation and activation logs that packaged version `0.0.117` was installed into the EditorLM profile and was active before those live checks.
- Confirmed final account/index state of 46,115 used tokens, zero reserved tokens, four indexed sources, and 42 indexed chunks. The complete local suite still passed 93 tests with only the optional raw-RPC external test skipped.

## 2026-08-22 — macOS beta installer packaging

- Added an unsigned universal macOS beta bundle with one two-condition consent screen, verified official VS Code and Python downloads, the isolated `EditorLM` profile, required extension verification, private extraction runtime, local logs, and saved installation consent.
- Made usage-consent storage, Codex Node-runtime discovery, and generated private-Python commands macOS-aware while preserving the Windows paths.
- Added versioned ZIP assembly with Unix executable permissions and release scripts for Windows plus macOS. Static and full-suite checks run on Windows; a clean physical Mac test remains required before broader distribution.

## 2026-08-22 — Extension marketing README

- Added the short public-facing EditorLM README, emphasizing source-grounded writing, local project control, guided workflows, and normal VS Code files.
- Added Gilad Markman as the extension author and rebuilt the Windows, macOS, and VSIX packages as version 0.0.119. The VSIX contents were verified to include the README, and all 96 local tests passed.

## 2026-08-22 — Multi-window MCP bridge routing

- Replaced the single shared `mcp-bridge.json` with one private descriptor per active VS Code window and workspace-aware MCP routing.
- Closing one installer, bootstrap, or project window now removes only its own descriptor; stale matching descriptors fall back to another live window.
- EditorLM now reconciles its MCP registration on every activation, automatically upgrading the former single-file bridge path without another user approval.
- Added concurrent-window and stale-window regression coverage; 100 tests passed, the optional external database test remained skipped, and matching VSIX, Windows, and macOS packages were built as version `0.0.120`.

## 2026-08-22 — Protected drafting formats

- Clarified that Markdown is the default intermediate writing format and that intended final DOCX/PPTX files normally belong to Finalize.
- Preserved the user's ability to explicitly request an earlier DOCX/PPTX creation or update; such work uses a separate copy under `draft/` and does not imply finalization.
- Made files under `sources/`, `base/`, and `examples/` immutable workflow inputs. Requested changes always use a separate copy, and only files intended as final outputs belong under `deliverables/`.
- Updated managed Draft and Finalize skills, automatic existing-project refresh, Stage 9 documentation, and regression assertions.
- Built matching version `0.0.121` release packages after 100 tests passed; the optional external database test remained skipped.

## 2026-08-22 — Stage 10 OCR planning

- Added Stage 10 for local English/Hebrew OCR of scanned PDFs and text-heavy images, with confidence/location artifacts and mandatory Codex review of empty, low-confidence, anomalous, and sampled high-confidence regions.
- Kept originals immutable, raw OCR distinct from reviewed readable text, and summaries/embedding blocked until required review is complete or limitations are recorded.
- Selected Tesseract 5 with `heb+eng` language data plus a local PDF page renderer, and removed the rejected engine and cloud alternatives from the implementation plan.
- Added an OCR capability/packaging spike, representative quality tests, and one Source Processing approval without per-page prompts. macOS OCR packaging now depends on a clean-Mac end-to-end verification of the existing installer and private-Python runtime before adding the native Tesseract dependency.
- Renumbered directed retrieval, evaluation/packaging, protected policy, and production operations to Stages 11–14 and updated repository cross-references.

## 2026-08-22 — Incremental user-document editing

- Added a default rule for broad changes to existing user-facing working or deliverable documents: Codex presents one or two proposed changes from the beginning, waits for approval, applies them, and then continues in the same small groups.
- Preserved an explicit user override to apply all changes at once and kept plans, verification records, work logs, corpus artifacts, summaries, managed guidance, and other internal project files batch-editable.
- Updated generated project guidance, existing-project refresh markers, Stage 9 documentation, and regression assertions without lengthening each task-specific skill.

## 2026-08-23 — Managed user-project skill cleanup

- Refactored all ten generated EditorLM user-project skills and added required YAML `name` and `description` metadata.
- Removed repeated language and concise-response blocks from every skill; those shared rules now remain only in project `AGENTS.md`.
- Moved document-led Project Definition and exceptionally-long-source instructions into two conditional references, preserving their approval and source-integrity boundaries without loading them for ordinary work.
- Replaced minimum writing-skill word counts with maximum-only limits and reduced generated entrypoints to 62–272 words.
- Updated initialization, existing-project refresh, default restoration, and tests for the managed references. The full suite passed 100 tests; one optional external database test remained skipped.

## 2026-08-23 — Project file visibility selector

- Added **Clean view / Show EditorLM files** to the initialized EditorLM panel using the native workspace `files.exclude` setting.
- Limited the change to `.editorlm/`, `.vscode/`, and root `AGENTS.md`; unrelated exclusions, settings, files, registration, and workflow state remain unchanged.
- New projects start clean, while existing projects and workflow-default restoration preserve the selected view. The full suite passed 106 tests; one optional external database test remained skipped.

## 2026-08-23 — User-controlled workflow order

- Changed the managed workflow sequence from mandatory gates to recommendations: Codex explains a skipped step once, then follows the user's choice without creating omitted artifacts.
- Direct document requests no longer create `PLAN.md` automatically; direct named-source processing is limited to and approved for that source only.
- Required created-document reports to include both file name and containing folder, while retaining source protection and separate approval for external actions.
- Updated the affected Source Processing, Evidence Review, Draft, Review, and Finalize skills without duplicating the shared rule. All 106 runnable tests passed; one optional database test remained skipped.

## 2026-08-24 — Stage 10 OCR core and Windows runtime

- Added the managed OCR pipeline for scanned/defective PDF pages and supported text-heavy images, with pinned PDF rendering, `eng+heb` Tesseract TSV output, confidence/bounding-box review queues, resumable page artifacts, and source/runtime invalidation.
- Kept raw OCR separate and blocked canonical parsed text and completed registry state until Codex confirms, corrects, or explicitly marks every queued item unresolved against its page image.
- Added pinned Windows Tesseract 5.5.3 provisioning and exact engine/language-data integrity verification without modifying system `PATH`; added Pillow and pypdfium2 to the private runtime.
- Added `installer/ocr-runtime-manifest.json` with immutable artifact provenance and regression checks that keep its hashes aligned with both the installer and generated OCR tool.
- Restricted the fake Tesseract command override to explicit automated-test mode and clarified that queue items are page-level while word bounding boxes remain in TSV/review metadata.
- Added automated OCR regression coverage. All 109 runnable tests passed and one optional database test was skipped.
- Ran a real Windows capability trial: an English/Hebrew image, scanned PDF, and mixed selectable/scanned PDF were recognized with correct selective OCR, resume behavior, review gating, page provenance, and unchanged source hashes.
- Core Stage 10 implementation is complete for the Windows beta. The representative quality/performance corpus still precedes Stage 10 approval and `0.2.0`; because no Mac is available, native macOS OCR packaging and genuine clean-Mac validation are deferred to Stage 12 and do not block continuing development.

## 2026-08-24 — DOCX template library

- Added built-in `resources/templates/defaults/Hebrew-Template.docx`, copied to managed project `.editorlm/templates/defaults/` during initialization, upgrades, and default restoration; visible user templates remain under preserved `templates/`.
- Updated Finalize to copy the selected template, insert content, and use only existing styles and layout; missing styles require a user decision rather than agent-created formatting.
- Kept templates outside sources and retrieval, distinguished reusable formatting templates from project-specific `base/` documents, and added packaging, copy-integrity, refresh, preservation, exclusion, and migration tests.
- Structurally inspected the supplied A4 Hebrew template. Rendered representative Hebrew-output validation remains a Stage 12 gate because LibreOffice is unavailable on this host.

## 2026-08-24 — OCR and template beta 0.2.0

- Promoted the package to `0.2.0` and built the VSIX, single-file Windows installer, and unsigned macOS installer bundle.
- Verified that the VSIX contains the byte-identical managed `Hebrew-Template.docx`; all 109 runnable tests passed and one optional external database test was skipped.
- Kept representative OCR quality/performance, rendered Hebrew deliverable, and clean-Mac validation as explicit evaluation gates rather than claiming final release approval.

## 2026-08-24 — DOCX template routing

- Required every DOCX-creation request to load Finalize and inspect both managed and user templates before choosing formatting.
- A clearly suitable template is announced and used without another approval; multiple matches require a choice, while no match offers either no-template creation or adding a user template.
- Preserved the explicit named-template rule and allowed custom style changes only when the user specifically requests them.
- Strengthened the template rule after a real Word output applied direct right-alignment and RTL overrides to every paragraph, defeating prepared styles such as the centered Heading 1.
- Required unformatted insertion, existing-style assignment, no unrequested direct paragraph/run formatting, and separate structural OOXML plus visual-render validation.
- Added a bounded render timeout and protection for the user's existing Word session; the following optional-renderer update supersedes the initial alternate-renderer retry rule.
- Packaged the corrected routing and formatting safeguards as `0.2.2`.

## 2026-08-24 — Optional DOCX rendering

- Made structural DOCX validation mandatory while treating LibreOffice and other renderers as optional existing capabilities.
- Prohibited automatic renderer installation or packaging during document creation; when visual rendering is unavailable, Finalize keeps the structurally checked file, reports the limitation, and requires user visual confirmation before claiming full verification.
- Reviewed the implementation against the packaged code and Stage 9 record. Confirmed that bundled `python-docx` is currently an extraction dependency rather than a shared authoring tool; Claude-compatible DOCX editing remains a separate future feature, not an incomplete part of the Codex beta.

## 2026-08-24 — Managed Hebrew DOCX generation

- Generalized the proven project-specific Claude helper into the managed `hebrew-docx-generation` skill and `.editorlm/tools/build_hebrew_docx.py`, refreshed into every new and existing EditorLM project.
- Added explicit bidi/language runs, paragraph direction, template-native bullets, and restart-at-1 numbered-list instances while continuing to prohibit direct alignment, fonts, spacing, new styles, and new abstract numbering definitions.
- Added behavioral generation tests covering Hebrew, English, mixed text, bullets, two independently restarting numbered lists, unchanged template styles/abstract numbering, and original-template preservation.
- Packaged the managed skill/tool as EditorLM `0.2.4`; all 111 runnable tests passed and one optional external database test was skipped. The standalone skill validator remained unavailable because the host lacks its pre-existing `yaml` dependency, so repository tests enforce the generated skill envelope and behavior without changing the environment.

## 2026-08-24 — Hebrew DOCX generation completion

- Corrected the built-in template's `FILENAME \\p` footer to explicit LTR, left alignment and removed active RTL run overrides; generation now validates this technical field before writing.
- Changed paragraph direction to depend on actual Hebrew-character presence, retained explicit mixed-language run metadata, and stripped invisible bidi controls.
- Added a simple Markdown mapper for existing heading/body styles and native bullet/numbered lists, including blank-line list-group restarts, plus exact semantic text verification.
- Expanded regression coverage for the footer, Markdown mapping, literal-marker removal, mixed-language direction, content mismatch rejection, native numbering, unchanged styles/abstract numbering, and template immutability.
- Packaged EditorLM `0.2.5` as VSIX, Windows setup, and unsigned macOS bundle; all 111 runnable tests passed and one optional external database test was skipped. Structural verification remains mandatory and rendered page inspection remains required when a compatible renderer is available.

## 2026-08-24 — Callable DOCX structural validation

- Addressed the Stage 9 review by adding `validate_structure(template_path, output_path)` to the managed Hebrew DOCX tool instead of leaving mandatory OOXML comparison to ad-hoc agent reasoning.
- The validator protects styles, themes, headers, footers, section layout, abstract numbering, and existing numbering instances while allowing only restart-at-1 instances that reuse template definitions.
- Prevented unsupported inline emphasis, code, or links from silently appearing as literal Markdown markers; the simple mapper now stops and routes such content to a template-aware writer using existing character styles.
- Updated managed skills, references, tests, and documentation; removed the resolved review comments and packaged EditorLM `0.2.6` as VSIX, Windows setup, and unsigned macOS bundle. All 111 runnable tests passed and one optional external database test was skipped.

## 2026-08-24 — Hebrew-capable Office viewer

- Replaced `imfing.office-viewer-vscode` with the user-validated `silurus.office-open-xml-viewer` dependency for DOCX, XLSX, and PPTX previews because it displays Hebrew correctly.
- Updated Windows/macOS installers and workspace editor associations to the viewer's actual `ooxmlViewer.*Editor` identifiers; installers remove the replaced viewer from the isolated EditorLM profile, and existing EditorLM-created legacy associations migrate automatically while unrelated user choices remain unchanged.
- Kept the viewer local and narrow by disabling its optional MCP server and Google-font network loading by default in initialized workspaces.
- Packaged the replacement as EditorLM `0.2.7`; all 111 runnable tests passed and one optional external database test was skipped.

## 2026-08-25 — Targeted visual verification for scanned text

- Added an `--agent-vision` preparation mode that renders scanned pages without requiring Tesseract and publishes readable text only after every queued page has a complete visual transcription or an explicit unresolved result.
- Routed Hebrew and structurally mixed scans through agent vision while retaining OCR-first processing for conventional English print.
- Added a managed verification reference that checks summary-supporting spans, exact fields, anomalies, and a deterministic 10% sample, with section or document escalation only after substantive failures.
- Added migration and behavioral coverage for existing projects, source immutability, review gating, unknown corrections, provenance, and completion. All 112 runnable tests pass; one optional external database test remains skipped.
- Kept gateway-backed usage/latency measurement and native macOS validation as release-evaluation gates; this source change has not yet been packaged.

## 2026-08-25 — Universal page provenance and evidence packets

- Added typed `sourcePath` and `pageNumber` provenance to selectable and reviewed scanned page maps while retaining legacy `page[N]` compatibility; existing schema-1 maps are enriched at read time.
- Added per-page `--agent-vision-pages` routing so one source may preserve selectable pages, send selected difficult pages to agent vision, and keep other non-selectable pages on local OCR.
- Upgraded the local embedding schema to version 4 with optional `pageStart`, `pageEnd`, ordered `pages`, and exact canonical `pageSpans`; coherent chunks may cross adjacent page boundaries and semantic results return the same provenance.
- Added the concise managed `evidence-packet` skill and `build-evidence-pdf.py`. After one approved page list, it validates unchanged registered PDFs, copies original page objects in deterministic order, and writes a hashed source/output manifest without modifying originals.
- Added focused tests for mixed routing, typed/legacy location compatibility, cross-page chunks, quote/vector persistence, schema-3 migration, semantic-result provenance, exact copied pages, source/path validation, and failure cleanup. The full suite passed 120 tests; one optional external-database test remained skipped. Representative retrieval recall and complex-PDF rendered fidelity remain release-evaluation gates.

## 2026-08-25 — Stage 9–10 review resolution

- Added a hash-bound evidence-publication transaction marker and hard-interruption recovery. A forced process exit between manifest and PDF publication now leaves an owned marker; retry removes only a hash-matching orphan and rebuilds the approved pair.
- Defined mixed-page routing discovery: prepare ordinary OCR once to render unknown pages, visually classify every non-selectable page at low detail without trusting confidence alone, and reroute only Hebrew, structurally mixed, or uncertain pages to agent vision.
- Preserved OCR work across routing changes when the source, processor, and OCR runtime are unchanged; changed modes are rebuilt page by page.
- Removed both resolved review comments from Stages 9 and 10 and added regression coverage for crash recovery, routing discovery guidance, and OCR-page reuse.
- The full suite passed 121 tests; one optional external-database test remained skipped.

## 2026-08-25 — Consolidated completion ledger

- Added Stage 15 as the single authoritative ledger for unfinished implementation, release evaluations, and optional post-beta work.
- Marked Stages 1–9 finished and Stage 10 finished in source; identified Stage 12 as not finished, Stages 11 and 13 as unimplemented outside the current beta, and Stage 14 as partially implemented.
- Removed separate deferred/remaining-decision sections from Stages 8–14 while retaining their technical specifications and detailed Stage 12 evaluation procedures.
- Updated the implementation overview and repository index so a reader can determine completion from one place without interpreting historical comments.

## 2026-08-25 — Claude review of the proposed simplified user-project structure

- Reviewed `TEMP_Simplified_User_Project_Structure.md` (approved structure, implementation not started) before any code changed and logged findings directly in that document.
- Flagged that moving `starter/`/`examples/`/`templates/` from sibling folders to reserved subtrees inside `sources/` turns evidence exclusion from a structural guarantee into an enumerated check across roughly ten separate call sites (six-plus TypeScript locations and four generated Python tools); the plan already lists all of them and requires regression coverage, but this is the same class of "rule stated, not enforced at every call site" bug found repeatedly elsewhere in this codebase this session, so it warrants the closest scrutiny once implemented.
- Flagged a silent-exclusion risk: a user's genuine evidence folder coincidentally named `sources/examples/` would be excluded from processing with no warning under the stated rule, and the plan has no notice mechanism for that specific collision.
- Flagged that merging `draft/` and `deliverables/` into one flat `work/` will likely hit same-named collisions often rather than rarely, since that split existed specifically to hold in-progress and final versions of the same document; the plan aborts safely on collision but doesn't say whether the abort report names the colliding paths.
- Flagged a documentation-list gap: `Docs/Implementation/02_Project_Subject.md` is the stage document about creating `PROJECT_SUBJECT.md`, whose canonical path this plan relocates, but it is missing from the plan's list of documents to update; `00_Overview.md` is also absent and worth a quick check.
- No code or the plan's own contract changed; findings are recorded as a review-comment section appended to the temporary plan document for the author to address before implementation begins.

## 2026-08-25 — Second Claude review after plan revision, plus full-codebase completeness search

- Re-checked `TEMP_Simplified_User_Project_Structure.md` and confirmed all four prior findings were substantively fixed: exact stable-order collision reporting before any migration mutation, a persisted one-time silent-exclusion notice for populated `examples`/`templates` folders, a single shared `project_layout.py` helper replacing per-tool duplicated enforcement (backed by a direct-entry-point test matrix), and both previously missing documents added to the update list.
- Independently grepped all of `src/`, `test/`, `package.json`, and `installer/`, and all of `Docs/*.md`, for every old folder name with and without a trailing slash rather than trusting the plan's own enumeration. Found no code file or product document with a real old-structure reference that the plan's lists do not already cover; the only unlisted matches were the historical `ImplementationLog.md` (correctly not meant to be rewritten) and the plan document itself.
- Flagged two smaller points for a conscious decision during implementation rather than as defects: confirming the shared Python helper's cross-file import needs an explicit `sys.path` adjustment since generated tools run as standalone scripts, not an installed package; and confirming the silent-exclusion notice's scope (`examples`/`templates` but not `starter`) is a deliberate choice given `starter` is a less generic real-world folder name.
- No code changed; findings recorded as a second review-comment section in the temporary plan document.

## 2026-08-25 — Simplified project structure release 0.2.9

- Replaced the visible legacy writing folders with `sources/`, `work/`, and hidden `.editorlm/`; all editable and generated formats now remain under `work/`.
- Reserved optional direct `sources/starter/`, `sources/examples/`, and `sources/templates/` subtrees as non-evidence, with one-time notices and shared TypeScript/Python guards across discovery, processing, OCR, embedding, retrieval, and evidence packets.
- Added **EditorLM: Simplify Project Structure** with complete preflight, exact collision reporting, confirmation, mapping record, work-log entry, rollback, and legacy compatibility.
- Updated generated guidance, Explorer clean view, evidence-PDF paths, repository guidance, product documentation, and tests; removed the completed temporary plan.
- Passed 125 runnable tests with only the optional live-database integration test skipped. Built and inspected matching 0.2.9 VSIX, Windows installer, and unsigned macOS bundle; verified the embedded macOS VSIX hash and removed 0.2.8 release artifacts.

## 2026-08-26 — Claude review of an activation-time MCP registration race

- Verified, against the current `src/extension.ts` rather than only a pasted diagnosis, that EditorLM's MCP tool registration is not sequenced before the Codex sidebar opens: `activate()` is synchronous, the bridge-then-registration chain (`refreshRegisteredMcpRuntime` / `applyInstallationMcpRegistration`) runs in a detached `void bridgePromise.then(...)`, and `void openCodexSidebar();` has no dependency on that chain completing. `openCodexSidebar()` itself only waits on Codex's own install/open steps and has no awareness of EditorLM's registration state.
- Confirmed this explains the reported symptom (EditorLM's five tools unavailable to a Codex task started immediately after install/reload, recovered only by a manual **Developer: Reload Window**) rather than treating the report as sufficient on its own.
- Reviewed a proposed fix (sequence registration before opening the sidebar; verify tool availability; one automatic reload guarded by a registration-fingerprint anti-loop check; re-verify after reload; demote the manual "Enable Tools in Codex" command to recovery-only; extend the installer's existing continuous-hide bootstrap to also wait for MCP verification) and assessed it as sound and appropriately scoped, including why the guarded-reload fallback is necessary rather than redundant.
- Findings recorded as a review-comment section in `Docs/Implementation/08_Embeddings_and_Semantic_Retrieval.md`, after "Implemented one-time Codex tool approval." No code changed; implementation was not requested this turn.

## 2026-08-26 — MCP packaged-runtime repair 0.2.10

- Reproduced the new-project tool failure directly: the installed MCP server exited before initialization because `embedding/projectCorpus.js` required the omitted `core/projectLayout.js` module.
- Added `core/` to the runtime copied into extension global storage, so automatic activation and the recovery command both install a complete MCP dependency set.
- Added a regression test that reconstructs the installed runtime from the production copy list and requires its MCP server to complete initialization; the full suite passed with 126 runnable tests and one optional live-database test skipped.

## 2026-08-26 — Required-viewer installation repair 0.2.11

- Diagnosed VS Code's misleading "dependency is disabled" error: the Office viewer remained listed in the EditorLM profile registry, but its physical extension directory was missing, so a normal install incorrectly treated it as already installed.
- Kept Codex and both viewers as required dependencies. Windows and macOS installers now force-reinstall all three companion extensions, repairing stale or physically incomplete installations before EditorLM activates.

## 2026-08-26 — Sectioned evidence-packet schema

- Added backward-compatible evidence selection schema version 2 with ordered sections, externally generated and verified one-page covers under `work/`, concise section metadata, and deterministic cover/source assembly.
- Allowed a source page to recur in different sections while retaining duplicate rejection inside each section; extended the provenance manifest with page types, section mappings, cover hashes, and section output ranges.
- Updated the managed skill, tool README, Stage 9 specification, Stage 15 deferred list, repository index, and automated coverage for section order, validation, geometry, and compatibility.

## 2026-08-27 — Required Print extension and release 0.2.15

- Added `pdconsec.vscode-print` as a required dependency for rendered Markdown and editor-text printing through the local browser.
- Updated the Windows and macOS installers to force-install and verify Print with Codex and the Office viewer, and added packaging regression coverage.
- Built matching EditorLM `0.2.15` release packages after the full test suite passed.

## 2026-08-27 — Single-window installer test package 0.2.16

- Re-reviewed the single-window installer and replaced its unverified two-second URI delay with a UUID-bound activation request and exclusive receipt written by the activated extension. The installer now fails after a bounded deadline instead of treating extension installation as proof of activation.
- Removed the prototype's profile-wide `security.workspace.trust.enabled: false` mutation. EditorLM now declares only its own Restricted Mode capability; user and profile Workspace Trust remains enabled.
- Added a separate Inno build mode and npm command for `EditorLM-SingleWindow-Setup-0.2.16.exe`, leaving the normal release-installer selection unchanged. Consent is persisted before extension activation so onboarding does not repeat the two acknowledgements.
- Added coverage for URI/nonce validation, receipt exclusivity, activation wiring, trust safety, separate packaging, consent order, Codex guidance, and language choices. The full suite passed with 134 tests and one optional live-database test skipped; PowerShell parsing and both prototype and normal Inno compilation branches also passed.
- Built the versioned test executable and matching 0.2.16 VSIX. Human clean-install and update/repair observation remains required before deciding whether the prototype replaces the current installer.

## 2026-08-27 — Canonical Windows installer cleanup 0.2.17

- Adopted the single-window implementation as `installer/Install-EditorLM.ps1` and removed the former hidden-bootstrap implementation after preserving it in commit `72caf9e`.
- Removed the duplicate PowerShell script, obsolete CMD ZIP launcher, conditional Inno branch, `-SingleWindow` build switch, extra npm command, prototype artifact naming, and obsolete release packages; Git history is now the rollback mechanism.
- Renamed and updated the installer plan, corrected the packaging and remaining-work documentation, and advanced all replacement packages to 0.2.17.
- Passed PowerShell parsing and the full suite with 134 tests and one optional live-database test skipped. Built and hashed matching `editorlm-0.2.17.vsix`, `EditorLM-Setup-0.2.17.exe`, and `EditorLM-Setup-0.2.17-macOS.zip`; inspected the macOS archive for the matching VSIX.
- Removed the superseded `EditorLM-Setup-0.2.15.exe`, `EditorLM-Setup-0.2.15-macOS.zip`, `editorlm-0.2.16.vsix`, and `EditorLM-SingleWindow-Setup-0.2.16.exe`. Clean-machine Windows and clean-Mac execution remain release-evaluation gates.

## 2026-08-27 — macOS single-window installer 0.2.18

- Aligned the macOS beta installer with the canonical Windows flow: consent is saved before startup, one visible profile window shows live progress before runtime provisioning, and the installed extension must return the exact UUID-bound receipt within 30 seconds.
- Added visible failure-state handling, receipt cleanup, Codex/account handoff, and README guidance for keeping the single setup window open.
- Corrected temporary-directory cleanup for the normal macOS `TMPDIR` under `/var/folders` while retaining strict parent and basename guards around recursive removal.
- Added macOS-specific implementation and deferred-test documentation plus automated ordering, routing, receipt, timeout, and archive-permission coverage.
- The Windows host can verify Bash syntax, tests, packaging, hashes, and ZIP contents only. Clean Apple-silicon and Intel execution remain explicit release gates and no end-to-end macOS claim is made.
- Bash parsing and the full suite passed with 134 tests and one optional live-database test skipped. Built matching 0.2.18 VSIX, Windows, and macOS packages; verified version substitution, activation wiring, ZIP membership, and executable mode, recorded hashes in `macOS_Installer.md`, and removed all 0.2.17 artifacts.

## 2026-08-27 — Single-window activation correction 0.2.19

- Diagnosed the 0.2.18 clean-profile run from VS Code logs: the first intended window installed and activated EditorLM, but the subsequent installer URI created a second window and never reached the intended profile. A controlled `--open-url` probe routed to another active profile and was rejected as a fix.
- Preserved the canonical single-visible-window architecture. Replaced the post-install URL launch with a fresh, ten-minute, UUID-bound local request that the extension reads in the same window and confirms through the existing exclusive receipt.
- Clean installs still open the one window required to create a missing profile. Existing-profile updates install first and then open exactly one window, ensuring the newly installed extension handles the request without a reload or second launch.
- Kept Workspace Trust enabled and retained `capabilities.untrustedWorkspaces.supported: true`; no hidden bootstrap behavior was restored. Windows execution remains to be verified with the manually cleared profile, and macOS remains a deferred clean-Mac gate.

## 2026-08-27 — Explicit Restricted Mode approval 0.2.20

- Recorded the successful clean-profile 0.2.19 result: exactly one EditorLM window opened, but extension activation paused until the user clicked Restricted Mode and approved Trust.
- Preserved Workspace Trust instead of disabling it. Replaced the incorrect “No action is needed” wording with a prominent English/Hebrew instruction in the live checklist, added the same direction to the Windows consent/progress UI and macOS README, and extended the activation wait from one to ten minutes.
- Added deterministic successful-install cleanup for the generated `WELCOME.md` and non-dirty Welcome/walkthrough tabs. `EditorLM Setup` is closed when the account session is already active and retained when sign-in or registration is still required.
- Added regression assertions for the instruction, both languages, and the bounded human-action timeout. All 136 runnable tests passed, one optional live-database test was skipped, and matching 0.2.20 packages were built and statically verified. Clean-profile confirmation remains required; macOS execution remains deferred.

## 2026-08-27 — Upstream PDF viewer follow-up

- Verified that `mathematic-inc/vscode-pdf` PR #61 implements the reported page-fragment race fix, but remains open and is not included in the current published v0.2.1 release.
- Added a final release-evaluation reminder to recheck the upstream publication, validate its official package against EditorLM exact-page links, and remove the bundled viewer only after that test passes.

## 2026-08-27 — Installer language and PowerShell correction 0.2.21

- Reproduced the 0.2.20 failure independently of VS Code: Windows PowerShell 5.1 misdecoded the BOM-less UTF-8 Hebrew Restricted Mode line and rejected the script before transcript logging began.
- Made Windows and macOS installer/checklist text English-only; the separate English/Hebrew choices inside EditorLM onboarding remain unchanged. Added release gates that require ASCII-only Windows PowerShell source and successful Windows PowerShell parsing.
- Corrected the Inno failure path so an absent or empty log is described as a pre-logging startup failure instead of opening Notepad to create a misleading file.
- Rechecked PDF viewer PR #61: it was merged as `5eb70112a54b89644704579d6993d32cbefee053` at 2026-08-27 17:12 UTC, after v0.2.1 was published. The bundled viewer remains until the next official release contains the fix and passes exact-page-link validation.
- All 136 runnable tests passed and one optional live-database test was skipped. Windows PowerShell parsing, Inno Setup 6.7.3 compilation, Bash parsing, macOS ZIP version/ASCII/permission checks, and matching 0.2.21 artifact hashes passed.
- Synchronized the correction as commit `3ee3d28`, then removed all three superseded 0.2.20 release packages so `release/` contains only the matching 0.2.21 VSIX, Windows executable, and macOS ZIP.

## 2026-08-27 — Visible Trust and email-registration guidance 0.3.0

- Replaced the subtle in-window Trust sentence with a large `ACTION REQUIRED: APPROVE RESTRICTED MODE` heading and an explicit warning that setup cannot continue until Trust is approved; aligned the macOS checklist.
- Expanded `EditorLM Setup` and the sidebar to explain passwordless registration before and after sending: enter the email, wait for the message, click its confirmation link, allow the browser callback to return to VS Code, keep VS Code open, check Spam/Junk, and resend if needed. The sent address remains visible until the account becomes active.
- Added rendering regression coverage for both registration states, sidebar guidance, and the prominent Trust warning. This larger onboarding milestone advances the release to 0.3.0; packaging and clean-install validation follow.
- All 137 runnable tests passed and one optional live-database test was skipped. Windows PowerShell parsing, Inno Setup 6.7.3 compilation, Bash parsing, macOS ZIP version/ASCII/permission checks, and matching 0.3.0 artifact hashes passed.
- Synchronized 0.3.0 as commit `4c9bacb`, then removed the three superseded 0.2.21 packages so `release/` contains only the matching 0.3.0 VSIX, Windows executable, and macOS ZIP.
- With no VS Code process running, removed only `editorlm.accountSession` from the active VS Code global-state database and its backup; both were verified at zero remaining records. Codex authentication was not changed, so the next 0.3.0 run exercises EditorLM email registration from the beginning.

## 2026-08-27 — New-folder initialization and panel focus correction 0.3.1

- Reproduced the reported `ENOENT` path from the 0.3.0 onboarding run. Startup was applying initialized-project association upgrades to a new uninitialized folder; `writeWorkspaceSettings` then attempted `.vscode/settings.json` without a guaranteed parent and the shared error reporter mislabeled it as a source-registry failure.
- Gated all startup migrations and source reconciliation on the canonical `AGENTS.md` initialization marker and made workspace-settings writing create `.vscode/` defensively. Added functional regression coverage for an initialized project with a missing `.vscode` folder and static ordering coverage that upgrades are skipped for ordinary folders.
- Made language setup await Explorer activation, open the `editorlm.home` view, and explicitly focus the resolved view. Updated the central setup page to say the panel opens automatically and identify the Activity Bar fallback. Version advanced to 0.3.1.
- All 140 runnable tests passed and one optional live-database test was skipped; packaging and the next human onboarding run remain.
- Windows PowerShell parsing, Inno Setup 6.7.3 compilation, Bash parsing, macOS ZIP version/ASCII/permission checks, and matching 0.3.1 artifact hashes passed.

## 2026-08-27 — Hidden Windows CLI correction 0.3.2

- Identified the blank Windows Terminal left after installation as a consequence of launching VS Code through `code.cmd`; this machine routes command scripts through Windows Terminal.
- Kept `code.cmd` only as the discovery anchor. The installer now resolves `Code.exe` and its versioned `cli.js`, runs every install/list/uninstall probe directly as a hidden `Code.exe` process with `ELECTRON_RUN_AS_NODE=1`, and launches the visible EditorLM window directly through `Code.exe`.
- Added regression checks forbidding Command Prompt dispatch, direct `code.cmd` execution, and visible-window launches through the command script. A live CLI probe against the installed EditorLM profile returned successfully with no new `cmd` or Windows Terminal process.
- All 140 runnable tests passed and one optional live-database test was skipped. Windows PowerShell parsing and ASCII checks, Inno Setup compilation, macOS ZIP version/ASCII/permission checks, and matching 0.3.2 artifact hashes passed; human end-to-end confirmation remains.
- Synchronized the implementation as commit `fd2ffc1`, stopped the still-running superseded 0.3.0 installer process that held its executable open, and removed all 0.3.0 and 0.3.1 release packages. Git history remains the rollback path and `release/` now contains only the matching 0.3.2 VSIX, Windows installer, and macOS ZIP.

## 2026-08-27 — Immediate Project Subject draft 0.3.3

- Removed the redundant Project Definition question that summarized a clear subject and then asked whether to create its file. A clear user description or approved document-led review now authorizes immediate creation of `work/PROJECT_SUBJECT.md` with `editorlm_project_subject: draft`.
- The managed skill asks the user to review the written file, applies requested changes immediately, and changes the marker to `agreed` only after explicit approval. It then continues to the next workflow action without another Project Definition confirmation; Source Processing scope still requires its own approval.
- Updated generated guidance, existing-project managed-skill refresh, product documentation, roadmap evaluation, and regression coverage. Version advanced to 0.3.3; packaging and a real conversational check follow.
- All 140 runnable tests passed and one optional live-database test was skipped. Windows packaging, macOS ZIP version/ASCII/permission checks, and matching 0.3.3 artifact hashes passed; the real conversational check remains.
- Synchronized the implementation as commit `9e96815` and removed all superseded 0.3.2 release packages. Git history remains the rollback path and `release/` now contains only the matching 0.3.3 VSIX, Windows installer, and macOS ZIP.

## 2026-08-27 — Simplified workflow approvals 0.3.4

- Removed the redundant Plan agreement marker: a Plan request authorizes the write and the resulting plan is active immediately.
- A direct request for a later workflow action now records the user's choice to proceed. Codex notes the omitted recommendation once and continues in the same response without another follow/proceed question or an automatically created artifact.
- A complete exact evidence-packet page list supplied by the user now approves validation and building; only agent-selected page lists require one approval. Incremental broad-document review remains the default, with an immediate all-remaining-changes escape when requested.
- Made work-log entries discretionary for material changes, combined related updates, and consolidated detailed DOCX/template/validation rules under Finalize's canonical reference. The Hebrew skill retains only its managed-tool-specific behavior.
- Updated generated guidance, existing-project refresh behavior, mirrored root agent guides, product documentation, release evaluation, and regression coverage. Version advanced to 0.3.4.
- All 140 runnable tests passed and one optional live-database test was skipped. Matching VSIX, Windows, and macOS packages built successfully; the macOS ZIP contains the matching VSIX, ASCII-only paths, and an executable installer command. Superseded 0.3.3 cleanup follows after the implementation commit is synchronized.
- Synchronized the implementation as commit `e93f7bd`, then removed the superseded 0.3.3 VSIX and Windows/macOS installers. `release/` now contains only the matching 0.3.4 set; Git history remains the rollback path.

## 2026-08-27 — Reliable repeated PDF navigation 0.3.5

- Verified that the reported Markdown links correctly request physical pages 1 and 23–39 of a 353-page Unicode-named source. Git history also showed that the original fragment-based PDF path had not changed since its earlier successful test, identifying a state-dependent custom-editor handoff rather than malformed links or a later code regression.
- Preserved the bundled upstream viewer and its page-readiness correction, but removed EditorLM exact-page links' dependency on VS Code retaining a URI fragment. An open panel now receives `goToPage`; a new panel consumes a short-lived page request keyed by the fragment-free file path.
- The webview waits for `pagesPromise`, validates and applies the exact page, then reports it to the local **EditorLM PDF Navigation** output channel. Requests beyond the actual page count are rejected instead of silently opening the last page.
- Added regression coverage for open-panel messaging, new-panel initial-page transfer, fragment-free `vscode.openWith`, readiness ordering, and applied-page reporting. Version advanced to 0.3.5.
- All 140 runnable tests passed and one optional live-database test was skipped. Matching VSIX, Windows, and macOS packages built successfully; the macOS ZIP contains the matching VSIX, ASCII-only paths, and executable mode `0755`. Installing the VSIX and reloading the EditorLM profile is sufficient for the Windows retest because no installer/runtime component changed.
- Synchronized the implementation as commit `9bc2408`, then removed the superseded 0.3.4 VSIX and Windows/macOS installers. `release/` now contains only the matching 0.3.5 set; Git history remains the rollback path.

## 2026-08-30 — Managed default-skill readability pass

- Restructured the generated `AGENTS.md` workflow guidance (`agentWorkflowGuidance`, `userChoiceGuidance`, `writingWorkflowGuidance`) and the source-processing, project-subject, evidence-review, medical-evidence-classification, medical-committee-argument, evidence-packet, and finalize/`docx-templates.md` managed skills into numbered steps, bulleted exception lists, and short section headers, without changing the underlying rules. Fixed a real structural defect in the source-processing skill where an unrelated `## Continuous approved work` heading interrupted its numbered workflow list between steps 3 and 4, which plausibly contributed to reports of Codex skipping or stopping mid-sequence.
- Preserved every wording fragment relied on by the legacy-layout migration in `adaptGuidanceToLayout` (the `base/`/`examples/`/`templates/`/`draft/`/`deliverables/` and bare `PLAN.md`/`PROJECT_SUBJECT.md`/`VERIFICATION.md` token chain) and by the existing regression suite; only reorganized structure, added section headers, and trimmed a few restated clauses. Bumped the affected managed-guidance version markers (`editorlm-user-choice` v3→v4, `editorlm-writing-workflow` v12→v13, `editorlm-agent-workflow` v20→v21, `editorlm-evidence-gap-review` v3→v4) so existing projects pick up the refresh through the normal upgrade path.
- Left the shorter default skills (research, plan, draft, review, verify, embedding, hebrew-docx-generation) unchanged; they were already concise and structured.
- Updated `test/projectWorkflow.test.ts` version-marker assertions to match. All 140 previously-passing tests still pass (2 pre-existing environment-specific failures — a PDF-path-traversal test and an `xlwt`-dependent XLS test — are unrelated to this change and unaffected by it). No code logic changed; only generated-guidance wording and structure.
- Follow-up: a real session transcript showed agent vision reading every page of a scanned source without transcribing them, later reported as untranscribed pages the summary/embedding pipeline could not use. The `source-processing` skill's Scanned-document rule and the `targeted-visual-verification.md` reference did not clearly separate "transcribe every queued page" (mandatory, no sampling) from the reference's own targeted/sampled verification pass, which plausibly reads as license to sample the visual review itself. Reworded the Scanned-document rule to state the transcription requirement in its first sentence, and restructured `targeted-visual-verification.md` into an explicit `## Phase 1 — transcribe every queued page (mandatory, no page skipped)` followed by `## Phase 2 — targeted verification (a sample, not a full re-check)`. Trimmed adjacent wording in the Scanned-document rule to keep `source-processing` at 464 words, under its 470-word budget. All 140 previously-passing tests pass again (same 2 pre-existing unrelated failures, 1 skipped). This fixes the generated guidance for new projects and for existing projects once they pick up the refresh; it does not retroactively transcribe pages already reviewed in a project created before this fix.

## 2026-08-30 — Fixed duplicated AGENTS.md guidance on existing-project upgrade; version 0.3.16

- While answering whether reinstalling the VSIX regenerates skill files in an existing project, found that `upgradeAgentWorkflowGuidance` in `projectInitializer.ts` re-appended a full second copy of the Big-picture workflow block (and would have done the same for the managed-tools block on its next version bump) every time an existing project's AGENTS.md already contained an `editorlm-agent-workflow: v<N>` marker of any version. The in-place regex replace correctly rewrote the block to the current version, but the immediately following fallback check compared the now-current text against the hardcoded prior-version literal `"editorlm-agent-workflow: v20"`, which no longer matched after the replace, so the fallback fired anyway and appended a duplicate ~100-line block. Root cause: this fallback existed to handle very old AGENTS.md files with no marker block at all, but was implemented as a literal version-string check instead of tracking whether the earlier regex actually matched.
- Confirmed the bug directly by running `upgradeProjectSubjectStartGuidance` against a simulated existing project (an AGENTS.md seeded with an old `v20` block): the output AGENTS.md contained two full copies of the entire workflow/user-choice/writing-workflow guidance, back to back. This was not caught by the existing test suite because its only existing-project upgrade tests seed an AGENTS.md with no workflow block at all, exercising only the append-fallback path in isolation.
- Fixed by tracking `hadWorkflowBlock` / `hadManagedToolsBlock` booleans from the initial regex test, and using those (not a post-replace string comparison) to decide whether to append. This removes the version-string dependency entirely, so a future version bump of either marker can no longer reintroduce this duplication.
- Added a regression test seeding stale `v18`/`v1` blocks and asserting exactly one occurrence of each marker survives the upgrade, with the stale text gone. All 141 previously-passing tests plus the new test pass (same 2 pre-existing unrelated failures, 1 skipped).
- Bumped `package.json`/`package-lock.json` to 0.3.16. No installers were built as part of this fix; `release/` still holds a stale 0.3.15 VSIX (built before today's fixes) and unrelated 0.3.11 Windows/macOS installers.

## 2026-09-02 — Simplified OCR review triage

- Replaced the one-low-confidence-token trigger with an exact page rule: visual review is required only when more than 20% of Hebrew, Latin, or digit-bearing OCR tokens have confidence below 70. Fixed TSV parsing so a literal quote token cannot merge rows and distort the ratio.
- Added empty/unusable and normal-ink low-token-yield safeguards while excluding low-ink one-word divider pages. Processing records routed counts, rates, reasons, and an all-or-none diagnostic without exposing confidence tables to ordinary agent context.
- Added durable visual-review markers to canonical text and location metadata. Confirmed, corrected, and unresolved visual reviews are not queued again.
- Updated managed source-processing and review guidance: assess the logic of material passages during summarization; visually review an unreviewed complete page when the text is illogical, contradictory, or requires guessing. Source Processing approval covers the work, which continues through all batches and unresolved pages without another approval.
- Added regression coverage for the exact threshold, punctuation exclusion, literal quote parsing, divider detection, normal-ink short pages, later agent-requested review, visible markers, and no-repeat behavior. All three changed managed skills passed `quick_validate.py`; all 158 runnable tests passed and one optional live-database test was skipped.
- Advanced the release to 1.1.2 and built matching VSIX, Windows, and macOS packages. Removed the superseded 1.1.1 packages so `release/` contains only the 1.1.2 set; Git history remains the rollback path.

## 2026-09-02 — Removed OCR image-density heuristic

- Removed `low-token-yield`, image-ink measurement, source-median calculation, and the `unexpectedly-short` trigger after corpus revalidation showed no reproducible additional coverage under the implemented content-token definition.
- Automatic OCR triage now uses only empty output, character noise, and the exact above-20% low-confidence-content rule. Short high-confidence text is not routed solely because it is short; the agent retains the targeted visual-review route for material text that is illogical, contradictory, or requires guessing.
- Advanced the OCR processor policy to version 6 while allowing versions 4 and 5 to reuse existing page images and TSV, so the queue is recalculated without another OCR pass.
- Updated the plan, implementation specification, and regression coverage. All 158 runnable tests passed; one optional live-database test was skipped.
- Advanced the release to 1.1.3 and built matching VSIX, Windows, and macOS packages. Removed the superseded 1.1.2 packages so `release/` contains only the 1.1.3 set; Git history remains the rollback path.

## 2026-09-02 — Code-review hardening and structural cleanup 1.1.4

- Unified the TypeScript and managed-Python evidence-path contract, made invalid legacy registry keys fail visibly, and made a full source rescan replace stale or noncanonical registry metadata with current canonical registrations. Reserved-source-folder detection now uses the same canonical parser.
- Added nonce-bound CSP enforcement to both scripted webviews and verified their rendered styling and interaction. Extracted all eight managed Python tools from TypeScript builders into LF-pinned raw assets with direct syntax and installed-byte coverage.
- Removed unused layout and embedding-allowance code, shared the byte-identical atomic writer, added PDF-link guidance contract coverage, and extracted Microsoft Welcome handling plus source reconciliation from `extension.ts` without changing their runtime order or timing.
- Advanced the release to 1.1.4. All 165 runnable tests passed and one optional live-database test was skipped. Built and verified matching VSIX, Windows, and macOS packages; the macOS bundle contains the identical 1.1.4 VSIX. Removed the superseded 1.1.3 packages so `release/` contains only the 1.1.4 set.

## 2026-09-03 — Complete authenticated server skills 1.2.0

- Moved all 13 managed workflow skills and seven instructional references from the packaged project shell to standalone server-only Markdown under `gateway/skill-service/skills/`. Git object hashes confirmed all 20 files are byte-identical to the prior local assets; no workflow wording, order, or logic changed.
- Added meaningful native `.agents/skills/editorlm-*` activation envelopes, collision-safe ownership tracking, legacy local-body removal, concise catalog-free project guidance, and the generic `get_skill(name)` MCP path through the local bridge. Source files and project content are never sent by this call.
- Added a separate Python/FastAPI skill service with complete one-response payload assembly, security instructions before and after the unchanged content, SHA-256 integrity, client compatibility, Supabase account entitlement, rate limiting, safe errors, no-store headers, HTTPS-only client configuration, and no local full-body fallback. The server is not yet deployed and the release has no configured service URL; deployment and paired Codex parity/disclosure evaluation remain release gates.
- All 173 runnable tests passed and one optional live-database test was skipped. Python compilation and unit tests passed. The VSIX contains all 13 native envelopes and zero legacy default-body or server files.
- Built the matching 1.2.0 artifacts and removed the superseded 1.1.4 set. SHA-256: VSIX `c1b64122538aa1a92c8df3faf4ba5ec85a3dbeff8a97ad4b27888ef5f9d02d8e`; Windows installer `39a1becf517f18a55490044ac5448bd69717c32c4b495ebbc586bff9c8778dc2`; macOS ZIP `29371bef244ee6d1fc279c8e5d7d646c05ea29f95fac36aabe32d4178c33427f`. The VSIX embedded in the macOS ZIP is byte-identical to the standalone VSIX.

## 2026-09-03 — Accidental managed-file protection 1.2.1

- Project initialization, upgrade, and managed-default restoration now merge workspace-local `files.readonlyInclude` rules for `AGENTS.md`, `PROJECT_MAP.md`, native `editorlm-*` skill envelopes, managed tools, default templates, and managed law data. Existing user read-only rules are preserved; sources, user skills, project settings, generated knowledge, and work products remain writable.
- The protection blocks accidental editing and Explorer deletion inside VS Code but is deliberately not described as access control: users can override the setting, and terminals or external programs can bypass it. EditorLM's direct managed-asset updater remains able to refresh the files.
- All 174 runnable tests passed and one optional live-database test was skipped. The 1.2.1 VSIX still contains 13 native envelopes, no legacy full-skill bodies, and no server files.
- Built matching 1.2.1 artifacts and removed the superseded 1.2.0 set. SHA-256: VSIX `a3fcf704756834bd35fb622c6e03809c8ada0a257202e01d4321eb37520e3206`; Windows installer `a78f93c36b997423983f0a50a51fc321804b662a7ed94a41e982734f1002266e`; macOS ZIP `e1944ad6958492313ae1898c041c5fde2104fad73a5d0c26dfdd9cd98d57d922`.

## 2026-09-03 — Claude review of the OCR triage revisions and the 1.2.0 skill service

- Reviewed the 1.1.2–1.1.4 OCR and cleanup work and the 1.2.0 server-skill implementation against the current working tree rather than the log entries alone. No code, asset, or test was changed.
- **Correction to an earlier Claude recommendation.** The removal of the image-density heuristic in 1.1.3 was correct and the original proposal was not. Re-measuring the three pages it routed on the `אוסמו 2` corpus: `page-0016`, the only genuine OCR collapse (30 content tokens, 1,044 characters of reviewed text), has a 70% low-confidence rate and is already routed by the exact 20% rule. The two pages it caught *uniquely* — `page-0005` at 10% and `page-0086` at 2% — are a consent form and a table page whose high ink comes from ruled lines, not from unread text. They were false positives, not additional coverage. The earlier claim of "two pages the confidence rule missed" was not checked against what those pages contained.
- **Verified correct in the 1.2.0 skill client.** SHA-256 is computed over the returned body and compared, not merely format-checked (`skillGatewayClient.ts:108`). The request body is exactly `{ name }`, confirming that no project content, path, or source data is sent. Responses are validated for name and requestId echo, version formats, a 128 KB body cap, `expiresAt` parsing, and `minimumClientVersion` compatibility. Skill names are constrained to `^editorlm-[a-z0-9-]+$` in the client, in `skill_store.py`, and in the stub-ownership regex, closing path traversal at all three layers. HTTPS is enforced except for loopback, and a 401 triggers exactly one token refresh and retry. Stubs install to `.agents/skills/<name>/SKILL.md` with an ownership manifest, and instructional references are bundled into the same response for the four skills that own them.
- **Defect — two cross-skill reference links now resolve nowhere.** `skill_store.load()` bundles only `<skill>/references/**`. Two skills link outside their own directory: `draft/SKILL.md:20` to `../finalize/references/hebrew-html.md`, and `medical-committee-argument/SKILL.md:10` to `../medical-evidence-classification/references/impairment-schedule.md`. Neither skill has a `references/` directory, and the local default bodies were removed in 1.2.0, so the agent is instructed to read a file that is neither in the payload nor on disk. Draft therefore loses the Hebrew RTL print-CSS instruction for user-facing Markdown, and Medical Committee Argument loses the impairment-schedule reference. Either bundle cross-referenced files into the payload, or rewrite the two links to direct the agent to call `get_skill` for the owning skill.
- **Gap — a prohibition without an instruction on `get_skill` failure.** `AGENTS.md` states "Never infer or substitute a missing managed procedure" but does not say what the agent should do or report instead. With no local full-body fallback, failure is a normal operational state (offline, expired token, service unreachable, unconfigured URL), so the user-facing behaviour is currently model-dependent. The message and the stopping behaviour should be specified in the managed guidance.
- **Release-state observation.** `editorlm.skillServiceUrl` defaults to an empty string and `SkillGatewayClient` throws "The EditorLM skill service is not configured yet", so every managed workflow is inoperable in a build without a configured service. This is already recorded as a release gate and is correct; the remaining gap is that nothing in the panel distinguishes "not configured" from "temporarily unreachable", and those require different user actions.
- **Documentation scope.** `Source_Processing_Design.md` still promises that Basic Source Processing makes no network request. That remains true of the processing itself, but the instructions required to perform it are now fetched per workflow step with no caching (a new client per call, `Cache-Control: no-store`, and stub guidance to re-fetch whenever the body leaves context). The guarantee should be scoped explicitly to processing rather than read as a property of the product.

## 2026-09-03 — Server impairment schedule and on-demand local law text 1.3.0

- Moved all five original impairment-schedule JSON files, without exception, from packaged `resources/Law/` to the server-only Python managed-service tree. Added a generated server-only locator index, removed the local TypeScript search implementation and runtime JSON installation, and made project upgrades remove old managed JSON copies while retaining the HTML, PDF, DOCX, DOC, and a non-JSON source version/hash marker locally.
- Kept `search_impairment_schedule` as the Codex-facing MCP tool and added `structured`, `source`, and `both` views. Structured lookup goes through the authenticated extension bridge to the Python service. Source views require one `provision_id` and extract only its anchored range from the digest-matched local HTML; structured and source wording remain separately labelled.
- Added bounded request/response validation, HTTPS-only non-loopback configuration, one token-refresh retry, no-store responses, safe service errors, minimal-query privacy guidance, and removal of stale local MCP runtime directories on upgrade. No patient identifier, document, medical narrative, law HTML, or project path is sent to the managed service.
- Generated and verified locators for all 353 provision IDs. Five cross-chapter samples—diabetes, asthma, spine, nose, and scars—passed structured-title and percentage correspondence checks against locally extracted HTML. Every distinct anchored HTML range passed its fragment SHA-256 check.
- `npm test` completed with 176 passing Node tests and the existing optional live-database test skipped. The Python managed-service suite completed seven store tests; three FastAPI endpoint tests were skipped because the local Python environment does not contain the service dependencies, while `py_compile` passed for all service modules.
- Built and inspected the 1.3.0 VSIX: its local law directory contains only `DisabilityStatue.{html,pdf,docx,doc}` and `SOURCE_VERSION`; it contains no schedule JSON, server data, server search implementation, or legacy `schedule.js`. Built matching Windows and unsigned macOS installers and removed the superseded 1.2.1 release artifacts. SHA-256: VSIX `d1da96f3b860f33f8d4f63f9d9363a6df4f0992b19efc9d147075eac21eba6db`; Windows installer `e1114131cb10e0d57db5831dfa944730a8fa0ec5bc75c5a5ff4e1a3addaa2a9a`; macOS ZIP `05fcdc20f60055b5c6ff1490d23f98ecfce6c7bf28d3af4ab4a961ff9c4ca165`.
- Hosted deployment and configured installed end-to-end evaluation remain required. Until `editorlm.skillServiceUrl` points to the deployed service, managed skills and schedule lookup are intentionally unavailable rather than falling back to protected local bodies or JSON.

## 2026-09-04 — Unlogged release window 1.3.1 through 1.3.21

- Releases 1.3.1 through 1.3.21 were shipped without log entries. That window includes the Word rendered-review work, the evidence-packet contract restoration, the packaged-tokenizer fix, and the deployment of the managed skill and impairment-schedule service.
- A decision was taken on 2026-09-04 not to reconstruct those entries. Commit history is the record for that window; the decisions and verification results behind each release were not captured at the time and are not recoverable from it.
- The current delivered and deployed state is recorded in the [completion register](00_Overview.md), verified against the working tree and the live service rather than against this log.
- Per-release entries resume from the next version. Do not read the gap as "nothing shipped".

## 2026-09-08 — Focused canonical text and locations

- Implemented document-plan Text and Locations: bounded source reading/search, exact mapping and versioned continuation, protected direct-text corrections, immutable OCR publication and user-supplied provenance.
- Updated managed guidance concisely and registered the two tools in MCP and host routing.
- TypeScript compilation, 161 focused Node tests and 9 Python skill-store tests passed. No installers built or hosted service changed. See [implementation and validation](../Document_plan/implementation/02_Text_and_Locations.md).

## 2026-09-08 — Text and Locations review corrections

- Removed post-mapping text trimming; preserved blank OCR edge pages and canonical line numbers through embedding. Source fingerprints now detect whitespace edits that move locations.
- Added clipped end ranges, consistent physical line counts, actionable stale-text guidance, conventional correction paths and direct-text provenance.
- Retained superseded corrections in source records, processing logs and tool results. No project/index migration or automatic reuse of old corrections.
- TypeScript compilation, all 178 focused Node tests and 9 Python skill-store tests passed. No release or deployment. Details: [Text and Locations](../Document_plan/implementation/02_Text_and_Locations.md).

## 2026-09-08 — Combined initial source summaries

- Implemented one combined summary for all initially known contexts, with searchable chapter/topic headings and canonical line ranges; removed required physical sections and duplicate initial summaries from active managed guidance.
- Source description and versioned summary reports go through the registry tool. Initial completion needs a reported combined summary and current content hashes; optional context summaries may be registered only after initial processing is complete, with independent topic, path, version and status.
- Updated managed skills concisely, MCP schema, both corpus generators, workflow and architecture/lifecycle documentation. Generated routers and envelopes continue loading the managed service; no user-project copies or migrations were added.
- TypeScript compilation, 181 focused Node tests and 9 Python skill-store tests passed. No installer or hosted deployment. [Implementation details](../Document_plan/implementation/03_Source_Summaries.md).

## 2026-09-08 — Medical organization

- Implemented shared NFC/code-point source ordering and exact `Duplicate of:` code spans in both corpus writers. Only current registration baselines with valid hashes qualify; rendering performs no new source reads and preserves records and canonical differences.
- Updated medical classification, committee advocacy, processing and shared references for explicit approved scope, resumable classification coverage, stable cross-file anchors and separate summary-version revalidation and delivery. Optional medical paths are documented without broken links; initialization creates no medical folder and updates preserve an existing index.
- Added direct cross-file anchor tests, Python/TypeScript parity cases with supplementary Unicode and special path characters, and local MCP capability-discovery coverage. Compilation and 193 focused Node tests passed; 96 workflow tests passed again after extending preservation checks. All 10 skill-store tests passed, including complete shared references in medical payloads.
- Local catalog revision 33 and workflow 1.0.7; no release or deployment. Skill-creator's validator could not run without PyYAML; no dependency was installed. Agent-led medical organization and real delivery acceptance remain open. [Implementation and limits](../Document_plan/implementation/05_Medical_Organization.md).

- Medical-organization review corrections: duplicate hints now accept valid observed hashes after conversion failure or before OCR unless a recorded processed-source hash conflicts. Failed text validation retains the observed hash; transient read/hash failures retain the last observed hash (corrected in the follow-up below). Repository workflow blocks were deduplicated and medical coverage rules aligned; corpus guidance documents duplicate hints and ASCII context IDs. Compilation, 196 focused Node tests and 10 skill-store tests passed. Catalog 34; no release. See [Medical Organization](../Document_plan/implementation/05_Medical_Organization.md).

- Medical-registration follow-up: transient stat/hash failures preserve the last observed source hash and completed navigation; successful registration restores complete status without a new summary report. AGENTS status guidance now matches the registry-based CLAUDE guidance. TypeScript compilation and all 58 focused registry, source-text and embedding tests passed; simulated sharing failure only, no deployment.

- PDF/OCR recovery correction: the post-hash unchanged-source shortcut now accepts a previously failed attempt, restores its status and preserves published canonical/OCR products. Synthetic PDF registration tests cover stat/hash failure, retained products/navigation/map links, and genuine byte changes. Compilation and all 59 focused registry, source-text and embedding tests passed; no deployment.

## 2026-09-08 — Visual reading aids

- Implemented the approved page-viewing plan: PDF region-only rendering, image/EXIF frame parity, absolute rotation, overlapping crops, current-versus-OCR version identity and a separate numbered contact sheet tool. Viewing changes only the bounded render cache, with OS locking and active-reader leases.
- Updated project asset installation, MCP schemas and image responses, bridge routing, current tool registration and concise managed guidance. Local catalog 35 requires client 2.0.29 for affected skills/tool guide; source package stays 2.0.28 until the next release. No installer or hosted deployment.
- TypeScript compilation and 180 focused Node tests passed, including 22 real Python renderer cases; 10 skill-store tests passed separately. Synthetic page/crop/sheet visual checks passed. Broader server deployment tests lacked httpx; no packages installed. Installed-MCP/macOS and representative handwriting acceptance remain open.
- Next: review the implementation, then installed-client visual acceptance before release. [Details and limitations](../Document_plan/implementation/06_Visual_Reading_Aids.md).

- Visual-reading review fixes: PDF crop rounding (up to 2px) no longer resamples or signals reduced detail; raster/snapshot output budgets allow 25MP originals under Pillow decode safeguards. Missing OCR snapshots return a specific diagnostic, and sheets show a SHA-prefix/page-range label. Renderer cache version 2; guide version advanced without deployment. Compilation, 22 focused Node tests (including 24 Python renderer cases) and 10 skill-store tests passed. Server deployment tests still require httpx before release. Next: review the corrections and complete installed-client acceptance.

- Visual-reading follow-up: materiality-only close-up guidance now governs queued review, summaries and verification, with independent-source corroboration, one close-up call per value and no repeated resolved reading. Related handwriting/resolution guidance was aligned. Missing registered OCR manifests return invalid_ocr_state; source-text tools and OCR queue thresholds are unchanged. Compilation, 22 focused Node tests (including 25 renderer Python cases) and 10 skill-store tests passed. Local catalog 37; no deployment. Next: review these two corrections.

- Handwriting policy clarified: full overlapping page coverage, up to six crops per call, no per-value budget, no contrast/deskew-copy or extra Agent Vision escalation instruction. Other-text materiality/cost rules now live once in TOOL_GUIDE, with skill pointers and two summary-review bullets. Runtime code unchanged; Python 3.10 portability remains optional. Skill-store tests (10), TypeScript compilation and MCP tests (19) passed. No deployment. Next: review the consolidated guidance.

- Visual-summary regression fixed: restored the combined-summary, material-passage review, selected-page Agent Vision, correction/version reporting and unresolved-limitations instructions in visual-sources section 4, followed by the two close-up bullets. Consolidated the other-text tool-guide rule. Added a served-payload content regression test because file-equality loading tests cannot detect deleted guidance. Local catalog 39; 11 skill-store tests, 19 MCP tests and TypeScript compilation passed. Renderer unchanged; no deployment. Next: pre-release httpx-dependent checks and installed-client acceptance.


## 2026-09-08 — 2.1.0 development user-test packaging

Built matching Windows VSIX/EXE 2.1.0 and signed all five capability packages 2.1.0. Full regression and isolated package checks passed with sandbox DPAPI reruns; 107 managed-service tests passed. Reused and reverified unchanged RTF 3.3.3. Owner requested the installer for their own testing, not an automatic installation. See [Release 2.1.0](../Operations/Release_2.1.0.md) for hashes, exceptions, capability publication status and next user action.

Owner-approved live follow-up: release commit aa2523c passed service CI and reached Live on Render (dep-dag7cc67bikc7390p3vg), health catalog 41. All five 2.1.0 capabilities were published and their hashes read back. Office viewer installation succeeded on a captured retry after the owner reported an unexplained exit 1. Fixed the separate offline baseline CI inventory to verify reviewed 2.1.0 assets without changing the historical reset scope; eleven focused tests and reproducibility checks passed. No reset was executed.


## 2026-09-09 — Osmo 6 tool diagnostics, release 2.1.1

Corrected metadata-only PDF readiness, exposed actionable no-selectable-text/OCR guidance, and retained schedule validation errors instead of reporting bridge unavailability. Valid structured and exact law-source lookups passed through the installed Osmo 6 bridge. Full regression passed with DPAPI reruns and three optional skips; matching installers verified. See [Release 2.1.1](../Operations/Release_2.1.1.md). User must install and reload before retesting the approved source scope; source OCR/embedding were not run.

## 2026-09-10 — Medical evidence integration 2.1.8

- Done: completed local integration in document-development stage 08 (formerly 11); merged missing conflict-copy changes without reverting setup rollback; verified Office/RTF, added migration and real schema-4 regressions, fixed generated blank navigation pages and built the final package set. See [Release 2.1.8](../Operations/Release_2.1.8.md).
- Decisions/approvals: user requested development completion and renumbering immediately after stage 07; the user will run application acceptance. Existing later planning changes were preserved and not implemented.
- Exceptions/open gaps: no active installation, service deployment or user-output rewrite; installed-window and clean-Mac acceptance remain open. Live guidance is not updated by local packaging.
- Next: user runs the manual checklist in [stage 08](../Document_plan/implementation/08_Medical_Evidence_Integration.md), then approves any required service deployment and user-project updates.

## 2026-09-11 — Parallel OCR guidance

- Done: removed mandatory serial scanned-source processing and added two short, source-scoped instructions permitting overlapping background OCR for separate approved sources. Scheduling and native delegation remain the agent environment's judgment; no product code or agent-management logic changed.
- Decisions/approvals: the user approved implementation and required concise guidance without extra instructions.
- Exceptions/open gaps: local catalog 56 and Source Processing 1.0.36 are not published or deployed.
- Verification: all 115 managed-service tests, TypeScript compilation and focused managed-skill/MCP tests passed.
- Next: review the local diff, then separately approve publication and deployment if desired.

## 2026-09-11 — Managed skill guidance cleanup

- Done: removed agent-method instructions and prose copies of tool schemas from the managed workflow, tool guide and affected skills; retained approval, evidence, result, version, internal-file, cost and progressive-review contracts. Corrected Finalize to rely on managed DOCX structural validation. Added the one-recheck stop for unchanged `automatic_processing_pending` state.
- Versions: local catalog 58, workflow 1.0.15 and tool guide 1.0.21; all eleven changed skill payloads received new versions. Minimum client and package versions are unchanged.
- Verification: all 120 managed-service tests and Python compilation passed; TypeScript compiled; 114 focused Node tests passed. Session-start guidance decreased by 7,337 bytes (27.0%); measured task scenarios decreased by 15.7%–21.4%.
- Deployment: commits were pushed through the normal development flow; CI 34642416522 passed. Commit `4e377a7c0a6e531f6a209489fd485d2019178e6a` is Live on Render as deployment `dep-dai5vdrm8hqs73eg9480`; public health reports catalog 58 and dataset 1.0.0.
- Exceptions/open gaps: authenticated skill/workflow/tool-guide read-back and behavioral acceptance in dedicated Codex and Claude Code test projects remain open. No VSIX or installer build was performed.
- Next: complete authenticated read-back, then run the nine behavioral scenarios.

## 2026-09-14 — Plan 15 local guidance implementation

- Done: implemented the approved concise request-readiness, outline, deferred-action and review-status guidance in WORKFLOW, TOOL_GUIDE, Draft, Plan and Review; updated catalog 62 and project-book chapters 2, 4 and 11 in both languages.
- Decisions/approvals: local implementation only; the user explicitly deferred commit and push until review. No checker code, shared reference, client minimum, installer or live-service change. Preserved the pre-existing PPTX guidance and other working-tree edits.
- Verification: 123 Python service tests and TypeScript compilation passed. Contract checks cover both host filters and preserve the distinction between source completion and technical reference checks. Real-host behavior is not verified by these tests.
- Exceptions/open gaps: dedicated Codex/Claude Code acceptance, including interruption/compaction and deferred planning, remains open. The Node integration runner initially selected global Python without httpx; rerun passed all 17 Node integration tests (including 14 isolated publisher scenarios) using the existing private test runtime without installing dependencies.
- Next: review the local implementation, then complete dedicated host acceptance before any separately approved publication.

## 2026-09-14 — Catalog 62 publication

- Done: pushed `7e2c399872638a1254ab64defa04237200000ee8` to main; both [required CI jobs](https://github.com/MarkmanGilad/EditorLM/actions/runs/34853339034) passed; exact-commit Render deployment `dep-dajvv7h5efls73ai9ee0` reached Live in 30.2 seconds. Health returned catalog 62 / dataset 1.0.0 / ok; unauthenticated skill request returned 401.
- Approval: owner requested commit, push and publication after review, with behavioral acceptance still open.
- Gaps: authenticated read-back lacks a configured smoke identity; dedicated Codex/Claude experiments remain unperformed. Pre-existing PPTX and future-plan changes remain local.
- Next: authenticated content check and dedicated host acceptance.
