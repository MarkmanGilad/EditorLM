> **Archived on 2026-09-06.** Version-specific tester notes for an early 2.0.x build. The current tester handoff is [Windows Beta Handoff](../Operations/Windows_Beta_Handoff.md); the current release is listed in [Release Readiness](../Operations/Release_Readiness.md).

# EditorLM 2.0.1 — Windows beta update

- Enter your email directly on the registration page.
- Sending status and errors stay beside the email field.
- Enter submits; repeated clicks do not send duplicate requests.
- The form supports English/Hebrew and retains your address for retry.
- The browser-return correction is already deployed on the account service.

## Test from the beginning

1. Run `EditorLM-Setup-2.0.1.exe` on Windows x64. It is unsigned; use only the
   file supplied by the beta owner. Existing project files are preserved.
2. If an old account is still displayed, open **Account options → Sign Out or
   Change Account** in the EditorLM panel.
3. Enter your email on the registration page and select **Send sign-in link**.
4. Keep that EditorLM window open. Check Inbox and Junk, then use the **new**
   link and choose **Open EditorLM**. Do not reuse a link from the deleted account.

The approved owner test account was removed; it can register again with the same
email. Eligible verified beta signup provides 2,000,000 embedding tokens, with no
daily/weekly cap. More tokens are added manually. Codex/Claude are paid separately.
Admin access is assigned separately after the new identity is verified.

Automated and local browser checks do not replace the owner's installed-app
registration test. Mac, payments and broader release acceptance remain deferred.
The standalone extension is `editorlm-2.0.1.vsix`; ordinary testers use the EXE.
Signed capability packages retain their independent 1.4.0 versions.

See [2.0.0 beta scope and privacy](Release_Notes_2.0.0.md),
[release readiness](../Operations/Release_Readiness.md) and
[verification evidence](../Accounts_and_Billing/04_Execution_Evidence.md).
