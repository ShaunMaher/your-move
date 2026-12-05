import type { ApiClient } from "@your-move/api-client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { type ClientConfig, type Me, loadConfig, loadSession } from "./auth-api.js";
import { ChildModeProvider, childModeOf } from "./child-mode.js";
import { applyAppName } from "./document-meta.js";
import { FEEDBACK_PATH } from "./feedback-entry.js";
import { InstallBanner } from "./InstallBanner.js";
import { cameFromLanding } from "./landing-entry.js";
import { dropPushSubscription, resyncPush } from "./push.js";
import {
  clearReturnPath,
  isDestination,
  peekReturnPath,
  rememberReturnPath,
} from "./return-path.js";
import { navigate, usePath } from "./router.js";
import { ChildPaused } from "./screens/ChildPaused.js";
import { Feedback } from "./screens/Feedback.js";
import { Game } from "./screens/Game.js";
import { Home } from "./screens/Home.js";
import { Household } from "./screens/Household.js";
import { Install } from "./screens/Install.js";
import { Join } from "./screens/Join.js";
import { Landing } from "./screens/Landing.js";
import { NewGame } from "./screens/NewGame.js";
import { Pair } from "./screens/Pair.js";
import { Privacy } from "./screens/Privacy.js";
import { Settings } from "./screens/Settings.js";
import { SignIn } from "./screens/SignIn.js";
import { Loading, NotFound, Unreachable } from "./screens/Status.js";
import { UnderAgeNotice, Welcome } from "./screens/Welcome.js";
import {
  announceSignedIn,
  announceSignedOut,
  clearClientState,
  clearGameState,
  onBecameVisible,
  watchSession,
} from "./session-sync.js";
import { httpsUrl } from "./source-link.js";
import { applyTheme } from "./theme.js";
import { UpdateToast } from "./UpdateToast.js";

type Boot =
  | { readonly status: "loading" }
  | { readonly status: "unreachable"; readonly offline: boolean }
  | {
      readonly status: "ready";
      readonly config: ClientConfig;
      readonly me: Me | null;
      /** Where a signed-out visit was headed, taken when the person signs in (never at render). */
      readonly returnTo: string | null;
      /** Signed out by "I'm under MIN_AGE": its message shows before the sign-in screen (06 §5). */
      readonly underAge?: boolean;
    };

interface AppProps {
  readonly api: ApiClient;
}

/**
 * Where the person belongs given who they are (06 §2): sign-in, onboarding, or the app (the page
 * a signed-out visit was headed for, when there is one, else home).
 */
function placeFor(me: Me | null, path: string, returnTo: string | null, pairing: boolean): string {
  // Anyone may read the privacy page, before giving an address or while onboarding (07 §1).
  if (path === PRIVACY_PATH) return path;
  // Pairing signs this device in as a child, whoever is signed in now (07 §1, 06 §9.4).
  if (path === PAIR_PATH && pairing) return path;
  // The landing page is what a signed-out visit to `/` shows; any other path goes to sign-in.
  if (me === null) return path === "/" ? path : "/signin";
  if (me.needsOnboarding) return "/welcome";
  return path === "/signin" || path === "/welcome" ? (returnTo ?? "/") : path;
}

const PRIVACY_PATH = "/privacy";

/** Sign in with a pairing code (07 §1; only while the instance offers child profiles). */
const PAIR_PATH = "/pair";

/** Settings › Household (07 §1). */
const HOUSEHOLD_PATH = "/settings/household";

/**
 * Whether Settings › Household exists for this account (07 §1, 06 §9.1): an adult's, while the
 * instance offers child profiles, and in its reduced form while it doesn't for an adult who still
 * manages child profiles.
 */
function householdFor(me: Me, config: ClientConfig): boolean {
  return me.kind === "human" && (config.childProfiles !== undefined || me.managesChildren === true);
}

/** The game id of a `/g/:id` path, or `null` for any other path. */
function gameIdOf(path: string): string | null {
  const encoded = /^\/g\/([^/]+)$/u.exec(path)?.[1];
  if (encoded === undefined) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

/**
 * The app: the instance's name and the signed-in person from the API, then the screen for where
 * they are in the sign-in flow. Everything goes through the typed API client (07).
 */
export function App({ api }: AppProps) {
  const [boot, setBoot] = useState<Boot>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  // The name typed on the welcome screen, kept here so a look at the privacy page doesn't lose it.
  const [welcomeName, setWelcomeName] = useState("");
  const path = usePath();

  useEffect(() => {
    let cancelled = false;
    void Promise.all([loadConfig(api), loadSession(api)]).then(([config, session]) => {
      if (cancelled) return;
      if (config.ok && session.ok) {
        setBoot({ status: "ready", config: config.data, me: session.data, returnTo: null });
      } else {
        const offline = [config, session].some((r) => !r.ok && r.failure === "offline");
        setBoot({ status: "unreachable", offline });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [api, attempt]);

  const retry = useCallback(() => {
    setBoot({ status: "loading" });
    setAttempt((n) => n + 1);
  }, []);

  // Offline at launch: try again as soon as the connection is back.
  const unreachable = boot.status === "unreachable";
  useEffect(() => {
    if (!unreachable) return undefined;
    window.addEventListener("online", retry);
    return () => {
      window.removeEventListener("online", retry);
    };
  }, [unreachable, retry]);

  const config = boot.status === "ready" ? boot.config : null;
  useEffect(() => {
    if (config !== null) applyAppName(config.appName, config.appShortName);
  }, [config]);

  const me = boot.status === "ready" ? boot.me : null;
  // The signed-in person's theme; signed out, the device keeps showing the last one (06 §4).
  const theme = me?.settings.theme;
  useEffect(() => {
    if (theme !== undefined) applyTheme(theme);
  }, [theme]);
  const place =
    boot.status === "ready"
      ? placeFor(me, path, boot.returnTo, boot.config.childProfiles !== undefined)
      : path;
  const childMode = useMemo(() => childModeOf(me), [me]);
  // Arrived at a real destination: the remembered path has been used, so state forgets it too
  // (adjusting state during render, from state and props only, never from storage).
  if (boot.status === "ready" && me !== null && boot.returnTo !== null) {
    if (place === path && isDestination(path)) setBoot({ ...boot, returnTo: null });
  }
  const gameId = gameIdOf(place);
  useEffect(() => {
    if (boot.status !== "ready") return;
    if (me === null) {
      // No session: nothing of a previous person's may remain, this device's push subscription
      // included (06 §4; the server's copy went with the session). A signed-out visit to a page
      // is remembered, so signing in lands back there.
      clearGameState();
      dropPushSubscription();
      // The landing page has nothing to return to: signing in lands on home anyway. Pairing
      // remembers nothing (07 §1).
      if (path !== "/signin" && path !== "/" && path !== PAIR_PATH) rememberReturnPath(path);
    } else if (place === path && isDestination(path)) {
      // Arrived at a real destination (not a sign-in screen on the way): the memory is spent.
      clearReturnPath();
    } else if (me.needsOnboarding && isDestination(path)) {
      // Signed in but not onboarded (a sign-up left half done): the page asked for, a join link's
      // say (06 §6.8), is where onboarding lands.
      rememberReturnPath(path);
    }
    // Only while the address is still the one this render saw: a click since then (its render
    // not yet run) is newer, and its own render decides where it belongs.
    if (place !== path && window.location.pathname === path) navigate(place, { replace: true });
  }, [boot.status, me, place, path]);

  // The session ended here or in another tab or device: clear what the app keeps about the
  // person and show the sign-in screen (08 §2).
  const endSession = useCallback((announce: boolean, underAge = false) => {
    clearClientState();
    setWelcomeName("");
    if (announce) announceSignedOut();
    navigate("/signin", { replace: true });
    setBoot((current) =>
      current.status === "ready" ? { ...current, me: null, returnTo: null, underAge } : current,
    );
  }, []);
  // Asks the server who the session is now. Nobody ends it here; a different person ends it for
  // this tab as surely (their games are not for this screen), and the app starts over as them.
  const meId = me?.id ?? null;
  useEffect(() => {
    if (meId === null) return undefined;
    let live = true;
    const recheck = () => {
      void loadSession(api).then((session) => {
        if (!live || !session.ok) return;
        if (session.data === null) endSession(false);
        else if (session.data.id !== meId) {
          clearClientState();
          retry();
        }
      });
    };
    const stopChannel = watchSession({
      onSignedOut: () => {
        endSession(false);
      },
      onSignedIn: recheck,
    });
    const stopVisible = onBecameVisible(recheck);
    return () => {
      live = false;
      stopChannel();
      stopVisible();
    };
  }, [meId, api, endSession, retry]);

  // A pairing on this device (06 §9.4) is announced to the other tabs only once this tab's own
  // listener follows the child's account: it hears the announcement too, and would otherwise take
  // it for someone else signing in and start over.
  const announcePairing = useRef(false);
  useEffect(() => {
    if (meId === null || !announcePairing.current) return;
    announcePairing.current = false;
    announceSignedIn();
  }, [meId]);

  // At each launch with a session, this device's push subscription is saved again: Safari has no
  // `pushsubscriptionchange`, and the session may be a new one (07 §4).
  const pushKey = config?.vapidPublicKey;
  useEffect(() => {
    if (meId !== null) void resyncPush(api, pushKey);
  }, [meId, api, pushKey]);

  // After a move to another screen, focus goes to its heading so a screen reader starts reading
  // there. A field the new screen has focused itself (its effects run first) keeps focus.
  const screenKey =
    boot.status === "ready"
      ? me === null && place !== PRIVACY_PATH && place !== PAIR_PATH
        ? place === "/"
          ? "landing"
          : "signin"
        : place
      : boot.status;
  const lastKey = useRef<string | null>(null);
  useEffect(() => {
    const previous = lastKey.current;
    lastKey.current = screenKey;
    if (previous === null || previous === "loading" || previous === screenKey) return;
    const active = document.activeElement;
    if (active === null || active === document.body) {
      document.querySelector("h1")?.focus({ preventScroll: true });
    }
  }, [screenKey]);

  // Onboarding is done: the person is the same, with a name now. The remembered path is read here,
  // in the handler, so it survives a reload during Welcome. A late reply for someone who is no
  // longer signed in (another account took over meanwhile) is dropped.
  const setMe = (next: Me) => {
    setWelcomeName("");
    const returnTo = peekReturnPath();
    setBoot((current) =>
      current.status === "ready" && current.me?.id === next.id
        ? { ...current, me: next, returnTo }
        : current,
    );
  };
  // A change on the Settings screen: the same person, nothing else moves.
  const updateMe = (next: Me) => {
    setBoot((current) =>
      current.status === "ready" && current.me?.id === next.id ? { ...current, me: next } : current,
    );
  };
  const signedInHere = (next: Me) => {
    const returnTo = peekReturnPath();
    setBoot((current) =>
      current.status === "ready" ? { ...current, me: next, returnTo } : current,
    );
    announceSignedIn();
  };
  const signedOut = () => {
    endSession(true);
  };
  // "I'm under MIN_AGE": the server ended the session; its message comes before sign-in (06 §5).
  const leftUnderAge = () => {
    endSession(true, true);
  };
  const dismissUnderAge = () => {
    setBoot((current) => (current.status === "ready" ? { ...current, underAge: false } : current));
  };
  // A pairing code signed this device in to a child profile (06 §9.4): the client state is already
  // cleared; the child's account replaces whoever was here, and the pairing screen stays to show
  // the child notice. Without the account read back, the app starts over once the child has read
  // the notice (A34 review P-11).
  const paired = (next: Me | null) => {
    if (next === null) {
      navigate("/", { replace: true });
      retry();
      announceSignedIn();
      return;
    }
    announcePairing.current = true;
    setWelcomeName("");
    setBoot((current) =>
      current.status === "ready"
        ? { ...current, me: next, returnTo: null, underAge: false }
        : current,
    );
  };
  // Household's Use this device (06 §9.4): the same, from the adult's own screen, to the game list.
  const handedOver = (next: Me | null) => {
    navigate("/", { replace: true });
    paired(next);
  };
  // A game call answered 401: the session ended elsewhere, so end it here too.
  const sessionLost = useCallback(() => {
    endSession(false);
  }, [endSession]);

  let screen;
  if (boot.status === "loading") screen = <Loading />;
  else if (boot.status === "unreachable") {
    screen = <Unreachable offline={boot.offline} onRetry={retry} />;
  } else if (place === PRIVACY_PATH) {
    // Back returns to the sign-in flow's own screen, never through `/`, which would replace the
    // remembered return path (07 §1, A21-P-1).
    // Opened from the landing page, it returns there; `/` isn't a remembered path, so that is safe.
    const back =
      me === null
        ? cameFromLanding(window.history.state)
          ? "/"
          : "/signin"
        : me.needsOnboarding
          ? "/welcome"
          : "/";
    screen = <Privacy config={boot.config} back={back} />;
  } else if (place === PAIR_PATH) {
    // The same element signed in or out, so the child notice survives the change of person.
    screen = <Pair api={api} appName={boot.config.appName} me={me} onPaired={paired} />;
  } else if (me === null) {
    screen =
      boot.underAge === true ? (
        <UnderAgeNotice
          appName={boot.config.appName}
          childProfiles={boot.config.childProfiles !== undefined}
          onDone={dismissUnderAge}
        />
      ) : place === "/" ? (
        <Landing config={boot.config} />
      ) : (
        <SignIn
          api={api}
          appName={boot.config.appName}
          childProfiles={boot.config.childProfiles !== undefined}
          onSignedIn={signedInHere}
        />
      );
  } else if (place === "/welcome" && me.kind === "child") {
    // A child is never asked its age or offered the under-age exit (06 §9.5).
    screen = <ChildPaused appName={boot.config.appName} adultName={me.adultName ?? null} />;
  } else if (place === "/welcome") {
    screen = (
      <Welcome
        api={api}
        appName={boot.config.appName}
        minAge={boot.config.minAge}
        me={me}
        name={welcomeName}
        onNameChange={setWelcomeName}
        onDone={setMe}
        onSignedOut={signedOut}
        onUnderAge={leftUnderAge}
      />
    );
  } else if (place === "/") {
    screen = (
      <Home
        api={api}
        appName={boot.config.appName}
        me={me}
        pushKey={pushKey}
        onMeChanged={updateMe}
        onSessionLost={sessionLost}
      />
    );
  } else if (place === "/new") {
    screen = (
      <NewGame
        api={api}
        appName={boot.config.appName}
        pushKey={pushKey}
        ownEmail={me.email ?? ""}
        childProfiles={boot.config.childProfiles !== undefined}
        onSessionLost={sessionLost}
      />
    );
  } else if (gameId !== null) {
    screen = (
      <Game
        key={gameId}
        api={api}
        appName={boot.config.appName}
        pushKey={pushKey}
        id={gameId}
        sourceUrl={httpsUrl(boot.config.sourceUrl)}
        childProfiles={boot.config.childProfiles !== undefined}
        onSessionLost={sessionLost}
      />
    );
  } else if (place === "/join") {
    // A join link's landing page; signed out, the sign-in screens come first and return here.
    screen = <Join api={api} appName={boot.config.appName} onSessionLost={sessionLost} />;
  } else if (place === FEEDBACK_PATH) {
    screen = <Feedback api={api} appName={boot.config.appName} onSessionLost={sessionLost} />;
  } else if (place === "/install") {
    screen = <Install appName={boot.config.appName} />;
  } else if (place === HOUSEHOLD_PATH && householdFor(me, boot.config)) {
    screen = (
      <Household
        api={api}
        appName={boot.config.appName}
        operatorContact={boot.config.operatorContact}
        adultAge={boot.config.childProfiles?.adultAge ?? null}
        me={me}
        onMeChanged={updateMe}
        onSessionLost={sessionLost}
        onHandedOver={handedOver}
      />
    );
  } else if (place === "/settings") {
    screen = (
      <Settings
        api={api}
        appName={boot.config.appName}
        me={me}
        pushKey={pushKey}
        onMeChanged={updateMe}
        onSessionLost={sessionLost}
        onSignedOut={signedOut}
        sourceUrl={httpsUrl(boot.config.sourceUrl)}
        household={householdFor(me, boot.config)}
      />
    );
  } else screen = <NotFound appName={boot.config.appName} />;

  // Signed in and onboarded, on a screen that isn't a game's, the guide or sign-in (07 §4).
  const banner =
    boot.status === "ready" &&
    me !== null &&
    (place === "/" || place === "/new" || place === "/settings");
  return (
    <ChildModeProvider value={childMode}>
      {banner && <InstallBanner appName={boot.config.appName} />}
      {screen}
      <UpdateToast />
    </ChildModeProvider>
  );
}
