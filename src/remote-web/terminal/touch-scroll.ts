/** Finger travel before a touch counts as a drag rather than a tap. */
const DRAG_SLOP_PX = 8;
/** Per-frame velocity decay of the fling (at 60 Hz). */
const FLING_FRICTION = 0.95;
const FLING_MIN_SPEED = 0.03; // px per ms
const FLING_START_SPEED = 0.25; // px per ms

export interface TouchScrollHandlers {
  /** Content offset to add, in CSS pixels (positive = further right / down). */
  scrollBy(dx: number, dy: number): void;
}

/**
 * One-finger drag and fling for the terminal. xterm.js ships its own touch
 * handling, but it only moves the scrollback; here a drag also has to pan a
 * grid that is wider or taller than the screen, so this takes over entirely.
 * The element needs `touch-action: none` (or `pinch-zoom`) in CSS.
 */
export function installTouchScroll(
  element: HTMLElement,
  handlers: TouchScrollHandlers,
): () => void {
  let pointerId: number | null = null;
  let lastX = 0;
  let lastY = 0;
  let lastTime = 0;
  let dragging = false;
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
    dragging = false;
    velocityX = 0;
    velocityY = 0;
  };

  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    if (!dragging) {
      if (Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
      dragging = true;
    }
    const elapsed = Math.max(1, event.timeStamp - lastTime);
    // Blend so one jittery sample does not decide the fling.
    velocityX = 0.6 * (-dx / elapsed) + 0.4 * velocityX;
    velocityY = 0.6 * (-dy / elapsed) + 0.4 * velocityY;
    lastX = event.clientX;
    lastY = event.clientY;
    lastTime = event.timeStamp;
    handlers.scrollBy(-dx, -dy);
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
    if (!wasDragging || event.type === "pointercancel") return;
    // A finger that rested before lifting means "stop here".
    if (event.timeStamp - lastTime > 80) return;
    if (Math.hypot(velocityX, velocityY) >= FLING_START_SPEED) fling();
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

  return () => {
    stopFling();
    element.removeEventListener("pointerdown", onPointerDown);
    element.removeEventListener("pointermove", onPointerMove);
    element.removeEventListener("pointerup", onPointerEnd);
    element.removeEventListener("pointercancel", onPointerEnd);
    element.removeEventListener("touchstart", swallow);
    element.removeEventListener("touchmove", swallow);
    element.removeEventListener("touchend", swallow);
  };
}
