// Inlined into the pinned editor by build_gate.py. Only the automatic
// onStartupFinished pass and the passive conversation list use this delay.
// Commands, visible views, sign-in callbacks and explicit session opens are
// still handled immediately by the native activation service.
module.exports = function secondaryDelay(selected, id, choice, platform) {
  // Explicitly selected Mac profiles leave audio activation to a declared
  // dependency of Codex or a direct request, including after a profile switch.
  if (choice && platform === 'darwin' && id === 'openai.codex-audio') return -1;
  // Negative means skip this automatic trigger. Direct requests keep their
  // ordinary activation path, including adding a provider in Settings.
  if (choice && ['openai.chatgpt','openai.codex-audio','anthropic.claude-code','github.copilot-chat'].includes(id) &&
      !choice.split(',').includes(id === 'openai.codex-audio' ? 'openai.chatgpt' : id)) return -1;
  if (platform === 'darwin' || !selected || !id || id === selected) return 0;
  switch (selected) {
    case 'openai.chatgpt':
    case 'anthropic.claude-code':
    case 'github.copilot-chat':
      if (id === 'github.copilot-chat') return 6500;
      if (id === 'openai.chatgpt') return 4000;
      if (id === 'anthropic.claude-code') return selected === 'openai.chatgpt' ? 4000 : 6500;
  }
  return 0;
};
