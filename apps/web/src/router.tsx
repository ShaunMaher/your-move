/**
 * A minimal History-API router: the app has a handful of flat routes (07 §1), so a dependency
 * would cost more than these forty lines.
 */
import { type MouseEvent, type ReactNode, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
}

interface NavigateOptions {
  /** Keeps the Back button from returning to the old path. */
  readonly replace?: boolean;
  /**
   * The new history entry's state (`history.state`): what a screen is handed without putting it
   * in the URL, such as where feedback was opened from (07 §1). Plain data only.
   */
  readonly state?: unknown;
}

/** Moves to a same-origin path. */
export function navigate(path: string, options: NavigateOptions = {}): void {
  const state = options.state ?? null;
  if (options.replace === true) window.history.replaceState(state, "", path);
  else window.history.pushState(state, "", path);
  for (const listener of listeners) listener();
}

/** The current path (without query or fragment). */
export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

interface LinkProps {
  readonly to: string;
  readonly className?: string;
  /** The history entry's state on a plain click (a new tab gets none). */
  readonly state?: unknown;
  readonly children: ReactNode;
}

/** A real link (open in a new tab works) that navigates without a page load on a plain click. */
export function Link({ to, className, state, children }: LinkProps) {
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    navigate(to, state === undefined ? {} : { state });
  };
  return (
    <a href={to} className={className} onClick={onClick}>
      {children}
    </a>
  );
}
