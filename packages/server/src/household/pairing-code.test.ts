import { describe, expect, it } from "vitest";

import { deriveSubkeys, hmacHex } from "../crypto/subkeys.js";
import {
  canonicalPairingCode,
  generatePairingCode,
  hashPairingCode,
  PAIRING_ALPHABET,
  PAIRING_CODE_LENGTH,
} from "./pairing-code.js";

describe("pairing codes (06 §9.4)", () => {
  it("uses Crockford's base32: 32 symbols without I, L, O and U", () => {
    expect(PAIRING_ALPHABET).toHaveLength(32);
    expect(new Set(PAIRING_ALPHABET).size).toBe(32);
    for (const left of "ILOU") expect(PAIRING_ALPHABET).not.toContain(left);
  });

  it("draws 10 characters, 5 bits each, from every byte value without bias", () => {
    // Every byte value 0–255, in turn: each symbol comes out exactly 8 times.
    let next = 0;
    const counts = new Map<string, number>();
    for (let round = 0; round < Math.ceil(256 / PAIRING_CODE_LENGTH); round++) {
      const code = generatePairingCode((buffer) => {
        for (let i = 0; i < buffer.length; i++) buffer[i] = next++ % 256;
      });
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/u);
      for (const char of code) counts.set(char, (counts.get(char) ?? 0) + 1);
    }
    // 26 codes are 260 draws: 0–255 once and 0–3 again.
    for (let index = 0; index < PAIRING_ALPHABET.length; index++) {
      expect(counts.get(PAIRING_ALPHABET.charAt(index))).toBe(index < 4 ? 9 : 8);
    }
  });

  it("comes from the CSPRNG by default: two codes differ", () => {
    expect(generatePairingCode()).not.toBe(generatePairingCode());
  });

  it.each([
    ["K7Q2M-9XH4P", "K7Q2M9XH4P"],
    ["k7q2m 9xh4p", "K7Q2M9XH4P"],
    [" K7Q2M - 9XH4P ", "K7Q2M9XH4P"],
    ["OOOOO-IIIII", "0000011111"],
    ["lLlLl-oOoOo", "1111100000"],
  ])("reads %j as %j", (typed, code) => {
    expect(canonicalPairingCode(typed)).toBe(code);
  });

  it.each([
    "",
    "K7Q2M9XH4",
    "K7Q2M9XH4PP",
    "K7Q2M9XH4U",
    "K7Q2M9XH4!",
    "K7Q2M_9XH4P",
    "K7Q2M9XH4é",
  ])("refuses %j", (typed) => {
    expect(canonicalPairingCode(typed)).toBeNull();
  });

  it("hashes with the pair/v1 subkey only", async () => {
    const keys = await deriveSubkeys(new TextEncoder().encode("0123456789abcdef0123456789abcdef"));
    // Known answer: HMAC-SHA256 under the pair/v1 key of the subkey tests' secret (Node crypto).
    expect(await hashPairingCode(keys, "K7Q2M9XH4P")).toBe(
      "63f74bb1d970ad654bf8bcf98286bcd7f047c488cd15a3c4fd68019e2f3b818d",
    );
    expect(await hmacHex(keys.otp, "K7Q2M9XH4P")).not.toBe(
      await hashPairingCode(keys, "K7Q2M9XH4P"),
    );
  });
});
