> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# EditorLM Windows Beta — Tester Handoff

Short notes to send with the installer. Current installer: `release/EditorLM-Setup-<version>.exe`
(see [Release Readiness](Release_Readiness.md) for the exact version and hash). Wider distribution
is limited to people chosen by the owner.

## What the beta includes

- Free account registration by e-mail, started inside EditorLM.
- 2,000,000 embedding tokens for each eligible verified signup. Request more from **My Account**
  when needed; the owner adds them manually. No daily or weekly cap and no automatic refill.
- Choice of Codex, Claude Code in VS Code, or both; optional disability and medical-committee package.
- Interface, chat, document and OCR language choices; editable user skills under `user Skills/`.
- Account balance, usage history and credit requests through **My Account**; local per-project
  agent and embedding token usage on the Account page.

EditorLM is free during this beta. Codex and Claude subscriptions are separate and paid directly to
their providers. Payments and company billing are not enabled. Mac is not supported; this release is
for Windows x64 only.

## Install and sign in

1. Get the installer from the person who invited you. It is unsigned; Windows may show a warning.
   If the file or its origin is unexpected, stop and check with the sender.
2. Run it on Windows x64, read and accept both usage acknowledgements, and approve VS Code
   Workspace Trust only for the setup window that opens. If LibreOffice is missing, the installer
   downloads it and asks for administrator permission.
3. In EditorLM, enter your e-mail on the registration form and select **Send sign-in link**.
4. Keep that EditorLM window open. Check Inbox and Junk, open the link, and choose **Open EditorLM**
   in the browser; setup continues in the same VS Code window.
5. Choose your languages, AI assistant(s) and optional package, then a project folder. Setup
   verifies the local tool connection automatically; then open your assistant's panel, sign in to
   it if prompted, and approve EditorLM's tools if asked.
6. If an old account is still displayed, use **Sign out or change account** in the EditorLM panel
   first. Do not reuse a sign-in link from a deleted account.

Start sign-in inside EditorLM, not by opening the account website. Never send passwords, API keys,
confirmation links or authentication codes to anyone.

Do not use the EditorLM development repository as a document project.

## Your files and privacy

- Original sources, processed files, drafts and the local search index remain in your project folder.
- Embedding and semantic search send the necessary text or query to EditorLM's gateway and its
  embedding provider for processing. Local storage does not mean that no text leaves your computer.
- Your chosen AI assistant handles its own requests under that provider's terms.
- EditorLM stores account, security and usage records to operate the service.
- Share only material you are allowed to process with the selected services.

## Support

Contact the person who supplied your installer. Report the app version, the action you tried and the
visible error; leave private documents and secrets out. If work fails, keep your project files; do not
delete the local project to retry sign-in.

## Release identity

- Client and installer share one version; the standalone VSIX (`editorlm-<version>.vsix`) is for
  developers, ordinary testers use the EXE.
- Signed optional/core capability packages keep their independent **1.4.0** versions.
- Future updates must preserve compatibility with the distributed beta clients.
