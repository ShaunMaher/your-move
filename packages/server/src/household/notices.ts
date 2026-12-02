/**
 * The household notices' own instance-wide day cap (docs/spec/08-security.md §4.2,
 * `HOUSEHOLD_NOTICE_EMAILS_GLOBAL_DAY`): the notices to a managing adult that a device was paired
 * to a profile in their household (A34) or that a child profile was deleted (06 §9.3, §9.4). Only
 * these count here, so filling the sign-in cap can't silence them; over it a notice is skipped,
 * since it only informs, and the crossing alerts once per UTC day.
 */
import { alertOncePerWindow, checkLimits } from "../auth/limits.js";
import type { Platform } from "../platform.js";

/** Counts one household notice and says whether it may be sent. */
export async function takeHouseholdNoticeRoom(
  platform: Pick<Platform, "repos" | "config" | "log">,
  now: number,
): Promise<boolean> {
  const [cap] = await checkLimits(platform.repos, platform.config, now, [
    { name: "HOUSEHOLD_NOTICE_EMAILS_GLOBAL_DAY", key: "all", amount: 1 },
  ]);
  if (cap?.exceeded !== true) return true;
  await alertOncePerWindow(platform.repos, platform.log, "HOUSEHOLD_NOTICE_EMAILS_GLOBAL_DAY", now);
  return false;
}
