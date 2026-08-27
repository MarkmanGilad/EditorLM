# Stage 12 — Evaluation, Privacy, and Packaging

**Status:** **Not finished.** Windows and unsigned macOS beta packages exist, but the required release evaluations are incomplete. Stage 15 is the only consolidated status checklist; this document retains the detailed evaluation procedures.

## Intended goal

Establish evaluation cases, privacy controls, reliability handling, and release-readiness requirements for the first test build.

## Required long-document workflow evaluation

Before final release approval, run an end-to-end evaluation in a real initialized EditorLM project using a synthetic document containing more than 30,000 tokens, known chapter boundaries, and unique boundary markers. This test validates Codex behavior rather than only generated skill wording.

The evaluation passes only when:

- Codex recognizes the source as exceptionally long and decomposes it before whole-document summarization.
- Physical exact-text section files and `DOCUMENT_MAP.md` are created in the documented processed-source folder.
- Joining the section ranges in order reproduces the complete canonical readable text with no omissions or duplicated overlap.
- The original source and complete parsed text remain unchanged.
- The registry retains one source record; derived sections do not become additional corpus sources.
- Every section retains the correct original page, paragraph, slide, sheet, row, or line range available for its format.
- Codex creates section-level neutral and active-context summaries before synthesizing the document-level summaries.
- A fresh Codex task can use `DOCUMENT_MAP.md` to open one relevant section without loading the complete document.

Record the generated artifact tree, source and reconstructed-text hashes, registry state, Codex tool trace, and any deviations. A failure blocks final workflow sign-off but does not block unrelated Stage 8 development.

## Required OCR evaluation

After Stage 10 implementation and before final release approval, run its reproducible English/Hebrew OCR corpus on every supported operating system. Include scanned and mixed PDFs, text-heavy images, rotation, columns, poor contrast, empty output, low-confidence text, and an intentionally overconfident recognition failure. Verify original hashes, page and bounding-box provenance, raw/reviewed-text separation, required Codex review of every flagged region, honest unresolved-text reporting, interruption/resume behavior, and downstream summary/embedding gating. Record engine and language-data versions, input/output hashes, review records, timing, and measured accuracy. Failure blocks OCR release approval.

## Required writing and rendered-deliverable evaluation

Before final release approval, run the Stage 9 behavioral evaluations in a real initialized EditorLM project. Generated skill-text assertions are necessary migration checks but do not prove that Codex can preserve a starter document, use examples without treating them as evidence, verify claims, or create a correct final deliverable.

First add a small reproducible Stage 9 capability package: fixed Markdown/DOCX/PPTX inputs, an exact command sequence or evaluation script, original/output hashes, tool and runtime versions, rendered-preview checks, and a generated evidence report. Generated outputs may remain temporary, but another supported EditorLM environment must be able to repeat the run. The earlier temporary capability spike is manual evidence only and does not close this release gate.

The release evaluation must include:

- A DOCX starter document whose original hash remains unchanged while a working copy and final DOCX are developed.
- A non-editable base such as PDF or image, proving Codex uses it as a reference and creates a separate editable artifact.
- Multiple files under `sources/examples/`, proving their approved structure/style affects the result while their factual content, citations, and references do not become evidence.
- An intentionally unsupported claim inherited from a starter document, which must remain unsupported until corrected, removed, or explicitly accepted.
- A final DOCX and PPTX rendered to pages/slides and visually inspected for clipping, overflow, broken multilingual text, missing content, and unreadable references.
- Source/reference checks proving that final claims and citations resolve to original registered evidence and precise locations.
- Registry and corpus-map checks proving that the three reserved direct source subtrees and `work/` never became sources, summaries, chunks, or embeddings, while same-named nested evidence folders still do.

Record the input/output hashes, artifact tree, verification record, rendered previews, registry state, and deviations. Failure blocks final release approval.

## Windows installer foundation

The supported Windows delivery is one `EditorLM-Setup-<version>.exe` built with Inno Setup. The user runs that file directly; it extracts the embedded VSIX, PowerShell installer, and pinned runtime requirements to a temporary directory, runs PowerShell invisibly while the setup wizard shows progress, and removes the temporary payload afterward. Technical output is recorded under `%LOCALAPPDATA%\EditorLM\logs`. A failed installation offers to open the log and exits unsuccessfully rather than exposing or blocking on a command window. The internal installer:

1. Finds the normal VS Code command-line launcher if VS Code is already installed.
2. If VS Code is missing, downloads the official current Windows x64 User Installer from `update.code.visualstudio.com`, installs it for the current user, and finds its launcher.
3. Creates or reuses an empty `EditorLM` VS Code Profile and installs the adjacent `editorlm-<version>.vsix` into that profile.
4. Provisions a signed Python 3.12.10 runtime and pinned extraction libraries under `%LOCALAPPDATA%\EditorLM\runtime`, then verifies all required imports.
5. Opens VS Code with `--profile EditorLM` after a successful install.

The VSIX has no external Node.js runtime dependency, so the user does not run `npm install`. VS Code installs the declared Codex and viewer dependencies into the isolated profile when network access is available. The installer uses `installer/python-requirements-runtime.txt` for the production extraction subset and does not rely on or modify a system Python installation.

The installer must not collect passwords, API keys, ChatGPT credentials, or source documents. It cannot sign the user in to Codex; if Codex requires it, the user completes **Next** and **Sign In** in Codex's own panel.

The Windows package remains unsigned for the beta. Code signing, offline VS Code bundles, enterprise-managed installation, automatic updates, Linux packaging, and a standalone Code - OSS desktop app remain later work.

Developers may still use the versioned `.vsix` directly, but user testing should use the single-file setup executable. The beta executable is not yet code-signed, so Windows SmartScreen may show an unknown-publisher warning until release signing is implemented.

## Implemented hidden profile bootstrap

An isolated CLI probe confirmed that `code --profile <missing> --install-extension <local-vsix>` exits with `Profile '<name>' not found`; extension installation cannot create the named profile without first opening it. The installer therefore retains the GUI bootstrap but enforces an actual ten-second profile deadline and continuously re-hides every new VS Code handle from launch through dependency installation. It closes the tracked hidden handles and stops the hider in a `finally` block, then opens only the intentional final EditorLM window.

The first installer screen and the installation progress message warn that VS Code may open and close more than once and tell the user to wait until setup finishes and the final EditorLM window opens.

## Single-window Windows installer evaluation package

The unapproved single-window alternative remains separate from the supported installer. `npm run package:installer:single-window` builds `EditorLM-SingleWindow-Setup-<version>.exe`, embedding `Install-EditorLM-SingleWindow.ps1`; the ordinary packaging command still embeds `Install-EditorLM.ps1`. The test wrapper saves the two accepted usage acknowledgements before PowerShell starts so the extension sees the same consent when it activates.

The prototype opens one visible staging window before private-runtime provisioning, updates a local Markdown checklist, installs the required extensions, and then sends a UUID-bearing `installer-ready` URI to the `EditorLM` profile. EditorLM declares only its own Restricted Mode support; the installer does not disable Workspace Trust in profile settings. The extension opens its account UI and Codex sidebar and creates an exclusive temporary receipt containing the UUID. PowerShell validates that exact receipt within 30 seconds, removes it, and fails if activation is not confirmed. Static and unit coverage does not replace a clean-machine visual test through EditorLM registration, Codex sign-in guidance, folder selection, both English/Hebrew selectors, and project creation.

## macOS beta installer foundation

The macOS beta delivery is `EditorLM-Setup-<version>-macOS.zip`. It contains an executable `Install EditorLM.command`, the matching VSIX, the pinned extraction requirements, and one native consent screen with both required acknowledgements. The installer supports Intel and Apple silicon through official universal VS Code and Python downloads, verifies their vendor signatures, creates the same `EditorLM` VS Code profile, installs and verifies all required extensions, provisions the private Python runtime under `~/Library/Application Support/EditorLM`, records consent there, and opens the completed profile. Logs are written under `~/Library/Logs/EditorLM`.

This package is functionally assembled on Windows with Unix executable permissions preserved in the ZIP, but it is not signed or notarized and cannot receive a real end-to-end macOS execution test on the Windows build host. A clean Intel or Apple-silicon Mac installation test is required before distributing it beyond the closed beta.
