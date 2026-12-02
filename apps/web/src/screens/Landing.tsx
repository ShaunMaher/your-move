/**
 * The landing page a signed-out visitor to `/` sees (07 §1, alpha A31): what the instance is and
 * why to sign in. Static text, plus the installed games' names and descriptions from the public
 * config (nothing is written here per game). It never markets to children (08 §5). "Sign in" is
 * the one action, pinned to the bottom of the screen so it stays in reach however long the text.
 */
import type { ClientConfig } from "../auth-api.js";
import { FROM_LANDING } from "../landing-entry.js";
import { Link, navigate } from "../router.js";
import { httpsUrl, ribbonLabel, sourceLabel } from "../source-link.js";

interface LandingProps {
  readonly config: ClientConfig;
}

export function Landing({ config }: LandingProps) {
  const { appName, minAge, games } = config;
  const sourceUrl = httpsUrl(config.sourceUrl);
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
        {/* The name once, as the page's heading (review A31-P-1), where the other screens' bars
            show it. */}
        <h1 className="brand" tabIndex={-1}>
          {appName}
        </h1>
      </header>
      <main className="stack landing-body">
        <p className="landing-tagline">Play games with friends, whenever you have a minute</p>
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
          <li>No ads. No third-party trackers.</li>
        </ul>

        <p className="landing-note">
          {appName} is for people aged {String(minAge)} and over. Children can play on a
          parent&apos;s or carer&apos;s account.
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
