EditorLM beta installer for macOS

1. Keep all files together in this extracted folder.
2. Right-click "Install EditorLM.command" and choose Open.
3. Select both usage-condition checkboxes and choose Install EditorLM.
4. If Python 3.12 is not already installed, macOS will request an administrator password for the signed Python Software Foundation package.
5. Keep the one EditorLM VS Code window open while its checklist updates.
6. If VS Code shows Restricted Mode, click Restricted Mode in the status bar, choose Trust for the window/workspace, and confirm. Setup pauses until this approval is given.
7. Setup finishes when the EditorLM account screen and Codex panel open.

This beta package is not yet signed or notarized by EditorLM. It downloads only the official universal VS Code build, the official Python 3.12.10 universal installer when needed, and the pinned Python libraries required for local document extraction. Installation logs are stored under ~/Library/Logs/EditorLM.
