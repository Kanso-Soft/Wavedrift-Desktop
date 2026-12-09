import { useState, useEffect } from "react";
import { listen } from "@tauri-apps/api/event";

let globalVisible = typeof document !== "undefined" ? !document.hidden : true;
const listeners = new Set<(v: boolean) => void>();

function setVisibility(v: boolean) {
  if (globalVisible !== v) {
    globalVisible = v;
    listeners.forEach((fn) => fn(v));
  }
}

if (typeof window !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    setVisibility(!document.hidden);
  });

  window.addEventListener("focus", () => {
    if (!document.hidden) {
      setVisibility(true);
    }
  });

  listen<boolean>("window:visibility", (e) => {
    setVisibility(e.payload && !document.hidden);
  }).catch(() => {});
}

export function isWindowCurrentlyVisible(): boolean {
  return globalVisible && (typeof document !== "undefined" ? !document.hidden : true);
}

export function useWindowVisibility(): boolean {
  const [visible, setVisible] = useState(isWindowCurrentlyVisible);

  useEffect(() => {
    const handler = (v: boolean) => setVisible(v);
    listeners.add(handler);
    setVisible(isWindowCurrentlyVisible());
    return () => {
      listeners.delete(handler);
    };
  }, []);

  return visible;
}
