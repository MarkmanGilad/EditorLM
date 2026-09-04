# Stage 1A — Project File Visibility Toggle

> **Archived.** Delivered as described, then superseded by [Stage 21 — Capability Packages and Agent Selection](../Implementation/21_Capability_Packages_and_Agent_Selection.md), which removes the visibility selector and migrates projects to clean view. Kept for traceability; do not implement from this document.

**Status:** **Finished.** Implemented and locally verified in version 0.0.122.

## Goal

Let the user switch the native VS Code Explorer between a simple project view and a view that includes EditorLM's internal project files. The control belongs in the initialized EditorLM panel because it manages the local project shell. It does not add another file explorer or change the Codex workflow.

## Product boundary

The panel gains one local file-visibility control. It still must not inspect workflow artifacts, determine the current writing step, display workflow prompts, or explain what Codex should do next.

Changing the view:

- changes Explorer presentation only;
- never moves, edits, deletes, registers, excludes, or processes a project document;
- does not affect the corpus, source counts, Git, embeddings, or Codex access;
- applies only to the current workspace.

## Panel design

After project initialization, add a compact **Project files** two-state selector near the account and file counts:

- **Clean view** — hides EditorLM-managed project-shell items: `.editorlm/`, `.vscode/`, and root `AGENTS.md`.
- **Show EditorLM files** — removes only EditorLM's local hiding rules so those items can appear.

The active state is always visible. A click applies immediately and refreshes the native Explorer without a confirmation dialog or window reload. The selector is not shown before initialization.

The label **Show EditorLM files** is preferred over **Show all files** because the feature must respect unrelated exclusions configured by the user or VS Code.

User content remains visible in both modes, including `sources/` and `work/`. Clean view hides only EditorLM-owned technical entries: `.editorlm/`, `.vscode/`, `AGENTS.md`, and `.gitignore`.

## Settings and persistence

Use VS Code's workspace-folder `files.exclude` setting rather than building a second tree or hiding elements with custom UI logic.

EditorLM owns only these exclusion keys:

```json
{
  "**/.editorlm": true,
  "**/.vscode": true,
  "**/AGENTS.md": true
}
```

The implementation must merge settings safely:

- **Clean view** adds or enables only the three EditorLM-owned keys.
- **Show EditorLM files** removes only those keys from the workspace-local value.
- Every unrelated `files.exclude` entry and every other workspace setting is preserved.
- No user, profile, or global VS Code setting is changed.
- The displayed state is derived from the actual workspace configuration and updates when that configuration changes externally.
- If a higher-level user setting still hides an item, the panel reports this briefly instead of claiming that every file is visible.

New projects start in **Clean view**. Existing initialized projects retain their current workspace settings when the extension is updated; the update must not silently change their view. Project refresh and managed-default restoration must also preserve the selected view and unrelated settings.

## Implementation surface

Implementation should remain small and reuse VS Code configuration APIs:

1. Add a pure helper that identifies the three managed exclusion keys and merges or removes them without touching other settings.
2. Update project initialization to use the shared managed-key definition while keeping **Clean view** as the new-project default.
3. Add the selector, current-state rendering, and concise failure state to the initialized panel.
4. Route the panel action through the extension to the initialized workspace root, update workspace-folder configuration, and refresh the panel and Explorer.
5. Listen for relevant workspace-configuration changes so the selector cannot display stale state.
6. Update product-boundary documentation to permit this single project-shell control while retaining the prohibition on workflow controls.

Likely code areas are `src/ui/panel.ts`, `src/extension.ts`, and `src/project/projectInitializer.ts`, plus a small shared visibility-settings module. No new runtime dependency, MCP tool, source scanner, or command-palette workflow is required.

## Error handling

If the workspace setting cannot be updated, leave the effective view unchanged and show one short panel message. Do not fall back to rewriting `.vscode/settings.json` directly, and do not overwrite malformed or user-authored settings.

In a multi-root window, the control applies only to the initialized EditorLM workspace represented by the panel. It must not change the other roots.

## Tests

- A newly initialized project starts in **Clean view**.
- An existing project's current visibility state survives an extension update or project refresh.
- Both selector actions are idempotent and persist after reload.
- Clean view adds exactly the three managed exclusions.
- Show EditorLM files removes exactly the three workspace-local managed exclusions.
- User-defined exclusions, editor associations, language settings, and unrelated workspace settings remain unchanged.
- Direct edits to `files.exclude` update the panel state.
- A failed or blocked settings update leaves the state unchanged and displays a concise error.
- The selector appears only for an initialized EditorLM project and affects only its workspace root.
- Switching views does not change files, source registration, corpus artifacts, Git state, or workflow status.
- The initialized panel still contains no stage detection, workflow explanation, or named workflow action.

## Acceptance criteria

- The user can switch views with one click in the EditorLM panel.
- The native Explorer updates immediately without opening another window or creating a duplicate tree.
- Clean view hides only `.editorlm/`, `.vscode/`, and root `AGENTS.md` on EditorLM's behalf.
- Show EditorLM files restores those items without overriding the user's own exclusions.
- User work files remain visible in both modes.
- The choice is local to and persistent for the current workspace.
- The panel remains an initialization, account, registration-status, and project-shell surface; Codex remains responsible for all workflow guidance.

## Implementation summary

`src/project/projectFileVisibility.ts` owns the EditorLM-specific exclusion keys and pure merge/state behavior. The initialized panel sends one of two visibility actions to `EditorLmPanelProvider`, which updates the correct local VS Code configuration layer and refreshes the native Explorer. Initialization starts new projects in Clean view, while project refresh/default restoration preserves existing visibility and unrelated workspace settings. Automated coverage verifies merge safety, inherited exclusions, panel rendering, initialization, restoration, and workflow-boundary behavior.

As of version 1.2.1, the same module separately owns an always-on `files.readonlyInclude` merge for EditorLM-managed activation envelopes, tools, templates, law data, `AGENTS.md`, and `PROJECT_MAP.md`. It prevents accidental editor changes and Explorer deletion even when the user chooses **Show EditorLM files**. It preserves existing read-only patterns and excludes user skills, sources, project settings, generated knowledge, and work products. The user can deliberately override it, and direct filesystem tools can bypass it, so it is usability protection rather than an access-control claim.

## Review comment: caller was overriding the preserve-vs-clean decision — fixed

Checked the implementation against this plan and found one real bug, now fixed. `initializeProject` (`projectInitializer.ts`) correctly computes `projectAlreadyInitialized = await pathExists(AGENTS.md)` before any writes and passes `writeWorkspaceSettings(rootPath, projectAlreadyInitialized ? "preserve" : "clean")` — exactly matching this doc's requirement that an existing project's view survive a setup re-run. But `extension.ts`'s `initializeActiveProject` (the actual handler behind **Set Up EditorLM Project** / `editorlm.initializeProject`) called `initializeProject(...)` and then **unconditionally** called `setProjectFileVisibility(workspace, "clean")` immediately after, with no check for whether the project already existed — silently undoing the decision `initializeProject` had just made two lines earlier.

Under the normal UI flow this was invisible, since the panel only shows the setup action before initialization. But it was reachable through the same class of re-invocation path already fixed once this session (the Command Palette bypass on `editorlm.initializeProject`) — any re-run of setup against an already-initialized project would silently reset the user's chosen file view back to Clean, which is precisely the outcome this doc's acceptance criteria rules out ("the update must not silently change their view").

Fix: removed the redundant/harmful `setProjectFileVisibility(workspace, "clean")` call from `extension.ts`; the correct logic already lived inside `initializeProject` and needed no duplicate caller-side decision. Full test suite passes (106 passing, 1 unrelated skip) after the change.
