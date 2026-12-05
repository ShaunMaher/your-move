/**
 * Pairing codes (docs/spec/06-auth.md §9.4, 08 T33): 10 characters of Crockford base32, 5 bits
 * each from the CSPRNG (50 bits), valid 10 minutes and single use, stored and found only as
 * `HMAC-SHA256(K_pair, code)` under the `pair/v1` subkey (09 §1.1). A code is never logged, put in
 * a URL or emailed: it leaves the server once, in the answer to the adult who asked for it.
 */
import { hmacHex, type Subkeys } from "../crypto/subkeys.js";

/** How long a pairing code is valid (06 §9.4). */
export const PAIRING_CODE_TTL_MS = 10 * 60_000;

/** Characters in a code (06 §9.4). */
export const PAIRING_CODE_LENGTH = 10;

/** Crockford's base32: the digits and the letters without `I`, `L`, `O` and `U`. */
export const PAIRING_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * A fresh code. Each character is the low 5 bits of one random byte: 256 is a multiple of 32, so
 * every character is uniform over the alphabet and no draw is wasted.
 */
export function generatePairingCode(
  random: (buffer: Uint8Array<ArrayBuffer>) => void = (buffer) => crypto.getRandomValues(buffer),
): string {
  const bytes = new Uint8Array(PAIRING_CODE_LENGTH);
  random(bytes);
  return Array.from(bytes, (byte) => PAIRING_ALPHABET.charAt(byte & 31)).join("");
}

/**
 * A code as typed, made canonical (06 §9.4): spaces and dashes go, case is ignored, `O` reads as
 * `0` and `I`, `L` as `1`. Anything that isn't then 10 characters of the alphabet is null (the
 * route's `400 BAD_REQUEST`).
 */
export function canonicalPairingCode(input: string): string | null {
  const code = input
    .replace(/[\s-]/gu, "")
    .toUpperCase()
    .replace(/O/gu, "0")
    .replace(/[IL]/gu, "1");
  if (code.length !== PAIRING_CODE_LENGTH) return null;
  for (const char of code) if (!PAIRING_ALPHABET.includes(char)) return null;
  return code;
}

/** `HMAC-SHA256(K_pair, code)`, hex: the only form a code is stored or looked up in. */
export function hashPairingCode(keys: Subkeys, code: string): Promise<string> {
  return hmacHex(keys.pair, code);
}
