import type { ApiClient } from "@your-move/api-client";

import type { Me } from "../auth-api.js";
import { useChildMode } from "../child-mode.js";
import { FEEDBACK_PATH, feedbackState, SCREEN } from "../feedback-entry.js";
import { Link } from "../router.js";
import { ChildNotice } from "./ChildNotice.js";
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
 * send feedback (07 §1). A child (07 §1 Child mode) gets the child notice instead, and no
 * feedback link or turn reminder; it starts no games until A36 lets it.
 */
export function Home({ api, appName, me, pushKey, onMeChanged, onSessionLost }: HomeProps) {
  const child = useChildMode() !== null;
  return (
    <Page appName={appName} nav={<Link to="/settings">Settings</Link>}>
      <h1 tabIndex={-1}>Hi, {me.displayName}</h1>
      <ChildNotice />
      {child ? null : (
        <Link to="/new" className="button">
          New game
        </Link>
      )}
      <GameList
        api={api}
        {...(child ? {} : { reminder: { me, pushKey, onMeChanged } })}
        onSessionLost={onSessionLost}
      />
      {child ? null : (
        <p>
          <Link to={FEEDBACK_PATH} state={feedbackState(SCREEN.home)}>
            Send feedback
          </Link>
        </p>
      )}
    </Page>
  );
}
