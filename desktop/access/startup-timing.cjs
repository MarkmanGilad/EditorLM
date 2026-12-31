'use strict';

// Elapsed milliseconds from installer handoff (process = engine start)
// or from Windows process creation when available for ordinary launches. No wall clock,
// paths, arguments, project/account data or payloads sent to diagnostics.
const phases = new Set([
  'gate', 'screen', 'checking', 'authorized', 'componentDownload', 'componentFiles',
  'components', 'agentPlan', 'agentDownload', 'agentFiles', 'agents', 'editor',
  'core', 'chat', 'interaction', 'incompleteCatalog', 'delayed', 'failed', 'ready'
]);

function startupTiming(write, now = () => Math.round(process.uptime() * 1000), launch, wall = Date.now,
    created = () => process.getCreationTime?.()) {
  const ms = Object.create(null);
  // Anchor once, then use only the monotonic clock. A first cold executable
  // can take several seconds to reach the point at which Node starts its clock.
  let offset = 0;
  if (typeof launch === 'string' && /^\d{13}$/.test(launch)) {
    const elapsed = wall() - Number(launch);
    const before = elapsed - now();
    if (before >= -250 && elapsed >= 0 && elapsed <= 180000) ms.process = offset = Math.max(0, before);
  }
  if (!('process' in ms)) {
    // Electron can see the cost of loading a cold executable before Node
    // starts. This local clock is never an instruction to foreground a window.
    try {
      const start = created();
      if (Number.isFinite(start) && start > 0) {
        const elapsed = Math.round(wall() - start);
        if (elapsed >= 0 && elapsed <= 180000) {
          const before = elapsed - now();
          if (before >= -250) ms.engine = offset = Math.max(0, before);
        }
      }
    } catch { /* Native timing is optional. Keep the monotonic fallback. */ }
  }
  let owner = false, saving = Promise.resolve();
  function mark(phase) {
    if (!phases.has(phase) || phase in ms || ('ready' in ms && phase !== 'core')) return saving;
    ms[phase] = offset + now();
    if (owner && (['delayed','failed','incompleteCatalog','ready'].includes(phase) ||
        phase === 'core' && 'ready' in ms)) {
      const sample = {...ms};
      // Never delay a chat, activation, or error recovery for a log write.
      saving = saving.then(() => write(sample)).catch(() => {});
    }
    return saving;
  }
  mark('gate');
  return {mark, fromSetup:'process' in ms, own() { owner = true; }};
}

module.exports = {startupTiming};
