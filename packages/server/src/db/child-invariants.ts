/**
 * 04 invariant 8 (child profiles, docs/spec/06-auth.md §9) as SQL over a whole database, so tests
 * on either driver can check that nothing they did left a child where it must never be. Each check
 * names the rows that break it. Two parts of the invariant need more than the database holds and
 * are checked where they are written (alpha A36): whether a game's type could seat a child when it
 * was created, and whether each pair seated with a child was allowed when the later was seated.
 * A child has no OTP challenges because it has no address (the second check).
 *
 * Test support: exported from `@your-move/server/testing`, never used by a runtime.
 */

/** Runs one SQL statement on the database under test and returns its rows. */
type Sql = (statement: string) => Promise<Record<string, unknown>[]>;

/** Each check selects the ids (`id`) of the rows that break it. */
const CHECKS: readonly { readonly rule: string; readonly sql: string }[] = [
  {
    rule: "a child's managing adult is a human",
    sql: `SELECT c.id FROM users c LEFT JOIN users a ON a.id = c.owner_user_id
          WHERE c.kind = 'child' AND (a.id IS NULL OR a.kind <> 'human')`,
  },
  {
    rule: "a child has no address and confirms no age",
    sql: `SELECT id FROM users WHERE kind = 'child' AND (email IS NOT NULL OR email_id IS NOT NULL
          OR age_attested_at IS NOT NULL OR age_attested_min_age IS NOT NULL
          OR adult_attested_at IS NOT NULL OR adult_attested_age IS NOT NULL)`,
  },
  {
    rule: "a child holds no API token",
    sql: `SELECT t.id FROM api_tokens t JOIN users c ON c.id IN (t.user_id, t.created_by)
          WHERE c.kind = 'child'`,
  },
  {
    rule: "a child owns no account",
    sql: `SELECT u.id FROM users u JOIN users c ON c.id = u.owner_user_id WHERE c.kind = 'child'`,
  },
  {
    rule: "a child sends no feedback",
    sql: `SELECT f.id FROM feedback f JOIN users c ON c.id = f.user_id WHERE c.kind = 'child'`,
  },
  {
    rule: "a child uploads no word list",
    sql: `SELECT d.id FROM dictionaries d JOIN users c ON c.id = d.owner_id WHERE c.kind = 'child'`,
  },
  {
    rule: "a child has no past opponents",
    sql: `SELECT c.id FROM past_opponents p JOIN users c ON c.id IN (p.user_id, p.other_id)
          WHERE c.kind = 'child'`,
  },
  {
    rule: "a child holds no household link",
    sql: `SELECT c.id FROM household_links l JOIN users c ON c.id IN (l.user_a, l.user_b)
          WHERE c.kind = 'child'`,
  },
  {
    rule: "a child sends or receives no household request",
    sql: `SELECT r.id FROM household_requests r JOIN users c
          ON c.id IN (r.requester_id, r.target_user_id) WHERE c.kind = 'child'`,
  },
  {
    rule: "a child's seat was picked by id",
    sql: `SELECT gp.id FROM game_players gp JOIN users c ON c.id = gp.user_id
          WHERE c.kind = 'child' AND (gp.invite_email IS NOT NULL
          OR gp.joined_via IN ('added', 'join_link', 'email_invite'))`,
  },
  {
    rule: "a game with a child has no typed address, join link, AI seat or AI assistance",
    sql: `SELECT DISTINCT g.id FROM games g
          JOIN game_players gp ON gp.game_id = g.id
          JOIN users c ON c.id = gp.user_id AND c.kind = 'child'
          WHERE g.ai_assistance = 'allowed'
          OR EXISTS (SELECT 1 FROM join_links j WHERE j.game_id = g.id)
          OR EXISTS (SELECT 1 FROM invites i WHERE i.game_id = g.id)
          OR EXISTS (SELECT 1 FROM game_players o LEFT JOIN users u ON u.id = o.user_id
                     WHERE o.game_id = g.id AND (o.invite_email IS NOT NULL
                     OR o.joined_via IN ('email_invite', 'join_link') OR u.kind = 'agent'))`,
  },
  {
    rule: "a child is let through a link only by its managing adult, while the link exists",
    sql: `SELECT h.child_id AS id FROM household_link_children h
          LEFT JOIN users c ON c.id = h.child_id
          WHERE c.kind IS NOT 'child' OR NOT EXISTS (SELECT 1 FROM household_links l
            WHERE l.user_a = min(c.owner_user_id, h.other_user_id)
            AND l.user_b = max(c.owner_user_id, h.other_user_id))`,
  },
];

/** Every row that breaks 04 invariant 8, as `<rule>: <id>`; empty when it holds. */
export async function childInvariantViolations(sql: Sql): Promise<string[]> {
  const violations: string[] = [];
  for (const check of CHECKS) {
    for (const row of await sql(check.sql)) {
      violations.push(`${check.rule}: ${String(row["id"])}`);
    }
  }
  return violations;
}
