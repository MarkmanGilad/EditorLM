> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Release Readiness

## Purpose

The standing release gate for EditorLM. Implementation completeness is tracked in the
[implementation completion register](../Implementation/00_Overview.md); this document lists what must be
*verified* before a release is offered beyond the closed beta, and what is deliberately out of scope.

Detailed evaluation procedures live in [Stage 12 — Evaluation, Privacy, and Packaging](12_Evaluation_Privacy_and_Packaging.md).
Installer specifics live in [Windows Installer](Windows_Installer.md) and [macOS Installer](macOS_Installer.md).
Service deployment lives in [Managed Service Deployment](Managed_Service_Deployment.md); hosted account acceptance
lives in [Accounts and Billing — Future Plans](../Accounts_and_Billing/Future_Plans.md).

## Current release artifacts

[Release 2.2.10](Release_2.2.10.md) records the verified local Windows EXE and VSIX, hashes and checks, with Office 0.86.5 and reused RTF 3.3.5. Superseded main EXE/VSIX installers are removed after verification; independently versioned viewer packages are retained. This is a development candidate, not completed installed-app acceptance. No new macOS package was built.

This client build does not deploy managed guidance. In-progress GitHub Projects service work remains separate.

## Office viewer restoration candidate (2026-09-16)

The maintained Office viewer under `vendor/office-viewer-source` now initializes
each recreated webview runtime when returning to a hidden tab. This fixes a
general tab-restoration defect; changing the interface language is not required
to trigger it. Duplicate initialization is prevented inside each runtime, while
the host still rejects stale HTML sessions and disposed panels.

Local verification: 24 viewer tests passed, including DOCX/XLSX/PPTX restoration
and recovery after `postMessage` returns false; TypeScript and the viewer build
passed. Browser checks passed for duplicate init and same-session reload using a
test ZIP populated from the rebuilt assets. The packaging script now compares
all packaged dist bytes with the fresh build and, on Windows, runs that browser
check directly against the output VSIX. The existing released Office VSIX was
correctly rejected by the fresh-build comparison. Subsequent release packaging is recorded in [Release 2.2.10](Release_2.2.10.md):
Office 0.86.5 was rebuilt and the browser gate passed against its output VSIX.
The Windows installer is built; installation and host acceptance remain pending.

Client 2.2.10 and Office 0.86.5 versioning, installer references and packaging
gates are complete. Before acceptance, verify leaving and returning to a
document tab in VS Code. Browser reload is not installed-host
acceptance. Failed loads still need a new runtime to retry, and zoom/scroll state
is not preserved across recreated runtimes; neither behavior is changed here.

## Current gate status

Distribution targets Windows x64 only; macOS is deferred to [Stage 23](../Implementation/23_macOS_Feature_Parity.md)
because no test machine is available, and its items below are future gates. The fresh Accounts baseline, account
website, embedding Edge Function v13 and managed service (catalog 25) are deployed; signup and the 2,000,000-token
grant are enabled. Local test results and public health checks do not close the installed-host and hosted
authenticated evaluations below.

## Consolidated release evaluations

### Pending document-workflow release checks

- Require configured private-runtime launch variables in the remaining managed scripts, replacing the source-tree migration exception after updating their direct-invocation tests. Evidence assembly already requires them. Keep the installer Python pin and the tool-service version constant synchronized exactly.
- Verify the new evidence assembly in the installer, on a filesystem without hard links and with heavy scanned PDFs; retain macOS acceptance under the platform's future release gate. Check outer-timeout recovery during fallback publication: the internal deadline is checked before publication begins, while the outer 120-second process limit still applies.
- Identify and resolve the two previously flagged unused scripts before packaging; do not delete files until their entry points and installation references have been checked.
- Release 2.1.0 diff review found substantive changes only; `.gitattributes` preserves LF for managed Python tools and byte-exact signed capability assets. Keep this check for future releases.

### Standing evaluations

These checks validate finished implementation; they are not additional user-facing workflow stages:

1. Run Project Definition from a clear user description after source registration; confirm immediate `work/PROJECT_SUBJECT.md` draft creation, file review, direct revision, agreement marking, and no redundant ask-before-drafting step. Confirm that a direct later-action request receives one brief recommendation and proceeds in the same response, Plan creation has no second approval marker, a user-supplied exact evidence-packet page list is not presented again for approval, and a user can end incremental document-edit approvals and request all remaining changes at once. Then run reproducible real-session source processing across readable and complex formats, including approval behavior, difficult CSV/HTML cases, and a long-document scenario above 30,000 tokens; verify exact coverage, source preservation, summaries, and fresh-task navigation.
2. Run the representative selectable/OCR/agent-vision corpus on Windows, including mixed Hebrew/English pages, rotation, columns, poor scans, interruption/resume, page provenance, and measured accuracy/cost/latency.
3. Measure page-aware retrieval on a human-labelled corpus, including coherent cross-page chunks and candidate-page recall.
4. Run reproducible DOCX/PPTX creation from starters and examples, source/reference verification, template preservation, rendered inspection, and proof that writing artifacts never enter the corpus. In the installed VSIX, click several links to different pages of the same short and long Unicode-named PDF in changing order; confirm each opens the exact requested page and that the local PDF-navigation channel records matching requested/applied page values.
5. Test evidence-PDF copying with scanned Hebrew/English pages, rotation, annotations, forms, layers, and digital signatures; compare every output page visually with its original.
6. Verify current VSIX-only setup, upgrade, uninstall, MCP cleanup, privacy, allowance, lost-response, and representative performance behavior. Run the canonical single-window Windows installer through fresh-install, existing-profile, runtime-only, controlled-failure (including useful-log and pre-log failure messages), the LibreOffice MSI/UAC prerequisite path, live progress, prominent in-window Restricted Mode approval, EditorLM e-mail send/receipt/link/callback to the originating window (including Spam/Junk and resend guidance), the inline e-mail form, native folder selection, automatic EditorLM-panel opening/focus, English/Hebrew interface selection, Codex-only, Claude-only and both-host setup with local MCP checks, the account tab and sign-out/account switching, project creation from a folder without `.vscode/`, and existing-project upgrade cases. Confirm no startup mutation or registry error occurs in an uninitialized folder, no Command Prompt or Windows Terminal window appears or remains, and the English-only PowerShell payload parses under Windows PowerShell 5.1. The Windows Sandbox harness in [Windows Installer](Windows_Installer.md#resettable-clean-machine-test-environment) is the clean-machine environment.
7. Installed-host capability evaluation from [Stage 21](../Implementation/21_Capability_Packages_and_Agent_Selection.md): Codex-only, Claude-only and both-host discovery and activation, a fresh Claude-only machine, mid-session activation and reload, router discovery exactly once per host, live optional-entitlement withdrawal and restoration, French scanned-source OCR, VS Code update and uninstall hook ordering, two simultaneous project windows, and the native visual/accessibility review of the setup wizard in English and Hebrew RTL, keyboard-only and high-contrast themes.
8. Hosted account acceptance from [Accounts and Billing — Future Plans](../Accounts_and_Billing/Future_Plans.md): installed-client registration and grant, browser handoff, administrator bootstrap and MFA, manual grant, real alert delivery, provider usage comparison, closure. Keep the Accounts contract covered by `npm run test:accounts-db` and `npm run test:accounts-auth` (real isolated PostgreSQL, Auth, SMTP and PostgREST, without Docker).
9. macOS (future, Stage 23): run the unsigned single-window macOS installer on a clean Apple-silicon Mac and later an Intel Mac, covering activation receipt routing, checklist refresh, exactly one intended window, update/failure behavior, complete onboarding, permissions, the provisioned native OCR runtime and the Word automation path.

## Work intentionally outside the closed beta

- Stage 11 authenticated retrieval from third-party sites.
- Broader public-service security/performance evaluation beyond the owner pilot.
- Encrypted evidence-PDF input. Generated evidence-packet index pages are implemented locally and remain subject to the release checks above.
- Payment collection, subscriptions, Stripe, taxes, paid top-ups and company accounts
  ([Track B](../Accounts_and_Billing/Future_Plans.md#4-track-b--payments-deferred-to-a-later-paid-release)).
- Operations at scale: dashboard, digest, outbox, heartbeat monitoring, scheduled retention
  ([Operations at Scale](../Future_Plans/Accounts_Operations_At_Scale.md)).
- Automatic translation of managed default skills into arbitrary selected conversation languages.
- Standalone Code - OSS application.
- Windows installer code signing, Mac notarization, formal support and broader public distribution operations.

## Not gates — housekeeping

These are opportunities, not release blockers. Nothing here can fail a release.

- **Replace the bundled PDF viewer.** EditorLM ships its own corrected Apache-2.0 viewer and copied PDF.js assets because the upstream extension mishandled exact-page links. [mathematic-inc/vscode-pdf PR #61](https://github.com/mathematic-inc/vscode-pdf/pull/61) merged on 2026-08-27 with commit `5eb70112a54b89644704579d6993d32cbefee053`, after v0.2.1 was published. As of 2026-09-04 no upstream release contains it. When one does, install it, verify EditorLM's exact-page links against it, and if it passes, remove the bundled viewer and its copied assets.

## Adding to this list

An item belongs here only if it verifies delivered behaviour before release. Unfinished *implementation*
belongs in a stage document; unplanned work belongs in `Docs/Future_Plans/`. Remove an item when it passes,
recording the result in the [Implementation Log](../Implementation/ImplementationLog.md).
