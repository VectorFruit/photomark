<div align="center">

# 📷 PhotoMark

**Photo EXIF watermark and frame studio built with Tauri 2.0 + Rust**

[![CI & AppImage Build](https://github.com/vectorfruit/photomark/actions/workflows/ci.yml/badge.svg)](https://github.com/vectorfruit/photomark/actions/workflows/ci.yml)
[![AUR](https://img.shields.io/aur/version/photomark?label=AUR&color=1793d1)](https://aur.archlinux.org/packages/photomark)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)
[![Tauri](https://img.shields.io/badge/Tauri-2.0-24C8D8.svg?logo=tauri&logoColor=white)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-1.80+-dea584.svg?logo=rust&logoColor=white)](https://www.rust-lang.org)
[![Vite](https://img.shields.io/badge/Vite-6.0+-646CFF.svg?logo=vite&logoColor=white)](https://vitejs.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-3178C6.svg?logo=typescript&logoColor=white)](https://www.typescriptlang.org)

</div>

> **语言 / Language:** [中文](./README.md) | [English](./README.en.md)

---

## Introduction

PhotoMark reads a photo's EXIF data and renders it into a framed image with a metadata watermark. The UI is TypeScript + Canvas; EXIF parsing and image output are handled in Rust. It runs on the system WebView through Tauri 2.0, so the package and memory footprint stay smaller than Electron alternatives.

## Install

### Arch Linux (AUR)

```bash
yay -S photomark
# or
paru -S photomark
```

## Features

### Frame templates

- **Classic bottom bar**: metadata strip under the photo, optional brand logo
- **Gallery border**: even margins with a centered caption at the bottom
- **Polaroid**: retro instant-print style
- **Minimal badge**: translucent capsule in the bottom-right corner
- **Center brand**: gallery-label lockup, brand set large and centered
- **Cinematic**: letterboxed with film-mark decoration
- **Film roll / Medium format**: film base, sprockets and rebate markings
- **Slide mount**: mounted 35mm slide
- **Museum matte / Street recipe card**: two-column label and recipe card
- **DSLR Viewfinder**: camera optical viewfinder with classic Nikon green LCD status strip (zeros styled as iconic lowercase 'o')

### Frame & settings

- Backgrounds: white, dark, frosted blur, custom color
- Adjustable: padding, bottom bar height, font size, font weight, corner radius, shadow, blur intensity, watermark vertical position
- Display options: camera model, lens, exposure parameters, date, custom signature; focal length as physical / 35mm equivalent / both
- Brand logos auto-detected from EXIF, or selected manually; Nikon models are set in the official model glyphs
- Falls back to typeset model text when no glyph set exists
- Fonts: bundled Noto Sans SC / Noto Serif SC / Brass Mono / DSEG7 LCD, plus fonts installed on your system
- The DSLR Viewfinder template adds five bundled font styles (Barlow Semi Condensed, Rajdhani, Share Tech Mono, Glow Sans, Smiley Sans), and its segment readout comes in green / orange / white

### Interface

- Darkroom-style full-bleed stage: the photo fills the free area over an ambient glow driven by its dominant color, and every panel floats above it as frosted glass
- Filmstrip along the bottom: perforated frames with edge numbers, drag to reorder, hover to remove; a viewfinder-style read-out above it shows file name, camera, lens and exposure
- The inspector on the right is split into Frame / Content / Light / Export pages and can be collapsed (state is remembered); Ctrl+wheel zooms the preview (plain wheel pans)
- Focus mode (Z or the toolbar button, Esc to leave) hides every panel and leaves only the photo
- The preview paints instantly from the thumbnail, then repaints from a sharp copy of the original sized to the stage
- Ambient light color follows the photo, three intensity levels, can be turned off
- 6 accent palettes; light / dark themes with follow-system mode; Chinese / English
- Keyboard shortcuts: ←/→ navigate, Space original, F fit, +/− zoom, E export, Delete remove, Z focus mode, ? help
- Restores the last photo list on launch

### Export

- Formats: JPEG / PNG / WebP; JPEG quality adjustable 0–100
- Single and batch export at original resolution
- Filename templates with variables such as `{filename}`, `{model}`, `{date}`
- Previously imported photos use a disk thumbnail cache, so reopening is nearly instant

### Experimental CLI (batch / agents)

- Headless command line: `photomark render / info / templates / config`, reusing the desktop renderer and EXIF semantics
- Directory batches, preset JSON files, per-field `--set` overrides, `--dry-run` and machine-readable `--json` output
- JPEG exports preserve the source EXIF / XMP / ICC metadata, like the desktop path
- See [cli/README.md](./cli/README.md); build with `yarn build:cli`, run with `yarn cli <args>`

## Showcase

![Landscape example](docs/assets/DSC_0427_framed.jpg)

![Portrait example](docs/assets/DSC_0693_framed.jpg)

## Supported formats

- Input: JPG / JPEG / PNG / WebP / TIFF / TIF (TIFF on desktop; browser preview mode supports JPG / PNG / WebP)
- Export: JPEG (selectable quality), PNG, WebP

## Development

### Requirements

- Node.js >= 18
- Yarn
- Rust >= 1.80
- Linux system packages (Arch Linux example):

  ```bash
  sudo pacman -S --needed webkit2gtk-4.1 gtk3 libsoup3 cairo gdk-pixbuf2 glib2
  ```

### Local development

```bash
git clone https://github.com/vectorfruit/photomark.git
cd photomark
yarn install
yarn tauri dev
```

## License

This project is licensed under [GPL-3.0](./LICENSE).

Bundled fonts: [Noto Sans SC](https://fonts.google.com/noto/specimen/Noto+Sans+SC), [Noto Serif SC](https://fonts.google.com/noto/specimen/Noto+Serif+SC), [Brass Mono](https://fonts.google.com/specimen/Brass+Mono), [DSEG](https://www.keshikan.net/fonts-e.html), [Barlow Semi Condensed](https://fonts.google.com/specimen/Barlow+Semi+Condensed), [Rajdhani](https://fonts.google.com/specimen/Rajdhani), [Share Tech Mono](https://fonts.google.com/specimen/Share+Tech+Mono), [Glow Sans](https://github.com/welai/glow-sans), [Smiley Sans](https://github.com/atelier-anchor/smiley-sans) (SIL Open Font License).
