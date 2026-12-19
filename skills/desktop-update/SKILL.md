---
name: desktop-update
description: Choose and verify the smallest complete update for EditorLM Desktop when preparing, reviewing, or publishing a release. Covers local fixes, extension and viewer updates, agent versions, and full installers.
---

# Choose the smallest complete Desktop update

Before starting an installer build, compare the proposed runtime changes with the **published base and active components for each platform**. Read the installed version's updater and the service catalog. Check changes copied across branches by content. Ignore documentation, tests and version numbers when identifying runtime requirements.

1. Ship a compatible service, managed guidance or independent add-on change through its own authorized channel if the installed client already supports it.
2. **Choose signed components whenever they deliver the complete fix on the supported base.** Check the installed updater's [managed extensions and validation](../../desktop/access/updates.cjs), [packager](../../desktop/package_components.cjs) and [agent list](../../desktop/access/agents.json). Bundle all required extensions, adapted viewers and agent settings together, including previous overrides still needed on the oldest supported base. An extension version bump or a validation build of both installers does not require an installer download.
3. Use a full installer only for targets that require a base change. Identify the exact file or missing capability. Examples include the launcher, sign-in gate, bundled editor or runtime, installer logic, bundled Copilot or an unsupported update format. Missing proof or a failed test requires investigation before publication. Keep fixes that depend on one another together.

For components, verify the installed base, minimum compatible base, monotonic version, trusted signature, hashes and download size. Check the real update from a dedicated installed project, restart, confirm the versions actually loaded, exercise the changed behavior and confirm a second launch does not download it again. Test rollback in isolation. Verify that the same-version full installer is not offered in preference to the component and that newer components do not hide a required base fix. Preserve the installer catalog for a component-only release.

For a base update, test both directions in isolated installations. Start from the currently published base, then exercise the new updater against a private next version. Keep the same Markdown file open in its built-in preview and source editor for the second test. Type an unsaved edit. Require one successful confirmation and verify the change after reopening. Exercise cancellation and retry separately. Bind each test's approval and checksums to that build and verify the live catalog before promotion. Never publish a private next version.

Follow the [release and signing instructions](../../Docs/Implementation_Plans/System_Update_Management_Plan_HE.md) and [dependency checks](../../Docs/Implementation_Plans/Dependency_Update_Agent_Runbook_HE.md). Preserve native checks, authorization, signing and platform-specific distribution limits. Report the chosen route for each platform, download sizes including separate agent downloads, verification and any reason a full installer is required. Separate test builds from published updates.
