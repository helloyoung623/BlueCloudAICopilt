// A drag uses the unconstrained desired width. Keep the existing legal minimum
// until the pointer crosses half of it, and restore at the same boundary.
export function shouldFoldPane(rawWidth: number, minimumWidth: number): boolean {
  return rawWidth < minimumWidth / 2;
}

import { useCallback, useEffect, useRef, useState } from "react";

// Enable the width transition only as the pointer crosses the fold boundary.
// A second crossing retargets the same CSS transition; after the short motion
// ordinary dragging again updates size directly, without a trailing animation.
export function usePaneFoldMotion(duration: number) {
  const [active, setActive] = useState(false);
  const timer = useRef<number | null>(null);
  const start = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setActive(false);
      timer.current = null;
      return;
    }
    setActive(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setActive(false);
    }, duration + 16);
  }, [duration]);
  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);
  return { active, start };
}
