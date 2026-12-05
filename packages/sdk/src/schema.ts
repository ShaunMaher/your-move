/**
 * `@your-move/sdk/schema`: the Zod that game packages build their option, action, view and config
 * schemas with. Engines and manifests reach Zod only through this entry point, never by importing
 * `zod` directly (02 §7.1.1, §7.5); `zod` is a peer dependency of both the SDK and the game
 * package, so the instance supplies the one copy everything uses.
 *
 * @packageDocumentation
 */
import { z } from "zod";

export { z };

/**
 * The JSON Schema keyword {@link closedSet} adds (02 §7.2). `pnpm games:verify` reads it from the
 * schemas of a package whose manifest declares `freeText: false`.
 *
 * @public
 */
export const CLOSED_SET_KEYWORD = "x-closed-set";

/**
 * Marks a string, or an array of closed strings, as a closed set (02 §7.2, alpha A36): the
 * engine refuses any value outside a set it knows (a ruleset id, a dictionary id, a word its
 * dictionary has), even though the schema alone can't list the set. For a package that declares
 * `freeText: false`, `pnpm games:verify` accepts a string only with an `enum`, a `const` or this
 * mark, and an array of closed strings only with this mark on the array, and it probes each mark:
 * a random value (or a random composition) must be refused by `resolveOptions` or `validate`.
 *
 * @public
 */
export function closedSet<T extends z.ZodType>(schema: T): T {
  return schema.meta({ [CLOSED_SET_KEYWORD]: true });
}
