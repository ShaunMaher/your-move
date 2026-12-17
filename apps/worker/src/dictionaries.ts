/**
 * The built-in dictionaries on Cloudflare (docs/spec/03-architecture.md §10, games/words.md §9.4).
 * The index is bundled with the Worker, which is built where no I/O is allowed (09 §3). Each word
 * list is fetched on first use from the static-assets binding, where the build publishes it under
 * `/assets/dictionaries/` (the same file clients download), the whole body inside the load (10 M3).
 * The core adds the timeout around `loadText`, and the brief negative cache around the whole load,
 * its size and hash check included.
 */
import { type BuiltinDictionaries, servedFileName } from "@your-move/server";

/** Any origin: the assets binding ignores it and serves by path. */
const ASSETS_ORIGIN = "https://assets.invalid";
/** The word lists, by their versioned, hashed names (immutable, as clients download them). */
const LISTS = "/assets/dictionaries/";

async function fetchText(assets: Fetcher, path: string): Promise<string> {
  const response = await assets.fetch(new Request(`${ASSETS_ORIGIN}${path}`));
  if (!response.ok) throw new Error(`dictionary asset answered ${String(response.status)}`);
  return response.text();
}

export function assetDictionaries(
  assets: Fetcher,
  index: BuiltinDictionaries["index"],
): BuiltinDictionaries {
  return {
    index,
    loadText: (manifest) => fetchText(assets, `${LISTS}${servedFileName(manifest)}`),
  };
}
