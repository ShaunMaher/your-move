/**
 * Reading `users.settings` (04): the one place its stored JSON is parsed. Known keys only, each read
 * on its own, so one unreadable value counts as unset without taking the others with it
 * (A6-P-12); unreadable JSON counts as no settings at all.
 */
import { UserSettingsSchema } from "@your-move/shared";
import { z } from "zod";

const storedSettings = z
  .object({
    whoCanAddMe: UserSettingsSchema.shape.whoCanAddMe.optional().catch(undefined),
    emailNudges: UserSettingsSchema.shape.emailNudges.optional().catch(undefined),
    theme: UserSettingsSchema.shape.theme.optional().catch(undefined),
    /** A child profile's, written only by its managing adult (04, 06 §9.3); off unless true. */
    notifications: z.boolean().optional().catch(undefined),
  })
  .catch({});

export type StoredSettings = z.infer<typeof storedSettings>;

/** The known settings of a user's stored `settings`, each unset when missing or unreadable. */
export function readSettings(stored: string): StoredSettings {
  let parsed: unknown = {};
  try {
    parsed = JSON.parse(stored);
  } catch {
    // Unreadable settings count as unset.
  }
  return storedSettings.parse(parsed);
}
