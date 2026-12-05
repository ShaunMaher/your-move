/**
 * Child mode (07 §1, 06 §9.8; alpha A34): whether the signed-in account is a child profile, and
 * its managing adult's name, for the screens that change for a child (the notice, no feedback, no
 * notification offer, no turn reminder, a reduced Settings). The app provides it from `GET
 * /api/v1/me`; outside a child's session it is null.
 */
import { createContext, useContext } from "react";

import type { Me } from "./auth-api.js";

export interface ChildMode {
  /** The managing adult's display name, or null when the server gave none. */
  readonly adultName: string | null;
}

const ChildModeContext = createContext<ChildMode | null>(null);

export const ChildModeProvider = ChildModeContext.Provider;

/** The child mode of an account: null for anyone but a child profile. */
export function childModeOf(me: Me | null): ChildMode | null {
  if (me?.kind !== "child") return null;
  const name = me.adultName?.trim() ?? "";
  return { adultName: name === "" ? null : name };
}

/** The current child mode: null unless a child profile is signed in. */
export function useChildMode(): ChildMode | null {
  return useContext(ChildModeContext);
}

/**
 * The adult as a sentence names them: their name, or a stand-in when the server gave none (it
 * always does for a live child), capitalised only where a sentence starts with it.
 */
export function adultCalled(adultName: string | null, sentenceStart = false): string {
  if (adultName !== null) return adultName;
  return sentenceStart ? "Your grown-up" : "your grown-up";
}

/**
 * What the child is told (06 §9.8): at pairing and, as a short line with a link to this, on the
 * game list, lobby, game menu and finished screen. LEGAL: pending (Q20j, replaced in A37).
 */
export function childNotice(adultName: string | null): string {
  const adult = adultCalled(adultName);
  return `${adultCalled(adultName, true)} set this up for you. They can see which games you play and who you play with. You can only play with people ${adult} picked. If something feels wrong, tell ${adult}.`;
}

/** The short line the screens carry (07 §1). LEGAL: pending. */
export function childNoticeLine(adultName: string | null): string {
  return `${adultCalled(adultName, true)} set this up for you.`;
}
