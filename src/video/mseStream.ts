import { videoApi, type RamMseSessionInfo } from "../api";

export interface MseControllerOptions {
  video: HTMLVideoElement;
  videoPath: string;
  audioTrackIdx: number;
  audioCodecHint: string;
  isTranscode: boolean;
  allowHw: boolean;
  initialStartSecs: number;
  bufferSecs: number;
  maxRamMb: number;
  knownDurationSecs?: number;
  onBufferedUpdate?: () => void;
  onFallbackNeeded?: (reason: string) => void;
  onErrorToast?: (msg: string) => void;
}

function getBufferedAhead(video: HTMLVideoElement, pos: number): number {
  const b = video.buffered;
  for (let i = 0; i < b.length; i++) {
    const start = b.start(i);
    const end = b.end(i);
    if (pos >= start - 0.5 && pos <= end + 0.5) {
      return Math.max(0, end - pos);
    }
  }
  return 0;
}

async function waitForUpdateEnd(sb: SourceBuffer): Promise<void> {
  if (!sb.updating) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      sb.removeEventListener("updateend", done);
      sb.removeEventListener("error", done);
      sb.removeEventListener("abort", done);
      resolve();
    };
    sb.addEventListener("updateend", done, { once: true });
    sb.addEventListener("error", done, { once: true });
    sb.addEventListener("abort", done, { once: true });
  });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = window.setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export class MseRamStreamController {
  private opts: MseControllerOptions;
  private sessionId: number | null = null;
  private epoch = 0;
  private mimeType = "";
  private mediaSource: MediaSource | null = null;
  private objectUrl: string | null = null;
  private sourceBuffer: SourceBuffer | null = null;
  private disposed = false;
  private abortCtrl = new AbortController();
  private seekLock = false;
  private seekOffsetSec = 0;
  private nextSeq = 0;
  private eofReached = false;
  private pumpActivePromise: Promise<void> | null = null;

  constructor(opts: MseControllerOptions) {
    this.opts = opts;
    this.seekOffsetSec = Math.max(0, opts.initialStartSecs);
  }

  public get attachedVideo(): HTMLVideoElement {
    return this.opts.video;
  }

  public get isDisposed(): boolean {
    return this.disposed;
  }

  public getSessionId(): number | null {
    return this.sessionId;
  }

  public isTimeBuffered(timeSec: number): boolean {
    const b = this.opts.video.buffered;
    for (let i = 0; i < b.length; i++) {
      if (timeSec >= b.start(i) + 0.05 && timeSec <= b.end(i) - 0.35) {
        return true;
      }
    }
    return false;
  }

  public async start(previousSessionId?: number | null): Promise<boolean> {
    if (typeof MediaSource === "undefined") {
      return false;
    }

    let info: RamMseSessionInfo;
    try {
      info = await videoApi.ramOpen({
        videoPath: this.opts.videoPath,
        audioTrackIdx: this.opts.audioTrackIdx,
        audioCodecHint: this.opts.audioCodecHint,
        isTranscode: this.opts.isTranscode,
        allowHw: this.opts.allowHw,
        startSecs: this.seekOffsetSec,
        bufferSecs: this.opts.bufferSecs,
        maxRamMb: this.opts.maxRamMb,
        replaceSessionId: previousSessionId ?? null,
      });
    } catch (err) {
      this.opts.onFallbackNeeded?.(String(err));
      return false;
    }

    if (this.disposed) {
      videoApi.ramClose(info.sessionId).catch(() => {});
      return false;
    }

    const supportedMime = info.mimeCandidates.find((m) => MediaSource.isTypeSupported(m));
    if (!supportedMime) {
      videoApi.ramClose(info.sessionId).catch(() => {});
      this.opts.onFallbackNeeded?.(
        `No MediaSource codec match (${info.mimeCandidates.join(", ")})`,
      );
      return false;
    }

    this.sessionId = info.sessionId;
    this.epoch = info.epoch;
    this.mimeType = supportedMime;

    const ms = new MediaSource();
    this.mediaSource = ms;
    const url = URL.createObjectURL(ms);
    this.objectUrl = url;

    const totalDuration =
      info.durationSecs > 0 ? info.durationSecs : (this.opts.knownDurationSecs ?? 0);

    await new Promise<void>((resolve) => {
      const onOpen = () => {
        ms.removeEventListener("sourceopen", onOpen);
        try {
          if (totalDuration > 0 && Number.isFinite(totalDuration)) {
            ms.duration = totalDuration;
          }
          const sb = ms.addSourceBuffer(this.mimeType);
          sb.mode = "segments";
          this.sourceBuffer = sb;
        } catch (err) {
          this.opts.onFallbackNeeded?.(String(err));
        }
        resolve();
      };
      ms.addEventListener("sourceopen", onOpen, { once: true });
      this.opts.video.src = url;
      if (this.seekOffsetSec > 0) {
        try {
          this.opts.video.currentTime = this.seekOffsetSec;
        } catch {}
      }
    });

    if (this.disposed || !this.sourceBuffer) {
      return false;
    }

    this.startPump();
    return true;
  }

  private startPump(): void {
    const p = this.runPumpLoop();
    this.pumpActivePromise = p.finally(() => {
      if (this.pumpActivePromise === p) {
        this.pumpActivePromise = null;
      }
    });
  }

  private async runPumpLoop(): Promise<void> {
    const sb = this.sourceBuffer;
    const ms = this.mediaSource;
    if (!sb || !ms || this.sessionId === null) return;

    const signal = this.abortCtrl.signal;
    const myEpoch = this.epoch;
    const isMsClosed = () => ms.readyState === "closed";

    try {
      // 1. Fetch & append init segment for this epoch
      const initUrl = `http://video.localhost/__ram_mse?session=${this.sessionId}&epoch=${myEpoch}&kind=init`;
      const initResp = await fetch(initUrl, { signal });
      if (!initResp.ok || signal.aborted || this.disposed || this.epoch !== myEpoch) {
        return;
      }
      const initBuf = await initResp.arrayBuffer();
      if (signal.aborted || this.disposed || this.epoch !== myEpoch || isMsClosed()) {
        return;
      }
      await waitForUpdateEnd(sb);
      sb.appendBuffer(initBuf);
      await waitForUpdateEnd(sb);

      if (signal.aborted || this.disposed || this.epoch !== myEpoch || isMsClosed()) {
        return;
      }
      sb.timestampOffset = this.seekOffsetSec;
    } catch {
      return;
    }

    let timeoutRetries = 0;

    while (!this.disposed && !this.eofReached && !this.seekLock && !signal.aborted && this.epoch === myEpoch) {
      if (isMsClosed()) break;

      // Rolling RAM eviction inside browser SourceBuffer (~25s trail kept)
      const curTime = this.opts.video.currentTime;
      if (curTime > 30) {
        await waitForUpdateEnd(sb);
        const b = sb.buffered;
        for (let i = 0; i < b.length; i++) {
          const rStart = b.start(i);
          const safeRemoveEnd = Math.min(b.end(i) - 5, curTime - 25);
          if (safeRemoveEnd > rStart + 2) {
            try {
              sb.remove(rStart, safeRemoveEnd);
              await waitForUpdateEnd(sb);
              break;
            } catch {}
          }
        }
      }

      if (signal.aborted || this.disposed || this.epoch !== myEpoch) break;

      // Throttle fetching if browser already holds target ahead buffer
      const cursor = Math.max(curTime, this.seekOffsetSec);
      const ahead = getBufferedAhead(this.opts.video, cursor);
      const targetAhead = Math.max(8, this.opts.bufferSecs);
      if (ahead >= targetAhead) {
        await sleep(200, signal);
        continue;
      }

      const segUrl = `http://video.localhost/__ram_mse?session=${this.sessionId}&epoch=${myEpoch}&kind=seg&seq=${this.nextSeq}`;
      let resp: Response;
      try {
        resp = await fetch(segUrl, { signal });
      } catch {
        break;
      }

      if (signal.aborted || this.disposed || this.epoch !== myEpoch) break;

      if (resp.status === 410) {
        break;
      }

      if (resp.status === 204 || resp.headers.get("X-Ram-Eof") === "1") {
        this.eofReached = true;
        await waitForUpdateEnd(sb);
        if (ms.readyState === "open") {
          try {
            ms.endOfStream();
          } catch {}
        }
        break;
      }

      if (resp.status === 504) {
        timeoutRetries++;
        if (timeoutRetries > 8) {
          this.opts.onErrorToast?.("FFmpeg RAM stream timed out");
          break;
        }
        await sleep(250, signal);
        continue;
      }

      if (!resp.ok) {
        break;
      }

      timeoutRetries = 0;
      const chunkBuf = await resp.arrayBuffer();
      if (signal.aborted || this.disposed || this.epoch !== myEpoch || isMsClosed()) {
        break;
      }

      try {
        await waitForUpdateEnd(sb);
        if (signal.aborted || this.disposed || this.epoch !== myEpoch || isMsClosed()) {
          break;
        }
        sb.appendBuffer(chunkBuf);
        await waitForUpdateEnd(sb);
      } catch {
        // QuotaExceededError fallback: trim aggressively and retry once
        try {
          await waitForUpdateEnd(sb);
          if (curTime > 5 && sb.buffered.length > 0) {
            sb.remove(0, Math.max(0, curTime - 5));
            await waitForUpdateEnd(sb);
            sb.appendBuffer(chunkBuf);
            await waitForUpdateEnd(sb);
          } else {
            break;
          }
        } catch {
          break;
        }
      }

      if (this.nextSeq === 0 && !signal.aborted && !this.disposed) {
        const b = this.opts.video.buffered;
        for (let i = 0; i < b.length; i++) {
          const start = b.start(i);
          const end = b.end(i);
          if (this.seekOffsetSec >= start - 3 && this.seekOffsetSec <= end) {
            if (this.opts.video.currentTime < start) {
              this.opts.video.currentTime = start + 0.01;
            }
            break;
          }
        }
      }

      this.nextSeq += 1;
      this.opts.onBufferedUpdate?.();
    }
  }

  public async seekTo(targetSec: number): Promise<void> {
    if (this.disposed || this.sessionId === null) return;
    const clamped = Math.max(0, targetSec);
    if (this.isTimeBuffered(clamped)) {
      this.opts.video.currentTime = clamped;
      return;
    }

    if (this.seekLock) return;
    this.seekLock = true;
    const wasPlaying = !this.opts.video.paused;

    try {
      this.abortCtrl.abort();
      if (this.pumpActivePromise) {
        await this.pumpActivePromise.catch(() => {});
      }
      if (this.disposed) return;

      const sb = this.sourceBuffer;
      const ms = this.mediaSource;
      if (sb && ms && (ms.readyState === "open" || ms.readyState === "ended")) {
        await waitForUpdateEnd(sb);
        if (ms.readyState === "open") {
          try {
            sb.abort();
          } catch {}
        }
        if (sb.buffered.length > 0) {
          try {
            const firstStart = sb.buffered.start(0);
            const lastEnd = sb.buffered.end(sb.buffered.length - 1);
            if (lastEnd > firstStart) {
              sb.remove(firstStart, lastEnd);
              await waitForUpdateEnd(sb);
            }
          } catch {}
        }
      }

      const info = await videoApi.ramSeek(this.sessionId, clamped);
      if (this.disposed) return;

      this.epoch = info.epoch;
      this.nextSeq = 0;
      this.eofReached = false;
      this.seekOffsetSec = clamped;
      this.abortCtrl = new AbortController();

      if (sb && ms && (ms.readyState === "open" || ms.readyState === "ended")) {
        await waitForUpdateEnd(sb);
        sb.timestampOffset = clamped;
      }

      this.opts.video.currentTime = clamped;
      this.seekLock = false;
      this.startPump();

      if (wasPlaying) {
        this.opts.video.play().catch(() => {});
      }
    } catch (err) {
      console.error("MSE RAM seek failed:", err);
      this.seekLock = false;
    }
  }

  public dispose(closeBackendSession = true): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abortCtrl.abort();
    const sid = this.sessionId;
    this.sessionId = null;
    if (closeBackendSession && sid !== null) {
      videoApi.ramClose(sid).catch(() => {});
    }
    if (this.sourceBuffer && this.mediaSource?.readyState === "open") {
      try {
        this.sourceBuffer.abort();
      } catch {}
      try {
        this.mediaSource.endOfStream();
      } catch {}
    }
    if (this.objectUrl) {
      try {
        URL.revokeObjectURL(this.objectUrl);
      } catch {}
      this.objectUrl = null;
    }
    this.sourceBuffer = null;
    this.mediaSource = null;
  }
}
