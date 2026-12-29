/**
 * Publish the visual viewport as CSS variables. Android Chrome resizes the
 * layout when the keyboard opens (see `interactive-widget` in index.html), but
 * iOS Safari only shrinks the visual viewport and scrolls it, so the app shell
 * sizes and positions itself from these instead of `100dvh`.
 */
export function trackVisualViewport(): void {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement;
  let frame = 0;
  const apply = () => {
    frame = 0;
    root.style.setProperty("--vv-height", `${viewport.height}px`);
    root.style.setProperty("--vv-top", `${viewport.offsetTop}px`);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(apply);
  };
  viewport.addEventListener("resize", schedule);
  viewport.addEventListener("scroll", schedule);
  apply();
}
