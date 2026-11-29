/**
 * The reporter key (docs/spec/09-operations.md §1.2, review A28-P-1/S-1): the operator's own
 * secret that keys the feedback export's reporter references. Read from a file that only its owner
 * may read (no group or other permission bits), holding base64 of at least 32 random bytes, as
 * `openssl rand -base64 32` writes it. Never from the repository, and never printed.
 */
import { readFileSync, statSync } from "node:fs";

/** The fewest bytes a key may have after decoding. */
const MIN_KEY_BYTES = 32;
/** Standard base64, padded; surrounding whitespace (the trailing newline) is ignored. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

/** Reads and checks the key file; throws a one-line message, which never quotes the file. */
export function readReporterKey(file: string): Uint8Array {
  let stats;
  try {
    stats = statSync(file);
  } catch {
    throw new Error("the reporter key file can't be read");
  }
  if (!stats.isFile()) throw new Error("the reporter key file isn't a regular file");
  if ((stats.mode & 0o077) !== 0) {
    throw new Error(
      `the reporter key file can be read by others (mode 0${(stats.mode & 0o777).toString(8)}): chmod 600 it`,
    );
  }
  const text = readFileSync(file, "utf8").trim();
  if (!BASE64.test(text)) throw new Error("the reporter key file must hold base64");
  const key = Buffer.from(text, "base64");
  if (key.length < MIN_KEY_BYTES) {
    throw new Error(
      `the reporter key must be at least ${String(MIN_KEY_BYTES)} bytes: make one with openssl rand -base64 32`,
    );
  }
  return new Uint8Array(key);
}
