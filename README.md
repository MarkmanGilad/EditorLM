# EditorLM

**EditorLM runs in your browser in a personal Azure cloud workspace.** Open [EditorLM](https://app.editorlm.com/cloud) with an approved account; there is no desktop installation. Windows/macOS installer distribution and development are retired. Old desktop instructions and assets below are historical test material. Project files and indexes are stored in the cloud workspace, not on the user's computer. See [the delivery decision](Docs/Implementation_Plans/Cloud_Only_Product_Decision_2026-10-08_HE.md).

EditorLM is a workspace for source-grounded writing. Its primary edition runs in the browser in a personal cloud environment; previous Windows/macOS installers are retained as historical test assets. Codex, Claude Code and GitHub Copilot provide the agent experience.

Keep originals under `sources/`, drafts and deliverables under `work/`, and ask the agent how to continue. EditorLM adds automatic conversion/OCR, source readiness, semantic retrieval and managed writing workflows to the existing VS Code environment.

Project files and the semantic index stay in the active workspace: persistent Azure storage in the cloud edition, or the user's computer on desktop. Embedding and agent-provider calls retain their separate account and permission boundaries.

- [Project Book](Docs/Project_Book/00_README.md) / [ספר הפרויקט](Docs/Project_Book_Hebrew/00_README.md)
- [Cloud Edition](Docs/Project_Book/13_Cloud_Edition.md) / [גרסת הענן](Docs/Project_Book_Hebrew/13_גרסת_הענן.md)
- [Documentation index](Docs/Repository_Context.md)

**Author:** Gilad Markman
