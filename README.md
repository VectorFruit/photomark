<div align="center">

# 📷 PhotoMark

**基于 Tauri 2.0 + Rust 的照片 EXIF 水印与相框工具**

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

## 简介

PhotoMark 读取照片的 EXIF 信息，给照片加上相框和参数水印。界面用 TypeScript 和 Canvas 渲染，EXIF 解析和图片输出由 Rust 完成，基于 Tauri 2.0 运行在系统 WebView 上，安装包和内存占用比 Electron 方案小。

## 安装

### Arch Linux (AUR)

```bash
yay -S photomark
# 或
paru -S photomark
```

## 功能

### 相框模板

- **经典底栏**：照片下方是参数栏，可带品牌 Logo
- **画廊相框**：四边留白，参数居中在底部
- **拍立得**：复古拍立得样式
- **极简微章**：右下角半透明胶囊水印
- **居中大标**：画廊展签式居中品牌大标
- **电影宽银幕**：上下黑边与胶片装饰
- **复古胶卷 / 中画幅胶片**：片基、齿孔与倒片刻度
- **反转片幻灯夹**：幻灯框装裱
- **画廊典藏展签 / 现代街拍配方卡**：左右分栏的展签与配方卡
- **单反取景器**：模拟相机光学取景器，经典尼康荧光绿液晶参数条（数字 0 呈现为标志性 o 字形）

### 相框与参数

- 背景：白色、深色、毛玻璃、自定义颜色
- 可调项：边距、底栏高度、字号、字重、圆角、阴影、毛玻璃强度、水印上下位置
- 可显示内容：相机型号、镜头、曝光参数、拍摄日期、自定义签名；焦距可选实际值 / 35mm 等效 / 两者
- 品牌 Logo 按 EXIF 自动匹配，也可手动指定；尼康机型会换成官方机型字形
- 机型字形缺失时自动回退为排版型号文字
- 字体：内置思源黑体 / 思源宋体 / Brass Mono / DSEG7 LCD，也可选用本机安装的字体
- 单反取景器模板另有五组内置字体风格（Barlow Semi Condensed、Rajdhani、Share Tech Mono、未来荧黑、得意黑），数码管颜色可选绿 / 橙 / 白

### 界面

- 暗房风格的全幅舞台：照片铺满可用区域，背景是照片主色驱动的环境光晕；所有面板以毛玻璃浮层悬浮在舞台之上
- 底部胶片条：缩略图带齿孔与帧号，可拖拽排序、悬停移除；上方一行取景器式读数显示文件名、相机、镜头与曝光参数
- 右侧检查器分为「相框 / 内容 / 光感 / 导出」四页，可收起并记住状态；预览区可用 Ctrl+滚轮缩放（普通滚轮为平移）
- 沉浸模式（Z 或工具栏按钮，Esc 退出）：收起全部面板，只留照片
- 预览先用缩略图即时出图，再按舞台尺寸换用原片的高清版本重绘
- 环境光颜色可跟随照片主色，强度分三档，可关闭
- 6 组主题色；深浅色主题，可跟随系统；中英双语
- 快捷键：←/→ 切换照片，Space 按住看原图，F 适应屏幕，+/− 缩放，E 导出，Delete 移除，Z 沉浸模式，? 帮助
- 启动时恢复上次的照片列表

### 导出

- 格式：JPEG / PNG / WebP；JPEG 质量 0–100 连续可调
- 单张与批量导出，保持原分辨率
- 文件名模板支持 `{filename}`、`{model}`、`{date}` 等变量
- 导出过的照片再次导入时使用磁盘缩略图缓存，几乎不用等待

### 实验性 CLI（批处理 / Agent）

- 无界面命令行：`photomark render / info / templates / config`，复用桌面版同一套渲染引擎与 EXIF 语义
- 支持目录批量、预设 JSON、`--set` 逐项覆盖、`--dry-run` 与 `--json` 机器可读输出
- JPEG 导出同样保留原片 EXIF / XMP / ICC 元数据
- 详见 [cli/README.md](./cli/README.md)；构建：`yarn build:cli`，运行：`yarn cli <args>`

## 效果预览

![横构图效果](docs/assets/DSC_0427_framed.jpg)

![竖构图效果](docs/assets/DSC_0693_framed.jpg)

## 支持的格式

- 输入：JPG / JPEG / PNG / WebP / TIFF / TIF（桌面端支持 TIFF；浏览器预览模式仅支持 JPG / PNG / WebP）
- 导出：JPEG（可选品质）、PNG、WebP

## 架构

![PhotoMark 架构](docs/assets/photomark-architecture.svg)

PhotoMark 桌面端由 WebView 前端与 Rust 核心协作：前者在系统 WebView 中管理照片与相框配置并完成 Canvas 渲染，后者承担 EXIF 解析、缩略图缓存和文件写入。实验性 CLI 在 Node 中复用同一套渲染模块，以无头方式批量出图，方便脚本与 Agent 集成。导出时桌面端优先经 asset 协议直读原片（图中绿色路径），TIFF 或读取失败时回退到 Rust 解码；JPEG 成品会保留原片的 EXIF/XMP/ICC 元数据，并将 Orientation 归一为 1。

## 开发

### 环境要求

- Node.js >= 18
- Yarn
- Rust >= 1.80
- Linux 系统依赖（Arch Linux 示例）：

  ```bash
  sudo pacman -S --needed webkit2gtk-4.1 gtk3 libsoup3 cairo gdk-pixbuf2 glib2
  ```

### 本地开发

```bash
git clone https://github.com/vectorfruit/photomark.git
cd photomark
yarn install
yarn tauri dev
```

## 许可证

本项目基于 [GPL-3.0](./LICENSE) 协议开源。

内置字体：[Noto Sans SC](https://fonts.google.com/noto/specimen/Noto+Sans+SC)、[Noto Serif SC](https://fonts.google.com/noto/specimen/Noto+Serif+SC)、[Brass Mono](https://fonts.google.com/specimen/Brass+Mono)、[DSEG](https://www.keshikan.net/fonts-e.html)、[Barlow Semi Condensed](https://fonts.google.com/specimen/Barlow+Semi+Condensed)、[Rajdhani](https://fonts.google.com/specimen/Rajdhani)、[Share Tech Mono](https://fonts.google.com/specimen/Share+Tech+Mono)、[未来荧黑 Glow Sans](https://github.com/welai/glow-sans)、[得意黑 Smiley Sans](https://github.com/atelier-anchor/smiley-sans)（SIL Open Font License）。
