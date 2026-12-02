/**
 * A loaded game as the lifecycle needs it (docs/spec/02-game-framework.md §4, §7.3): its module
 * definition for the game's pinned rules version, parsed options and state, and this transition's
 * randomness. Shared by the game routes and the work the server starts itself (account deletion).
 */
import type { InstalledVersion, LoadedGame } from "../db/repositories.js";
import { ApiError } from "../http/api-error.js";
import type { GameContext } from "./lifecycle.js";
import { engineOf } from "./present.js";
import type { RandomFactory } from "./random.js";
import type { GameRegistry } from "./registry.js";

/** The module context of a loaded game, or `409 GAME_UNAVAILABLE` for an orphaned one (02 §7.3). */
export function gameContext(
  loaded: LoadedGame,
  registry: GameRegistry,
  random: RandomFactory,
): GameContext {
  const definition = engineOf({ game: loaded.game, type: registry.get(loaded.game.gameType) });
  if (definition === undefined) throw ApiError.of("GAME_UNAVAILABLE");
  const parsed = definition.optionsSchema.safeParse(JSON.parse(loaded.game.options));
  if (!parsed.success) throw new Error("stored options don't match the module's schema");
  return {
    game: loaded.game,
    players: loaded.players,
    definition,
    options: parsed.data,
    state: loaded.game.state === null ? null : (JSON.parse(loaded.game.state) as unknown),
    random: random(),
    joinLink: loaded.joinLink,
  };
}

/** Every game type and rules version this build can run (02 §7.3). */
export function installedVersions(registry: GameRegistry): InstalledVersion[] {
  return registry
    .all()
    .flatMap((type) => type.versions.map((gameVersion) => ({ gameType: type.type, gameVersion })));
}
