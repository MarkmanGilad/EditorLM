> **Archived on 2026-09-06.** Version-specific tester notes for an early 2.0.x build. The current tester handoff is [Windows Beta Handoff](../Operations/Windows_Beta_Handoff.md); the current release is listed in [Release Readiness](../Operations/Release_Readiness.md).

# EditorLM 2.0.0 — Windows beta

For the owner's testing first. Wider distribution is limited to people chosen
by the owner; hosted sign-in and account acceptance are still being checked.

## What's new

- Free account registration by email.
- 2,000,000 embedding tokens for each eligible verified signup.
- Request more tokens when needed; the owner adds them manually.
- No daily or weekly cap and no automatic refill.
- Choose Codex, Claude Code in VS Code, or both.
- Optional disability and medical-committee package.
- Language choices, OCR languages and editable user skills.
- Account balance, usage history and credit requests through **My Account**.

EditorLM is free during this beta. Codex and Claude subscriptions are separate
and paid directly to their providers. Payments and company billing are not enabled.

## Install and sign in

1. Get `EditorLM-Setup-2.0.0.exe` from the person who invited you to the beta.
2. Run it on Windows x64. This installer is unsigned; Windows may show a warning.
   If the file or its origin is unexpected, stop and check with the sender.
3. Read and accept both usage acknowledgements. Approve VS Code Workspace Trust
   only for the setup window you just opened.
4. In EditorLM, select **Sign in or create an account** and enter your email.
5. Keep EditorLM open. Follow the email link and return to that VS Code window.
6. Choose your languages, AI assistant and optional package, then a project folder.

Start sign-in inside EditorLM, not by opening the account website. If email does
not arrive, check Spam/Junk and the address, then use **Send another email**.
If it still fails, tell the beta owner the exact error shown. Never send passwords,
API keys, confirmation links or authentication codes.

Do not use the EditorLM development repository as a document project.
Mac support is deferred; this release is for Windows only.

## Your files and privacy

- Original sources, processed files, drafts and the local search index remain
  in your project folder.
- Embedding and semantic search send the necessary text/query to EditorLM's
  gateway and its embedding provider for processing. Local storage does not mean
  that no text leaves your computer.
- Your chosen AI assistant handles its own requests under that provider's terms.
- EditorLM stores account, security and usage records to operate the service.
- Share only material you are allowed to process with the selected services.

## Testing and support

The build and automated checks passed. These are not proof of a completed live
sign-in, delivered email or installed-host test. The owner's next check is email
registration, one 2M-token grant and a small embedding test; admin access is granted
separately after the owner's email is verified. Broader beta acceptance remains
tracked in [Release Readiness](../Operations/Release_Readiness.md).

For help, contact the person who supplied your installer. Report the app version,
the action you tried and the visible error; leave private documents and secrets out.
If work fails, keep your project files. Do not reset the database or delete the
local project to retry sign-in.

## Release identity

- Client and installer: **2.0.0**. Older local test installers have been removed.
- Existing signed optional/core packages keep their independent **1.4.0** versions.
- This is the first coordinated Accounts client baseline. Future updates must
  preserve compatibility with the distributed beta; there is no older customer
  client to migrate now.
- The standalone VSIX is `editorlm-2.0.0.vsix`; ordinary testers should use the EXE.
- Exact hashes and verification results are in
  [Accounts execution evidence](../Accounts_and_Billing/04_Execution_Evidence.md).
