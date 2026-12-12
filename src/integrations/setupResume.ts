export type SetupResumeResult = "opened" | "none" | "blocked" | "retry";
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
  onRetryExhausted?: () => void;
  retryDelays?: readonly number[];
}): { start(): Promise<SetupResumeResult>; dispose(): void } {
  let listeners: Disposable[] = [];
  let running: Promise<SetupResumeResult> | undefined;
  let rerun = false;
  let stopped = false;
  const delays = options.retryDelays ?? [1_000, 3_000, 8_000];
  let retry = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => { stopped = true; clearTimeout(timer); for (const listener of listeners) listener.dispose(); listeners = []; };
  const run = (): Promise<SetupResumeResult> => {
    if (running) { rerun = true; return running; }
    clearTimeout(timer);
    running = (async () => {
      let result: SetupResumeResult = "blocked";
      try {
        do {
          rerun = false;
          result = await options.attempt();
        } while ((result === "blocked" || result === "retry") && rerun && !stopped);
        if (result === "retry" && !stopped) {
          if (retry < delays.length) {
            timer = setTimeout(signal, delays[retry++]);
            timer.unref?.();
          } else {
            options.onRetryExhausted?.();
            return "blocked";
          }
        } else if (result !== "blocked") stop();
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
