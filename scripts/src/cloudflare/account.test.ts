import { describe, expect, it, vi } from "vitest";

import { cloudflareAccount } from "./account.js";
import { ACCOUNT_ID, DATABASE_ID, testSettings } from "./test-support.js";
import type { Wrangler } from "./wrangler.js";

const API = "https://api.cloudflare.com/client/v4";
const signedIn = (answer: object, ok = true): Wrangler => {
  const stdout = JSON.stringify(answer);
  return () => ({ ok, stdout, output: stdout });
};
const API_TOKEN = signedIn({ type: "api_token", token: "hunter2" });

/** The account as seen through an API that answers every request with `body`. */
function account(body: object, wrangler: Wrangler = API_TOKEN, env: Record<string, string> = {}) {
  const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body)));
  return { account: cloudflareAccount(testSettings(), wrangler, env, fetchImpl), fetchImpl };
}
const ok = (result: unknown) => ({ success: true, errors: [], messages: [], result });
const failure = (code: number, message: string) => ({
  success: false,
  errors: [{ code, message }],
  messages: [],
  result: null,
});

describe("signing in", () => {
  it.each(["api_token", "oauth"])(
    "uses what wrangler would (%s), for lookups only",
    async (type) => {
      const wrangler = vi.fn(signedIn({ type, token: "hunter2" }));
      const { account: subject, fetchImpl } = account(ok([]), wrangler);
      await subject.hostnameHolder();
      await subject.hostnameHolder();
      expect(wrangler).toHaveBeenCalledExactlyOnceWith(["auth", "token", "--json"]);
      const [url, init] = fetchImpl.mock.calls[0] ?? [];
      expect(url).toBe(`${API}/accounts/${ACCOUNT_ID}/workers/domains?hostname=beta.example.org`);
      expect(init?.method).toBeUndefined();
      expect(init?.headers).toEqual({ Authorization: "Bearer hunter2" });
    },
  );

  it("says what to do when wrangler isn't signed in, or not in a way that works here", async () => {
    await expect(account(ok([]), signedIn({}, false)).account.hostnameHolder()).rejects.toThrow(
      /run wrangler login, or set CLOUDFLARE_API_TOKEN/u,
    );
    const key = signedIn({ type: "api_key", key: "hunter2", email: "someone@example.org" });
    const error = await account(ok([]), key)
      .account.hostnameHolder()
      .catch((thrown: unknown) => String(thrown));
    expect(error).toMatch(/neither an API token nor wrangler login/u);
    expect(error).not.toMatch(/hunter2|someone/u);
  });

  it("sends the token to Cloudflare or a stand-in on this machine, and nowhere else", async () => {
    const local = { CLOUDFLARE_API_BASE_URL: "http://127.0.0.1:8899" };
    const { account: subject, fetchImpl } = account(ok([]), API_TOKEN, local);
    await subject.hostnameHolder();
    expect(fetchImpl.mock.calls[0]?.[0]).toMatch(/^http:\/\/127\.0\.0\.1:8899\/accounts\//u);
    for (const url of ["https://elsewhere.example", "http://127.0.0.1:80@elsewhere.example"]) {
      expect(() => account(ok([]), API_TOKEN, { CLOUDFLARE_API_BASE_URL: url })).toThrow(
        /stand-in on 127\.0\.0\.1/u,
      );
    }
  });
});

describe("hostnameHolder", () => {
  it("reads the answer Cloudflare gives for a free hostname, whose lists are null", async () => {
    const answer = { success: true, errors: null, messages: null, result: [] };
    expect(await account(answer).account.hostnameHolder()).toBeNull();
  });

  it("is the Worker with that very hostname", async () => {
    const domain = (hostname: string) => ({ hostname, service: "example-beta", zone_id: "z" });
    const held = account(ok([domain("other.example.org"), domain("beta.example.org")]));
    expect(await held.account.hostnameHolder()).toBe("example-beta");
    expect(await account(ok([domain("other.example.org")])).account.hostnameHolder()).toBeNull();
  });
});

describe("worker", () => {
  it.each(["id", "database_id"])("reads its database (%s) and its secrets' names", async (key) => {
    const { account: subject } = account(
      ok({
        bindings: [
          { type: "d1", name: "OTHER", [key]: "another" },
          { type: "d1", name: "DB", [key]: DATABASE_ID },
          { type: "secret_text", name: "APP_SECRET" },
          { type: "plain_text", name: "APP_NAME", text: "Games" },
        ],
      }),
    );
    expect(await subject.worker()).toEqual({ databaseId: DATABASE_ID, secrets: ["APP_SECRET"] });
  });

  it("is null only when Cloudflare says there is none", async () => {
    expect(await account(failure(10007, "no such Worker")).account.worker()).toBeNull();
    await expect(account(failure(10000, "Authentication error")).account.worker()).rejects.toThrow(
      /Authentication error \[code: 10000\]/u,
    );
  });
});

describe("failures", () => {
  it("are told without the deployment's ids", async () => {
    const { account: subject } = account(failure(7404, `no database ${DATABASE_ID}`));
    await expect(subject.databaseName()).rejects.toThrow(
      /no database <database id> \[code: 7404\]/u,
    );
  });

  it("stop on an answer in an unknown form", async () => {
    await expect(account(ok({ bindings: "none" })).account.worker()).rejects.toThrow(
      /unknown form/u,
    );
    await expect(account({}).account.hostnameHolder()).rejects.toThrow(/answered 200/u);
  });
});
