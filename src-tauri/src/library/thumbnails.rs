//! Cover-art thumbnail generation.
//!
//! Grid tiles (Showcase/FacetColumn/PlaylistTable) render covers at 82-160px,
//! but `art_cache.data_blob` holds the original embedded/folder picture —
//! measured on this app's real library at a mean 165KB encoded / ~2.8MB
//! decoded, p99 1.2MB / up to 33MB decoded, because cover art is routinely
//! 800-3000px on a side. A 160px tile needs roughly a 100KB decoded bitmap;
//! handing it the original is a 28x-104x overshoot that (a) makes holding
//! enough tiles ahead of a fast scroll to avoid pop-in unaffordable (170
//! tiles of runway would be ~480MB of resident decoded bitmaps) and (b)
//! makes every fresh decode expensive enough that prefetching can't run
//! *during* a scroll without costing frames.
//!
//! This module generates two much smaller derivatives per distinct cover,
//! stored in `art_cache.thumb_blob` / `art_cache.micro_blob`:
//! - `thumb_blob`: ~256px-longest-side JPEG (quality 82) — what grid tiles
//!   actually request via `art://.../?s=thumb`. ~10-15KB each; the entire
//!   library's worth fits comfortably resident in RAM, so nothing ever gets
//!   evicted and re-decoded on a scroll-back.
//! - `micro_blob`: ~24px JPEG derived from the thumbnail (not the original —
//!   the thumb is already small enough that a second resize pass from it is
//!   cheap and visually indistinguishable at this target size). Small enough
//!   (measured ~0.7KB mean) that the whole library ships in a single IPC
//!   call at startup (`library_art_micro_map`) and renders as a blurred
//!   placeholder that's already the real cover's colors, not a generic icon
//!   — the only thing that can actually hide pop-in on a scrollbar-drag
//!   jump of hundreds of rows, which no prefetch distance can cover.

use image::imageops::FilterType;
use rusqlite::Connection;

use crate::app::error::AppResult;

/// Longest side, in pixels, of the stored thumbnail. Larger than the 160px
/// Showcase default to stay sharp at 2x DPR; still ~100x smaller in decoded
/// bytes than a typical original cover.
const THUMB_MAX_SIDE: u32 = 256;
/// Longest side of the blurred micro-placeholder. Purely a color/shape
/// suggestion meant to be blurred via CSS — doesn't need to resolve detail.
const MICRO_MAX_SIDE: u32 = 24;
const THUMB_JPEG_QUALITY: u8 = 82;
const MICRO_JPEG_QUALITY: u8 = 60;

pub const THUMB_MIME: &str = "image/jpeg";
pub const MICRO_MIME: &str = "image/jpeg";

/// Decodes `original` and produces `(thumb_bytes, micro_bytes)`, both
/// re-encoded as JPEG regardless of the source format (album art with an
/// alpha channel is rare enough, and this is a lossy-thumbnail path anyway,
/// that flattening onto black via `to_rgb8()` is an acceptable trade for
/// not needing a second codec path). Returns `None` if `original` isn't a
/// decodable image at all — the caller leaves both columns NULL and the
/// protocol handler's fallback-to-original kicks in for that cover forever,
/// rather than retrying a corrupt image every backfill run.
pub fn generate_thumb_and_micro(original: &[u8]) -> Option<(Vec<u8>, Vec<u8>)> {
    let img = image::load_from_memory(original).ok()?;

    let thumb = img.resize(THUMB_MAX_SIDE, THUMB_MAX_SIDE, FilterType::Lanczos3);
    let thumb_bytes = encode_jpeg(&thumb, THUMB_JPEG_QUALITY)?;

    // Downsampled from the already-small thumbnail, not the original — the
    // visual target here is "blurred color blob", not fidelity, and this
    // avoids a second full-resolution decode pass per cover.
    let micro = thumb.resize(MICRO_MAX_SIDE, MICRO_MAX_SIDE, FilterType::Triangle);
    let micro_bytes = encode_jpeg(&micro, MICRO_JPEG_QUALITY)?;

    Some((thumb_bytes, micro_bytes))
}

fn encode_jpeg(img: &image::DynamicImage, quality: u8) -> Option<Vec<u8>> {
    let rgb = img.to_rgb8();
    let mut out = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality);
    encoder
        .encode(rgb.as_raw(), rgb.width(), rgb.height(), image::ExtendedColorType::Rgb8)
        .ok()?;
    Some(out)
}

/// Generates thumbnails for every `art_cache` row still missing one,
/// in parallel on the existing scan thread pool (`import::get_scanner_pool`),
/// writing results back in chunked transactions. Idempotent and safe to
/// re-run (only ever selects `thumb_blob IS NULL` rows) — call this after
/// every scan/backfill pass, not just once at startup, so newly-imported
/// covers get thumbnails too.
///
/// Cooperatively cancellable via `import::is_scan_cancelled_any()`, same as
/// the scan/art backfill it deliberately runs after (see `lib.rs`'s
/// sequential "scan, then art, then thumbnails" background chain — decode
/// contends for CPU with the scanner's own worker pool, so overlapping them
/// would just make both slower).
pub fn backfill_thumbnails_with_progress(
    conn: &mut Connection,
    mut on_progress: impl FnMut(u32, u32),
) -> AppResult<usize> {
    let total_pending: u32 = conn
        .query_row("SELECT count(*) FROM art_cache WHERE thumb_blob IS NULL", [], |r| r.get(0))
        .unwrap_or(0);

    if total_pending == 0 {
        return Ok(0);
    }

    on_progress(0, total_pending);
    let started = std::time::Instant::now();

    let mut generated = 0usize;
    let mut processed = 0u32;
    let pool = super::import::get_scanner_pool();

    loop {
        if super::import::is_scan_cancelled_any() {
            log::info!("[art thumbnails] backfill cancelled");
            break;
        }

        // One bounded batch per loop iteration (not the whole table at
        // once): keeps a single transaction from holding the write lock
        // for the entire backfill on a very large library, and lets the
        // cancellation check above actually take effect between batches.
        let mut stmt = conn.prepare(
            "SELECT art_hash, data_blob, data_base64 FROM art_cache WHERE thumb_blob IS NULL LIMIT 64",
        )?;
        let rows: Vec<(String, Option<Vec<u8>>, Option<String>)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        if rows.is_empty() {
            break;
        }

        // Decode + resize is the actual CPU cost here — spread across the
        // scanner pool, same as track-art extraction during a scan.
        let results: Vec<(String, Option<(Vec<u8>, Vec<u8>)>)> = pool.install(|| {
            use rayon::prelude::*;
            rows.into_par_iter()
                .map(|(hash, blob_opt, b64_opt)| {
                    let original: Option<Vec<u8>> = blob_opt.filter(|b| !b.is_empty()).or_else(|| {
                        b64_opt.and_then(|b64| {
                            use base64::Engine;
                            base64::engine::general_purpose::STANDARD.decode(&b64).ok()
                        })
                    });
                    let derived = original.as_deref().and_then(generate_thumb_and_micro);
                    (hash, derived)
                })
                .collect()
        });

        let tx = conn.transaction()?;
        {
            let mut update_ok = tx.prepare("UPDATE art_cache SET thumb_blob = ?, micro_blob = ? WHERE art_hash = ?")?;
            // Undecodable originals still get marked (empty blob, not NULL)
            // so this loop terminates instead of re-selecting the same
            // broken row forever; the protocol handler treats an empty
            // thumb_blob as "no thumbnail, fall back to original" the same
            // way it already does for data_blob.
            let mut update_fail = tx.prepare("UPDATE art_cache SET thumb_blob = x'', micro_blob = x'' WHERE art_hash = ?")?;
            for (hash, derived) in &results {
                match derived {
                    Some((thumb, micro)) => {
                        update_ok.execute(rusqlite::params![thumb, micro, hash])?;
                        generated += 1;
                    }
                    None => {
                        update_fail.execute(rusqlite::params![hash])?;
                    }
                }
            }
        }
        tx.commit()?;

        processed += results.len() as u32;
        on_progress(processed.min(total_pending), total_pending);
    }

    if generated > 0 {
        log::info!(
            "[art thumbnails] generated {generated} thumbnails ({processed} processed) in {:.1}s",
            started.elapsed().as_secs_f32()
        );
    }

    Ok(generated)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tiny_jpeg() -> Vec<u8> {
        let img = image::DynamicImage::ImageRgb8(image::RgbImage::from_fn(300, 200, |x, y| {
            image::Rgb([(x % 256) as u8, (y % 256) as u8, 128])
        }));
        let mut out = Vec::new();
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90);
        encoder
            .encode(img.to_rgb8().as_raw(), 300, 200, image::ExtendedColorType::Rgb8)
            .unwrap();
        out
    }

    #[test]
    fn generates_smaller_thumb_and_micro() {
        let original = tiny_jpeg();
        let (thumb, micro) = generate_thumb_and_micro(&original).expect("should decode");
        assert!(!thumb.is_empty());
        assert!(!micro.is_empty());
        assert!(thumb.len() < original.len());
        assert!(micro.len() < thumb.len());

        let thumb_img = image::load_from_memory(&thumb).unwrap();
        assert!(thumb_img.width() <= THUMB_MAX_SIDE && thumb_img.height() <= THUMB_MAX_SIDE);
        let micro_img = image::load_from_memory(&micro).unwrap();
        assert!(micro_img.width() <= MICRO_MAX_SIDE && micro_img.height() <= MICRO_MAX_SIDE);
    }

    #[test]
    fn garbage_input_returns_none() {
        assert!(generate_thumb_and_micro(b"not an image").is_none());
    }
}
