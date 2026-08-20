# Stage 10 — Evaluation, Privacy, and Packaging

**Status:** In progress. The Windows installer now provisions an isolated VS Code profile and a verified private Python extraction runtime; signing, distribution, and broader release evaluation remain.

## Intended goal

Establish evaluation cases, privacy controls, reliability handling, and release-readiness requirements for the first test build.

## Windows installer foundation

The supported Windows delivery is one `EditorLM-Setup-<version>.exe` built with Inno Setup. The user runs that file directly; it extracts the embedded VSIX, PowerShell installer, and pinned runtime requirements to a temporary directory, runs PowerShell invisibly while the setup wizard shows progress, and removes the temporary payload afterward. Technical output is recorded under `%LOCALAPPDATA%\EditorLM\logs`. A failed installation offers to open the log and exits unsuccessfully rather than exposing or blocking on a command window. The internal installer:

1. Finds the normal VS Code command-line launcher if VS Code is already installed.
2. If VS Code is missing, downloads the official current Windows x64 User Installer from `update.code.visualstudio.com`, installs it for the current user, and finds its launcher.
3. Creates or reuses an empty `EditorLM` VS Code Profile and installs the adjacent `editorlm-<version>.vsix` into that profile.
4. Provisions a signed Python 3.12.10 runtime and pinned extraction libraries under `%LOCALAPPDATA%\EditorLM\runtime`, then verifies all required imports.
5. Opens VS Code with `--profile EditorLM` after a successful install.

The VSIX has no external Node.js runtime dependency, so the user does not run `npm install`. VS Code installs the declared Codex and viewer dependencies into the isolated profile when network access is available. The installer uses `installer/python-requirements-runtime.txt` for the production extraction subset and does not rely on or modify a system Python installation.

The installer must not collect passwords, API keys, ChatGPT credentials, or source documents. It cannot sign the user in to Codex; if Codex requires it, the user completes **Next** and **Sign In** in Codex's own panel.

This is a Windows-only, x64 user-installer path for the MVP. Code signing, macOS/Linux installers, offline VS Code bundles, enterprise-managed installation, automatic updates, and a standalone Code - OSS desktop app remain later work.

Developers may still use the versioned `.vsix` directly, but user testing should use the single-file setup executable. The beta executable is not yet code-signed, so Windows SmartScreen may show an unknown-publisher warning until release signing is implemented.
