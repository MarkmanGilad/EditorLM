EditorLM beta installer for macOS

1. Keep all files together in this extracted folder.
2. Right-click "Install EditorLM.command" and choose Open.
3. Select both usage-condition checkboxes and choose Install EditorLM.
4. If Python 3.12 is not already installed, macOS will request an administrator password for the signed Python Software Foundation package.
5. Keep the one EditorLM VS Code window open while its checklist updates.
6. If VS Code shows Restricted Mode, click Restricted Mode in the status bar, choose Trust for the window/workspace, and confirm. Setup pauses until this approval is given.
7. When the EditorLM account screen opens, sign in, choose a project folder, then select Codex, Claude Code, GitHub Copilot, or a combination in EditorLM Setup. Confirm the selected agent's account and tool conditions there.

This beta package is not yet signed or notarized by EditorLM and has not passed native Mac installation acceptance. Project setup requires published, signed core and agent packages for your Mac architecture; packaging this ZIP does not publish them. macOS OCR and native Word automation are not included.

The installer downloads the official universal VS Code build, the official Python 3.12.10 universal installer when needed, pinned Python libraries, a private Node runtime, Pandoc, LibreOffice when absent, and the Print extension. Agent extensions are installed only after selection and approval in EditorLM Setup. Installation logs are stored under ~/Library/Logs/EditorLM.

LibreOffice installation runs automatically when it is missing. If installation
fails, setup continues with a visible PDF limitation. Run EditorLM
Setup again later to install LibreOffice and clear that warning.

Build and approve the graphical installer on your signing Mac in one command:
python3 native/approve-macos-installer.py --bundle /path/to/EditorLM-Setup-VERSION-macOS.zip --signer "Name (TEAMID)"
This explicitly submits the signed installer to Apple using the existing
editorlm-notary Keychain profile, then staples and validates Apple's approval
and checks Gatekeeper. No passwords are passed to this script. Native install
acceptance and publication remain separate. Existing PKGs are never overwritten.

If macOS denies app preparation, Setup opens System Settings and asks you to
allow EditorLM Setup in Privacy & Security > App Management. Enable it, return
and choose Retry. If macOS requires restarting Setup, close and reopen the app.
Do not disable macOS protections or force-trust certificates.
