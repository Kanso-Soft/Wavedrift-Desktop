import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { cacheApi, player, system } from "../api";
import { applyAppTheme } from "../lib/themes";
import { tr } from "../lib/i18n";
import type { WavedriftSettings } from "../lib/settings";

export function useSystemSettingsSync(
  settings: WavedriftSettings,
  updateSettings: (patch: Partial<WavedriftSettings>) => void,
  showGlobalError: (msg: string) => void,
) {
  const [safeModeModalReason, setSafeModeModalReason] = useState<"crash" | "shift_key" | null>(null);

  useEffect(() => {
    applyAppTheme(settings.appTheme);
  }, [settings.appTheme]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.lowSpec = settings.lowSpecMode ? "true" : "false";
    }
  }, [settings.lowSpecMode]);

  useEffect(() => {
    cacheApi.setLimit(settings.maxCacheMb || 4096).catch(() => {});
  }, [settings.maxCacheMb]);

  useEffect(() => {
    system.setMinimizeToTray(settings.minimizeToTrayOnClose).catch(() => {});
  }, [settings.minimizeToTrayOnClose]);

  useEffect(() => {
    system.setTrimRamInTray(settings.trimRamInTray).catch(() => {});
  }, [settings.trimRamInTray]);

  useEffect(() => {
    system.setHighPriorityAudio(settings.highPriorityAudio).catch(() => {});
  }, [settings.highPriorityAudio]);

  useEffect(() => {
    system.setIgnoreHiddenFiles(settings.ignoreHiddenFiles).catch(() => {});
  }, [settings.ignoreHiddenFiles]);

  useEffect(() => {
    system.setScanSubfolders(settings.scanSubfolders ?? true).catch(() => {});
  }, [settings.scanSubfolders]);

  useEffect(() => {
    system.setExcludedExtensions(settings.excludedFileExtensions ?? []).catch(() => {});
  }, [settings.excludedFileExtensions]);

  useEffect(() => {
    system.setAutoScanReplayGain(settings.autoScanReplayGain ?? false).catch(() => {});
  }, [settings.autoScanReplayGain]);

  useEffect(() => {
    system.setAutoScanWaveforms(settings.preScanWaveforms ?? false).catch(() => {});
  }, [settings.preScanWaveforms]);

  useEffect(() => {
    player.setSpectrumFftLen(settings.visualizerFftSize).catch(() => {});
  }, [settings.visualizerFftSize]);

  useEffect(() => {
    let active = true;
    const checkSafeMode = async () => {
      try {
        const backendStatus = await system.getSafeModeStatus();
        if (active && backendStatus === "shift_key") {
          setSafeModeModalReason("shift_key");
        }
      } catch {
        /* ignore */
      }
    };

    checkSafeMode();

    const unlistenSafeMode = listen("app:safe_mode_triggered", () => {
      if (!active) return;
      checkSafeMode();
    });

    return () => {
      active = false;
      unlistenSafeMode.then((u) => u());
    };
  }, []);

  const handleSafeModeModalChooseSafeMode = useCallback(async () => {
    try {
      await system.resetSafeMode();
    } catch {}
    updateSettings({ dspMasterEnabled: false });
    setSafeModeModalReason(null);
    showGlobalError(tr("Плеер запущен в Безопасном режиме. Обработка DSP отключена."));
  }, [showGlobalError, updateSettings]);

  const handleSafeModeModalChooseNormal = useCallback(async () => {
    try {
      await system.resetSafeMode();
    } catch {}
    updateSettings({ dspMasterEnabled: true });
    setSafeModeModalReason(null);
  }, [updateSettings]);

  const handleSafeModeModalChooseResetDsp = useCallback(async () => {
    try {
      await system.resetSafeMode();
      await player.setDspChain([]);
    } catch {}
    updateSettings({
      dspMasterEnabled: false,
      dspChain: [],
    });
    setSafeModeModalReason(null);
    showGlobalError(tr("Цепочка DSP успешно очищена."));
  }, [showGlobalError, updateSettings]);

  return {
    safeModeModalReason,
    handleSafeModeModalChooseSafeMode,
    handleSafeModeModalChooseNormal,
    handleSafeModeModalChooseResetDsp,
  };
}
