import type { RemoteTerminalState } from "../../shared/remote-protocol.js";
import { groupTerminals, terminalStatusKind, type TerminalStatusKind } from "./terminals.js";

/** One thumbnail on the wall. */
export interface ShelfCard {
  terminal: RemoteTerminalState;
  kind: TerminalStatusKind;
  /** Spans both columns. */
  wide: boolean;
}

/** One profile: its cards stand on one board. */
export interface Shelf {
  profileKey: string;
  profileName: string;
  accentColor: string | null;
  cards: ShelfCard[];
  waiting: number;
}

/**
 * Turn the terminal list into shelves. A shelf is one profile. On a shelf the
 * terminals that wait for input come first and each spans both columns; the
 * rest keep the desktop's order in two columns, and an odd one out takes the
 * whole last row. Shelves with a waiting terminal come before the others;
 * otherwise shelves keep the order the desktop sent them in.
 */
export function buildShelves(terminals: readonly RemoteTerminalState[]): Shelf[] {
  const shelves = groupTerminals(terminals).map((group): Shelf => {
    const waiting: ShelfCard[] = [];
    const rest: ShelfCard[] = [];
    for (const terminal of group.terminals) {
      const kind = terminalStatusKind(terminal);
      if (kind === "waiting") waiting.push({ terminal, kind, wide: true });
      else rest.push({ terminal, kind, wide: false });
    }
    const last = rest[rest.length - 1];
    if (last && rest.length % 2 === 1) last.wide = true;
    return {
      profileKey: group.profileKey,
      profileName: group.profileName,
      accentColor: group.accentColor,
      cards: [...waiting, ...rest],
      waiting: waiting.length,
    };
  });
  // Array.prototype.sort is stable, so equal shelves keep the desktop's order.
  return shelves.sort((a, b) => Number(b.waiting > 0) - Number(a.waiting > 0));
}

/** A row of the wall: one shelf across the screen, or two one-card shelves side by side. */
export type ShelfRow = { kind: "full"; shelf: Shelf } | { kind: "pair"; shelves: [Shelf, Shelf] };

function isSmall(shelf: Shelf): boolean {
  return shelf.cards.length === 1 && shelf.waiting === 0;
}

/** Neighbouring shelves that hold a single quiet terminal share one row, half each. */
export function layoutShelfRows(shelves: readonly Shelf[]): ShelfRow[] {
  const rows: ShelfRow[] = [];
  for (let i = 0; i < shelves.length; i += 1) {
    const shelf = shelves[i];
    if (!shelf) continue;
    const next = shelves[i + 1];
    if (next && isSmall(shelf) && isSmall(next)) {
      rows.push({ kind: "pair", shelves: [shelf, next] });
      i += 1;
    } else {
      rows.push({ kind: "full", shelf });
    }
  }
  return rows;
}

export interface ShelfPosition {
  /** Zero-based place on the shelf. */
  index: number;
  count: number;
  prev: string | null;
  next: string | null;
}

/**
 * Where a terminal sits among the terminals of its own profile, in the
 * desktop's order: that order does not change while a state flips, so
 * "next" stays the same terminal. Null when the terminal is not in the list.
 */
export function shelfPosition(
  terminals: readonly RemoteTerminalState[],
  sessionId: string,
): ShelfPosition | null {
  for (const group of groupTerminals(terminals)) {
    const index = group.terminals.findIndex((terminal) => terminal.sessionId === sessionId);
    if (index < 0) continue;
    return {
      index,
      count: group.terminals.length,
      prev: group.terminals[index - 1]?.sessionId ?? null,
      next: group.terminals[index + 1]?.sessionId ?? null,
    };
  }
  return null;
}

export const SWIPE_MIN_PX = 60;

/**
 * Read a finished drag as a horizontal swipe: 1 for "next" (finger moved
 * left), -1 for "previous", 0 when it was too short or too slanted.
 */
export function swipeDirection(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) <= 2 * Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}
