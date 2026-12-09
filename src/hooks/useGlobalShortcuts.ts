import { useEffect, type RefObject } from "react";
import { library, player } from "../api";
import { formatError } from "../lib/errors";
import { tr, trf } from "../lib/i18n";
import type { StudioCustomHotkeys, WavedriftSettings } from "../lib/settings";

interface UseGlobalShortcutsOptions {
  settings: WavedriftSettings;
  settingsOpen: boolean;
  setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>;
  activeTabIdRef: RefObject<string>;
  playlistSearchInputRef: RefObject<HTMLInputElement | null>;
  handleImportPaths: (paths: string[], targetTabId?: string, createNewTab?: boolean) => Promise<void>;
  showGlobalError: (message: string) => void;
}

export function useGlobalShortcuts({
  settings,
  settingsOpen,
  setSettingsOpen,
  commandPaletteOpen,
  setCommandPaletteOpen,
  activeTabIdRef,
  playlistSearchInputRef,
  handleImportPaths,
  showGlobalError,
}: UseGlobalShortcutsOptions): void {
  // Win32 Clipboard (CF_HDROP) fallback via Ctrl+V / Cmd+V
  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "v" || e.key === "V" || e.key === "м" || e.key === "М")) {
        const activeTag = (document.activeElement?.tagName || "").toLowerCase();
        if (activeTag === "input" || activeTag === "textarea") return;
        try {
          const files = await library.getClipboardFiles();
          if (files && files.length > 0) {
            e.preventDefault();
            await handleImportPaths(files, activeTabIdRef.current);
          }
        } catch (err) {
          console.error("Failed to read files from clipboard:", err);
          showGlobalError(trf("Не удалось прочитать файлы из буфера обмена: {0}", formatError(err)));
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleImportPaths, activeTabIdRef, showGlobalError]);

  // Command Palette shortcut (Ctrl+K / Cmd+K)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        (e.code === "KeyK" || e.key === "k" || e.key === "K" || e.key === "л" || e.key === "Л")
      ) {
        e.preventDefault();
        e.stopPropagation();
        setCommandPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [setCommandPaletteOpen]);

  // Settings shortcut (Ctrl+P, Ctrl+, or customized openSettings key)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeTag = (document.activeElement?.tagName || "").toLowerCase();
      if (activeTag === "input" || activeTag === "textarea" || (document.activeElement as HTMLElement)?.isContentEditable) return;

      const customKey = settings.customHotkeys?.openSettings;
      const matchesCustom = customKey ? e.code === customKey : false;

      if (
        matchesCustom ||
        ((e.ctrlKey || e.metaKey) &&
          (e.key === "p" || e.key === "P" || e.key === "," || e.key === "з" || e.key === "З" || e.key === "б" || e.key === "Б"))
      ) {
        e.preventDefault();
        setSettingsOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [settings.customHotkeys?.openSettings, setSettingsOpen]);

  // Suppress Chromium/WebView2 native Find on Page (Ctrl+F, F3)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isCtrlF = (e.ctrlKey || e.metaKey) && (e.key === "f" || e.key === "F" || e.key === "а" || e.key === "А" || e.code === "KeyF");
      const isF3 = e.key === "F3" || e.code === "F3";
      if (isCtrlF || isF3) {
        e.preventDefault();
        playlistSearchInputRef.current?.focus();
        playlistSearchInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [playlistSearchInputRef]);

  // Mouse 4 / 5 (XButton1 / XButton2) navigation support
  useEffect(() => {
    if (!settings.mouseBackForwardNav) return;
    const handleMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        player.prev();
      } else if (e.button === 4) {
        e.preventDefault();
        player.next();
      }
    };
    window.addEventListener("mouseup", handleMouseUp);
    return () => window.removeEventListener("mouseup", handleMouseUp);
  }, [settings.mouseBackForwardNav]);

  // Global player playback shortcuts
  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      const activeTag = (document.activeElement?.tagName || "").toLowerCase();
      if (activeTag === "input" || activeTag === "textarea" || (document.activeElement as HTMLElement)?.isContentEditable) {
        return;
      }

      if (settingsOpen || commandPaletteOpen) return;

      const hotkeys = settings.customHotkeys || {};

      const matchesKey = (actionKey: keyof StudioCustomHotkeys, fallbackCode: string, fallbackKeyChars?: string[]) => {
        const configured = hotkeys[actionKey] || fallbackCode;
        if (e.code === configured) return true;
        if (fallbackKeyChars && fallbackKeyChars.some((ch) => e.key.toLowerCase() === ch.toLowerCase())) return true;
        return false;
      };

      if (matchesKey("playPause", "Space", [" "]) || e.key === "MediaPlayPause" || e.code === "MediaPlayPause") {
        e.preventDefault();
        player.togglePause();
        return;
      }

      if ((!e.ctrlKey && !e.altKey && !e.metaKey && matchesKey("stop", "KeyS", ["s", tr("ы")])) || e.key === "MediaStop" || e.code === "MediaStop") {
        e.preventDefault();
        player.stop();
        return;
      }

      if (
        (!e.ctrlKey && !e.metaKey && matchesKey("toggleSac", "KeyV", ["v", tr("м")])) ||
        (e.altKey && (e.key === "s" || e.key === "S" || e.key === "v" || e.key === "V" || e.key === "ы" || e.key === "м"))
      ) {
        e.preventDefault();
        try {
          const sac = await player.getStopAfterCurrent();
          await player.setStopAfterCurrent(!sac);
        } catch {}
        return;
      }

      if (
        (!e.ctrlKey && !e.metaKey && !e.altKey && matchesKey("nextTrack", "KeyN", ["n", tr("т")])) ||
        (e.altKey && e.key === "ArrowRight") ||
        e.key === "MediaTrackNext" ||
        e.code === "MediaTrackNext"
      ) {
        e.preventDefault();
        player.next();
        return;
      }

      if (
        (!e.ctrlKey && !e.metaKey && !e.altKey && matchesKey("prevTrack", "KeyB", ["b", tr("и")])) ||
        (e.altKey && e.key === "ArrowLeft") ||
        e.key === "MediaTrackPrevious" ||
        e.code === "MediaTrackPrevious"
      ) {
        e.preventDefault();
        player.prev();
        return;
      }

      if (!e.ctrlKey && !e.altKey && !e.metaKey) {
        if (matchesKey("seekBackward", "ArrowLeft")) {
          e.preventDefault();
          player.seekRelative(e.shiftKey ? -10000 : -5000);
          return;
        }
        if (matchesKey("seekForward", "ArrowRight")) {
          e.preventDefault();
          player.seekRelative(e.shiftKey ? 10000 : 5000);
          return;
        }
        if (matchesKey("volumeUp", "ArrowUp")) {
          e.preventDefault();
          player.snapshot().then((snap) => {
            const step = (settings.volumeStepDb || 1.0) / 20;
            player.setVolume(Math.min(1, snap.volume + step));
          }).catch(() => {});
          return;
        }
        if (matchesKey("volumeDown", "ArrowDown")) {
          e.preventDefault();
          player.snapshot().then((snap) => {
            const step = (settings.volumeStepDb || 1.0) / 20;
            player.setVolume(Math.max(0, snap.volume - step));
          }).catch(() => {});
          return;
        }
      }

      if (e.key === "MediaPlayPause" || e.code === "MediaPlayPause") {
        e.preventDefault();
        player.togglePause();
      } else if (e.key === "MediaTrackNext" || e.code === "MediaTrackNext") {
        e.preventDefault();
        player.next();
      } else if (e.key === "MediaTrackPrevious" || e.code === "MediaTrackPrevious") {
        e.preventDefault();
        player.prev();
      } else if (e.key === "MediaStop" || e.code === "MediaStop") {
        e.preventDefault();
        player.stop();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [settingsOpen, settings.customHotkeys, settings.volumeStepDb]);
}
