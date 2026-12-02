/**
 * What a paused child profile sees in place of onboarding (06 §9.5, 07 §1 Child mode): its
 * managing adult has something to do first. A child is never asked its age and never offered the
 * under-age exit (review A32-P-1); there is nothing here for it to do.
 */
import { Page } from "./Page.js";

interface ChildPausedProps {
  readonly appName: string;
  /** The managing adult's display name (`adultName` in `GET /api/v1/me`). */
  readonly adultName: string | null;
}

export function ChildPaused({ appName, adultName }: ChildPausedProps) {
  return (
    <Page appName={appName}>
      <h1 tabIndex={-1}>Not yet</h1>
      <p role="status">
        Ask {adultName ?? "the grown-up who set this up"} to open {appName}.
      </p>
    </Page>
  );
}
