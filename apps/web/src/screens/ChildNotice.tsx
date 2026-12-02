/**
 * The child notice's short line (07 §1 Child mode, 06 §9.8; alpha A34): one sentence and an
 * "About your account" link that opens the full text. Nothing for anyone but a child.
 */
import { useState } from "react";

import { childNotice, childNoticeLine, useChildMode } from "../child-mode.js";
import { Dialog } from "../Dialog.js";

export function ChildNotice() {
  const child = useChildMode();
  const [open, setOpen] = useState(false);
  if (child === null) return null;
  return (
    <>
      <p className="hint" data-slot="child-notice">
        {childNoticeLine(child.adultName)}{" "}
        <button
          type="button"
          className="link"
          onClick={() => {
            setOpen(true);
          }}
        >
          About your account
        </button>
      </p>
      {open ? (
        <Dialog
          title="About your account"
          onClose={() => {
            setOpen(false);
          }}
        >
          <p>{childNotice(child.adultName)}</p>
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              setOpen(false);
            }}
          >
            Close
          </button>
        </Dialog>
      ) : null}
    </>
  );
}
