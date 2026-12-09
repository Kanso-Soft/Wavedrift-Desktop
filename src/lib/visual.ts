function hashString(str?: string | null): number {
  const s = str || "";
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) >>> 0;
  }
  return h;
}

/** Theme Aura Glass presets: deterministic per-item gradients adapting to active theme CSS tokens.
 * Blends active theme variables (--accent, --indigo, --violet, --panel-2, --panel)
 * with slight angle and color-mix shifts so tracks are visually distinguishable
 * while remaining 100% harmonious with the selected theme.
 */
const THEME_AURA_PRESETS = [
  (angle: number) =>
    `linear-gradient(${angle}deg, color-mix(in srgb, var(--accent) 26%, var(--panel-2)) 0%, color-mix(in srgb, var(--indigo) 18%, var(--panel)) 52%, color-mix(in srgb, var(--accent) 6%, #030408) 100%)`,
  (angle: number) =>
    `linear-gradient(${angle}deg, color-mix(in srgb, var(--indigo) 28%, var(--panel-2)) 0%, color-mix(in srgb, var(--violet) 20%, var(--panel)) 55%, color-mix(in srgb, var(--indigo) 6%, #030408) 100%)`,
  (angle: number) =>
    `linear-gradient(${angle}deg, color-mix(in srgb, var(--violet) 26%, var(--panel-2)) 0%, color-mix(in srgb, var(--accent) 18%, var(--panel)) 54%, color-mix(in srgb, var(--violet) 6%, #030408) 100%)`,
  (angle: number) =>
    `linear-gradient(${angle}deg, color-mix(in srgb, var(--accent) 22%, var(--panel-2)) 0%, color-mix(in srgb, var(--accent) 12%, var(--panel)) 50%, #04050a 100%)`,
  (angle: number) =>
    `linear-gradient(${angle}deg, color-mix(in srgb, var(--accent) 30%, var(--panel-2)) 0%, color-mix(in srgb, var(--indigo) 14%, var(--panel)) 55%, color-mix(in srgb, var(--violet) 8%, #030408) 100%)`,
  (angle: number) =>
    `linear-gradient(${angle}deg, color-mix(in srgb, var(--indigo) 24%, var(--panel-2)) 0%, color-mix(in srgb, var(--accent) 16%, var(--panel)) 50%, #020307 100%)`,
];

/** Deterministic per-item gradient so the same value always gets the same
 * tile color across renders/columns — a visual identity, not a random
 * accent, so a user learns to recognize an album/artist tile by color. */
export function gradFor(key?: string | null): string {
  const h = hashString(key);
  const angle = 130 + (h % 5) * 7;
  const preset = THEME_AURA_PRESETS[h % THEME_AURA_PRESETS.length];
  return preset(angle);
}

export function monogram(s?: string | null): string {
  const str = s || "";
  const parts = str.split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase();
}

/** Decibels to linear amplitude (0.0..=1.0), cutting down to 0 at -100 dB. */
export function dbToLinear(db: number): number {
  if (db <= -100) return 0;
  return Math.min(1, Math.max(0, Math.pow(10, db / 20)));
}

/** Linear amplitude (0.0..=1.0) to decibels (-100.0..=0.0 dB). */
export function linearToDb(vol: number): number {
  if (vol <= 0.00001) return -100;
  const db = 20 * Math.log10(vol);
  return Math.max(-100, Math.min(0, db));
}

/** Decibels → string ("0.0 dB" down to "-100.0 dB"). */
export function fmtDb(val: number, isLinear = false): string {
  const db = isLinear ? linearToDb(val) : val;
  if (db <= -100) return "-100.0 dB";
  if (db >= 0) return "0.0 dB";
  return `${db.toFixed(1)} dB`;
}

export function fmtTime(ms: number): string {
  if (!ms || ms < 0) return "0:00";
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** Extracts filename without extension (file stem) from a path. */
export function getFileStem(path: string): string {
  if (!path) return "";
  const name = path.split(/[/\\]/).pop() || "";
  const dotIdx = name.lastIndexOf(".");
  return dotIdx > 0 ? name.slice(0, dotIdx) : name;
}

/** Extracts the folder basename (e.g. "Album (2018)" from "D:/Music/Artist/Album (2018)"). */
export function getFolderDisplayName(path: string): string {
  if (!path) return "—";
  const clean = path.replace(/[/\\]+$/, "");
  const lastSlash = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
  if (lastSlash === -1) return clean;
  return clean.slice(lastSlash + 1) || clean;
}

/** Extracts the parent folder path (e.g. "D:/Music/Artist" from "D:/Music/Artist/Album (2018)"). */
export function getParentFolderPath(path: string): string {
  if (!path) return "";
  const clean = path.replace(/[/\\]+$/, "");
  const lastSlash = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
  if (lastSlash === -1) return "";
  return clean.slice(0, lastSlash);
}

/**
 * Calculates the new target tile size that guarantees changing the visible grid
 * by exactly 1 column step (or boundary clamp) for the given container width.
 * Eliminates "dead/phantom" wheel notches caused by CSS Grid 1fr stretching.
 */
export function getNextGridTileSize(
  currentSize: number,
  containerWidth: number,
  direction: "in" | "out",
  minSize: number,
  maxSize: number,
  gap: number,
): number {
  if (!containerWidth || containerWidth <= 0) {
    const delta = direction === "in" ? 24 : -24;
    return Math.min(maxSize, Math.max(minSize, currentSize + delta));
  }

  const available = containerWidth + gap;
  const currentCols = Math.max(1, Math.floor(available / (currentSize + gap)));

  let targetCols = direction === "in" ? currentCols - 1 : currentCols + 1;
  if (targetCols < 1) targetCols = 1;

  // Range of S where floor(available / (S + gap)) === targetCols:
  // minS = floor(available / (targetCols + 1)) - gap + 1
  // maxS = floor(available / targetCols) - gap
  const maxS = Math.floor(available / targetCols) - gap;
  const minS = Math.floor(available / (targetCols + 1)) - gap + 1;

  const candidate = Math.round((maxS + Math.max(minSize, minS)) / 2);

  // If candidate doesn't change currentSize due to quantization bounds, force a step
  if (direction === "in" && candidate <= currentSize) {
    const forced = currentSize + Math.max(16, Math.round(available / (currentCols * (currentCols + 1))));
    return Math.min(maxSize, forced);
  }
  if (direction === "out" && candidate >= currentSize) {
    const forced = currentSize - Math.max(16, Math.round(available / (currentCols * (currentCols + 1))));
    return Math.max(minSize, forced);
  }

  return Math.min(maxSize, Math.max(minSize, candidate));
}

/**
 * Uniform discrete tile sizes for facet columns.
 * Guaranteed 100% symmetric step increments across all panels (artist, album, track)
 * regardless of individual panel container widths.
 */
export const FACET_TILE_STEPS = [48, 64, 80, 96, 112, 128, 148, 172, 200, 240];

export function stepFacetTileSize(current: number, direction: "in" | "out"): number {
  if (direction === "in") {
    const next = FACET_TILE_STEPS.find((s) => s > current + 2);
    return next !== undefined ? next : 240;
  } else {
    const prev = [...FACET_TILE_STEPS].reverse().find((s) => s < current - 2);
    return prev !== undefined ? prev : 48;
  }
}


