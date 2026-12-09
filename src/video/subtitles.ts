export interface SubtitleCue {
  id: number;
  startMs: number;
  endMs: number;
  text: string;
}

/**
 * Parse time string "00:01:23,456" or "00:01:23.456" or "01:23.456" into milliseconds
 */
export function parseTimestampMs(timeStr: string): number | null {
  const clean = timeStr.trim().replace(",", ".");
  const parts = clean.split(":");
  if (parts.length === 3) {
    const hours = parseFloat(parts[0]);
    const minutes = parseFloat(parts[1]);
    const seconds = parseFloat(parts[2]);
    if (isNaN(hours) || isNaN(minutes) || isNaN(seconds)) return null;
    return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
  } else if (parts.length === 2) {
    const minutes = parseFloat(parts[0]);
    const seconds = parseFloat(parts[1]);
    if (isNaN(minutes) || isNaN(seconds)) return null;
    return Math.round((minutes * 60 + seconds) * 1000);
  }
  return null;
}

/**
 * Strips formatting tags (<font color=...>, <i>, <b>, {\an8}) while keeping clean text
 */
function cleanSubtitleText(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, "")
    .replace(/\{[^}]*\}/g, "")
    .replace(/\\N/g, "\n")
    .trim();
}

/**
 * Parse SRT or WebVTT content into sorted SubtitleCue array
 */
export function parseSubtitles(content: string): SubtitleCue[] {
  if (!content) return [];
  const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = normalized.split(/\n\s*\n/);
  const cues: SubtitleCue[] = [];
  let cueId = 1;

  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    // Find line with "-->"
    let timeLineIdx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes("-->")) {
        timeLineIdx = i;
        break;
      }
    }

    if (timeLineIdx === -1) continue;

    const timeLine = lines[timeLineIdx];
    const arrowIdx = timeLine.indexOf("-->");
    const startStr = timeLine.substring(0, arrowIdx).trim();
    // End string might have settings like "position:50% line:90%" after it
    const endPart = timeLine.substring(arrowIdx + 3).trim();
    const endStr = endPart.split(/\s+/)[0];

    const startMs = parseTimestampMs(startStr);
    const endMs = parseTimestampMs(endStr);

    if (startMs === null || endMs === null || startMs >= endMs) continue;

    const textLines = lines.slice(timeLineIdx + 1);
    const text = cleanSubtitleText(textLines.join("\n"));
    if (!text) continue;

    cues.push({
      id: cueId++,
      startMs,
      endMs,
      text,
    });
  }

  return cues.sort((a, b) => a.startMs - b.startMs);
}

/**
 * Finds all active subtitle cues at given currentTimeMs (with offset delay).
 * Robustly supports overlapping cues (simultaneous dialogue, dual speakers, translation + original).
 */
export function findActiveCues(
  cues: SubtitleCue[],
  currentTimeMs: number,
  delayMs: number = 0
): SubtitleCue[] {
  if (cues.length === 0) return [];
  const targetMs = currentTimeMs - delayMs;
  if (targetMs < 0) return [];

  const matched: SubtitleCue[] = [];

  // Binary search to find an approximate anchor index near targetMs
  let low = 0;
  let high = cues.length - 1;
  let anchor = -1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (cues[mid].startMs <= targetMs) {
      anchor = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  // Cues are sorted by startMs.
  // Scan backwards and forwards around anchor for any cues overlapping targetMs.
  const startScan = Math.max(0, (anchor >= 0 ? anchor : low) - 20);
  const endScan = Math.min(cues.length, (anchor >= 0 ? anchor : low) + 20);

  for (let i = startScan; i < endScan; i++) {
    const cue = cues[i];
    if (targetMs >= cue.startMs && targetMs <= cue.endMs) {
      if (!matched.some((m) => m.id === cue.id)) {
        matched.push(cue);
      }
    }
  }

  // Fast linear fallback for cases where cues have long duration and started before startScan
  if (matched.length === 0 && cues.length <= 5000) {
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      if (cue.startMs > targetMs + 500) break; // Cues are sorted by startMs
      if (targetMs >= cue.startMs && targetMs <= cue.endMs) {
        matched.push(cue);
      }
    }
  }

  return matched;
}

/**
 * Backward-compatible helper: returns the primary active subtitle cue at given currentTimeMs.
 */
export function findActiveCue(
  cues: SubtitleCue[],
  currentTimeMs: number,
  delayMs: number = 0
): SubtitleCue | null {
  const active = findActiveCues(cues, currentTimeMs, delayMs);
  return active.length > 0 ? active[0] : null;
}
