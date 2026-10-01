# EditorLM Copilot RTL

EditorLM-maintained GPL-3.0-only distribution of NabiKAZ Copilot Chat RTL Support 2.3.0.
Original project: https://github.com/NabiKAZ/vscode-copilot-rtl

Preserves upstream RTL detection, Hebrew/Arabic/Persian text, fonts and LTR code.
EditorLM Setup prepares the patch while VS Code is closed, before opening the
EditorLM profile. The compatibility layer verifies all existing integrity entries,
accepts only pristine HTML or the exact upstream patch, and updates only the HTML
checksum. It does not remove checksums or suppress the corruption notification.
The modified file is an intentional local customization, not an original Microsoft file.

Manual Enable/Disable and reapplication after a VS Code update require closing
**all** VS Code windows and reopening VS Code; reloading one window is insufficient.
Before uninstalling, run **Copilot RTL: Disable**, close VS Code and reopen it.

Complete corresponding source and GPL license are included in this VSIX and
the installer source folder. No Claude or Codex extension files are modified.
