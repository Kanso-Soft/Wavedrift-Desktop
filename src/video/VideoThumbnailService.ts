// Video Thumbnail Service: fetches and caches video frame previews.
// The native path (`videoApi.getVideoThumbnail`) now persists into SQLite
// on the Rust side (`video_thumbs`, served through the existing `art://`
// protocol's own RAM cache) — reopening Cinema is instant with no re-spawned
// ffmpeg per tile, so this class only needs a cheap in-memory map for the
// current session; no separate `sessionStorage` cache layer duplicating
// that persistence like the original implementation had.
import { videoApi } from "../api";

function toVideoUrl(filePath: string): string {
  const clean = filePath.replace(/\\/g, "/");
  const encodedSegments = clean.split("/").map((seg) => encodeURIComponent(seg)).join("/");
  return `http://video.localhost/${encodedSegments}`;
}

class ThumbnailService {
  private cache: Map<string, string> = new Map();
  private inFlight: Map<string, Promise<string | null>> = new Map();
  private queue: { path: string; resolve: (url: string | null) => void; seekSec: number }[] = [];
  private activeWorkers = 0;
  private maxConcurrency = 6;

  public getCached(path: string): string | null {
    return this.cache.get(path) || null;
  }

  public getThumbnail(path: string, seekSec: number = 5): Promise<string | null> {
    if (this.cache.has(path)) {
      return Promise.resolve(this.cache.get(path)!);
    }
    const existing = this.inFlight.get(path);
    if (existing) {
      return existing;
    }

    const promise = new Promise<string | null>((resolve) => {
      this.queue.push({ path, resolve, seekSec });
      this.processQueue();
    }).finally(() => {
      this.inFlight.delete(path);
    });

    this.inFlight.set(path, promise);
    return promise;
  }

  public prewarm(paths: string[]): void {
    for (const path of paths) {
      if (!path || this.cache.has(path) || this.inFlight.has(path)) continue;
      this.getThumbnail(path).catch(() => {});
    }
  }

  private processQueue(): void {
    if (this.activeWorkers >= this.maxConcurrency || this.queue.length === 0) {
      return;
    }

    const item = this.queue.shift();
    if (!item) return;

    this.activeWorkers++;

    this.captureFrame(item.path, item.seekSec)
      .then((dataUrl) => {
        if (dataUrl) {
          this.cache.set(item.path, dataUrl);
        }
        item.resolve(dataUrl);
      })
      .catch(() => {
        item.resolve(null);
      })
      .finally(() => {
        this.activeWorkers--;
        this.processQueue();
      });
  }

  private async captureFrame(path: string, seekSec: number): Promise<string | null> {
    try {
      const nativeThumb = await videoApi.getVideoThumbnail(path, seekSec);
      if (nativeThumb) {
        return nativeThumb;
      }
    } catch {
      // Fallback to DOM capture if native command encounters an error
    }
    return this.captureFrameDom(path, seekSec);
  }

  private captureFrameDom(path: string, seekSec: number): Promise<string | null> {
    return new Promise((resolve) => {
      if (typeof document === "undefined") {
        return resolve(null);
      }

      const video = document.createElement("video");
      video.crossOrigin = "anonymous";
      video.preload = "metadata";
      video.muted = true;
      video.playsInline = true;

      let cleanedUp = false;
      const cleanup = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        video.onloadedmetadata = null;
        video.onseeked = null;
        video.onerror = null;
        video.src = "";
        video.remove();
      };

      const timeout = setTimeout(() => {
        cleanup();
        resolve(null);
      }, 4000);

      video.onerror = () => {
        clearTimeout(timeout);
        cleanup();
        resolve(null);
      };

      video.onloadedmetadata = () => {
        const targetTime = Math.min(
          video.duration > 2 ? Math.max(1, seekSec) : 0.5,
          Math.max(0, video.duration - 1)
        );
        video.currentTime = targetTime;
      };

      video.onseeked = () => {
        clearTimeout(timeout);
        try {
          const canvas = document.createElement("canvas");
          const width = 320;
          const height = Math.round((video.videoHeight / (video.videoWidth || 1)) * 320) || 180;
          canvas.width = width;
          canvas.height = height;

          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(video, 0, 0, width, height);
            const dataUrl = canvas.toDataURL("image/jpeg", 0.7);
            cleanup();
            resolve(dataUrl);
            return;
          }
        } catch {}
        cleanup();
        resolve(null);
      };

      video.src = toVideoUrl(path);
    });
  }
}

export const videoThumbnailService = new ThumbnailService();
