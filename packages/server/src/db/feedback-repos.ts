/**
 * The feedback repository (docs/spec/04-data-model.md `feedback`, alpha A28): insert only, since
 * nothing in the core reads feedback back. Written once over the shared schema and run by either
 * adapter's {@link Database}. The rows go with their sender's account (04 §Account deletion).
 */
import { sql } from "drizzle-orm";

import type { Database } from "./database.js";
import { guardedInsert } from "./queries/transition.js";
import type { FeedbackRepo } from "./repositories.js";
import { feedback, users } from "./schema.js";

export function feedbackRepo(db: Database): FeedbackRepo {
  return {
    async add(item) {
      // Guarded on the account in the same statement: a deletion that got there first leaves
      // nothing to insert, rather than a foreign-key failure.
      const account = sql`EXISTS (SELECT 1 FROM ${users} WHERE ${users.id} = ${item.userId})`;
      const rows = await guardedInsert(db, feedback, item, account).returning({ id: feedback.id });
      return rows.length === 1;
    },
  };
}
