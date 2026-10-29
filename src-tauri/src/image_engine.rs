use std::io::Cursor;
use std::path::Path;
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use image::{DynamicImage, GenericImageView};

/// Apply an EXIF Orientation to decoded pixels so the image displays upright.
/// All 8 cases must be handled: 2/4 are mirrored selfies, 5/7 are transposed
/// phone shots — leaving them unapplied bakes the wrong geometry in when the
/// export later rewrites the tag to 1.
fn apply_exif_orientation(img: DynamicImage, orientation: Option<u32>) -> DynamicImage {
    match orientation.unwrap_or(1) {
        // Transpose = mirror across the main diagonal: rotate 90° CW then
        // flip horizontally. Transverse = the anti-diagonal: rotate 90° CW
        // then flip vertically.
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate90().flipv(),
        8 => img.rotate270(),
        _ => img,
    }
}

/// Load and orient an image from an in-memory buffer.
fn load_oriented_from_bytes(
    data: &[u8],
    orientation: Option<u32>,
) -> Result<DynamicImage, String> {
    let img = image::load_from_memory(data).map_err(|e| format!("Failed to decode image: {}", e))?;
    Ok(apply_exif_orientation(img, orientation))
}

fn load_and_orient_image<P: AsRef<Path>>(path: P, orientation: Option<u32>) -> Result<DynamicImage, String> {
    let img = image::open(&path).map_err(|e| format!("Failed to open image: {}", e))?;
    Ok(apply_exif_orientation(img, orientation))
}

/// Bump whenever thumbnail-generation semantics change: the key hashes only
/// path+size+mtime, so existing on-disk entries would otherwise keep serving
/// pixels produced by the old code (e.g. pre-mirror-support orientation).
const THUMBNAIL_CACHE_VERSION: u64 = 2;

/// Deterministic cache key: same path+size+mtime → same file, stable across
/// runs (DefaultHasher::new has fixed keys).
fn thumbnail_cache_key(path: &str, size_bytes: u64, mtime_secs: u64) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    THUMBNAIL_CACHE_VERSION.hash(&mut hasher);
    path.hash(&mut hasher);
    size_bytes.hash(&mut hasher);
    mtime_secs.hash(&mut hasher);
    format!("{:016x}{:016x}", hasher.finish(), size_bytes)
}

/// Warm-cache lookup: return the stored thumbnail for a file without reading
/// any of the original bytes. `None` means a miss (or an entry missing its
/// dimensions sidecar); the caller then falls back to the decode path, which
/// can recover dimensions from the image header.
pub fn try_cached_thumbnail(
    cache_dir: &Path,
    path: &str,
    size_bytes: u64,
    mtime_secs: u64,
) -> Option<(String, String, u32, u32)> {
    let thumb_dir = cache_dir.join("thumbnails");
    let key = thumbnail_cache_key(path, size_bytes, mtime_secs);
    let cache_file = thumb_dir.join(format!("{}.jpg", key));
    let dims_file = thumb_dir.join(format!("{}.json", key));
    if !cache_file.exists() {
        return None;
    }

    let raw = std::fs::read_to_string(&dims_file).ok()?;
    let value = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    let w = value.get("w").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
    let h = value.get("h").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
    if w == 0 || h == 0 {
        return None;
    }

    let jpeg_bytes = std::fs::read(&cache_file).ok()?;
    let data_url = format!("data:image/jpeg;base64,{}", BASE64.encode(jpeg_bytes));
    Some((data_url, cache_file.to_string_lossy().to_string(), w, h))
}

/// Encode the thumbnail into `cache_dir/thumbnails` (skipping decode on a
/// warm cache) and return it as a base64 data URL plus original dimensions.
/// The data URL goes over IPC as in 1.4.x: the asset protocol cannot serve
/// the cache directory on Unix (dot-dir + require_literal_leading_dot).
pub fn generate_thumbnail_cached(
    data: &[u8],
    path: &str,
    size_bytes: u64,
    mtime_secs: u64,
    cache_dir: &Path,
    max_edge: u32,
    orientation: Option<u32>,
) -> Result<(String, String, u32, u32), String> {
    let thumb_dir = cache_dir.join("thumbnails");
    let key = thumbnail_cache_key(path, size_bytes, mtime_secs);
    let cache_file = thumb_dir.join(format!("{}.jpg", key));
    let dims_file = thumb_dir.join(format!("{}.json", key));

    let (jpeg_bytes, orig_w, orig_h) = if cache_file.exists() {
        // Cache hit: no decode, no encode — read the stored JPEG back.
        // Original dimensions come from the sidecar written on first encode,
        // so warm-cache imports keep the same width/height as the first import.
        let (mut w, mut h) = (0, 0);
        if let Ok(raw) = std::fs::read_to_string(&dims_file) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                w = v.get("w").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
                h = v.get("h").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
            }
        }
        if w == 0 || h == 0 {
            // The sidecar write is fire-and-forget, so a hit without one is
            // possible (failed/interrupted first run). Recover the dimensions
            // from the image header only — far cheaper than a full decode —
            // and backfill the sidecar for next time.
            if let Ok(reader) = image::ImageReader::new(Cursor::new(data)).with_guessed_format() {
                if let Ok((dw, dh)) = reader.into_dimensions() {
                    // Oriented dimensions: orientation 5-8 swap width/height.
                    let (ow, oh) = if matches!(orientation, Some(5..=8)) {
                        (dh, dw)
                    } else {
                        (dw, dh)
                    };
                    w = ow;
                    h = oh;
                    let _ = std::fs::write(&dims_file, format!("{{\"w\":{},\"h\":{}}}", w, h));
                }
            }
        }
        (
            std::fs::read(&cache_file).map_err(|e| format!("Failed to read thumbnail cache: {}", e))?,
            w,
            h,
        )
    } else {
        let img = load_oriented_from_bytes(data, orientation)?;
        let (orig_w, orig_h) = img.dimensions();
        let thumb = if orig_w <= max_edge && orig_h <= max_edge {
            img
        } else {
            img.thumbnail(max_edge, max_edge)
        };

        std::fs::create_dir_all(&thumb_dir)
            .map_err(|e| format!("Failed to create thumbnail cache dir: {}", e))?;
        let tmp = thumb_dir.join(format!(".{}.tmp", key));
        // Encode + finalize inside a closure so a failure anywhere removes the
        // half-written tmp file instead of leaking it forever.
        let write_result: Result<(), String> = (|| {
            let file = std::fs::File::create(&tmp)
                .map_err(|e| format!("Failed to create cache file: {}", e))?;
            let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(
                std::io::BufWriter::new(file),
                85,
            );
            encoder
                .encode_image(&thumb)
                .map_err(|e| format!("Failed to encode thumbnail: {}", e))?;
            std::fs::rename(&tmp, &cache_file)
                .map_err(|e| format!("Failed to finalize cache file: {}", e))?;
            Ok(())
        })();
        if let Err(e) = write_result {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
        // Sidecar with the original (oriented) dimensions so a cache hit can
        // report them without decoding the JPEG.
        let _ = std::fs::write(
            &dims_file,
            format!("{{\"w\":{},\"h\":{}}}", orig_w, orig_h),
        );
        (
            std::fs::read(&cache_file).map_err(|e| format!("Failed to read thumbnail cache: {}", e))?,
            orig_w,
            orig_h,
        )
    };

    let data_url = format!("data:image/jpeg;base64,{}", BASE64.encode(jpeg_bytes));
    Ok((data_url, cache_file.to_string_lossy().to_string(), orig_w, orig_h))
}

/// Keep the thumbnail cache bounded: drop the oldest files beyond 800 entries.
/// Takes the app cache root (the same dir `generate_thumbnail_cached` receives):
/// the engine owns the `thumbnails` subdirectory name for both, so the caller
/// cannot accidentally prune one level too high and silently never enforce the
/// cap. Called once per import batch (not per photo).
pub fn prune_thumbnails(cache_dir: &Path) {
    const MAX_FILES: usize = 800;
    let thumb_dir = cache_dir.join("thumbnails");
    let Ok(entries) = std::fs::read_dir(&thumb_dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, std::path::PathBuf)> = entries
        .filter_map(|entry| {
            let p = entry.ok()?.path();
            if p.extension().and_then(|x| x.to_str()) != Some("jpg") {
                return None;
            }
            let meta = p.metadata().ok()?;
            Some((meta.modified().ok()?, p))
        })
        .collect();
    if files.len() <= MAX_FILES {
        return;
    }
    files.sort_by_key(|(t, _)| *t);
    let excess = files.len() - MAX_FILES;
    for (_, p) in files.into_iter().take(excess) {
        let _ = std::fs::remove_file(&p);
        // Also drop the dimensions sidecar that belongs to this entry.
        let sidecar = p.with_extension("json");
        let _ = std::fs::remove_file(sidecar);
    }
}

pub fn load_full_image_data_url<P: AsRef<Path>>(path: P, orientation: Option<u32>) -> Result<String, String> {
    let path_ref = path.as_ref();
    let ext = path_ref.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    // Any non-1 orientation needs pixel work now: mirror/transposed cases
    // (2/4/5/7) cannot be fixed by the viewer honoring the tag, and exports
    // rewrite the tag to 1 once the pixels are corrected.
    let need_rotation = matches!(orientation, Some(2..=8));

    // If no rotation needed and file is standard JPEG/PNG/WebP, read 100% UNTOUCHED RAW BYTES directly!
    // This avoids double compression artifacts and guarantees 100% master original fidelity.
    if !need_rotation && matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp") {
        let bytes = std::fs::read(path_ref).map_err(|e| format!("Failed to read raw file bytes: {}", e))?;
        let mime = match ext.as_str() {
            "png" => "image/png",
            "webp" => "image/webp",
            _ => "image/jpeg",
        };
        let b64 = BASE64.encode(bytes);
        return Ok(format!("data:{};base64,{}", mime, b64));
    }

    // If rotation is required or RAW format, decode and encode with 100% max quality
    let img = load_and_orient_image(path_ref, orientation)?;
    let mut buffer = Cursor::new(Vec::new());

    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buffer, 100);
    encoder.encode_image(&img)
        .map_err(|e| format!("Failed to encode full image: {}", e))?;

    let base64_str = BASE64.encode(buffer.into_inner());
    let data_url = format!("data:image/jpeg;base64,{}", base64_str);

    Ok(data_url)
}

/// Extract APP1 (EXIF/XMP), APP2 (ICC profile), and APP13 (IPTC) segments from JPEG bytes.
fn extract_jpeg_metadata_chunks(data: &[u8]) -> Vec<Vec<u8>> {
    let mut chunks = Vec::new();
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return chunks;
    }

    let mut cursor = 2;
    while cursor + 4 <= data.len() {
        if data[cursor] != 0xFF {
            break;
        }
        let marker = data[cursor + 1];
        // SOS (Start of Scan) or EOI marks the end of header segments
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        // Markers without length field
        if marker == 0xD8 || (marker >= 0xD0 && marker <= 0xD7) || marker == 0x01 || marker == 0x00 {
            cursor += 2;
            continue;
        }

        let length = ((data[cursor + 2] as usize) << 8) | (data[cursor + 3] as usize);
        if length < 2 || cursor + 2 + length > data.len() {
            break;
        }

        let chunk_end = cursor + 2 + length;
        // APP1 (EXIF, XMP), APP2 (ICC Profile), APP13 (IPTC)
        if marker == 0xE1 || marker == 0xE2 || marker == 0xED {
            chunks.push(data[cursor..chunk_end].to_vec());
        }

        cursor = chunk_end;
    }
    chunks
}

/// Inject metadata chunks into a target JPEG directly after SOI (or after JFIF APP0 if present).
fn inject_metadata_chunks(target: &[u8], metadata_chunks: &[Vec<u8>]) -> Vec<u8> {
    if metadata_chunks.is_empty() || target.len() < 4 || target[0] != 0xFF || target[1] != 0xD8 {
        return target.to_vec();
    }

    // Determine insertion position: after SOI (2) or after APP0 if the first segment is APP0
    let mut insert_pos = 2;
    if target.len() >= 6 && target[2] == 0xFF && target[3] == 0xE0 {
        let app0_len = ((target[4] as usize) << 8) | (target[5] as usize);
        if 4 + app0_len <= target.len() {
            insert_pos = 2 + 2 + app0_len;
        }
    }

    let mut output = Vec::with_capacity(target.len() + metadata_chunks.iter().map(|c| c.len()).sum::<usize>());
    output.extend_from_slice(&target[..insert_pos]);
    for chunk in metadata_chunks {
        output.extend_from_slice(chunk);
    }
    output.extend_from_slice(&target[insert_pos..]);
    output
}

/// Rewrite the Orientation tag (0x0112) of IFD0 inside a TIFF block to 1
/// ("normal / no rotation needed").
///
/// Returns `None` when the block is not a parsable EXIF TIFF structure (the
/// caller then keeps the original bytes untouched).
fn set_tiff_orientation_to_normal(tiff: &[u8]) -> Option<Vec<u8>> {
    if tiff.len() < 8 {
        return None;
    }
    let big_endian = match &tiff[0..2] {
        b"II" => false,
        b"MM" => true,
        _ => return None,
    };
    let read_u16 = |b: &[u8]| -> u16 {
        if big_endian {
            ((b[0] as u16) << 8) | b[1] as u16
        } else {
            ((b[1] as u16) << 8) | b[0] as u16
        }
    };
    let read_u32 = |b: &[u8]| -> u32 {
        if big_endian {
            ((b[0] as u32) << 24) | ((b[1] as u32) << 16) | ((b[2] as u32) << 8) | b[3] as u32
        } else {
            ((b[3] as u32) << 24) | ((b[2] as u32) << 16) | ((b[1] as u32) << 8) | b[0] as u32
        }
    };
    let write_u16 = |b: &mut [u8], v: u16| {
        if big_endian {
            b[0] = (v >> 8) as u8;
            b[1] = v as u8;
        } else {
            b[0] = v as u8;
            b[1] = (v >> 8) as u8;
        }
    };

    // TIFF header: byte order (2) + magic 42 (2) + IFD0 offset (4)
    if read_u16(&tiff[2..4]) != 42 {
        return None;
    }
    let ifd0_off = read_u32(&tiff[4..8]) as usize;
    if ifd0_off + 2 > tiff.len() {
        return None;
    }
    let entry_count = read_u16(&tiff[ifd0_off..ifd0_off + 2]) as usize;
    let entries_start = ifd0_off + 2;
    // 12 bytes per entry + 4 bytes for the next-IFD offset
    let entries_end = entries_start.checked_add(entry_count.checked_mul(12)?)?;
    if entries_end.checked_add(4)? > tiff.len() {
        return None;
    }

    let mut out = tiff.to_vec();
    for i in 0..entry_count {
        let e = entries_start + i * 12;
        let tag = read_u16(&out[e..e + 2]);
        if tag != 0x0112 {
            continue;
        }
        let typ = read_u16(&out[e + 2..e + 4]);
        let count = read_u32(&out[e + 4..e + 8]);
        // Only rewrite SHORT(3) with a single value stored inline.
        if typ != 3 || count != 1 {
            continue;
        }
        write_u16(&mut out[e + 8..e + 10], 1);
        return Some(out);
    }
    // No Orientation tag present: nothing to rewrite, report success so the
    // chunk is used as-is.
    Some(out)
}

/// Normalize an extracted APP1/APP2/APP13 segment for re-injection.
///
/// The rendered canvas already contains orientation-applied pixels (the browser
/// applies EXIF orientation when drawing, and the Rust loader pre-rotates), so
/// re-injecting the original APP1 with a stale Orientation tag would make
/// EXIF-aware viewers rotate the exported file a second time. We keep every
/// other tag (and XMP/ICC/IPTC segments) untouched and only force Orientation
/// back to 1.
fn normalize_metadata_chunk(chunk: &[u8]) -> Vec<u8> {
    if chunk.len() < 4 || chunk[0] != 0xFF || chunk[1] != 0xE1 {
        return chunk.to_vec();
    }
    let seg_len = ((chunk[2] as usize) << 8) | chunk[3] as usize;
    if seg_len < 2 || 2 + seg_len > chunk.len() {
        return chunk.to_vec();
    }
    let payload = &chunk[4..2 + seg_len];
    // Only EXIF blocks start with the "Exif\0\0" signature; XMP APP1 blocks
    // must be passed through untouched.
    if payload.len() < 6 || &payload[0..6] != b"Exif\0\0" {
        return chunk.to_vec();
    }
    match set_tiff_orientation_to_normal(&payload[6..]) {
        Some(tiff) => {
            let mut out = Vec::with_capacity(chunk.len());
            out.extend_from_slice(&chunk[..4]);
            out.extend_from_slice(b"Exif\0\0");
            out.extend_from_slice(&tiff);
            out
        }
        None => chunk.to_vec(),
    }
}

pub fn save_binary_image<P: AsRef<Path>>(
    output_path: P,
    bytes: &[u8],
    format: &str,
    quality: u8,
    source_path: Option<&str>,
) -> Result<(), String> {
    if let Some(parent) = output_path.as_ref().parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Failed to create parent dir: {}", e))?;
    }

    let is_jpeg_output = format.eq_ignore_ascii_case("jpeg") || format.eq_ignore_ascii_case("jpg");

    // The frontend already encodes the canvas in the requested format, so this
    // branch only fires if a lossless PNG buffer ever arrives for a JPEG save
    // (kept as a safety net; the normal path writes the bytes untouched).
    let mut final_bytes = if is_jpeg_output && bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        let img = image::load_from_memory(bytes)
            .map_err(|e| format!("Failed to decode image buffer: {}", e))?;
        let mut buffer = Cursor::new(Vec::new());
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buffer, quality);
        encoder.encode_image(&img)
            .map_err(|e| format!("Failed to encode JPEG: {}", e))?;
        buffer.into_inner()
    } else {
        bytes.to_vec()
    };

    // If output is JPEG and source_path is supplied, preserve original EXIF, XMP and ICC profile
    if is_jpeg_output {
        if let Some(src) = source_path {
            if let Ok(src_bytes) = std::fs::read(src) {
                let metadata_chunks: Vec<Vec<u8>> = extract_jpeg_metadata_chunks(&src_bytes)
                    .iter()
                    .map(|c| normalize_metadata_chunk(c))
                    .collect();
                if !metadata_chunks.is_empty() {
                    final_bytes = inject_metadata_chunks(&final_bytes, &metadata_chunks);
                }
            }
        }
    }

    std::fs::write(&output_path, final_bytes)
        .map_err(|e| format!("Failed to write output file: {}", e))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_extract_and_inject_metadata() {
        // Construct a mock JPEG with APP1 (EXIF) and APP2 (ICC)
        let mut mock_source = Vec::new();
        mock_source.extend_from_slice(&[0xFF, 0xD8]); // SOI
        // APP1: len = 6 (including 2 len bytes + 4 payload)
        mock_source.extend_from_slice(&[0xFF, 0xE1, 0x00, 0x06, 0x45, 0x78, 0x69, 0x66]); // "Exif"
        // APP2: len = 5
        mock_source.extend_from_slice(&[0xFF, 0xE2, 0x00, 0x05, 0x49, 0x43, 0x43]); // "ICC"
        // SOS
        mock_source.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x02]);

        let chunks = extract_jpeg_metadata_chunks(&mock_source);
        assert_eq!(chunks.len(), 2, "Should extract exactly APP1 and APP2");
        assert_eq!(chunks[0][1], 0xE1);
        assert_eq!(chunks[1][1], 0xE2);

        // Target clean JPEG
        let target_jpeg = vec![0xFF, 0xD8, 0xFF, 0xDA, 0x00, 0x02];
        let injected = inject_metadata_chunks(&target_jpeg, &chunks);

        assert_eq!(injected[0..2], [0xFF, 0xD8]);
        assert_eq!(injected[2..4], [0xFF, 0xE1]);
        assert!(injected.len() > target_jpeg.len());
    }

    // ---- Test helpers for building / reading minimal EXIF blocks ----

    fn put_u16(v: &mut Vec<u8>, x: u16, be: bool) {
        if be {
            v.push((x >> 8) as u8);
            v.push(x as u8);
        } else {
            v.push(x as u8);
            v.push((x >> 8) as u8);
        }
    }

    fn put_u32(v: &mut Vec<u8>, x: u32, be: bool) {
        if be {
            v.extend_from_slice(&[(x >> 24) as u8, (x >> 16) as u8, (x >> 8) as u8, x as u8]);
        } else {
            v.extend_from_slice(&[x as u8, (x >> 8) as u8, (x >> 16) as u8, (x >> 24) as u8]);
        }
    }

    /// Build an APP1 EXIF segment whose IFD0 carries Orientation + Make.
    fn build_exif_app1(be: bool, orientation: u16) -> Vec<u8> {
        let mut tiff = Vec::new();
        if be {
            tiff.extend_from_slice(b"MM");
        } else {
            tiff.extend_from_slice(b"II");
        }
        put_u16(&mut tiff, 42, be); // TIFF magic
        put_u32(&mut tiff, 8, be); // IFD0 offset

        // IFD0: 2 entries
        put_u16(&mut tiff, 2, be);
        // Orientation (0x0112), SHORT, count 1, inline value
        put_u16(&mut tiff, 0x0112, be);
        put_u16(&mut tiff, 3, be);
        put_u32(&mut tiff, 1, be);
        put_u16(&mut tiff, orientation, be);
        put_u16(&mut tiff, 0, be); // pad value field to 4 bytes
        // Make (0x010F), ASCII, count 6, offset
        let make_str = b"NIKON\0";
        let make_offset = 8 + 2 + 2 * 12 + 4;
        put_u16(&mut tiff, 0x010F, be);
        put_u16(&mut tiff, 2, be);
        put_u32(&mut tiff, make_str.len() as u32, be);
        put_u32(&mut tiff, make_offset as u32, be);
        // next IFD offset
        put_u32(&mut tiff, 0, be);
        tiff.extend_from_slice(make_str);

        let mut payload = b"Exif\0\0".to_vec();
        payload.extend_from_slice(&tiff);
        let mut seg = Vec::new();
        seg.extend_from_slice(&[0xFF, 0xE1]);
        let len = (payload.len() + 2) as u16;
        seg.extend_from_slice(&[(len >> 8) as u8, len as u8]);
        seg.extend_from_slice(&payload);
        seg
    }

    /// Read the Orientation value back out of an APP1 EXIF segment.
    fn read_orientation_from_app1(seg: &[u8], be: bool) -> u16 {
        assert_eq!(&seg[0..2], &[0xFF, 0xE1]);
        let seg_len = ((seg[2] as usize) << 8) | seg[3] as usize;
        let payload = &seg[4..2 + seg_len];
        assert_eq!(&payload[0..6], b"Exif\0\0");
        let tiff = &payload[6..];
        assert_eq!(if be { &tiff[0..2] } else { &tiff[0..2] }, if be { b"MM" } else { b"II" });
        let rd16 = |b: &[u8]| -> u16 {
            if be {
                ((b[0] as u16) << 8) | b[1] as u16
            } else {
                ((b[1] as u16) << 8) | b[0] as u16
            }
        };
        let rd32 = |b: &[u8]| -> u32 {
            if be {
                ((b[0] as u32) << 24) | ((b[1] as u32) << 16) | ((b[2] as u32) << 8) | b[3] as u32
            } else {
                ((b[3] as u32) << 24) | ((b[2] as u32) << 16) | ((b[1] as u32) << 8) | b[0] as u32
            }
        };
        let ifd0 = rd32(&tiff[4..8]) as usize;
        let count = rd16(&tiff[ifd0..ifd0 + 2]) as usize;
        for i in 0..count {
            let e = ifd0 + 2 + i * 12;
            if rd16(&tiff[e..e + 2]) == 0x0112 {
                assert_eq!(rd16(&tiff[e + 2..e + 4]), 3, "Orientation must stay SHORT");
                return rd16(&tiff[e + 8..e + 10]);
            }
        }
        panic!("Orientation tag not found");
    }

    #[test]
    fn test_normalize_exif_orientation_both_endiannesses() {
        for be in [false, true] {
            for original in [3u16, 6, 8] {
                let seg = build_exif_app1(be, original);
                let normalized = normalize_metadata_chunk(&seg);

                assert_eq!(normalized.len(), seg.len(), "segment length must not change");
                let diffs: Vec<usize> = normalized
                    .iter()
                    .zip(seg.iter())
                    .enumerate()
                    .filter(|(_, (a, b))| a != b)
                    .map(|(i, _)| i)
                    .collect();
                assert_eq!(diffs.len(), 1, "only the orientation value may change, got {:?}", diffs);
                assert_eq!(read_orientation_from_app1(&normalized, be), 1);
            }
        }
    }

    #[test]
    fn test_normalize_keeps_orientation_one_untouched() {
        let seg = build_exif_app1(false, 1);
        let normalized = normalize_metadata_chunk(&seg);
        assert_eq!(normalized, seg, "an already-normal orientation must pass through");
    }

    #[test]
    fn test_xmp_app1_segment_is_untouched() {
        let mut payload = b"http://ns.adobe.com/xap/1.0/\0".to_vec();
        payload.extend_from_slice(b"<x:xmpmeta>orientation=6</x:xmpmeta>");
        let mut seg = Vec::new();
        seg.extend_from_slice(&[0xFF, 0xE1]);
        let len = (payload.len() + 2) as u16;
        seg.extend_from_slice(&[(len >> 8) as u8, len as u8]);
        seg.extend_from_slice(&payload);

        assert_eq!(normalize_metadata_chunk(&seg), seg, "XMP must never be rewritten");
    }

    #[test]
    fn test_non_exif_segments_are_untouched() {
        let icc = vec![0xFF, 0xE2, 0x00, 0x05, 0x49, 0x43, 0x43];
        assert_eq!(normalize_metadata_chunk(&icc), icc);

        let garbage = vec![0xFF, 0xE1, 0x00, 0x04, 0x01, 0x02];
        assert_eq!(normalize_metadata_chunk(&garbage), garbage);
    }

    #[test]
    fn test_save_binary_image_normalizes_orientation() {
        let dir = std::env::temp_dir().join(format!(
            "photomark_save_test_{}_{}",
            std::process::id(),
            line!()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.jpg");
        let out = dir.join("out.jpg");

        // Source JPEG carrying Orientation=6 EXIF (portrait shot)
        let mut jpeg = Vec::new();
        jpeg.extend_from_slice(&[0xFF, 0xD8]); // SOI
        jpeg.extend_from_slice(&build_exif_app1(false, 6));
        jpeg.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x02]); // SOS
        jpeg.extend_from_slice(&[0x00, 0x01, 0x02]); // fake scan data
        std::fs::write(&src, &jpeg).unwrap();

        // "Rendered" JPEG without any EXIF of its own
        let rendered = vec![0xFF, 0xD8, 0xFF, 0xDA, 0x00, 0x02, 0x00, 0x01];
        save_binary_image(&out, &rendered, "jpeg", 90, Some(src.to_str().unwrap())).unwrap();

        let result = std::fs::read(&out).unwrap();
        let chunks = extract_jpeg_metadata_chunks(&result);
        assert_eq!(chunks.len(), 1, "the EXIF APP1 must be re-injected");
        assert_eq!(chunks[0][1], 0xE1);
        assert_eq!(
            read_orientation_from_app1(&chunks[0], false),
            1,
            "exported EXIF must not claim a rotation the pixels no longer need"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_thumbnail_cache_hit_keeps_dimensions() {
        use image::{DynamicImage, RgbImage};

        let img = DynamicImage::ImageRgb8(RgbImage::new(64, 48));
        let mut buf = Cursor::new(Vec::new());
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 90)
            .encode_image(&img)
            .unwrap();
        let data = buf.into_inner();

        let dir = std::env::temp_dir().join(format!(
            "photomark_thumb_test_{}_{}",
            std::process::id(),
            line!()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // First import: cold cache, dimensions come from decoding.
        let (_, _, w1, h1) =
            generate_thumbnail_cached(&data, "/tmp/photo.jpg", 100, 12345, &dir, 512, None).unwrap();
        assert_eq!((w1, h1), (64, 48));

        // Second import of the same file: warm cache, dimensions come from the sidecar.
        let (_, _, w2, h2) =
            generate_thumbnail_cached(&data, "/tmp/photo.jpg", 100, 12345, &dir, 512, None).unwrap();
        assert_eq!((w2, h2), (64, 48), "warm cache must keep original dimensions");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_orientation_applies_all_eight_cases() {
        use image::{GenericImage, ImageBuffer, Rgb};

        // 3x2 with a unique marker at (2,0): RGB(80, 0, 0).
        let mut rgb: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::new(3, 2);
        for y in 0..2 {
            for x in 0..3 {
                rgb.put_pixel(x, y, Rgb([(x * 40) as u8, (y * 100) as u8, 0]));
            }
        }
        let base = DynamicImage::ImageRgb8(rgb);
        let marker = image::Rgba([80, 0, 0, 255]);

        // 2: flip horizontal — (2,0) -> (0,0)
        let o = apply_exif_orientation(base.clone(), Some(2));
        assert_eq!(o.dimensions(), (3, 2));
        assert_eq!(o.get_pixel(0, 0), marker);

        // 3: rotate 180 — (2,0) -> (0,1)
        let o = apply_exif_orientation(base.clone(), Some(3));
        assert_eq!(o.get_pixel(0, 1), marker);

        // 4: flip vertical — (2,0) -> (2,1)
        let o = apply_exif_orientation(base.clone(), Some(4));
        assert_eq!(o.get_pixel(2, 1), marker);

        // 5: transpose (main diagonal) — (2,0) -> (0,2), dims swap
        let o = apply_exif_orientation(base.clone(), Some(5));
        assert_eq!(o.dimensions(), (2, 3));
        assert_eq!(o.get_pixel(0, 2), marker);

        // 6: rotate 90 CW — (2,0) -> (1,2)
        let o = apply_exif_orientation(base.clone(), Some(6));
        assert_eq!(o.dimensions(), (2, 3));
        assert_eq!(o.get_pixel(1, 2), marker);

        // 7: transverse (anti-diagonal) — (2,0) -> (1,0)
        let o = apply_exif_orientation(base.clone(), Some(7));
        assert_eq!(o.dimensions(), (2, 3));
        assert_eq!(o.get_pixel(1, 0), marker);

        // 8: rotate 90 CCW — (2,0) -> (0,0)
        let o = apply_exif_orientation(base.clone(), Some(8));
        assert_eq!(o.dimensions(), (2, 3));
        assert_eq!(o.get_pixel(0, 0), marker);
    }

    #[test]
    fn test_thumbnail_dims_recovered_from_header_without_sidecar() {
        use image::{DynamicImage, RgbImage};

        let img = DynamicImage::ImageRgb8(RgbImage::new(20, 10));
        let mut buf = Cursor::new(Vec::new());
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 90)
            .encode_image(&img)
            .unwrap();
        let data = buf.into_inner();

        let dir = std::env::temp_dir().join(format!(
            "photomark_thumb_dims_{}_{}",
            std::process::id(),
            line!()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // Portrait shot stored as a landscape sensor image: orientation 6
        // rotates the pixels, so the oriented size is 10x20.
        let (_url, _path, w1, h1) =
            generate_thumbnail_cached(&data, "/tmp/rot.jpg", 7, 99, &dir, 512, Some(6)).unwrap();
        assert_eq!((w1, h1), (10, 20));

        // Simulate the fire-and-forget sidecar write having failed.
        let key = thumbnail_cache_key("/tmp/rot.jpg", 7, 99);
        std::fs::remove_file(dir.join("thumbnails").join(format!("{}.json", key))).unwrap();

        let (_, _, w2, h2) =
            generate_thumbnail_cached(&data, "/tmp/rot.jpg", 7, 99, &dir, 512, Some(6)).unwrap();
        assert_eq!(
            (w2, h2),
            (10, 20),
            "header fallback must apply the 5-8 width/height swap"
        );

        // The sidecar must be backfilled so the next hit needs no fallback.
        assert!(dir.join("thumbnails").join(format!("{}.json", key)).exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_prune_enforces_cap_from_cache_root() {
        let dir = std::env::temp_dir().join(format!(
            "photomark_prune_test_{}_{}",
            std::process::id(),
            line!()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let thumb_dir = dir.join("thumbnails");
        std::fs::create_dir_all(&thumb_dir).unwrap();

        for i in 0..810 {
            std::fs::write(thumb_dir.join(format!("{:04}.jpg", i)), b"junk").unwrap();
        }

        // The cache ROOT is the documented parameter — this is what commands.rs
        // passes. A regression that scans one level too high would find no .jpg
        // files and leave all 810 in place.
        prune_thumbnails(&dir);

        let remaining = std::fs::read_dir(&thumb_dir).unwrap().count();
        assert_eq!(remaining, 800, "the 800-entry cap must be enforced");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
