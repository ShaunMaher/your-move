import type { ApiClient } from "@your-move/api-client";

import type { Me } from "../auth-api.js";
import { FEEDBACK_PATH, feedbackState, SCREEN } from "../feedback-entry.js";
import { Link } from "../router.js";
import { GameList } from "./GameList.js";
import { Page } from "./Page.js";

interface HomeProps {
  readonly api: ApiClient;
  readonly appName: string;
  readonly me: Me;
  /** The instance's VAPID public key (07 §4). */
  readonly pushKey: string | undefined;
  readonly onMeChanged: (me: Me) => void;
  /** The session is gone (401). */
  readonly onSessionLost: () => void;
}

/**
 * The signed-in home screen: the game list, the way to a new game, and at the bottom the way to
 * send feedback (07 §1).
 */
export function Home({ api, appName, me, pushKey, onMeChanged, onSessionLost }: HomeProps) {
  return (
    <Page appName={appName} nav={<Link to="/settings">Settings</Link>}>
      <h1 tabIndex={-1}>Hi, {me.displayName}</h1>
      <Link to="/new" className="button">
        New game
      </Link>
      <GameList api={api} reminder={{ me, pushKey, onMeChanged }} onSessionLost={onSessionLost} />
      <p>
        <Link to={FEEDBACK_PATH} state={feedbackState(SCREEN.home)}>
          Send feedback
        </Link>
      </p>
    </Page>
  );
}
