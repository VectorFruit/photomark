use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use rayon::prelude::*;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use crate::exif_reader::read_exif_from_memory;
use crate::image_engine::{
    generate_thumbnail_cached, load_full_image_data_url, prune_thumbnails, save_binary_image,
    try_cached_thumbnail,
};
use crate::models::{ExifData, PhotoInfo};

#[derive(Clone, Serialize)]
pub struct ProgressEvent {
    pub current: usize,
    pub total: usize,
    pub filename: String,
    pub percent: u8,
}

#[tauri::command]
pub async fn load_photos(app: AppHandle, paths: Vec<String>) -> Result<Vec<PhotoInfo>, String> {
    // Heavy decode work runs on a blocking thread so the async runtime stays free.
    tauri::async_runtime::spawn_blocking(move || load_photos_blocking(app, paths))
        .await
        .map_err(|e| format!("load_photos task failed: {}", e))
}

fn load_photos_blocking(app: AppHandle, paths: Vec<String>) -> Vec<PhotoInfo> {
    let total = paths.len();
    let counter = Arc::new(AtomicUsize::new(0));
    let thumb_cache_dir: Option<PathBuf> = app
        .path()
        .app_cache_dir()
        .ok()
        .map(|d| d.join("thumbnails"));

    // One import task holds the whole file bytes plus a fully decoded image
    // (hundreds of MB for high-MP photos); cap the pool so a large batch
    // cannot transiently allocate that once per core.
    let max_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(1, 4);
    let pool = rayon::ThreadPoolBuilder::new().num_threads(max_threads).build();

    let process = |p_str: &String| -> Result<PhotoInfo, String> {
        let outcome = process_photo_path(p_str, thumb_cache_dir.as_deref());

        // Progress counts every processed path — failures included — or the
        // bar plateaus below 100% whenever anything fails.
        let curr = counter.fetch_add(1, Ordering::SeqCst) + 1;
        let percent = ((curr as f64 / total as f64) * 100.0).round() as u8;
        let filename = Path::new(p_str)
            .file_name()
            .map(|f| f.to_string_lossy().to_string())
            .unwrap_or_else(|| p_str.clone());
        let _ = app.emit(
            "parse-progress",
            ProgressEvent {
                current: curr,
                total,
                filename,
                percent,
            },
        );

        outcome
    };

    let outcomes: Vec<Result<PhotoInfo, String>> = match &pool {
        Ok(pool) => pool.install(|| paths.par_iter().map(process).collect()),
        Err(_) => paths.iter().map(process).collect(),
    };

    let (oks, failures): (Vec<Result<PhotoInfo, String>>, Vec<Result<PhotoInfo, String>>) =
        outcomes.into_iter().partition(|r| r.is_ok());

    // One bounded-cache sweep per import batch (not per photo). The engine
    // owns the "thumbnails" subdirectory name — pass the same cache root the
    // thumbnail generator gets.
    if let Some(dir) = &thumb_cache_dir {
        prune_thumbnails(dir);
    }

    if !failures.is_empty() {
        // Frontend surfaces these as a toast; report file names, not paths.
        let names: Vec<String> = failures
            .into_iter()
            .filter_map(|r| r.err())
            .map(|msg| {
                Path::new(&msg)
                    .file_name()
                    .map(|f| f.to_string_lossy().to_string())
                    .unwrap_or(msg)
            })
            .collect();
        let _ = app.emit("parse-failed", names);
    }

    oks.into_iter().filter_map(|r| r.ok()).collect()
}

/// EXIF lives in the APP1/TIFF header near the start of the file; reading this
/// much covers every camera file in practice. XMP extraction scans the same
/// window (see exif_reader::XMP_SCAN_BYTES).
const EXIF_HEAD_BYTES: u64 = 512 * 1024;

/// Parse EXIF from just the file head. Falls back to a full read when the head
/// contains no usable EXIF — a truncated container can hide a late segment.
fn read_exif_from_head(path: &Path) -> ExifData {
    use std::io::Read;

    let mut head = Vec::new();
    let head_ok = std::fs::File::open(path)
        .and_then(|file| file.take(EXIF_HEAD_BYTES).read_to_end(&mut head))
        .is_ok();
    if !head_ok {
        return ExifData::default();
    }

    let exif = read_exif_from_memory(&head);
    if exif.make.is_none() && exif.model.is_none() && exif.datetime.is_none() {
        if let Ok(data) = std::fs::read(path) {
            return read_exif_from_memory(&data);
        }
    }
    exif
}

/// Parse a single photo file. `Err` carries the file path (the caller reduces
/// it to a file name for the failure report).
fn process_photo_path(p_str: &String, thumb_cache_dir: Option<&Path>) -> Result<PhotoInfo, String> {
    let path = Path::new(p_str);
    if !path.exists() || !path.is_file() {
        return Err(p_str.clone());
    }

    let filename = path
        .file_name()
        .ok_or_else(|| p_str.clone())?
        .to_string_lossy()
        .to_string();
    let metadata = std::fs::metadata(path).map_err(|_| p_str.clone())?;
    let size_bytes = metadata.len();
    let mtime_secs = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);

    // Warm cache: the original file is only needed for EXIF here, so read a
    // small head instead of the whole (possibly 25 MB) file. Session restore
    // of a large folder used to re-read every original just to find that the
    // thumbnail was already cached.
    if let Some(dir) = thumb_cache_dir {
        if let Some((thumbnail_data_url, thumbnail_path, w, h)) =
            try_cached_thumbnail(dir, p_str, size_bytes, mtime_secs)
        {
            let mut exif = read_exif_from_head(path);
            if exif.width.is_none() && w > 0 {
                exif.width = Some(w);
            }
            if exif.height.is_none() && h > 0 {
                exif.height = Some(h);
            }
            return Ok(PhotoInfo {
                id: format!("{}_{}", p_str, size_bytes),
                path: p_str.clone(),
                filename,
                size_bytes,
                exif,
                thumbnail_data_url: Some(thumbnail_data_url),
                thumbnail_path: Some(thumbnail_path),
            });
        }
    }

    // Cold path: single read — EXIF, XMP and decode all work off this buffer.
    let data = std::fs::read(path).map_err(|_| p_str.clone())?;

    // 1. Read EXIF
    let mut exif = read_exif_from_memory(&data);
    // 2. Thumbnail: encode once into the on-disk cache (warm cache
    //    skips decode + encode), deliver as a base64 data URL over IPC.
    let (thumbnail_data_url, _thumbnail_path, w, h) = match thumb_cache_dir {
        Some(dir) => match generate_thumbnail_cached(
            &data,
            p_str,
            size_bytes,
            mtime_secs,
            dir,
            1440,
            exif.orientation,
        ) {
            Ok((url, p, w, h)) => (Some(url), Some(p), Some(w), Some(h)),
            Err(_) => (None, None, None, None),
        },
        None => (None, None, None, None),
    };

    // A zero dimension means "unknown" (e.g. unreadable dims sidecar) and must
    // not override None — it would leak into {width}/{height} filename vars.
    if exif.width.is_none() && w.unwrap_or(0) > 0 {
        exif.width = w;
    }
    if exif.height.is_none() && h.unwrap_or(0) > 0 {
        exif.height = h;
    }

    let id = format!("{}_{}", p_str, size_bytes);

    Ok(PhotoInfo {
        id,
        path: p_str.clone(),
        filename,
        size_bytes,
        exif,
        thumbnail_data_url,
        thumbnail_path: _thumbnail_path,
    })
}

#[tauri::command]
pub async fn load_full_photo(path: String, orientation: Option<u32>) -> Result<String, String> {
    // Full decode + q100 re-encode + base64 block for seconds on big files;
    // keep that off the async runtime exactly like load_photos does.
    tauri::async_runtime::spawn_blocking(move || load_full_image_data_url(&path, orientation))
        .await
        .map_err(|e| format!("load_full_photo task failed: {}", e))?
}

/// Read an image file verbatim as a base64 data URL for small UI assets such as
/// custom logo/stamp uploads. The photo loader decodes and re-encodes through
/// the image crate, which cannot handle SVG and needlessly recompresses PNG/WebP
/// logos; this path preserves the original bytes (and SVG stays vector).
#[tauri::command]
pub async fn read_image_file_data_url(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let p = Path::new(&path);
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        let mime = match ext.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            "svg" => "image/svg+xml",
            _ => return Err(format!("Unsupported image format: .{}", ext)),
        };
        let metadata = std::fs::metadata(p).map_err(|e| format!("Unable to read file: {}", e))?;
        if !metadata.is_file() {
            return Err("Not a file".to_string());
        }
        const MAX_ASSET_BYTES: u64 = 20 * 1024 * 1024;
        if metadata.len() > MAX_ASSET_BYTES {
            return Err("Image file is too large (max 20 MB)".to_string());
        }
        let bytes = std::fs::read(p).map_err(|e| format!("Unable to read file: {}", e))?;
        Ok(format!("data:{};base64,{}", mime, BASE64.encode(bytes)))
    })
    .await
    .map_err(|e| format!("read_image_file_data_url task failed: {}", e))?
}

/// Enumerate installed system font family names (sorted, cached per process).
#[tauri::command]
pub async fn list_system_fonts() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        static FAMILIES: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
        let families = FAMILIES.get_or_init(|| {
            let mut list = font_kit::source::SystemSource::new()
                .all_families()
                .unwrap_or_default();
            list.sort_by_key(|f| f.to_lowercase());
            list
        });
        families.clone()
    })
    .await
    .map_err(|e| format!("list_system_fonts task failed: {}", e))
}

#[tauri::command]
pub async fn save_rendered_photo_binary(
    output_path: String,
    data_base64: String,
    format: String,
    quality: u8,
    source_path: Option<String>,
) -> Result<bool, String> {
    // Base64 decode + metadata injection + disk write are all blocking work;
    // keep them off the async runtime like the other heavy commands.
    tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
        let data = BASE64
            .decode(data_base64.as_bytes())
            .map_err(|e| format!("Failed to decode base64 image data: {}", e))?;
        save_binary_image(&output_path, &data, &format, quality, source_path.as_deref())?;
        Ok(true)
    })
    .await
    .map_err(|e| format!("save_rendered_photo_binary task failed: {}", e))?
}

/// Resolve a non-conflicting output path inside `output_dir`.
/// If `filename` already exists, append `(1)`, `(2)`, ... before the extension.
#[tauri::command]
pub fn resolve_unique_path(output_dir: String, filename: String) -> Result<String, String> {
    let dir = Path::new(&output_dir);
    let candidate = dir.join(&filename);
    if !candidate.exists() {
        return Ok(candidate.to_string_lossy().to_string());
    }

    let stem = Path::new(&filename)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| filename.clone());
    let ext = Path::new(&filename)
        .extension()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();

    for i in 1..=9999 {
        let name = if ext.is_empty() {
            format!("{}({})", stem, i)
        } else {
            format!("{}({}).{}", stem, i, ext)
        };
        let candidate = dir.join(&name);
        if !candidate.exists() {
            return Ok(candidate.to_string_lossy().to_string());
        }
    }

    Err("无法为输出文件生成唯一名称（同名文件过多）".to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn system_font_enumeration_finds_families() {
        let mut families = font_kit::source::SystemSource::new()
            .all_families()
            .expect("font enumeration failed");
        assert!(!families.is_empty(), "no system fonts found");
        families.sort_by_key(|f| f.to_lowercase());
        assert!(families.first().unwrap().len() > 0);
    }
}
