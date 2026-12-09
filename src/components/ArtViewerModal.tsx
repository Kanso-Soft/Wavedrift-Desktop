import { useEffect, useState } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { library } from "../api";
import { tr, useLanguage } from "../lib/i18n";
import { ModalShell } from "./ModalShell";

interface Props {
  dataUrl: string;
  suggestedName: string;
  onClose: () => void;
}

function parseDataUrl(dataUrl: string): { mime: string; base64: string } | null {
  const m = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  return { mime: m[1], base64: m[2] };
}

function extFor(mime: string): string {
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  if (mime === "image/bmp") return "bmp";
  if (mime === "image/gif") return "gif";
  return "jpg";
}

function sanitizeFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim() || "cover";
}

function parseTitleArtist(name: string): { title: string; subtitle: string } {
  const parts = name.split(" - ");
  if (parts.length >= 2) {
    const artist = parts[0].trim();
    const title = parts.slice(1).join(" - ").trim();
    return { title: title || name, subtitle: artist };
  }
  return { title: name, subtitle: tr("Обложка альбома") };
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

/** Picture viewer — opened on double-click of the cover art
 * (see PreviewPanel/ShowcaseView). Shows the full image plus its size/format,
 * and a "Save..." action that writes the already-in-memory art bytes to a
 * user-chosen path via a native save dialog, no backend re-fetch needed. */
export function ArtViewerModal({ dataUrl, suggestedName, onClose }: Props) {
  useLanguage();
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [artData, setArtData] = useState<{ mime: string; base64: string; sizeBytes: number } | null>(null);

  useEffect(() => {
    let active = true;
    if (dataUrl.startsWith("data:")) {
      const parsed = parseDataUrl(dataUrl);
      if (parsed && active) {
        setArtData({
          mime: parsed.mime,
          base64: parsed.base64,
          sizeBytes: Math.floor((parsed.base64.length * 3) / 4),
        });
      }
      return;
    }

    // Fetch streaming HTTP cover (e.g. http://art.localhost/track/...)
    fetch(dataUrl)
      .then((res) => {
        const mime = res.headers.get("content-type") || "image/jpeg";
        return res.arrayBuffer().then((buf) => ({ mime, buf }));
      })
      .then(({ mime, buf }) => {
        if (!active) return;
        const bytes = new Uint8Array(buf);
        let binary = "";
        const len = bytes.byteLength;
        const chunkSize = 8192;
        for (let i = 0; i < len; i += chunkSize) {
          const chunk = bytes.subarray(i, Math.min(i + chunkSize, len));
          binary += String.fromCharCode.apply(null, chunk as unknown as number[]);
        }
        const base64 = btoa(binary);
        setArtData({
          mime,
          base64,
          sizeBytes: len,
        });
      })
      .catch((err) => {
        console.error("Failed to load art data for viewer:", err);
        if (active) {
          setArtData({ mime: "image/jpeg", base64: "", sizeBytes: 0 });
        }
      });

    return () => {
      active = false;
    };
  }, [dataUrl]);

  const mime = artData?.mime || "image/jpeg";
  const ext = extFor(mime);
  const sizeBytes = artData?.sizeBytes || 0;

  const handleSave = async () => {
    if (!artData?.base64) return;
    setSaveError(null);
    try {
      const dest = await saveDialog({
        defaultPath: `${sanitizeFilename(suggestedName)}.${ext}`,
        filters: [{ name: tr("Изображение"), extensions: [ext] }],
      });
      if (!dest) return;
      setSaving(true);
      await library.saveArt(dest, artData.base64);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const meta = parseTitleArtist(suggestedName);

  return (
    <ModalShell
      isOpen={true}
      onClose={onClose}
      zIndexClass="z-[620]"
      size="compact"
      className="!w-[min(720px,94vw)]"
      bodyClassName="flex flex-1 min-h-0 min-w-0 items-center justify-center bg-[var(--bg-well)] p-6 sm:p-8 overflow-hidden"
      icon={
        <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent)]/15 text-[var(--accent)] flex-none">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21 15 16 10 5 21" />
          </svg>
        </div>
      }
      title={meta.title}
      subtitle={meta.subtitle}
      footer={
        <div className="flex w-full items-center justify-between gap-4 min-w-0">
          <div className="flex items-center gap-3 overflow-hidden truncate">
            {/* Format Badge */}
            <span className="inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-bold font-mono uppercase bg-[var(--accent)]/15 border-0 text-[var(--accent)] tracking-wider flex-none">
              {mime.replace("image/", "")}
            </span>

            {/* Metadata Capsule */}
            <div className="inline-flex items-center gap-2.5 px-3 py-1.5 rounded-lg bg-white/5 border-0 text-xs flex-none">
              {dims && (
                <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-[var(--text-muted)] flex-none">
                    <rect x="3" y="3" width="18" height="18" rx="2" />
                    <path d="M3 9h18M9 21V9" />
                  </svg>
                  <span className="tabular-nums font-mono text-[13px] font-semibold text-white">{dims.w} × {dims.h}</span>
                  <span className="text-xs text-[var(--text-muted)]">px</span>
                </div>
              )}

              {dims && sizeBytes > 0 && (
                <span className="h-3.5 w-px bg-white/15 flex-none" />
              )}

              {sizeBytes > 0 && (
                <div className="flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-[var(--text-muted)] flex-none">
                    <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                  </svg>
                  <span className="tabular-nums font-mono text-[13px] font-semibold text-white">{fmtBytes(sizeBytes)}</span>
                </div>
              )}
            </div>

            {saveError && (
              <span className="text-xs text-red-400 font-medium truncate">{saveError}</span>
            )}
          </div>

          <button
            type="button"
            onClick={handleSave}
            disabled={saving || !artData?.base64}
            className="flex items-center gap-2 rounded-xl bg-[var(--accent)] hover:brightness-110 text-[#0b0f19] px-5 py-2 text-[13px] font-bold transition-all shadow-md disabled:opacity-50 cursor-pointer flex-none active:scale-[0.98] border-0"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            <span>{saving ? tr("Сохранение…") : tr("Сохранить")}</span>
          </button>
        </div>
      }
    >
      <img
        src={dataUrl}
        alt={suggestedName}
        className="max-h-[58vh] max-w-full rounded-2xl object-contain shadow-2xl border-0"
        onLoad={(e) => {
          const img = e.currentTarget;
          setDims({ w: img.naturalWidth, h: img.naturalHeight });
        }}
      />
    </ModalShell>
  );
}
