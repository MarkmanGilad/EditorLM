> Archived on 2026-10-08. Historical document; the Project Book describes current behavior. Status wording below records the state when written and does not assert later acceptance.

# Native macOS installer preparation

## Current boundary

The native setup app and PKG builder are implemented in source. Windows regression checks passed; Swift/AppKit compilation, native UI, administrator prompts, clean installation, Developer ID signing and Apple notarization have not run on a Mac. The published 2.5.22 ZIP is unchanged. The local 2.5.23 work also contains separate coordinated client/service changes; this document does not authorize deploying those changes or claim that a new release is ready.

## User experience

The intended download is a PKG opened by Apple's Installer. It installs `EditorLM Setup.app` under `/Applications` and attempts to open it in the signed-in console user's session. The final Installer page clearly says to continue in that app; it does not claim that EditorLM's dependencies have finished installing. If no user session is available, the user can open EditorLM Setup from Applications.

The setup app presents Install, the current step, a step-completion bar, an activity spinner, elapsed time, explicit approval prompts, a log-location button and the actual success/failure result. It runs the existing worker as the user without Terminal. The worker's Python/LibreOffice system operations use an AppleScript administrator dialog; credentials are never handled by EditorLM. The app prevents ordinary Close/Quit while the worker runs. Only the worker's successful exit completes the progress bar, after extension activation has been confirmed. This is installer UI, not an additional project or workflow panel.

## Build and signing on the Mac

First produce the matched Windows EXE/macOS ZIP/shared VSIX through the repository release process with an incremented version. The cross-platform ZIP now also carries `native/EditorLMSetup.swift`, `native/postinstall` and `native/build-native-macos-installer.py`. The native builder reads that exact ZIP and checks its embedded VSIX version. It builds both arm64 and x86_64 for macOS 13 or later and runs a native parser self-check before packaging. It checks the final PKG's expanded payload against the original shared VSIX bytes.

Prerequisites on the Mac: Python 3, Xcode command-line tools including Swift, and (for distribution) both Developer ID Application and Developer ID Installer identities in Keychain. Do not install prerequisites automatically. No Apple password, certificate private key or app-specific password belongs in the repository or chat.

Local unsigned test only, with actual paths substituted:

```sh
python3 native/build-native-macos-installer.py \
  --bundle '/path/to/EditorLM-Setup-VERSION-macOS.zip' \
  --output-dir '/path/to/native-test-output' --unsigned
```

After the signing identities and a `notarytool` Keychain profile have been configured on the Mac, explicit Apple submission is:

```sh
python3 native/build-native-macos-installer.py \
  --bundle '/path/to/EditorLM-Setup-VERSION-macOS.zip' \
  --output-dir '/path/to/signed-output' \
  --app-identity 'Developer ID Application: NAME (TEAMID)' \
  --installer-identity 'Developer ID Installer: NAME (TEAMID)' \
  --notarize --keychain-profile 'editorlm-notary'
```

The builder uses hardened runtime and secure timestamps for app signing, signs the product PKG, checks both signatures, submits only when `--notarize` is explicitly given, requires Apple's Accepted response, staples and validates the ticket, and runs Gatekeeper assessment. It refuses to overwrite an existing PKG. The adjacent verification JSON records hashes and signing/notarization results while always leaving native installation acceptance false. Signing alone is not installation acceptance.

## Acceptance and publication boundary

Run a clean native installation with the resulting PKG. Check first launch, visible progress during quiet downloads, usage consent, administrator cancellation and retry, Python HTTPS, Pandoc, LibreOffice, exact bundled viewers, VS Code Trust, successful activation and failure-log visibility. Test Apple Silicon and Intel separately; a universal build is not native acceptance on both architectures. Repeat the Gatekeeper test with a downloaded/quarantined signed package.

The native builder intentionally writes a separate PKG candidate. It does not replace or publish the existing matched EXE/ZIP/VSIX release set. The current promotion verifier still accepts the bootstrap ZIP format; switching the public macOS ZIP payload to the accepted PKG requires a coordinated publication-verifier update after native acceptance. Never promote an unsigned PKG or describe the source bundle as the finished graphical installer.

## Local checks

- `npm run compile`
- `node --test out/test/installer*.test.js` — 31 tests passed.
- `python scripts/test_native_macos_installer.py` — six tests passed, with simulated Apple tool boundaries and actual fixture ZIP construction/verification.
- Git Bash `bash -n` for the worker and postinstall script.

The simulated tests do not compile Swift, run AppleScript or execute Apple's packaging/signing tools.

## Official references

- [Apple: Packaging Mac software for distribution](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution)
- [Apple: Customizing the notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)
- [Apple: Distribution XML reference](https://developer.apple.com/library/archive/documentation/DeveloperTools/Reference/DistributionDefinitionRef/Chapters/Distribution_XML_Ref.html)

## Optional LibreOffice and one-command approval — 3 October 2026

Candidate 2.6.35 allows continuing without LibreOffice. Setup offers this before
attempting a download and also continues after LibreOffice installation failure.
SHA-256 and app signature checks remain required before copying a download.
The worker uses the official archive host for the pinned 26.8.0 build, with bounded
download waits. A persistent local warning is shown in the final native window;
PDF creation through LibreOffice remains unavailable until a successful retry.
Other installation failures still stop setup. Reopening EditorLM Setup retries
LibreOffice and removes the warning after success or finding the installed renderer.

The ZIP includes `native/approve-macos-installer.py`. With an existing matching
Developer ID Application/Installer pair and `editorlm-notary` Keychain profile:

```sh
python3 native/approve-macos-installer.py \
  --bundle '/path/to/EditorLM-Setup-2.6.35-macOS.zip' \
  --signer 'Name (TEAMID)'
```

The helper invokes the existing native builder with explicit notarization,
then staples, validates and checks Gatekeeper. It accepts no passwords and does
not install prerequisites, install the PKG or publish artifacts.

Owner-provided 2.6.33 Mac output confirms native compilation/parser check,
signed PKG creation, Apple Accepted, successful stapling/validation and
Gatekeeper Notarized Developer ID on M5/macOS Tahoe 26.5. Full installation
failed downloading LibreOffice from `download.documentfoundation.org`; the
provided log shows four connection failures. This is partial native evidence,
not clean-install acceptance or native Intel verification. The 2.6.35 changed
worker and native UI still require a fresh Mac run.

## Mac App Management and local bridge correction — candidate 2.6.36

The owner's 2.6.35 run passed native signing, Apple approval, stapling/validation
and Gatekeeper, and skipped LibreOffice. Preparation then received EPERM in the
user-owned VS Code app. Enabling EditorLM Setup in macOS App Management allowed
progress. Candidate 2.6.36 checks write permission before preparing the app;
EPERM/EACCES opens System Settings and explains Privacy & Security > App Management
in Hebrew or English, with Retry or Close setup. Other write errors stay fatal.
Closing without granting permission retains the same explicit instruction in the
native completion window. No permission is granted automatically.

The later Mac screenshot shows activation failed binding a 117-byte Unix socket
under VS Code globalStorage, despite displaying the sign-in page. This is not
completed native acceptance. The local bridge now creates a private mode-0700,
unique short directory under /tmp, checks the resolved socket path byte length,
and cleans it after shutdown or a failed startup. Windows named pipes and the
existing bridge authentication/registry contract remain unchanged.

The owner later reported two VS Code icons opening without a warning after
reopening. Their application paths have not yet been identified, so acceptance
of the exact installer-targeted copy remains pending. Cached product metadata
is a possible explanation, not a verified cause. Checksums and signature checks
are not suppressed. The changed 2.6.36 AppKit UI,
permission retry and local bridge require fresh native Mac acceptance.


## Automatic bundled LibreOffice installation — 4 October 2026

Starting with candidate 2.6.40, Mac setup installs the included LibreOffice renderer automatically under installation consent, without the obsolete install-or-skip dialog. Existing installations are reused. Integrity/signature checks and administrator permission remain required. A failed renderer install continues setup with the existing persistent PDF limitation warning; success clears it. The change requires building and notarizing a new native PKG on the signing Mac; the previously uploaded 2.6.39 PKG is unchanged.

Verification for 2.6.40: nine native packaging/worker fixture tests passed; the full client gate passed 1,084 tests with five skips on retry. The first run hit a transient automatic DOCX source-file access failure; all ten isolated automatic-source tests passed before the successful repeat. Windows EXE compilation and macOS archive/shared VSIX verification passed. Native Mac signing/installation and publication remain pending; website PKG remains 2.6.39. Private logs: `.test-runtime/macos-libreoffice-2.6.40-*`.


## Signed package and receipt upload

The standalone `approve-macos-installer.py` now uploads both the Apple-approved PKG and its `EditorLM-Setup-<version>.verification.json` to the existing published `v<version>` release in `MarkmanGilad/EditorLM-Downloads`, using the existing authenticated `gh` session. It checks signed/notarized flags, local package hash, shared VSIX identity and remote size/digest. A different remote artifact is never replaced. An interrupted upload can resume with `--upload-only`; this also adds a missing receipt when the matching PKG is already uploaded. Downloading the standalone script alongside the release ZIP is supported: it obtains the native builder from that ZIP without extracting other files.

Example for an already signed release (choose the actual output folder):

```sh
python3 approve-macos-installer.py --bundle "$HOME/Downloads/EditorLM-Setup-2.6.42-macOS.zip" --output-dir "$HOME/Downloads/EditorLM-2.6.42-signed" --upload-only
```

For a new signing run, omit `--upload-only` and supply `--signer "Name (TEAMID)"`; the existing `editorlm-notary` Keychain profile remains the default. No installation of GitHub CLI or sign-in occurs automatically. Ten native-builder/approval fixture checks passed on Windows on 2026-10-04, including upload resume and rejection of unapproved or changed artifacts. Native Mac execution of the updated uploader remains untested.

## Required-dialog foreground correction — 2026-10-04

The owner reported the usage-consent dialog hidden behind Installing EditorLM in the native Mac installer. Consent runs in a separate osascript process. Its consent and retry-warning windows now explicitly activate their application and use the modal-panel window level, with key/front ordering before the modal loop. The setup window orders itself behind other windows whenever the worker requests user action, including consent and administrator authorization. Consent requirements and cancellation behavior are unchanged. Ten native-builder tests, JavaScript syntax and mocked foreground/accept/cancel/retry checks passed on Windows. AppKit compilation and actual Mac focus/stacking acceptance remain unverified. This source correction requires a new paired installer version and Apple approval; the published 2.6.42 binaries are unchanged.

## Preserve the Microsoft application signature — approved 2026-10-04

The owner approved temporarily omitting internal Copilot RTL customization on macOS. The Mac installer no longer prepares the workbench patch or installs its extension; it removes old EditorLM/upstream RTL extensions from the selected profile. The RTL extension itself returns before auto-patching, configuration listeners or status creation on Darwin, and its four manual commands explain the limitation. The patch entry point refuses Darwin before any file access. Existing already-modified VS Code bundles are not repaired by rewriting signed files; signature verification fails with a request to replace the application with an official copy. Signature checks run before profile startup and again before final launch. Copilot installation/MCP support and document RTL are retained. The required-dialog foreground correction is included in the same upcoming release. Compilation, 17 focused RTL/Copilot tests, ten native-builder fixture tests, and mocked Mac activation/command/write-blocking checks passed. No installer was packaged or published; actual macOS signature/focus/Gatekeeper acceptance remains required.

Release 2.6.43 packaging uses RTL component 2.3.8 (Mac write guards), the foreground consent correction and automatic approved PKG/receipt upload. Archive verification and native Apple approval/installation acceptance must be reported separately.

## Paired 2.6.43 release verification — 2026-10-04

Both installer archives were built from VSIX 2.6.43 (SHA-256 `38067601efed424a5eb505968f5b235d1a37c9ade4ea694e4a01cae938bbe6a6`), with RTL component 2.3.8 and the Mac signature-preservation, required-dialog foreground and PKG/receipt uploader corrections above. The full client suite ran 1,100 tests: 1,093 passed, five skipped and two failed due to checkout line-ending changes in the law HTML fixture. Restoring that fixture directly from the committed Git blob made all four tests in the two affected files pass; no assertion or product code was relaxed. Component builds and Office VSIX rendering checks, isolated VSIX/WASM execution, Windows EXE version and Mac archive/executable/shared-VSIX verification passed. The authenticated live service catalog and signed capability identities passed the normal installer promotion gate. Native Mac AppKit compilation, signing/notarization, consent-window stacking and clean installation acceptance remain pending on the signing Mac. The website remains on 2.6.42 pending native acceptance of the new release. Local operator receipts and logs are not committed.

The matched installer set and standalone signing script were published at https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.6.43. GitHub reports the expected SHA-256 digests for all four assets; direct Mac ZIP and signing-script download checks returned HTTP 200. Superseded local 2.6.42 EXE/ZIP/VSIX files were removed after promotion; published downloads and signed Mac PKG remain available.


The existing personal double-click launcher is now tracked at installer/macos/Approve-and-Upload-EditorLM.command and published separately as Approve-and-Upload-EditorLM-macOS.zip (Unix executable mode preserved). It uploads and verifies both the approved PKG and its verification receipt, resumes a missing receipt without replacing the PKG, and refuses conflicting remote bytes. Its portable GitHub CLI directory is exported for the bundled Python approver. Bash syntax and mocked upload/resume/conflict checks passed on Windows; native Finder execution remains to be checked on Mac. This operator-only update does not rebuild or replace the 2.6.43 installers.

