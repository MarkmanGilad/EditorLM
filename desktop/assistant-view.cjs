'use strict';

// Observe only the selected built-in sidebar view and its layout flag.
// Both the native provider and the interactive UI must finish initializing.
module.exports = function assistantViews(timeout = 60000) {
  const views = new Map();
  function host(id) {
    if (id === 'chatgpt.sidebarView' || id === 'chatgpt.sidebarSecondaryView') return 'codex';
    if (id === 'claudeVSCodeSidebar' || id === 'claudeVSCodeSidebarSecondary') return 'claude-code';
  }
  // When a folder becomes trusted the workbench submits onStartupFinished
  // again for newly registered extensions, bypassing the extension host hook.
  function selected(id, selection = globalThis.vscode?.process?.env?.EDITORLM_DESKTOP_SELECTED_AGENTS,
                    platform = globalThis.vscode?.process?.platform) {
    if (!selection) return true;
    if (id === 'openai.codex-audio' && platform === 'darwin') return false;
    if (id === 'openai.codex-audio') id = 'openai.chatgpt';
    if (id !== 'openai.chatgpt' && id !== 'anthropic.claude-code' && id !== 'github.copilot-chat') return true;
    return selection.split(',').includes(id);
  }
  // A previous session may have left an assistant visible. Restoring that
  // container raises onView before the startup extension can open the
  // selected one. Skip only the automatic restore, never explicit opens,
  // saved layout data or other panels such as the Explorer.
  function restore(id, selection, env = globalThis.vscode?.process?.env) {
    let required;
    switch (id) {
      case 'workbench.view.extension.codexViewContainer':
      case 'workbench.view.extension.codexSecondaryViewContainer':
        required = 'openai.chatgpt'; break;
      case 'workbench.view.extension.claude-sidebar':
      case 'workbench.view.extension.claude-sessions-sidebar':
      case 'workbench.view.extension.claude-sidebar-secondary':
        required = 'anthropic.claude-code'; break;
      case 'workbench.panel.chat':
        required = 'github.copilot-chat'; break;
      default: return true;
    }
    // Restoring the native chat on a new profile eagerly starts Copilot's
    // edits agent, even when the user is waiting for Codex or Claude. Only
    // prioritize the initial chat here. The project can still choose another
    // provider explicitly once its own settings and trust are available.
    const first = env?.EDITORLM_DESKTOP_WAIT_CHAT === '1' && env.EDITORLM_DESKTOP_FIRST_AGENT;
    if (first && first !== required && ['openai.chatgpt','anthropic.claude-code','github.copilot-chat'].includes(first)
        && selected(first, selection)) return false;
    return selected(required, selection);
  }
  const pending = new Set();
  function check() { for (const probe of pending) probe(); }
  function watch(panel, webview, observe) {
    const id = panel.id;
    if (!host(id)) return;
    const row = {panel, resolved:false, interactive:false};
    views.set(id, row);
    const layout = observe(reader => {
      row.interactive = reader.readObservable(webview.intrinsicContentSize)?.editorlmInteractive === true;
      check();
    });
    const visibility = panel.onDidChangeBodyVisibility(check);
    const disposed = panel.onDispose(() => {
      visibility.dispose(); layout.dispose(); disposed.dispose();
      if (views.get(id) === row) views.delete(id);
    });
    return () => { row.resolved = true; check(); };
  }
  async function wait(provider) {
    if (provider !== 'codex' && provider !== 'claude-code') return false;
    return new Promise(resolve => {
      const finish = ready => { clearTimeout(timer); pending.delete(probe); resolve(ready); };
      const probe = () => {
        for (const [id, view] of views) {
          if (host(id) === provider && view.resolved && view.interactive && view.panel.isBodyVisible()) return finish(true);
        }
      };
      const timer = setTimeout(() => finish(false), timeout);
      pending.add(probe);
      probe();
    });
  }
  return {watch, wait, host, restore, selected};
};
