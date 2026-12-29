import { useLayoutEffect, useState, type RefObject } from "react";
import { DEFAULT_MONO_ADVANCE } from "./preview.js";

let cachedAdvance: number | null = null;

/** Width of one cell of the preview font as a share of its size, measured once. */
function measureMonoAdvance(): number {
  if (cachedAdvance !== null) return cachedAdvance;
  const probe = document.createElement("span");
  probe.className = "thumb-probe";
  probe.textContent = "0".repeat(20);
  document.body.appendChild(probe);
  const width = probe.getBoundingClientRect().width;
  const size = Number.parseFloat(getComputedStyle(probe).fontSize);
  probe.remove();
  const advance = width / 20 / size;
  cachedAdvance = Number.isFinite(advance) && advance > 0.3 && advance < 1 ? advance : null;
  return cachedAdvance ?? DEFAULT_MONO_ADVANCE;
}

export function useMonoAdvance(): number {
  const [advance, setAdvance] = useState(cachedAdvance ?? DEFAULT_MONO_ADVANCE);
  useLayoutEffect(() => {
    setAdvance(measureMonoAdvance());
  }, []);
  return advance;
}

/** Content width of an element in CSS pixels; 0 until it has been laid out. */
export function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => setWidth(element.clientWidth);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}
