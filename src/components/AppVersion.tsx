import { getVersion } from "@tauri-apps/api/app";
import { useEffect, useState } from "react";

export function AppVersion() {
  const [version, setVersion] = useState("");

  useEffect(() => {
    void getVersion().then(setVersion).catch(() => {});
  }, []);

  return version ? <span className="app-version">Wavedrift v{version}</span> : null;
}
