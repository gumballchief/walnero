// The background scan that keeps a closed wallet caught up with the feed (the engine's `catchup`, run on Chrome's timer and
// again when the popup opens), and the rule it shares with unlocking: only one scan writes the scan progress at a time.
// The engine (entrypoints/offscreen/main.ts) supplies the real scanner; tests (unit/catchup.test.ts) supply stand-ins.

export interface CatchupDeps<S extends { state: { cursor: number; hits: unknown[] } }, M extends { from: number }, R extends object> {
  /** A wallet is unlocked, and it runs its own scan. */
  isOpen(): boolean;
  allThreads(): number;
  quietThreads: number;
  loadScanner(): Promise<S | null>;
  readManifest(): Promise<M>;
  advance(scanner: S, manifest: M, threads: number, signal: AbortSignal): Promise<R>;
  /** The feed failed its check against the chain. */
  isRejection(error: unknown): error is Error;
}

export function backgroundCatchup<S extends { state: { cursor: number; hits: unknown[] } }, M extends { from: number }, R extends object>(deps: CatchupDeps<S, M, R>) {
  let running: AbortController | null = null;
  let runningThreads = 0;
  let done: Promise<unknown> = Promise.resolve();

  return {
    // A quiet scan makes way, because someone is waiting now. One already running flat out just gets to finish.
    async outOfTheWay() {
      if (running && runningThreads < deps.allThreads()) running.abort();
      await done;
    },

    // Called while the wallet is closed, so a long gap never builds up. On Chrome's timer it stays quiet on two threads. When the
    // popup opens someone is about to need it, so it uses everything and is often done before the password is typed.
    async catchup({ eager }: { eager?: boolean } = {}) {
      if (deps.isOpen()) return { skipped: 'open' };
      const threads = eager ? deps.allThreads() : deps.quietThreads;
      // Another call may take the slot while this one waits for a quiet scan to stop, so check again after each wait.
      while (running) {
        if (!eager || runningThreads >= threads) return { skipped: 'already running' };
        running.abort();
        await done;
      }
      // The slot is taken now, before anything is awaited: a second call arriving while this one loads the scanner sees it.
      const controller = new AbortController();
      running = controller;
      runningThreads = threads;
      const job = (async () => {
        const scanner = await deps.loadScanner();
        if (!scanner) return { skipped: 'no wallet' };
        const manifest = await deps.readManifest();
        if (scanner.state.cursor + 1 < manifest.from) return { skipped: 'older than the feed' };
        if (deps.isOpen()) return { skipped: 'open' };
        if (controller.signal.aborted) return { skipped: 'made way' };
        const started = Date.now();
        try {
          const stats = await deps.advance(scanner, manifest, threads, controller.signal);
          return { ...stats, cursor: scanner.state.cursor, hits: scanner.state.hits.length, seconds: (Date.now() - started) / 1000 };
        } catch (error) {
          // A feed that fails its check gets nothing recorded. The next unlock finds out the same way and takes the long route.
          if (deps.isRejection(error)) return { rejected: error.message, cursor: scanner.state.cursor };
          throw error;
        }
      })();
      done = job.catch(() => {}).finally(() => { if (running === controller) running = null; });
      return job;
    },
  };
}
