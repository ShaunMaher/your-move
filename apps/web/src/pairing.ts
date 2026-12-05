/**
 * Signing this device in to a child profile with a pairing code (06 §9.4, 07 §1; alpha A34), for
 * `/pair` and Household's **Use this device**: the server ends the device's earlier session, so
 * everything the client kept about that person goes (06 §4). The app tells the other tabs once it
 * has taken the child's account (a tab hears its own announcements too).
 */
import type { ApiClient } from "@your-move/api-client";

import { type Me, type Outcome, loadSession, pairDevice } from "./auth-api.js";
import { clearClientState } from "./session-sync.js";

/** A pairing code as an adult reads it out: two groups of five (07 §1). */
export function groupedPairingCode(code: string): string {
  return `${code.slice(0, 5)} ${code.slice(5)}`;
}

/**
 * Redeems `code` on this device. Paired, it answers the child's account, or null when it couldn't
 * be read back (the device is paired all the same).
 */
export async function pairThisDevice(api: ApiClient, code: string): Promise<Outcome<Me | null>> {
  const outcome = await pairDevice(api, code);
  if (!outcome.ok) return outcome;
  clearClientState();
  const session = await loadSession(api);
  return { ok: true, data: session.ok ? session.data : null };
}
