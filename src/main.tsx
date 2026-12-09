import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { VideoPlayerApp } from "./video/VideoPlayerApp";
import { ErrorBoundary } from "./ErrorBoundary";
import { initAppTheme } from "./lib/themes";
import { loadSettings, resetSettingsCache } from "./lib/settings";
import { hydrateAppStorage } from "./lib/appStorage";
import { refreshLanguageFromStorage } from "./lib/i18n";
import "./index.css";

import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

initAppTheme();
if (typeof document !== "undefined") {
  document.documentElement.dataset.lowSpec = loadSettings().lowSpecMode ? "true" : "false";
}

function detectIsVideoWindow(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const searchParams = new URLSearchParams(window.location.search);
    if (searchParams.get("window") === "video" || searchParams.has("video")) {
      return true;
    }
    if (window.location.hash.includes("video")) {
      return true;
    }
    const internals = (window as unknown as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string }; currentWebview?: { label?: string } } } }).__TAURI_INTERNALS__;
    const winLabel = internals?.metadata?.currentWindow?.label || internals?.metadata?.currentWebview?.label;
    if (winLabel === "video" || winLabel?.includes("video")) {
      return true;
    }
    const win = getCurrentWebviewWindow();
    if (win && (win.label === "video" || win.label.includes("video"))) {
      return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

const isVideoWindow = detectIsVideoWindow();

async function bootstrap() {
  await hydrateAppStorage();
  resetSettingsCache();
  refreshLanguageFromStorage();
  initAppTheme();
  if (typeof document !== "undefined") {
    document.documentElement.dataset.lowSpec = loadSettings().lowSpecMode ? "true" : "false";
  }

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <ErrorBoundary>
        {isVideoWindow ? <VideoPlayerApp /> : <App />}
      </ErrorBoundary>
    </React.StrictMode>,
  );
}

void bootstrap();

