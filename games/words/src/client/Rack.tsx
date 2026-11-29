/**
 * The viewer's rack (docs/spec/07-frontend.md §2): tiles at least 44 pt across, in an order the
 * player chooses. Tap a tile to select it, or drag it; the table decides what that does.
 */
import type { PointerEvent, ReactElement, RefObject } from "react";

import { tileName } from "./text.js";
import { TileFace } from "./Tile.js";

export function Rack({
  container,
  ...props
}: {
  readonly tiles: readonly string[];
  /**
   * Every rack tile's id in shown order, placed ones included: each keeps a slot of its own, so a
   * tile placed on the board leaves its slot empty and the others stay where they are (07 §5).
   */
  readonly order: readonly number[];
  /** The ids (indexes into `tiles`) still on the rack. */
  readonly ids: readonly number[];
  readonly points: (tile: string) => number;
  readonly selected: number | null;
  /** A tile from the board is selected: offer to take it back. */
  readonly canReturn: boolean;
  readonly container: RefObject<HTMLDivElement | null>;
  readonly onTap: (id: number) => void;
  readonly onReturn: () => void;
  readonly onTileDown: (id: number, event: PointerEvent<HTMLElement>) => void;
}): ReactElement {
  // A tile from the board is selected: its "Return" button takes the first empty slot.
  const firstEmpty = props.order.find((id) => !props.ids.includes(id));
  return (
    <div ref={container} className="ym-w-rack" role="group" aria-label="Your rack">
      {props.order.map((id) => {
        if (!props.ids.includes(id)) {
          return props.canReturn && id === firstEmpty ? (
            <button
              key={id}
              type="button"
              className="ym-w-return"
              aria-label="Return tile to rack"
              title="Return tile to rack"
              onClick={props.onReturn}
            >
              ↩
            </button>
          ) : (
            <span key={id} className="ym-w-slot" aria-hidden="true" />
          );
        }
        const tile = props.tiles[id] ?? "";
        const points = props.points(tile);
        return (
          <button
            key={id}
            type="button"
            className="ym-w-tile"
            data-rack-id={id}
            data-blank={tile === "?"}
            data-selected={props.selected === id}
            aria-pressed={props.selected === id}
            aria-label={tileName(tile, points)}
            onClick={() => {
              props.onTap(id);
            }}
            onPointerDown={(event) => {
              props.onTileDown(id, event);
            }}
          >
            <TileFace tile={tile} points={points} />
          </button>
        );
      })}
      {props.ids.length === 0 && !props.canReturn && (
        <span className="ym-w-vh">All your tiles are on the board.</span>
      )}
    </div>
  );
}
