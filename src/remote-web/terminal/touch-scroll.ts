/** Finger travel before a touch counts as a drag rather than a tap. */
const DRAG_SLOP_PX = 8;
/** Per-frame velocity decay of the fling (at 60 Hz). */
const FLING_FRICTION = 0.965;
const FLING_MIN_SPEED = 0.03; // px per ms
const FLING_START_SPEED = 0.15; // px per ms
const FLICK_REST_MS = 150;
/** How much further a drag must go one way than the other to count as that way. */
const AXIS_LOCK_RATIO = 1.2;

export interface TouchScrollHandlers {
  /** Content offset to add, in CSS pixels (positive = further right / down). */
  scrollBy(dx: number, dy: number): void;
  /** The drag and any glide after it are over. */
  settle?(): void;
  /**
   * A drag locked to the horizontal axis. `begin` comes before its first
   * `scrollBy`; `move` after each one, with the finger's travel since the drag
   * began (negative: to the left); `end` once, with the finger's speed in px
   * per ms (0 when it rested first). `end` returning true means the drag was
   * used for something else and no glide follows. A vertical drag calls none.
   */
  side?: {
    begin(): void;
    move(dx: number): void;
    end(dx: number, velocity: number, cancelled: boolean): boolean;
  };
}

export interface TouchScroll {
  /** Ends a glide in progress, for when something else moves the view. */
  stop(): void;
  dispose(): void;
}

/**
 * One-finger drag and fling for the terminal. xterm.js ships its own touch
 * handling, but it only moves the scrollback; here a drag also has to pan a
 * grid that is wider or taller than the screen, so this takes over entirely.
 * A drag keeps to the direction it started in, so reading up a transcript does
 * not also slide the grid sideways.
 * The element needs `touch-action: none` (or `pinch-zoom`) in CSS.
 */
export function installTouchScroll(
  element: HTMLElement,
  handlers: TouchScrollHandlers,
): TouchScroll {
  let pointerId: number | null = null;
  let lastX = 0;
  let lastY = 0;
  let lastTime = 0;
  let startX = 0;
  let dragging = false;
  let axis: "x" | "y" = "y";
  let velocityX = 0;
  let velocityY = 0;
  let flingFrame = 0;
  const stopFling = () => {
    if (flingFrame) cancelAnimationFrame(flingFrame);
    flingFrame = 0;
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    stopFling();
    pointerId = event.pointerId;
    lastX = event.clientX;
    lastY = event.clientY;
    lastTime = event.timeStamp;
    startX = event.clientX;
    dragging = false;
    velocityX = 0;
    velocityY = 0;
  };

  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    let dx = event.clientX - lastX;
    let dy = event.clientY - lastY;
    if (!dragging) {
      if (Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
      dragging = true;
      axis = Math.abs(dx) > Math.abs(dy) * AXIS_LOCK_RATIO ? "x" : "y";
      // Keeps the drag alive when the finger slides onto the key strip or header.
      try {
        element.setPointerCapture(event.pointerId);
      } catch {
        // The pointer is already gone; the drag ends with the next event.
      }
      if (axis === "x") handlers.side?.begin();
    }
    if (axis === "x") dy = 0;
    else dx = 0;
    const elapsed = Math.max(1, event.timeStamp - lastTime);
    // Blend so one jittery sample does not decide the fling.
    velocityX = 0.6 * (-dx / elapsed) + 0.4 * velocityX;
    velocityY = 0.6 * (-dy / elapsed) + 0.4 * velocityY;
    lastX = event.clientX;
    lastY = event.clientY;
    lastTime = event.timeStamp;
    // Applied at once, not in a later frame: the terminal draws a row change in
    // the next frame, and the caller lines its own offset up with that draw.
    handlers.scrollBy(-dx, -dy);
    if (axis === "x") handlers.side?.move(event.clientX - startX);
  };

  const fling = () => {
    let previous = performance.now();
    const step = (now: number) => {
      const elapsed = Math.min(64, now - previous);
      previous = now;
      const decay = FLING_FRICTION ** (elapsed / 16.7);
      velocityX *= decay;
      velocityY *= decay;
      if (Math.hypot(velocityX, velocityY) < FLING_MIN_SPEED) {
        flingFrame = 0;
        handlers.settle?.();
        return;
      }
      handlers.scrollBy(velocityX * elapsed, velocityY * elapsed);
      flingFrame = requestAnimationFrame(step);
    };
    flingFrame = requestAnimationFrame(step);
  };

  const onPointerEnd = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    pointerId = null;
    const wasDragging = dragging;
    dragging = false;
    if (!wasDragging) return;
    const cancelled = event.type === "pointercancel";
    // A finger that rested before lifting means "stop here". The window is wide
    // enough that one slow frame does not cancel a real flick.
    const moving = !cancelled && event.timeStamp - lastTime <= FLICK_REST_MS;
    if (axis === "x" && handlers.side) {
      // `velocityX` is the content's; the finger went the other way.
      const used = handlers.side.end(lastX - startX, moving ? -velocityX : 0, cancelled);
      if (used) {
        handlers.settle?.();
        return;
      }
    }
    const flick = moving && Math.hypot(velocityX, velocityY) >= FLING_START_SPEED;
    if (flick) fling();
    else handlers.settle?.();
  };

  // Keeps the events from reaching xterm.js's document-level gesture handler,
  // which would scroll the scrollback a second time.
  const swallow = (event: TouchEvent) => {
    event.stopPropagation();
  };

  element.addEventListener("pointerdown", onPointerDown);
  element.addEventListener("pointermove", onPointerMove);
  element.addEventListener("pointerup", onPointerEnd);
  element.addEventListener("pointercancel", onPointerEnd);
  element.addEventListener("touchstart", swallow, { passive: true });
  element.addEventListener("touchmove", swallow, { passive: true });
  element.addEventListener("touchend", swallow, { passive: true });

  const dispose = () => {
    stopFling();
    element.removeEventListener("pointerdown", onPointerDown);
    element.removeEventListener("pointermove", onPointerMove);
    element.removeEventListener("pointerup", onPointerEnd);
    element.removeEventListener("pointercancel", onPointerEnd);
    element.removeEventListener("touchstart", swallow);
    element.removeEventListener("touchmove", swallow);
    element.removeEventListener("touchend", swallow);
  };
  return { stop: stopFling, dispose };
}
