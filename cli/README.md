# PhotoMark CLI (experimental)

> ⚠️ **实验性功能 / Experimental.** 命令行接口用于批处理与 Agent 集成，接口可能随版本变化。
> 渲染引擎与桌面版完全相同（复用 `src/renderer/canvasRenderer.ts`），EXIF 语义与 Rust 后端逐条对齐。

Headless batch rendering of PhotoMark's EXIF watermarks & frames — no GUI, no WebView.
The CLI reuses the desktop app's canvas renderer through a native Skia canvas
(`@napi-rs/canvas`), so CLI output matches the desktop app: same 12 templates, same
bundled fonts, same Nikon model glyphs, same EXIF display strings.

## Requirements

- Node.js >= 18.19
- A full source checkout (the CLI reads `public/` logos & fonts from the repo)

## Build & run

```bash
cd cli
npm install
npm run build          # bundles to cli/dist/photomark.cjs
node dist/photomark.cjs help
```

From the repo root: `yarn build:cli` then `yarn cli <args>`.

## Commands

| Command | Purpose |
| --- | --- |
| `photomark render <input...> [options]` | Render frames onto photos (single or batch) |
| `photomark info <input...>` | EXIF + dimensions as JSON (machine-first) |
| `photomark templates [--json]` | List the 12 template ids (+ legacy aliases) |
| `photomark config` | Print the default `FrameConfig` JSON (mergeable preset format) |
| `photomark help` / `--version` | Help / version |

Inputs are JPG/JPEG/PNG/WebP files and/or directories (non-recursive unless `-r`).
TIFF remains desktop-only. Exit codes: `0` success · `1` some photos failed · `2` usage/config error.

## Render options

```
-o, --output <path>          Output dir (default ./photomark-out), or a single
                             .jpg/.png/.webp file path for exactly one input
-t, --template <id>          bottom_bar border polaroid minimal_badge center_brand
                             cinematic film_roll medium_format museum_matte
                             street_split slide_mount viewfinder
-c, --config <file|->        Partial FrameConfig JSON ('-' reads stdin)
    --set <key=value>        Override one field, repeatable (JSON values or text)
-f, --format <jpeg|png|webp> Encoder format (default jpeg)
-q, --quality <0-100>        Encoder quality (default 100)
    --filename-template <t>  {filename} {model} {make} {lens} {date} {index}
                             {width} {height} — default '{filename}_framed'
    --lang <zh|en>           Watermark language (default zh)
    --background <type>      white | dark | frosted_blur | custom
    --background-color <hex> Custom background (implies custom)
    --font-family <name>     Bundled or system-installed family
    --note <text>            Custom signature / note
    --logo <id>              auto | none | custom | sony canon nikon leica fujifilm
                             hasselblad panasonic olympus dji ricoh pentax sigma zeiss
    --logo-file <path>       Custom logo image (implies --logo custom)
    --no-logo                Hide the brand logo
    --focal-mode <mode>      physical | equiv35mm | both
    --film-simulation <text> Film simulation label
-r, --recursive              Recurse into input directories
    --overwrite              Replace existing outputs (default: '(1)' suffixes)
    --dry-run                Plan outputs + read EXIF, render nothing
    --json                   Machine-readable summary on stdout
    --print-config           Dump resolved config to stderr
    --quiet                  Silence progress on stderr
```

Every `FrameConfig` field is settable via `--set` (see `photomark config` for the
full key list and defaults): `paddingPercent`, `bottomBarHeightPercent`,
`fontSizeScale`, `fontWeight`, `secondaryFontWeight`, `borderRadius`, `shadowRadius`,
`shadowOpacity`, `blurIntensity`, `contentVerticalOffset`, `logoSizeScale`,
`showMake/showModel/showLens/showParams/showDate`, `filmFrameNo`, `filmExp`,
`filmCode`, `showDxBarcode`, `showNeighborFrames`, `showLightLeak`, `showDateStamp`,
`cineMetaText`, `showSoundTrack`, `showFilmGrain`, `showAfBrackets`,
`showViewfinderGrid`, `viewfinderColor`, `viewfinderFontStyle`, ...
Unknown keys, bad enum values and out-of-range numbers fail fast with exit code 2.

## Examples

```bash
# Batch a folder with the viewfinder template, machine-readable summary
photomark render ./photos -o ./out -t viewfinder --json

# One photo, polaroid frame, wider matte, custom signature
photomark render a.jpg -o a_framed.jpg -t polaroid \
  --set paddingPercent=8 --set customNote='© Me 2026'

# Preset file + overrides, WebP output
photomark render ./photos -c preset.json --set showDate=false -f webp -q 85

# Inspect before rendering
photomark info ./photos -r
photomark render ./photos -o ./out --dry-run --json
```

## Agent / script integration

- `--json` puts a single summary object on stdout; progress stays on stderr:

  ```json
  {
    "ok": true, "dryRun": false, "total": 3, "succeeded": 3, "failed": 0,
    "outputDir": "/abs/out",
    "results": [
      { "input": "/abs/a.jpg", "output": "/abs/out/a_framed.jpg",
        "width": 6000, "height": 4400, "bytes": 1234567 }
    ]
  }
  ```

- Per-photo failures never abort the batch; they appear as `error` entries and
  flip the exit code to 1.
- `photomark config` + `photomark templates --json` are discovery endpoints: an
  agent can fetch the schema, build a preset, and validate it with `--dry-run`.
- JPEG exports preserve the source EXIF/XMP/ICC/IPTC segments (Orientation
  normalized to 1), exactly like the desktop export path.
- Output naming and `(1)` collision suffixes match the GUI batch export.

## Limitations (experimental)

- Input formats: JPG/JPEG/PNG/WebP only (TIFF needs the Rust desktop decoder).
- Photos are processed sequentially; very large batches are CPU-bound.
- System fonts resolve through the native font manager; the GUI's font picker
  list is not exposed as a command.
- Not part of the AUR/AppImage/Windows packages yet; run from a source checkout.

## Development

```bash
npm run typecheck   # tsc --noEmit (includes the shared GUI renderer)
npm test            # node:test unit + end-to-end suites (43 tests)
npm run build       # esbuild bundle -> dist/photomark.cjs
```

Layout: `src/exif.ts` and `src/jpegMetadata.ts` are line-by-line ports of
`src-tauri/src/exif_reader.rs` and the metadata half of `image_engine.rs`;
`src/dom.ts` provides the minimal browser globals the shared renderer needs;
everything else is CLI plumbing. The GUI code under `../src` is untouched.