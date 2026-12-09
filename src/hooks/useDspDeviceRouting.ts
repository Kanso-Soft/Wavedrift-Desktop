import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { player, type VstStateChangedPayload } from "../api";
import {
  doesDeviceMatch,
  filterDspChainForDevice,
  resolveAutoProfileForDevice,
} from "../lib/dsp";
import type { WavedriftSettings } from "../lib/settings";

export function useDspDeviceRouting(
  settings: WavedriftSettings,
  updateSettings: (patch: Partial<WavedriftSettings>) => void,
) {
  const [activeOutputDevice, setActiveOutputDevice] = useState<string | null>(null);
  const lastAutoProfileDeviceRef = useRef<string | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const updateSettingsRef = useRef(updateSettings);
  updateSettingsRef.current = updateSettings;

  const dspChainSerialized = useMemo(() => {
    return JSON.stringify(settings.dspChain ?? []);
  }, [settings.dspChain]);

  const dspProfilesSerialized = useMemo(() => {
    return JSON.stringify(
      (settings.dspCustomPresets ?? []).map((p) => ({
        id: p.id,
        targetDevice: p.targetDevice ?? null,
        chain: p.chain ?? [],
      })),
    );
  }, [settings.dspCustomPresets]);

  const dspStructureSig = useMemo(() => {
    const items = (settings.dspChain ?? []).map((i) => ({
      id: i.id,
      dspType: i.dspType,
      enabled: i.enabled,
      targetDevices: i.targetDevices ?? null,
      impulsePath: typeof i.params?.impulsePath === "string" ? i.params.impulsePath : undefined,
      presetName: typeof i.params?.presetName === "string" ? i.params.presetName : undefined,
      // Discrete ReplayGain switches must flush immediately so A/B mode and guard flips apply right away.
      rgMode: i.dspType === "replaygain" ? (i.params?.mode ?? "album") : undefined,
      rgPreventClipping:
        i.dspType === "replaygain" ? (i.params?.preventClipping ?? true) : undefined,
    }));
    return JSON.stringify({
      master: Boolean(settings.dspMasterEnabled),
      activeProfileId: settings.activeDspProfileId ?? null,
      autoSwitch: settings.autoSwitchDspProfileByDevice !== false,
      items,
      profilesMeta: (settings.dspCustomPresets ?? []).map((p) => ({
        id: p.id,
        targetDevice: p.targetDevice ?? null,
        len: p.chain?.length ?? 0,
      })),
    });
  }, [
    settings.dspMasterEnabled,
    settings.activeDspProfileId,
    settings.autoSwitchDspProfileByDevice,
    settings.dspChain,
    settings.dspCustomPresets,
  ]);

  const rgNumericSig = useMemo(() => {
    return JSON.stringify(
      (settings.dspChain ?? [])
        .filter((i) => i.dspType === "replaygain")
        .map((i) => ({
          id: i.id,
          targetLufs: i.params?.targetLufs ?? -18,
          preampDb: i.params?.preampDb ?? 0,
        })),
    );
  }, [settings.dspChain]);

  const lastDspStructureSigRef = useRef<string | null>(null);
  const lastRgNumericSigRef = useRef<string | null>(null);
  const rgFlushTimerRef = useRef<number | null>(null);

  const effectiveDspChain = useMemo(() => {
    if (!settings.dspMasterEnabled) return [];
    return filterDspChainForDevice(settings.dspChain ?? [], activeOutputDevice);
  }, [settings.dspMasterEnabled, dspChainSerialized, activeOutputDevice, settings.dspChain]);

  useEffect(() => {
    const structChanged =
      lastDspStructureSigRef.current !== null && lastDspStructureSigRef.current !== dspStructureSig;
    const rgNumChanged =
      lastRgNumericSigRef.current !== null && lastRgNumericSigRef.current !== rgNumericSig;
    lastDspStructureSigRef.current = dspStructureSig;
    lastRgNumericSigRef.current = rgNumericSig;

    const profiles = (settings.dspCustomPresets ?? []).map((p) => ({
      id: p.id,
      targetDevice: p.targetDevice ?? null,
      chain: p.chain ?? [],
    }));
    const payload = {
      masterEnabled: Boolean(settings.dspMasterEnabled),
      rawChain: settings.dspChain ?? [],
      profiles,
      activeProfileId: settings.activeDspProfileId ?? null,
      fallbackProfileId: settings.fallbackDspProfileId ?? null,
      autoSwitchByDevice: settings.autoSwitchDspProfileByDevice !== false,
    };

    if (rgFlushTimerRef.current !== null) {
      window.clearTimeout(rgFlushTimerRef.current);
      rgFlushTimerRef.current = null;
    }

    if (rgNumChanged && !structChanged) {
      // Wait briefly (~75ms) so rapid Target LUFS / Preamp slider drags coalesce
      // into a single seek-flush instead of stuttering every animation frame.
      // Crucially, do NOT pre-send flush=false, otherwise engine.rs sees
      // raw_configs == effective and skips the trailing flush.
      rgFlushTimerRef.current = window.setTimeout(() => {
        rgFlushTimerRef.current = null;
        player.setDspRouting(payload, true).catch(() => {});
      }, 75);
      return;
    }

    player.setDspRouting(payload, structChanged).catch(() => {});
  }, [
    dspStructureSig,
    rgNumericSig,
    dspChainSerialized,
    dspProfilesSerialized,
    settings.dspMasterEnabled,
    settings.activeDspProfileId,
    settings.fallbackDspProfileId,
    settings.autoSwitchDspProfileByDevice,
    settings.dspChain,
    settings.dspCustomPresets,
  ]);

  useEffect(() => {
    return () => {
      if (rgFlushTimerRef.current !== null) {
        window.clearTimeout(rgFlushTimerRef.current);
      }
    };
  }, []);

  const syncOutputDevices = useCallback(async (explicitDeviceName?: string | null) => {
    try {
      const list = await player.listOutputDevices();
      if (explicitDeviceName) {
        setActiveOutputDevice(explicitDeviceName);
        return;
      }
      const pinnedId = settingsRef.current.audioDeviceId;
      if (pinnedId) {
        const matched = list.find((d) => d.id === pinnedId || doesDeviceMatch(pinnedId, d.name));
        setActiveOutputDevice(matched?.name ?? pinnedId);
      } else {
        const def = list.find((d) => d.is_default);
        setActiveOutputDevice(def?.name ?? list[0]?.name ?? null);
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    syncOutputDevices();
  }, [settings.audioDeviceId, syncOutputDevices]);

  useEffect(() => {
    if (!activeOutputDevice) return;
    if (lastAutoProfileDeviceRef.current === activeOutputDevice) return;
    lastAutoProfileDeviceRef.current = activeOutputDevice;

    const cur = settingsRef.current;
    const switched = resolveAutoProfileForDevice({
      activeOutputDevice,
      profiles: cur.dspCustomPresets ?? [],
      currentProfileId: cur.activeDspProfileId ?? null,
      fallbackProfileId: cur.fallbackDspProfileId ?? null,
      autoSwitchEnabled: cur.autoSwitchDspProfileByDevice !== false,
    });
    if (switched) {
      updateSettingsRef.current({
        activeDspProfileId: switched.nextProfileId,
        dspChain: switched.nextChain,
        fallbackDspProfileId: switched.nextFallbackProfileId,
      });
    }
  }, [activeOutputDevice]);

  useEffect(() => {
    let active = true;
    const unlisten: Array<() => void> = [];

    listen<{ device_name?: string }>("player:device_changed", (e) => {
      if (!active) return;
      syncOutputDevices(e.payload?.device_name ?? null);
    }).then((u) => (active ? unlisten.push(u) : u()));

    listen<VstStateChangedPayload>("vst:state_changed", (e) => {
      if (!active || !e.payload?.instance_id || !e.payload?.state_base64) return;
      const { instance_id, state_base64 } = e.payload;
      const currentChain = settingsRef.current.dspChain ?? [];
      const updatedChain = currentChain.map((item) =>
        item.id === instance_id
          ? { ...item, params: { ...item.params, stateBase64: state_base64 } }
          : item
      );
      updateSettingsRef.current({ dspChain: updatedChain });
    }).then((u) => (active ? unlisten.push(u) : u()));

    return () => {
      active = false;
      unlisten.forEach((u) => u());
    };
  }, [syncOutputDevices]);

  return {
    activeOutputDevice,
    setActiveOutputDevice,
    effectiveDspChain,
    syncOutputDevices,
  };
}
