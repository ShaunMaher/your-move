/**
 * The landing page a signed-out visitor to `/` sees (07 §1, alpha A31): what the instance is and
 * why to sign in. Static text, plus the installed games' names and descriptions from the public
 * config (nothing is written here per game). It never markets to children (08 §5). "Sign in" is
 * the one action, pinned to the bottom of the screen so it stays in reach however long the text.
 */
import type { ClientConfig } from "../auth-api.js";
import { Link, navigate } from "../router.js";
import { ribbonLabel, sourceLabel } from "../source-link.js";

interface LandingProps {
  readonly config: ClientConfig;
}

/** History state of the Privacy link here, so its Back returns to this page, not to sign-in. */
const FROM_LANDING = { from: "landing" } as const;

/** Whether a history entry's state says the person opened it from the landing page. */
export function cameFromLanding(state: unknown): boolean {
  return typeof state === "object" && state !== null && "from" in state && state.from === "landing";
}

export function Landing({ config }: LandingProps) {
  const { appName, minAge, games, sourceUrl } = config;
  return (
    <div className="shell landing">
      {sourceUrl !== undefined && (
        // Our own CSS and words, no image or script from anywhere else (CLAUDE.md).
        <a
          className="ribbon"
          href={sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${ribbonLabel(sourceUrl)}: ${sourceLabel(sourceUrl).toLowerCase()}`}
        >
          <span aria-hidden="true">{ribbonLabel(sourceUrl)}</span>
        </a>
      )}
      <header className="bar">
        <p className="brand">{appName}</p>
      </header>
      <main className="stack landing-body">
        <h1 tabIndex={-1}>Play games with friends, whenever you have a minute</h1>
        <p>
          {appName} is a place for turn-based games with friends and family. Take your turn when it
          suits you. Nobody needs to be online at the same time.
        </p>

        {games.length > 0 && (
          <section className="stack" aria-labelledby="landing-games">
            <h2 id="landing-games">Games</h2>
            <ul className="landing-games">
              {games.map((game) => (
                <li key={game.type}>
                  <strong>{game.name}</strong>: {game.description}
                </li>
              ))}
            </ul>
          </section>
        )}

        <ul className="landing-points">
          <li>Invite people by email, or share a link.</li>
          <li>Sign in with a code we email you. No password.</li>
          <li>Works on your phone, and you can add it to your home screen.</li>
          <li>No ads and no tracking.</li>
        </ul>

        <p className="landing-note">
          {appName} is for people aged {String(minAge)} and over. Younger children can play with a
          parent or carer.
        </p>
        <p className="aside">
          <Link to="/privacy" state={FROM_LANDING}>
            Privacy
          </Link>
        </p>
      </main>
      <div className="landing-action">
        <button
          type="button"
          className="button"
          onClick={() => {
            navigate("/signin");
          }}
        >
          Sign in
        </button>
      </div>
    </div>
  );
}
