import { useEffect, useState } from "react";

let isScrolling = false;
let scrollTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(scrolling: boolean) => void>();

function onScroll() {
  if (!isScrolling) {
    isScrolling = true;
    listeners.forEach((cb) => {
      try {
        cb(true);
      } catch (err) {
        console.error(err);
      }
    });
  }

  if (scrollTimer !== null) {
    clearTimeout(scrollTimer);
  }

  // 120ms debounce after user pauses/stops scrolling
  scrollTimer = setTimeout(() => {
    isScrolling = false;
    scrollTimer = null;
    listeners.forEach((cb) => {
      try {
        cb(false);
      } catch (err) {
        console.error(err);
      }
    });
  }, 120);
}

if (typeof window !== "undefined") {
  // Capture phase ensures we intercept scroll events from any nested virtual scroller or container
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  window.addEventListener("wheel", onScroll, { capture: true, passive: true });
}

export function getIsScrolling(): boolean {
  return isScrolling;
}

export function subscribeIsScrolling(cb: (scrolling: boolean) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useIsScrolling(): boolean {
  const [scrolling, setScrolling] = useState(isScrolling);

  useEffect(() => {
    return subscribeIsScrolling(setScrolling);
  }, []);

  return scrolling;
}
