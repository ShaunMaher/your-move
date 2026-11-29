/**
 * The build's version, as the service worker knows it (07 §4, alpha A28): the hash of everything
 * the build precached, which names the shell this page was loaded from. Feedback sends it as
 * `appVersion` (05 §Feedback). Only the worker controlling the page is asked, and only for so
 * long; with none (a development build, a first visit before it claims the page) there is none.
 */

/** What the server accepts as `appVersion`; the worker's answer is 12 hex characters. */
const VERSION = /^[A-Za-z0-9._+-]{1,32}$/u;

/** How long the worker has to answer. */
const WAIT_MS = 1000;

/**
 * Asks the controlling worker for its build version. `container` is `navigator.serviceWorker`, or
 * null where service workers aren't supported; a parameter so tests can fake it.
 */
export function buildVersion(
  container: Pick<ServiceWorkerContainer, "controller"> | null = "serviceWorker" in navigator
    ? navigator.serviceWorker
    : null,
  waitMs: number = WAIT_MS,
): Promise<string | undefined> {
  const worker = container === null ? null : container.controller;
  if (worker === null) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const done = (version: string | undefined) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(version);
    };
    const timer = setTimeout(() => {
      done(undefined);
    }, waitMs);
    channel.port1.onmessage = (event: MessageEvent) => {
      const data: unknown = event.data;
      done(typeof data === "string" && VERSION.test(data) ? data : undefined);
    };
    try {
      worker.postMessage("VERSION", [channel.port2]);
    } catch {
      done(undefined);
    }
  });
}
