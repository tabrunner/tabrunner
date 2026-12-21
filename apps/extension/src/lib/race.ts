/**
 * Racing helpers for waits that touch a page. Stop only aborts a signal, so an
 * await the page never answers has to be raced against it to unwind the run,
 * and best-effort cleanup gets a deadline so a wedged page cannot hold the
 * run slot forever.
 */

/**
 * `work`, unless `signal` aborts first. The abandoned promise is still
 * observed, so a late rejection from the page never surfaces as unhandled.
 */
export function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * `work`'s value, or undefined once `ms` passes first. For a call that is
 * best-effort by contract (a page mark, a detach): a renderer that stopped
 * calling back must cost one deadline, not the run.
 */
export function bounded<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
