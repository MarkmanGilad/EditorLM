# Stage 10 — Evaluation, Privacy, and Packaging

**Status:** Planned for final release. A Windows-installer foundation has been prepared, but current development and testing use the VSIX directly.

## Intended goal

Establish evaluation cases, privacy controls, reliability handling, and release-readiness requirements for the first test build.

## Windows installer foundation

At the final packaging step, each Windows release bundle can contain an EditorLM VSIX and a user-facing `Install-EditorLM.cmd` launcher. After extracting the release folder, the user double-clicks that launcher. It runs the adjacent PowerShell installer, which:

1. Finds the normal VS Code command-line launcher if VS Code is already installed.
2. If VS Code is missing, downloads the official current Windows x64 User Installer from `update.code.visualstudio.com`, installs it for the current user, and finds its launcher.
3. Installs the adjacent `editorlm-<version>.vsix` with `code --install-extension ... --force`.
4. Opens VS Code after a successful install.

The VSIX includes all EditorLM Node.js runtime dependencies, so the user does not run `npm install`. VS Code installs the declared Codex extension dependency as part of normal extension installation when network access is available. The final installer must also provision an EditorLM-owned private Python runtime and install the pinned packages in [`python-requirements-dev.txt`](../../python-requirements-dev.txt), rather than relying on any system Python. It must verify those imports before declaring setup complete.

The installer must not collect passwords, API keys, ChatGPT credentials, or source documents. It cannot sign the user in to Codex; if Codex requires it, the user completes **Next** and **Sign In** in Codex's own panel.

This is a Windows-only, x64 user-installer path for the MVP. Code signing, macOS/Linux installers, offline VS Code bundles, enterprise-managed installation, automatic updates, and a standalone Code - OSS desktop app remain later work.

Until that final packaging step, use the versioned `.vsix` directly for testing and installation.
