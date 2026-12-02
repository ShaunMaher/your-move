/**
 * The child-profile half of the repository contract suite (docs/spec/04-data-model.md, 06 §9,
 * alpha A32): what migration 0004_child_profiles adds, run against every adapter. A child profile
 * is a `users` row of kind `child` with its managing adult; the new tables keep their keys,
 * checks and cascades; and 04 invariant 8's checks see every kind of row that breaks it. No
 * repository writes the new tables until A33–A35, so tests arrange their rows in SQL. The database
 * is shared with other tests, so every check looks only at its own rows.
 */
import { describe, expect, it } from "vitest";

import { address } from "./auth-contract.js";
import { childInvariantViolations } from "./child-invariants.js";
import type { Repositories } from "./repositories.js";

const T0 = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;

interface ChildTarget {
  readonly repos: Repositories;
  sql(statement: string, ...params: (string | number | null)[]): Promise<Record<string, unknown>[]>;
}

export function childRepositoryContract(target: () => ChildTarget): void {
  const repos = (): Repositories => target().repos;
  // Async, so a refused statement is a rejected promise on every driver.
  const sql = async (statement: string, ...params: (string | number | null)[]) =>
    target().sql(statement, ...params);

  /** An onboarded, adult-confirmed human. */
  async function adult(): Promise<string> {
    const id = crypto.randomUUID();
    await repos().users.create({
      id,
      email: address(id),
      displayName: "Sam",
      ageAttestedAt: T0,
      ageAttestedMinAge: 13,
      adultAttestedAt: T0,
      adultAttestedAge: 18,
      onboardedAt: T0,
      createdAt: T0,
      updatedAt: T0,
    });
    return id;
  }

  /** A child profile of `managedBy`, created onboarded (06 §9.3). */
  async function child(managedBy: string): Promise<string> {
    const id = crypto.randomUUID();
    await repos().users.create({
      id,
      kind: "child",
      ownerUserId: managedBy,
      displayName: "Leo",
      childConsentAt: T0,
      childConsentVersion: "1",
      onboardedAt: T0,
      createdAt: T0,
      updatedAt: T0,
    });
    return id;
  }

  const link = (a: string, b: string) =>
    sql(
      "INSERT INTO household_links (user_a, user_b, created_at) VALUES (?, ?, ?)",
      a < b ? a : b,
      a < b ? b : a,
      T0,
    );

  const letThrough = (childId: string, otherUserId: string) =>
    sql(
      "INSERT INTO household_link_children (child_id, other_user_id, created_at) VALUES (?, ?, ?)",
      childId,
      otherUserId,
      T0,
    );

  const request = (
    requesterId: string,
    target: { userId?: string; emailHash?: string },
    id = crypto.randomUUID(),
  ) =>
    sql(
      "INSERT INTO household_requests (id, requester_id, target_user_id, target_email_hash, invite_email, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id,
      requesterId,
      target.userId ?? null,
      target.emailHash ?? null,
      target.emailHash === undefined ? null : "kim@example.org",
      T0,
      T0 + 14 * DAY,
    );

  const count = async (statement: string, ...params: (string | number | null)[]) =>
    Number((await sql(statement, ...params))[0]?.["n"]);

  const deleteUser = (id: string) => sql("DELETE FROM users WHERE id = ?", id);

  /** The violations naming any of `ids`. */
  const violationsOf = async (...ids: string[]) =>
    (await childInvariantViolations((statement) => sql(statement))).filter((violation) =>
      ids.some((id) => violation.endsWith(`: ${id}`)),
    );

  describe("child profiles (04, 06 §9, alpha A32)", () => {
    it("stores a child profile with its managing adult, and the new columns start empty", async () => {
      const sam = await adult();
      const leo = await child(sam);
      expect(await repos().users.findById(leo)).toMatchObject({
        kind: "child",
        ownerUserId: sam,
        email: null,
        emailId: null,
        ageAttestedMinAge: null,
        adultAttestedAt: null,
        adultAttestedAge: null,
        childConsentAt: T0,
        childConsentVersion: "1",
        onboardedAt: T0,
      });
      const other = crypto.randomUUID();
      await repos().users.create({ id: other, email: address(other), createdAt: 0, updatedAt: 0 });
      expect(await repos().users.findById(other)).toMatchObject({
        kind: "human",
        adultAttestedAt: null,
        adultAttestedAge: null,
        childConsentAt: null,
        childConsentVersion: null,
      });
    });

    it("says who manages a child profile, whatever else they own", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const kim = await adult();
      // An AI account is not a child profile (02 §9.2).
      await repos().users.create({
        id: crypto.randomUUID(),
        kind: "agent",
        ownerUserId: kim,
        displayName: "Bot",
        createdAt: T0,
        updatedAt: T0,
      });
      expect(await repos().users.managesChildren(sam)).toBe(true);
      expect(await repos().users.managesChildren(kim)).toBe(false);
      expect(await repos().users.managesChildren(leo)).toBe(false);
      await deleteUser(leo);
      expect(await repos().users.managesChildren(sam)).toBe(false);
    });

    it("records an adult confirmation with the other account answers", async () => {
      const id = crypto.randomUUID();
      await repos().users.create({ id, email: address(id), createdAt: T0, updatedAt: T0 });
      await repos().users.saveOnboarding(
        id,
        { adultAttestedAt: T0 + 1, adultAttestedAge: 21, updatedAt: T0 + 1 },
        { at: T0 + 1, minAge: 13 },
      );
      expect(await repos().users.findById(id)).toMatchObject({
        adultAttestedAt: T0 + 1,
        adultAttestedAge: 21,
      });
    });

    it("gives a new session no household step-up window", async () => {
      const sam = await adult();
      const tokenHash = crypto.randomUUID();
      await repos().sessions.create({
        id: crypto.randomUUID(),
        userId: sam,
        tokenHash,
        createdAt: T0,
        lastSeenAt: T0,
        expiresAt: T0 + DAY,
        userAgent: null,
      });
      expect((await repos().sessions.findByTokenHash(tokenHash))?.session).toMatchObject({
        householdStepUpUntil: null,
      });
    });

    it("keeps one pairing code per child with a unique hash, gone with the child or its adult", async () => {
      const sam = await adult();
      const [leo, mia] = [await child(sam), await child(sam)];
      const code = (childId: string, hash: string, createdBy = sam) =>
        sql(
          "INSERT INTO pairing_codes (child_id, code_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
          childId,
          hash,
          createdBy,
          T0,
          T0 + 600_000,
        );
      const [leoHash, miaHash] = [crypto.randomUUID(), crypto.randomUUID()];
      await code(leo, leoHash);
      await expect(code(leo, crypto.randomUUID())).rejects.toThrow();
      await expect(code(mia, leoHash)).rejects.toThrow();
      await code(mia, miaHash);
      const codes = () =>
        count("SELECT count(*) AS n FROM pairing_codes WHERE child_id IN (?, ?)", leo, mia);
      expect(await codes()).toBe(2);
      await deleteUser(leo);
      expect(await codes()).toBe(1);
      await deleteUser(sam);
      expect(await codes()).toBe(0);
    });

    it("deletes a pairing code with the account that made it, on its own (A32-P-5)", async () => {
      // Made by someone other than the child's adult, so only created_by's cascade can remove it.
      const [sam, kim] = [await adult(), await adult()];
      const leo = await child(sam);
      await sql(
        "INSERT INTO pairing_codes (child_id, code_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
        leo,
        crypto.randomUUID(),
        kim,
        T0,
        T0 + 600_000,
      );
      await deleteUser(kim);
      expect(await count("SELECT count(*) AS n FROM pairing_codes WHERE child_id = ?", leo)).toBe(
        0,
      );
      expect(await count("SELECT count(*) AS n FROM users WHERE id = ?", leo)).toBe(1);
    });

    it("keeps one household link per pair, smaller id first, gone with either adult", async () => {
      const [a, b] = [await adult(), await adult()].sort();
      if (a === undefined || b === undefined) throw new Error("two adults");
      await expect(
        sql("INSERT INTO household_links (user_a, user_b, created_at) VALUES (?, ?, ?)", b, a, T0),
      ).rejects.toThrow();
      await link(a, b);
      await expect(link(a, b)).rejects.toThrow();
      const links = () =>
        count("SELECT count(*) AS n FROM household_links WHERE user_a = ? AND user_b = ?", a, b);
      expect(await links()).toBe(1);
      await deleteUser(b);
      expect(await links()).toBe(0);
      // And from the other end: the smaller id's account (A32-P-5).
      const [c, d] = [await adult(), await adult()].sort();
      if (c === undefined || d === undefined) throw new Error("two adults");
      await link(c, d);
      await deleteUser(c);
      expect(
        await count(
          "SELECT count(*) AS n FROM household_links WHERE user_a = ? AND user_b = ?",
          c,
          d,
        ),
      ).toBe(0);
    });

    it("lets a child through a link once, and the row goes with the child or the other adult", async () => {
      const [sam, kim] = [await adult(), await adult()];
      const [leo, mia] = [await child(sam), await child(sam)];
      await link(sam, kim);
      await letThrough(leo, kim);
      await letThrough(mia, kim);
      await expect(letThrough(leo, kim)).rejects.toThrow();
      const rows = () =>
        count("SELECT count(*) AS n FROM household_link_children WHERE other_user_id = ?", kim);
      expect(await rows()).toBe(2);
      await deleteUser(mia);
      expect(await rows()).toBe(1);
      await deleteUser(kim);
      expect(await rows()).toBe(0);
    });

    it("keys a household request by what was typed or picked, never by whom it reaches (Q3)", async () => {
      const [sam, kim] = [await adult(), await adult()];
      const typed = crypto.randomUUID();
      // A typed address, once per requester; another address reaching the same person is another.
      await request(sam, { emailHash: typed, userId: kim });
      await expect(request(sam, { emailHash: typed })).rejects.toThrow();
      await request(sam, { emailHash: crypto.randomUUID(), userId: kim });
      // A pick, once per requester, beside the typed requests that reached the same person.
      await request(sam, { userId: kim });
      await expect(request(sam, { userId: kim })).rejects.toThrow();
      // The other way round is another requester's.
      await request(kim, { userId: sam });
      await request(kim, { emailHash: typed });
      expect(
        await count("SELECT count(*) AS n FROM household_requests WHERE requester_id = ?", sam),
      ).toBe(3);
      expect(
        await sql(
          "SELECT DISTINCT delivery FROM household_requests WHERE requester_id IN (?, ?)",
          sam,
          kim,
        ),
      ).toEqual([{ delivery: "normal" }]);
    });

    it("keeps a request when its target goes, and deletes it with its requester", async () => {
      const [sam, kim] = [await adult(), await adult()];
      const id = crypto.randomUUID();
      await request(sam, { userId: kim }, id);
      await request(kim, { userId: sam });
      await deleteUser(kim);
      expect(await sql("SELECT target_user_id FROM household_requests WHERE id = ?", id)).toEqual([
        { target_user_id: null },
      ]);
      expect(
        await count("SELECT count(*) AS n FROM household_requests WHERE requester_id = ?", kim),
      ).toBe(0);
      await deleteUser(sam);
      expect(await count("SELECT count(*) AS n FROM household_requests WHERE id = ?", id)).toBe(0);
    });

    describe("04 invariant 8's checks", () => {
      /** A lobby created by `createdBy` with `players`, each row's fields as given. */
      const lobby = async (
        createdBy: string,
        players: readonly {
          readonly id?: string;
          readonly userId?: string;
          readonly inviteEmail?: string;
          readonly joinedVia?: "creator" | "added" | "invitation" | "email_invite" | "join_link";
        }[],
      ): Promise<string> => {
        const id = crypto.randomUUID();
        await repos().games.create(
          {
            id,
            gameType: "contract",
            gameVersion: 1,
            options: "{}",
            status: "lobby",
            createdBy,
            seats: 4,
            turnTimeoutDays: 3,
            seatOrder: "join",
            aiAssistance: "off",
            lastActionAt: T0,
            createdAt: T0,
            updatedAt: T0,
          },
          players.map((row) => ({
            id: crypto.randomUUID(),
            state: "invited" as const,
            joinedVia: "invitation" as const,
            ...row,
          })),
        );
        return id;
      };

      /** Each branch on its own (A32-P-5): what it takes, and which row and rule it names. */
      type Arrange = (ids: {
        readonly sam: string;
        readonly kim: string;
        readonly leo: string;
      }) => Promise<{ readonly id: string; readonly rule: string }>;
      const BRANCHES: readonly (readonly [string, Arrange])[] = [
        ...(
          ["email_id", "age_attested_at", "age_attested_min_age", "adult_attested_at"] as const
        ).map((column): readonly [string, Arrange] => [
          `a child with ${column} set`,
          async ({ leo }) => {
            await sql(`UPDATE users SET ${column} = ? WHERE id = ?`, "1", leo);
            return { id: leo, rule: "a child has no address and confirms no age" };
          },
        ]),
        [
          "a token a child created",
          async ({ sam, leo }) => {
            const id = crypto.randomUUID();
            await sql(
              "INSERT INTO api_tokens (id, user_id, created_by, name, token_hash, scopes, created_at, expires_at) VALUES (?, ?, ?, 'x', ?, '[\"read\"]', ?, ?)",
              id,
              sam,
              leo,
              crypto.randomUUID(),
              T0,
              T0 + DAY,
            );
            return { id, rule: "a child holds no API token" };
          },
        ],
        [
          "a child's own past opponent",
          async ({ kim, leo }) => {
            await sql(
              "INSERT INTO past_opponents (user_id, other_id, last_finished_at) VALUES (?, ?, ?)",
              leo,
              kim,
              T0,
            );
            return { id: leo, rule: "a child has no past opponents" };
          },
        ],
        [
          "a household request a child sent",
          async ({ kim, leo }) => {
            const id = crypto.randomUUID();
            await request(leo, { userId: kim }, id);
            return { id, rule: "a child sends or receives no household request" };
          },
        ],
        ...(["added", "email_invite"] as const).map((joinedVia): readonly [string, Arrange] => [
          `a child's seat joined_via ${joinedVia}`,
          async ({ kim, leo }) => {
            const id = crypto.randomUUID();
            await lobby(kim, [
              { userId: kim, joinedVia: "creator" },
              { id, userId: leo, joinedVia },
            ]);
            return { id, rule: "a child's seat was picked by id" };
          },
        ]),
        [
          "a child's seat with a typed address",
          async ({ kim, leo }) => {
            const id = crypto.randomUUID();
            await lobby(kim, [
              { userId: kim, joinedVia: "creator" },
              { id, userId: leo, inviteEmail: "leo@example.org" },
            ]);
            return { id, rule: "a child's seat was picked by id" };
          },
        ],
        [
          "an email invite in a game with a child",
          async ({ kim, leo }) => {
            const id = await lobby(kim, [{ userId: kim, joinedVia: "creator" }, { userId: leo }]);
            await sql(
              "INSERT INTO invites (id, game_id, inviter_id, email_hash, expires_at) VALUES (?, ?, ?, ?, ?)",
              crypto.randomUUID(),
              id,
              kim,
              crypto.randomUUID(),
              T0 + DAY,
            );
            return {
              id,
              rule: "a game with a child has no typed address, join link, AI seat or AI assistance",
            };
          },
        ],
        [
          "an email-invite seat beside a child",
          async ({ kim, leo }) => {
            const id = await lobby(kim, [
              { userId: kim, joinedVia: "creator" },
              { userId: leo },
              // A seat for an address that has no account yet.
              { joinedVia: "email_invite" },
            ]);
            return {
              id,
              rule: "a game with a child has no typed address, join link, AI seat or AI assistance",
            };
          },
        ],
      ];

      it.each(BRANCHES)("report %s", async (_what, arrange) => {
        const sam = await adult();
        const kim = await adult();
        const leo = await child(sam);
        const { id, rule } = await arrange({ sam, kim, leo });
        expect(await violationsOf(id)).toContain(`${rule}: ${id}`);
      });

      it("find nothing wrong with a household, its link and a game picked by id", async () => {
        const [sam, kim] = [await adult(), await adult()];
        const leo = await child(sam);
        await link(sam, kim);
        await letThrough(leo, kim);
        const game = crypto.randomUUID();
        await repos().games.create(
          {
            id: game,
            gameType: "contract",
            gameVersion: 1,
            options: "{}",
            status: "lobby",
            createdBy: leo,
            seats: 2,
            turnTimeoutDays: 3,
            seatOrder: "join",
            aiAssistance: "off",
            lastActionAt: T0,
            createdAt: T0,
            updatedAt: T0,
          },
          [
            { id: crypto.randomUUID(), userId: leo, state: "joined", joinedVia: "creator" },
            { id: crypto.randomUUID(), userId: kim, state: "invited", joinedVia: "invitation" },
          ],
        );
        expect(await violationsOf(sam, kim, leo, game)).toEqual([]);
      });

      it("report a child with an address, a confirmation or no adult of its own", async () => {
        const sam = await adult();
        const [withEmail, confirmed] = [await child(sam), await child(sam)];
        await sql("UPDATE users SET email = ? WHERE id = ?", address(withEmail), withEmail);
        await sql("UPDATE users SET adult_attested_age = 18 WHERE id = ?", confirmed);
        const underChild = await child(withEmail);
        expect((await violationsOf(withEmail, confirmed, underChild)).sort()).toEqual(
          [
            `a child has no address and confirms no age: ${withEmail}`,
            `a child has no address and confirms no age: ${confirmed}`,
            `a child's managing adult is a human: ${underChild}`,
            `a child owns no account: ${underChild}`,
          ].sort(),
        );
      });

      it("report a child's token, feedback, word list, past opponent, link and request", async () => {
        const [sam, kim] = [await adult(), await adult()];
        const leo = await child(sam);
        const token = crypto.randomUUID();
        await sql(
          "INSERT INTO api_tokens (id, user_id, created_by, name, token_hash, scopes, created_at, expires_at) VALUES (?, ?, ?, 'x', ?, '[\"read\"]', ?, ?)",
          token,
          leo,
          sam,
          crypto.randomUUID(),
          T0,
          T0 + DAY,
        );
        const item = crypto.randomUUID();
        await sql(
          "INSERT INTO feedback (id, user_id, kind, text, created_at) VALUES (?, ?, 'idea', 'x', ?)",
          item,
          leo,
          T0,
        );
        const list = crypto.randomUUID();
        await sql(
          "INSERT INTO dictionaries (id, kind, owner_id, name, language, alphabet, word_count, size_bytes, sha256, blob_key, created_at) VALUES (?, 'upload', ?, 'x', 'en', 'a', 1, 1, 'h', ?, ?)",
          list,
          leo,
          crypto.randomUUID(),
          T0,
        );
        await sql(
          "INSERT INTO past_opponents (user_id, other_id, last_finished_at) VALUES (?, ?, ?)",
          kim,
          leo,
          T0,
        );
        const requestId = crypto.randomUUID();
        await request(kim, { userId: leo }, requestId);
        await link(leo, kim);
        expect((await violationsOf(token, item, list, leo, requestId)).sort()).toEqual(
          [
            `a child holds no API token: ${token}`,
            `a child sends no feedback: ${item}`,
            `a child uploads no word list: ${list}`,
            `a child has no past opponents: ${leo}`,
            `a child sends or receives no household request: ${requestId}`,
            `a child holds no household link: ${leo}`,
          ].sort(),
        );
      });

      it("report a child seated by address or link, and every game with a child it can't be in", async () => {
        const [sam, kim] = [await adult(), await adult()];
        const leo = await child(sam);
        const bot = crypto.randomUUID();
        await repos().users.create({
          id: bot,
          kind: "agent",
          ownerUserId: kim,
          displayName: "Bot",
          createdAt: T0,
          updatedAt: T0,
        });
        const game = async (
          others: { userId?: string; inviteEmail?: string; joinedVia?: "invitation" }[],
          aiAssistance: "off" | "allowed" = "off",
          leoVia: "invitation" | "join_link" = "invitation",
        ) => {
          const id = crypto.randomUUID();
          const leoRow = crypto.randomUUID();
          await repos().games.create(
            {
              id,
              gameType: "contract",
              gameVersion: 1,
              options: "{}",
              status: "lobby",
              createdBy: kim,
              seats: 3,
              turnTimeoutDays: 3,
              seatOrder: "join",
              aiAssistance,
              lastActionAt: T0,
              createdAt: T0,
              updatedAt: T0,
            },
            [
              { id: crypto.randomUUID(), userId: kim, state: "joined", joinedVia: "creator" },
              { id: leoRow, userId: leo, state: "invited", joinedVia: leoVia },
              ...others.map((row) => ({
                id: crypto.randomUUID(),
                state: "invited" as const,
                joinedVia: "invitation" as const,
                ...row,
              })),
            ],
          );
          return { id, leoRow };
        };
        const fine = await game([]);
        const assisted = await game([], "allowed");
        const typed = await game([{ inviteEmail: "pat@example.org" }]);
        const withBot = await game([{ userId: bot }]);
        const linked = await game([]);
        await sql(
          "INSERT INTO join_links (game_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)",
          linked.id,
          crypto.randomUUID(),
          T0,
          T0 + DAY,
        );
        const joiner = await game([], "off", "join_link");
        const rule =
          "a game with a child has no typed address, join link, AI seat or AI assistance";
        expect(
          (
            await violationsOf(
              fine.id,
              assisted.id,
              typed.id,
              withBot.id,
              linked.id,
              joiner.id,
              joiner.leoRow,
            )
          ).sort(),
        ).toEqual(
          [
            `${rule}: ${assisted.id}`,
            `${rule}: ${typed.id}`,
            `${rule}: ${withBot.id}`,
            `${rule}: ${linked.id}`,
            `${rule}: ${joiner.id}`,
            `a child's seat was picked by id: ${joiner.leoRow}`,
          ].sort(),
        );
      });

      it("report a child let through a link its adult doesn't hold, or by another adult", async () => {
        const [sam, kim, pat] = [await adult(), await adult(), await adult()];
        const leo = await child(sam);
        // Kim and Pat are linked, but Leo's adult is Sam, who holds no link with Pat.
        await link(kim, pat);
        await letThrough(leo, pat);
        expect(await violationsOf(leo)).toEqual([
          `a child is let through a link only by its managing adult, while the link exists: ${leo}`,
        ]);
        // A human's row isn't a child's, linked or not.
        await letThrough(kim, pat);
        expect(await violationsOf(kim)).toEqual([
          `a child is let through a link only by its managing adult, while the link exists: ${kim}`,
        ]);
      });
    });
  });
}
