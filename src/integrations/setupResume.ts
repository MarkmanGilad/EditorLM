export type SetupResumeResult = "opened" | "none" | "blocked";
interface Disposable { dispose(): unknown }

/**
 * Resume a saved setup once its preconditions (Trust, active account, consent)
 * hold. Readiness listeners are registered before the first check, and an
 * event that arrives while a check is running schedules one more check, so a
 * readiness change can never fall between a failed check and the subscription.
 * Stops after the setup opened, nothing is pending, or an error was reported.
 */
export function createSetupResume(options: {
  attempt: () => Promise<SetupResumeResult>;
  subscribe: (signal: () => void) => Disposable[];
  onError: (error: unknown) => void;
}): { start(): Promise<SetupResumeResult>; dispose(): void } {
  let listeners: Disposable[] = [];
  let running: Promise<SetupResumeResult> | undefined;
  let rerun = false;
  let stopped = false;
  const stop = () => { stopped = true; for (const listener of listeners) listener.dispose(); listeners = []; };
  const run = (): Promise<SetupResumeResult> => {
    if (running) { rerun = true; return running; }
    running = (async () => {
      let result: SetupResumeResult = "blocked";
      try {
        do {
          rerun = false;
          result = await options.attempt();
        } while (result === "blocked" && rerun && !stopped);
        if (result !== "blocked") stop();
        return result;
      } catch (error) {
        stop();
        options.onError(error);
        return "none";
      } finally { running = undefined; }
    })();
    return running;
  };
  const signal = () => { if (!stopped) void run(); };
  return {
    start() {
      if (stopped) return Promise.resolve("none");
      if (!listeners.length) listeners = options.subscribe(signal);
      return run();
    },
    dispose: stop,
  };
}
