/**
 * The feedback half of the repository contract suite (docs/spec/04-data-model.md `feedback`, alpha
 * A28): an item stored with every field as given, nothing stored for an account that is gone, and
 * the rows going with their sender's account through either deletion and the foreign key, run
 * against every adapter. The database is shared with other tests, so every check looks only at its
 * own rows.
 */
import { describe, expect, it } from "vitest";

import { address } from "./auth-contract.js";
import type { NewFeedback, Repositories } from "./repositories.js";

const T0 = Date.UTC(2026, 0, 1);

interface FeedbackTarget {
  readonly repos: Repositories;
  sql(statement: string, ...params: (string | number | null)[]): Promise<Record<string, unknown>[]>;
}

export function feedbackRepositoryContract(target: () => FeedbackTarget): void {
  const repos = (): Repositories => target().repos;
  const sql = (statement: string, ...params: (string | number | null)[]) =>
    target().sql(statement, ...params);

  async function user() {
    const id = crypto.randomUUID();
    const email = address(id);
    await repos().users.create({ id, email, createdAt: T0, updatedAt: T0 });
    return { id, email };
  }

  function item(userId: string, overrides: Partial<NewFeedback> = {}): NewFeedback {
    return {
      id: crypto.randomUUID(),
      userId,
      kind: "bug",
      text: "The board\tdoesn't\nload.",
      screen: "/g/:id",
      appVersion: "0a1b2c3d4e5f",
      userAgent: "Mozilla/5.0 (iPhone)",
      createdAt: T0,
      ...overrides,
    };
  }

  const rowsOf = (userId: string) =>
    sql(
      "SELECT id, user_id, kind, text, screen, app_version, user_agent, created_at FROM feedback WHERE user_id = ? ORDER BY created_at",
      userId,
    );

  describe("feedback (04, alpha A28)", () => {
    it("stores an item with every field as given, and nulls as nulls", async () => {
      const sender = await user();
      const full = item(sender.id);
      const bare = item(sender.id, {
        kind: "idea",
        text: "Dark mode for the board?",
        screen: null,
        appVersion: null,
        userAgent: null,
        createdAt: T0 + 1,
      });
      expect(await repos().feedback.add(full)).toBe(true);
      expect(await repos().feedback.add(bare)).toBe(true);
      expect(await rowsOf(sender.id)).toEqual([
        {
          id: full.id,
          user_id: sender.id,
          kind: "bug",
          text: "The board\tdoesn't\nload.",
          screen: "/g/:id",
          app_version: "0a1b2c3d4e5f",
          user_agent: "Mozilla/5.0 (iPhone)",
          created_at: T0,
        },
        {
          id: bare.id,
          user_id: sender.id,
          kind: "idea",
          text: "Dark mode for the board?",
          screen: null,
          app_version: null,
          user_agent: null,
          created_at: T0 + 1,
        },
      ]);
    });

    it("stores nothing, and doesn't fail, for an account that no longer exists", async () => {
      const gone = crypto.randomUUID();
      expect(await repos().feedback.add(item(gone))).toBe(false);
      expect(await rowsOf(gone)).toEqual([]);
    });

    it("account deletion removes the sender's feedback and no one else's", async () => {
      const [sender, other] = [await user(), await user()];
      await repos().feedback.add(item(sender.id));
      await repos().feedback.add(item(other.id));
      await repos().users.deleteAccount(sender, {
        userId: sender.id,
        type: "account_deleted",
        ipHash: null,
        createdAt: T0,
      });
      expect(await rowsOf(sender.id)).toEqual([]);
      expect(await rowsOf(other.id)).toHaveLength(1);
    });

    it("the under-age exit's short deletion removes it too", async () => {
      const sender = await user();
      await repos().feedback.add(item(sender.id));
      expect(
        await repos().users.underAgeDelete(
          { ...sender, emailId: `email-id-${sender.id}` },
          { ipHash: null, createdAt: T0 },
        ),
      ).toBe(true);
      expect(await rowsOf(sender.id)).toEqual([]);
    });

    it("the foreign key cascades when a users row goes by any other path", async () => {
      const sender = await user();
      await repos().feedback.add(item(sender.id));
      await sql("DELETE FROM users WHERE id = ?", sender.id);
      expect(await rowsOf(sender.id)).toEqual([]);
    });
  });
}
