/** What the screens that change a setting or this device's notifications say when it didn't work. */
import type { PushChange } from "./push.js";

/** A setting that wasn't saved: offline, or refused. */
export function settingProblem(failure: string): string {
  return failure === "offline"
    ? "You seem to be offline. Your setting wasn't saved. Try again."
    : "Your setting wasn't saved. Please try again.";
}

/** Turning notifications on or off on this device that didn't work. */
export const PUSH_PROBLEMS: Partial<Record<PushChange, string>> = {
  offline: "You seem to be offline. Notifications weren't changed. Try again.",
  failed: "Notifications couldn't be changed on this device. Please try again.",
};
