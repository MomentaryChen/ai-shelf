/**
 * Changing terminal with a sideways swipe on the terminal itself. This file
 * only decides: given how a drag went, is it "previous", "next" or nothing,
 * and how far the picture should follow the finger meanwhile. No DOM, and
 * nothing here ever becomes input for the PTY.
 */

export type SwipeTarget = "prev" | "next";

/** Share of the terminal's width a drag has to cover to switch. */
export const SWIPE_DISTANCE_RATIO = 0.25;
/** ...but never less than this, on a very narrow screen. */
export const SWIPE_MIN_DISTANCE_PX = 72;
/** A flick switches from a shorter drag: at least this fast, in px per ms... */
export const SWIPE_FLICK_SPEED = 0.6;
/** ...and at least this long. */
export const SWIPE_FLICK_MIN_DISTANCE_PX = 40;
/** At the first or last terminal the picture follows this share of the drag... */
export const SWIPE_RESIST_RATIO = 0.2;
/** ...up to this many pixels. */
export const SWIPE_RESIST_MAX_PX = 36;

/** What is known about a sideways drag. */
export interface SwipeDrag {
  /** The axis the drag locked to when it began; only "x" can switch. */
  axis: "x" | "y";
  /** Finger travel since the drag began, in CSS pixels. Negative: moved left. */
  dx: number;
  /** Width of the terminal area. */
  width: number;
  /** The grid is wider than the screen, so a sideways drag pans it. */
  overflow: boolean;
  /** Where the pan stood when the drag began. Ignored unless `overflow`. */
  atLeftEdge: boolean;
  atRightEdge: boolean;
  hasPrev: boolean;
  hasNext: boolean;
}

/** A finished drag. */
export interface SwipeRelease extends SwipeDrag {
  /** Finger speed at release in px per ms, signed like `dx`. */
  velocity: number;
  /** The browser took the touch away (`pointercancel`). */
  cancelled: boolean;
}

/** Which neighbour a drag points at, whether or not there is one. Moving left asks for the next. */
function direction(dx: number): SwipeTarget | null {
  if (dx < 0) return "next";
  if (dx > 0) return "prev";
  return null;
}

/**
 * Whether the drag is a switch gesture at all. When the grid pans, it is only
 * one if the pan was already at the edge the finger pulls away from when the
 * drag began; otherwise the drag is a pan, as it always was.
 */
function gestureTarget(drag: SwipeDrag): SwipeTarget | null {
  if (drag.axis !== "x") return null;
  const target = direction(drag.dx);
  if (target === null) return null;
  if (drag.overflow) {
    if (target === "next" && !drag.atRightEdge) return null;
    if (target === "prev" && !drag.atLeftEdge) return null;
  }
  return target;
}

export function swipeThresholdPx(width: number): number {
  return Math.max(SWIPE_MIN_DISTANCE_PX, Math.max(0, width) * SWIPE_DISTANCE_RATIO);
}

/**
 * The verdict on release. A drag switches when it locked sideways, points at
 * a neighbour that exists, and either covered a quarter of the width or was a
 * clear flick in the same direction. A panning grid takes no flick shortcut:
 * there the full distance is asked for, from the edge. The ends do not wrap.
 */
export function decideSwipe(release: SwipeRelease): SwipeTarget | "none" {
  if (release.cancelled) return "none";
  const target = gestureTarget(release);
  if (target === null) return "none";
  if (target === "prev" ? !release.hasPrev : !release.hasNext) return "none";
  const distance = Math.abs(release.dx);
  if (distance >= swipeThresholdPx(release.width)) return target;
  if (release.overflow) return "none";
  const sameWay = release.velocity !== 0 && release.velocity < 0 === release.dx < 0;
  const flick =
    sameWay &&
    Math.abs(release.velocity) >= SWIPE_FLICK_SPEED &&
    distance >= SWIPE_FLICK_MIN_DISTANCE_PX;
  return flick ? target : "none";
}

/** What to draw while the finger is down. */
export interface SwipeFeedback {
  /** Horizontal shift of the terminal picture, in CSS pixels. */
  offset: number;
  /** The neighbour the drag points at, to name it at that edge; null for none. */
  target: SwipeTarget | null;
  /** Letting go now would switch by distance alone. */
  armed: boolean;
}

export const NO_SWIPE_FEEDBACK: SwipeFeedback = { offset: 0, target: null, armed: false };

/**
 * The picture follows the finger towards a neighbour; at the first or last
 * terminal it gives a little and stops (no wrap). A drag that pans, or that
 * locked vertical, moves nothing here.
 */
export function swipeFeedback(drag: SwipeDrag): SwipeFeedback {
  const target = gestureTarget(drag);
  if (target === null) return NO_SWIPE_FEEDBACK;
  const exists = target === "prev" ? drag.hasPrev : drag.hasNext;
  if (!exists) {
    const give = Math.min(SWIPE_RESIST_MAX_PX, Math.abs(drag.dx) * SWIPE_RESIST_RATIO);
    return { offset: Math.sign(drag.dx) * give, target: null, armed: false };
  }
  return {
    offset: drag.dx,
    target,
    armed: Math.abs(drag.dx) >= swipeThresholdPx(drag.width),
  };
}

/** Shortest header swipe that counts. */
export const HEADER_SWIPE_MIN_PX = 60;

/**
 * Read a finished drag on the header as a horizontal swipe: "next" when the
 * finger moved left, "prev" when right, null when too short or too slanted.
 */
export function headerSwipe(dx: number, dy: number): SwipeTarget | null {
  if (Math.abs(dx) < HEADER_SWIPE_MIN_PX || Math.abs(dx) <= 2 * Math.abs(dy)) return null;
  return dx < 0 ? "next" : "prev";
}
