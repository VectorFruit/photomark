#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Nikon Z 系列字形矢量化工具 (Raster -> Vector Glyph Tracer)

把型号 Logo 源图里的一个字形描成矢量，产出 z_glyphs/ 约定的「紧凑版 + 基线对齐版」
SVG 对，并可把路径同步进渲染端数据模块 nikonGlyphsData.ts。

数据源与库内其它字形一致：仓库根目录下被 .gitignore 忽略的 *.png 官方 Logo 裁图
(如 Z52C.png、Z70.png)。

用法
----
  # 1. 量排版：各连通域在字形网格里的位置 (ℤ = 395.67 高)，用来写拼装器的常数
  python3 trace_glyph.py --measure ../../Z52C.png

  # 2. 描一个字形 (--comp 取自 --measure 输出的 # 列)
  python3 trace_glyph.py ../../Z52C.png --comp 3 --key c_roman --source-name Z52C.png

  # 3. 精度自测：对已知矢量描一遍并报告误差
  python3 trace_glyph.py --selftest

外部依赖：numpy、Pillow，以及 potrace、rsvg-convert 两个命令行工具。

算法与依据
----------
1. 墨迹覆盖率：把每个像素投影到「背景色 -> 墨色」轴上，得到 0~1 的覆盖率。抗锯齿
   双色渲染的 50% 等值线就是原始矢量边缘所在，所以对覆盖率图而非原图取阈值，边缘
   可以定位到亚像素。
2. 上采样后切 50%：先把覆盖率双三次放大再切，等值线的量化误差缩小到 1/倍数 像素。
3. 高斯平滑 --smooth：斜边的覆盖率采样会随像素栅格以 1 像素为周期起伏 (纹波)。
   potrace 的拟合走廊只有 1 个输入像素，远窄于纹波，不平滑会每一步都出一段。对称的
   高斯模糊不移动直边的 50% 等值线，只低通掉纹波。默认 8 倍上采样配 sigma 4，即
   0.5 个源像素。
4. potrace 拟合三次曲线，再统一换算到字形网格：最左侧连通域视为双线 ℤ，令其高为
   395.67 (与库内 glyph_Z 一致)，其余尺寸按同一比例缩放。

自检 (每次描摹都会跑，映射出错直接报错)
----------------------------------------
  * 原生分辨率下与源图连通域的 IoU；
  * 把写出的路径画回来源栅格，与未平滑的 50% 轮廓比较平均 / 最大偏差 (源像素)。

精度 (selftest 对已知矢量的实测，单位源像素)
--------------------------------------------
  直边与圆弧  0.04 RMS；
  尖角        削掉约 0.4~0.5 —— 像素覆盖率是面积积分，50% 等值线天然切掉角尖；
  圆弧顶点    最坏向内 0.13 —— potrace 的多边形顶点只能落在像素中心，上采样倍数
              越高越小 (4 倍时约 0.16)。与平滑量、优化容差都无关，已实测排除。
以上折合字形单位均不到 0.2 (字高的 0.1%)，在水印尺寸下不可见。

排版测量 (--measure) 用未平滑掩膜的包围盒，每条边有 ±1/8 像素的量化误差；需要更准
的极值位置时，直接描出来取路径包围盒。
"""

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from typing import Callable

import numpy as np
from PIL import Image

GLYPH_Z_HEIGHT = 395.67   # 库内 glyph_Z 的高度，即字形网格的大字标准字高
ALIGNED_BASELINE = 403.0  # 对齐版的统一基线
ALIGNED_CANVAS_H = 413.0  # 对齐版画布标准高
FILL = "#231f20"
POTRACE_UNIT = 1000       # potrace 输出坐标精度：每个位图像素 1000 单位
MEASURE_UPSCALE = 8       # 排版测量用的上采样倍数 (1/8 像素量化)

Pt = tuple[float, float]
# 子路径：以 ("M", p) 开头，后接若干 ("L", p) / ("C", c1, c2, p)，以 ("Z",) 结束
Subpaths = list[list[tuple]]


# ==============================================================================
# 1. 图像 -> 覆盖率 / 连通域
# ==============================================================================

def load_rgb(path: str) -> np.ndarray:
    return np.asarray(Image.open(path).convert("RGB")).astype(np.float64)


def coverage(rgb: np.ndarray, bg: np.ndarray, ink: np.ndarray) -> np.ndarray:
    """墨迹覆盖率 0~1。bg 可以是单色，也可以是与图像同形的背景色场。"""
    axis = ink - bg
    denom = (axis * axis).sum(axis=-1, keepdims=True)
    proj = ((rgb - bg) * axis).sum(axis=-1, keepdims=True)
    return np.clip(proj / denom, 0.0, 1.0)[..., 0]


def global_bg_ink(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """背景色取四角中位数，墨色取离背景最远的颜色 (深底浅字、浅底深字都适用)。"""
    corners = np.stack([rgb[0, 0], rgb[0, -1], rgb[-1, 0], rgb[-1, -1]])
    bg = np.median(corners, axis=0)
    dist = np.sqrt(((rgb - bg) ** 2).sum(axis=2))
    return bg, rgb[np.unravel_index(int(dist.argmax()), dist.shape)]


def box_sum(a: np.ndarray, radius: int) -> np.ndarray:
    """(2r+1)^2 窗口求和，图像外按 0 计。"""
    pad = np.pad(a, ((radius, radius), (radius, radius)) + ((0, 0),) * (a.ndim - 2))
    cs = np.pad(pad.cumsum(0).cumsum(1), ((1, 0), (1, 0)) + ((0, 0),) * (a.ndim - 2))
    k = 2 * radius + 1
    return cs[k:, k:] - cs[:-k, k:] - cs[k:, :-k] + cs[:-k, :-k]


def local_bg(rgb: np.ndarray, alpha: np.ndarray, radius: int = 9) -> np.ndarray:
    """Logo 压在非单色底 (如虚化照片) 上时的背景色场：剔除墨迹后在窗口内平均。"""
    keep = (alpha < 0.05).astype(np.float64)
    num = box_sum(rgb * keep[..., None], radius)
    den = box_sum(keep, radius)
    corners = np.stack([rgb[0, 0], rgb[0, -1], rgb[-1, 0], rgb[-1, -1]])
    fallback = np.median(corners, axis=0)
    return np.where((den > 1e-9)[..., None], num / np.maximum(den, 1e-9)[..., None], fallback)


def source_alpha(path: str, use_local_bg: bool = False) -> np.ndarray:
    rgb = load_rgb(path)
    bg, ink = global_bg_ink(rgb)
    alpha = coverage(rgb, bg, ink)
    if use_local_bg:
        alpha = coverage(rgb, local_bg(rgb, alpha), ink)
    return alpha


class UnionFind:
    def __init__(self) -> None:
        self.parent = [0]  # 下标 0 是哨兵

    def new(self) -> int:
        self.parent.append(len(self.parent))
        return len(self.parent) - 1

    def find(self, x: int) -> int:
        p = self.parent
        while p[x] != x:
            p[x] = p[p[x]]
            x = p[x]
        return x

    def union(self, a: int, b: int) -> None:
        a, b = self.find(a), self.find(b)
        if a != b:
            self.parent[max(a, b)] = min(a, b)


def label(mask: np.ndarray) -> tuple[np.ndarray, int]:
    """按行游程 + 并查集做 8 连通标注 (不依赖 scipy)，返回 1..n 的连续标号与个数。

    收尾时把每个用到的临时标号都过一遍 find()：U 形笔画的两只臂先被扫成两个组件、
    到底部才合并，若不规范化，靠后的那只臂会被误报成独立组件。
    """
    h, w = mask.shape
    uf = UnionFind()
    ids = np.zeros((h, w), dtype=np.int32)
    prev: list[list[int]] = []  # 上一行的游程 [起点, 终点(不含), 标号]
    for y in range(h):
        padded = np.concatenate(([False], mask[y], [False]))
        starts = np.flatnonzero(padded[1:] & ~padded[:-1])
        ends = np.flatnonzero(~padded[1:] & padded[:-1])
        cur = [[int(s), int(e), uf.new()] for s, e in zip(starts, ends)]
        j = 0
        for s, e, r in cur:
            # 游程 [s,e) 与 [ps,pe) 8 邻接 <=> ps <= e 且 pe >= s：先跳过完全在左侧的游程，
            # 再合并重叠的。(写成 e+1 会把水平方向隔一列的游程错误地并起来。)
            while j < len(prev) and prev[j][1] < s:
                j += 1
            k = j
            while k < len(prev) and prev[k][0] <= e:
                uf.union(r, prev[k][2])
                k += 1
        for s, e, r in cur:
            ids[y, s:e] = r
        prev = cur

    used = [int(v) for v in np.unique(ids) if v]
    roots = sorted({uf.find(v) for v in used})
    lut = np.zeros(max(used, default=0) + 1, dtype=np.int32)
    for i, root in enumerate(roots, start=1):
        lut[root] = i
    for v in used:
        lut[v] = lut[uf.find(v)]
    return lut[ids], len(roots)


def components(mask: np.ndarray) -> tuple[list[dict], np.ndarray]:
    """(从左到右排序的连通域, 标号图)。包围盒字段为闭区间像素下标。"""
    lab, n = label(mask)
    out = []
    for i in range(1, n + 1):
        ys, xs = np.nonzero(lab == i)
        out.append({"id": i, "x0": int(xs.min()), "x1": int(xs.max()),
                    "y0": int(ys.min()), "y1": int(ys.max()), "area": int(len(xs))})
    out.sort(key=lambda c: (c["x0"], c["y0"]))
    return out, lab


def upsample(alpha: np.ndarray, factor: int) -> np.ndarray:
    """覆盖率图的双三次放大，结果裁回 0~1。"""
    im = Image.fromarray(alpha.astype(np.float32), mode="F")
    im = im.resize((alpha.shape[1] * factor, alpha.shape[0] * factor), Image.BICUBIC)
    return np.clip(np.asarray(im).astype(np.float64), 0.0, 1.0)


# ==============================================================================
# 2. potrace 拟合
# ==============================================================================

def gaussian_blur(a: np.ndarray, sigma: float) -> np.ndarray:
    """可分离高斯模糊，边缘复制填充 (Pillow 的高斯模糊不支持浮点图)。"""
    if sigma <= 0:
        return a
    radius = max(1, int(round(3 * sigma)))
    x = np.arange(-radius, radius + 1, dtype=np.float64)
    kernel = np.exp(-(x * x) / (2 * sigma * sigma))
    kernel /= kernel.sum()
    for axis in (0, 1):
        padded = np.pad(a, radius, mode="edge")
        out = np.zeros_like(a, dtype=np.float64)
        for weight, shift in zip(kernel, range(-radius, radius + 1)):
            if axis == 0:
                out += weight * padded[radius + shift: radius + shift + a.shape[0],
                                       radius: radius + a.shape[1]]
            else:
                out += weight * padded[radius: radius + a.shape[0],
                                       radius + shift: radius + shift + a.shape[1]]
        a = out
    return a


def run_potrace(mask: np.ndarray, alphamax: float, opttol: float) -> str:
    """描一个布尔掩膜，返回合成单条 path 的 d 属性。"""
    with tempfile.TemporaryDirectory() as tmp:
        pbm, svg = os.path.join(tmp, "g.pbm"), os.path.join(tmp, "g.svg")
        with open(pbm, "wb") as f:
            f.write(b"P4\n%d %d\n" % (mask.shape[1], mask.shape[0]))
            f.write(np.packbits(mask, axis=1).tobytes())
        subprocess.run(
            ["potrace", "-s", "--flat", "-u", str(POTRACE_UNIT), "-a", str(alphamax),
             "-O", str(opttol), "-o", svg, pbm],
            check=True, capture_output=True,
        )
        text = open(svg, encoding="utf-8").read()
    return re.search(r'<path d="([^"]*)"', text).group(1)


def parse_path(d: str) -> Subpaths:
    """SVG path -> 子路径列表。覆盖 potrace 的输出与语法允许的写法：上一命令的隐式
    重复、相对坐标、以及 closepath 之后的相对 moveto (相对子路径起点)。"""
    tokens = re.findall(r"[MmLlCcZz]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?", d)
    subpaths: Subpaths = []
    cur: Pt = (0.0, 0.0)
    start: Pt = (0.0, 0.0)
    cmd: str | None = None
    i = 0
    while i < len(tokens):
        if tokens[i].isalpha():
            cmd = tokens[i]
            i += 1
        assert cmd is not None, "path 必须以命令开头"
        if cmd in "Zz":
            subpaths[-1].append(("Z",))
            cur = start
            cmd = None
            continue
        rel = cmd.islower()
        n = 6 if cmd in "Cc" else 2
        nums = [float(t) for t in tokens[i:i + n]]
        assert len(nums) == n, f"命令 {cmd} 的参数不完整"
        i += n
        pts = [(nums[j], nums[j + 1]) for j in range(0, n, 2)]
        if rel:
            pts = [(cur[0] + x, cur[1] + y) for x, y in pts]
        if cmd in "Mm":
            cur = pts[0]
            subpaths.append([("M", cur)])
            start = cur
            cmd = "l" if rel else "L"  # 其后的坐标对按 lineto 处理
        elif cmd in "Ll":
            subpaths[-1].append(("L", pts[0]))
            cur = pts[0]
        else:
            subpaths[-1].append(("C", pts[0], pts[1], pts[2]))
            cur = pts[2]
    return subpaths


def transform(subpaths: Subpaths, fx: Callable[[float, float], float],
              fy: Callable[[float, float], float]) -> Subpaths:
    """对每个点施加坐标映射。段 = 命令 + 它的点，故 s[1:] 恰是待映射的点。"""
    return [
        [(s[0],) + tuple((fx(x, y), fy(x, y)) for x, y in s[1:]) for s in sp]
        for sp in subpaths
    ]


def cubic_points(p0: Pt, c1: Pt, c2: Pt, p3: Pt, n: int) -> list[Pt]:
    out = []
    for i in range(1, n + 1):
        t = i / n
        u = 1 - t
        out.append((
            u ** 3 * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t ** 3 * p3[0],
            u ** 3 * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t ** 3 * p3[1],
        ))
    return out


def polyline(subpaths: Subpaths, n: int = 64) -> list[np.ndarray]:
    """展平成每条子路径一个点列 (求包围盒等几何量用)。"""
    out = []
    for sp in subpaths:
        start = sp[0][1]
        pts, cur = [start], start
        for s in sp[1:]:
            if s[0] == "L":
                pts.append(s[1])
                cur = s[1]
            elif s[0] == "C":
                pts.extend(cubic_points(cur, s[1], s[2], s[3], n))
                cur = s[3]
            else:  # Z：回到子路径起点
                pts.append(start)
                cur = start
        out.append(np.array(pts))
    return out


def fmt(v: float) -> str:
    return f"{v:.2f}"


def path_d(subpaths: Subpaths) -> str:
    """绝对坐标、两位小数的 d 字符串，与库内其它字形的写法一致。"""
    parts = []
    for sp in subpaths:
        parts.append(f"M {fmt(sp[0][1][0])} {fmt(sp[0][1][1])}")
        for s in sp[1:]:
            if s[0] == "L":
                parts.append(f"L {fmt(s[1][0])} {fmt(s[1][1])}")
            elif s[0] == "C":
                parts.append("C " + " ".join(f"{fmt(x)} {fmt(y)}" for x, y in s[1:]))
            else:
                parts.append("Z")
    return " ".join(parts)


# ==============================================================================
# 3. 渲染 (自检用)
# ==============================================================================

def render_svg(svg: str, w: int, h: int) -> np.ndarray:
    """rsvg 按精确像素尺寸渲染，返回 RGBA 数组。"""
    with tempfile.NamedTemporaryFile(suffix=".svg", delete=False) as f:
        f.write(svg.encode("utf-8"))
        name = f.name
    try:
        with tempfile.NamedTemporaryFile(suffix=".png") as out:
            subprocess.run(["rsvg-convert", "-w", str(w), "-h", str(h), "-o", out.name, name],
                           check=True, capture_output=True)
            im = Image.open(out.name).convert("RGBA")
    finally:
        os.unlink(name)
    return np.asarray(im)


def rasterize_svg(svg_path: str, zoom: float) -> np.ndarray:
    """按缩放倍数渲染 SVG 文件，返回 alpha 覆盖率 0~1。"""
    with tempfile.NamedTemporaryFile(suffix=".png") as out:
        subprocess.run(["rsvg-convert", "-z", str(zoom), "-o", out.name, svg_path],
                       check=True, capture_output=True)
        im = Image.open(out.name).convert("RGBA")
    return np.asarray(im).astype(np.float64)[..., 3] / 255.0


# ==============================================================================
# 4. 描摹
# ==============================================================================

class Grid:
    """上采样裁剪区的位置信息，用来把描出的路径精确画回来源栅格做自检。

    紧包围盒字形坐标 (x, y) 落在裁剪区栅格 (放大 hi 倍) 的位置：
        ((x + bx) * hi/k + ix * hi/upscale, (y + by) * hi/k + iy * hi/upscale)
    其中 (bx, by) 是路径包围盒原点 (字形单位)，(ix, iy) 是掩膜墨迹原点 (上采样像素)。
    """

    def __init__(self, x0: int, y0: int, w: int, h: int, upscale: int, k: float,
                 bx: float, by: float, ix: float, iy: float) -> None:
        self.x0, self.y0, self.w, self.h = x0, y0, w, h  # 裁剪区，源图像素
        self.upscale, self.k = upscale, k                # 掩膜放大倍数，字形单位/源像素
        self.bx, self.by, self.ix, self.iy = bx, by, ix, iy

    def render(self, d: str, hi: int = 0) -> np.ndarray:
        """把写出的紧包围盒路径 d 画回裁剪区栅格 (放大 hi 倍，默认取掩膜倍数)。"""
        hi = hi or self.upscale
        w, h = self.w * hi, self.h * hi
        svg = (
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" '
            f'viewBox="0 0 {w} {h}"><g transform="'
            f'translate({self.ix * hi / self.upscale:.4f},{self.iy * hi / self.upscale:.4f}) '
            f'scale({hi / self.k:.10g}) translate({self.bx:.6f},{self.by:.6f})" '
            f'fill="#000" fill-rule="evenodd"><path d="{d}"/></g></svg>'
        )
        return render_svg(svg, w, h)[..., 3] >= 127.5


def z_height(alpha: np.ndarray, zc: dict, upscale: int = MEASURE_UPSCALE) -> float:
    """双线 ℤ (最左连通域) 的亚像素高度：与描字形同一套上采样 + 50% 切分。"""
    y0, y1 = max(0, zc["y0"] - 2), zc["y1"] + 3
    x0, x1 = max(0, zc["x0"] - 2), zc["x1"] + 3
    comps, _ = components(upsample(alpha[y0:y1, x0:x1], upscale) >= 0.5)
    assert len(comps) == 1, "ℤ 的裁剪区内必须只有一个连通域"
    z = comps[0]
    return (z["y1"] + 1 - z["y0"]) / upscale


def trace(alpha: np.ndarray, comp: dict, z_h_px: float, upscale: int, smooth: float,
          alphamax: float, opttol: float) -> tuple[Subpaths, float, float, np.ndarray, Grid]:
    """描一个连通域。返回 (紧包围盒字形单位的子路径, 宽, 高, 未平滑的 50% 掩膜, Grid)。"""
    margin = 6
    x0, y0 = max(0, comp["x0"] - margin), max(0, comp["y0"] - margin)
    x1 = min(alpha.shape[1], comp["x1"] + 1 + margin)
    y1 = min(alpha.shape[0], comp["y1"] + 1 + margin)
    raw = upsample(alpha[y0:y1, x0:x1], upscale)
    field = gaussian_blur(raw, smooth) if smooth > 0 else raw
    cut = field >= 0.5
    comps, _ = components(cut)
    assert len(comps) == 1, f"裁剪区内有 {len(comps)} 个连通域，应为 1"

    k = GLYPH_Z_HEIGHT / z_h_px  # 字形单位 / 源像素
    ink = comps[0]

    # potrace 坐标是相对裁剪区的：-> 上采样裁剪像素 -> 绝对源像素 -> 以墨迹原点起算的字形单位
    def gx(x: float) -> float:
        return (x - x0 - ink["x0"] / upscale) * k

    def gy(y: float) -> float:
        return (y - y0 - ink["y0"] / upscale) * k

    h_px = cut.shape[0]
    sp = parse_path(run_potrace(cut, alphamax, opttol))
    sp = transform(sp, lambda x, y: x / POTRACE_UNIT, lambda x, y: h_px - y / POTRACE_UNIT)
    sp = transform(sp, lambda x, y: gx(x0 + x / upscale), lambda x, y: gy(y0 + y / upscale))
    polys = polyline(sp)
    xs = np.concatenate([p[:, 0] for p in polys])
    ys = np.concatenate([p[:, 1] for p in polys])
    # 路径自身包围盒离掩膜墨迹原点不应超过约一个上采样像素，否则说明坐标系映射错了
    assert max(abs(xs.min()), abs(ys.min())) < k / upscale * 1.5, (
        f"紧包围盒原点偏离墨迹原点: ({xs.min():.3f}, {ys.min():.3f})")
    w, h = float(xs.max() - xs.min()), float(ys.max() - ys.min())
    grid = Grid(x0, y0, x1 - x0, y1 - y0, upscale, k, float(xs.min()), float(ys.min()),
                ink["x0"], ink["y0"])
    sp = transform(sp, lambda x, y: x - xs.min(), lambda x, y: y - ys.min())
    return sp, w, h, raw >= 0.5, grid


# ==============================================================================
# 5. 自检
# ==============================================================================

def best_iou(a: np.ndarray, b: np.ndarray, max_shift: int = 3) -> tuple[float, int, int]:
    """两个同尺寸掩膜在 +-max_shift 整数平移内的最佳 IoU。"""
    best = (0.0, 0, 0)
    h, w = a.shape
    for dy in range(-max_shift, max_shift + 1):
        for dx in range(-max_shift, max_shift + 1):
            ys, ye = max(0, dy), min(h, h + dy)
            xs, xe = max(0, dx), min(w, w + dx)
            sa = a[ys:ye, xs:xe]
            sb = b[ys - dy:ye - dy, xs - dx:xe - dx]
            inter = int(np.logical_and(sa, sb).sum())
            union = int(np.logical_or(sa, sb).sum())
            iou = inter / union if union else 0.0
            if iou > best[0]:
                best = (iou, dx, dy)
    return best


def boundary4(m: np.ndarray) -> np.ndarray:
    """m 中至少有一个 4 邻居在外的像素 (内边界)。"""
    p = np.pad(m, 1)
    outside = ~p[1:-1, :-2] | ~p[1:-1, 2:] | ~p[:-2, 1:-1] | ~p[2:, 1:-1]
    return m & outside


def dilate8(m: np.ndarray) -> np.ndarray:
    """8 邻域膨胀一步。"""
    p = np.pad(m, 1)
    out = m.copy()
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dy or dx:
                out |= p[1 + dy: 1 + dy + m.shape[0], 1 + dx: 1 + dx + m.shape[1]]
    return out


def boundary_deviation(a: np.ndarray, b: np.ndarray) -> tuple[float, float, float]:
    """同一栅格上两个掩膜的比较：(IoU, 平均偏差, 最大偏差)，偏差以像素计。

    平均 = 不一致面积 / 边界长度，即沿轮廓的平均错位带宽；
    最大 = 8 邻域膨胀多少步后双方才互相覆盖对方，是最坏局部偏移的上界。
    """
    assert a.shape == b.shape, f"两个掩膜必须在同一栅格上: {a.shape} vs {b.shape}"
    inter = int(np.logical_and(a, b).sum())
    union = int(np.logical_or(a, b).sum())
    iou = inter / union if union else 0.0
    xor = int(np.logical_xor(a, b).sum())
    bnd = max(int(boundary4(a).sum()), int(boundary4(b).sum()), 1)
    reach_a, reach_b = a.copy(), b.copy()
    steps = 0
    while (b & ~reach_a).any() or (a & ~reach_b).any():
        reach_a, reach_b = dilate8(reach_a), dilate8(reach_b)
        steps += 1
        if steps > 64:
            break
    return iou, xor / bnd, steps


SVG = """<svg xmlns="http://www.w3.org/2000/svg"
     viewBox="0 0 {w} {h}"
     width="{w}" height="{h}">
  <!-- Nikon Z-Series Isolated Glyph: {key} ({what}, Source: {src}) -->
  <g id="{gid}" fill="{fill}" fill-rule="evenodd">
    <path d="{d}" />
  </g>
</svg>
"""


def write_glyph(subpaths: Subpaths, w: float, h: float, key: str, source_name: str,
                out_dir: str) -> None:
    """写出紧凑版 + 基线对齐版两个 SVG。"""
    tight_d = path_d(subpaths)
    aligned_d = path_d(transform(subpaths, lambda x, y: x,
                                 lambda x, y: y + ALIGNED_BASELINE - h))
    os.makedirs(out_dir, exist_ok=True)
    files = {
        f"glyph_{key}.svg": SVG.format(
            w=fmt(w), h=fmt(h), key=key, what=f"Tight Box: {w:.1f}x{h:.1f}px",
            src=source_name, gid=f"z-glyph-{key}", fill=FILL, d=tight_d),
        f"glyph_{key}_aligned.svg": SVG.format(
            w=fmt(w), h=fmt(ALIGNED_CANVAS_H), key=key,
            what=f"Baseline Aligned at Y={ALIGNED_BASELINE:.2f}px",
            src=source_name, gid=f"z-glyph-{key}-aligned", fill=FILL, d=aligned_d),
    }
    for name, body in files.items():
        with open(os.path.join(out_dir, name), "w", encoding="utf-8") as f:
            f.write(body)


def self_check(tight_path: str, d: str, alpha: np.ndarray, comp: dict, lab: np.ndarray,
               z_h_px: float, upscale: int, raw_cut: np.ndarray, grid: Grid,
               check_png: str | None = None) -> dict:
    """两项自检：与源图连通域的 IoU；与未平滑 50% 轮廓的平均 / 最大偏差 (源像素)。"""
    # 1) 原生分辨率
    g = rasterize_svg(tight_path, z_h_px / GLYPH_Z_HEIGHT) >= 0.5
    gys, gxs = np.nonzero(g)
    sub = g[gys.min():gys.max() + 1, gxs.min():gxs.max() + 1]
    cw, ch = comp["x1"] - comp["x0"] + 1, comp["y1"] - comp["y0"] + 1
    pad = 6
    height, width = max(ch, sub.shape[0]) + 2 * pad, max(cw, sub.shape[1]) + 2 * pad
    src = np.zeros((height, width), dtype=bool)
    src[pad:pad + ch, pad:pad + cw] = (
        lab[comp["y0"]:comp["y1"] + 1, comp["x0"]:comp["x1"] + 1] == comp["id"])
    gl = np.zeros((height, width), dtype=bool)
    gl[pad:pad + sub.shape[0], pad:pad + sub.shape[1]] = sub
    iou, dx, dy = best_iou(src, gl)
    if check_png:
        out = np.full((height, width, 3), 255, dtype=np.uint8)
        out[src & gl] = (35, 31, 32)
        out[src & ~gl] = (220, 40, 40)   # 只有源图
        out[~src & gl] = (40, 90, 220)   # 只有描摹结果
        zoom = max(1, round(700 / max(height, width)))
        Image.fromarray(out).resize((width * zoom, height * zoom), Image.NEAREST).save(check_png)

    # 2) 把写出的路径 (已舍入的 d) 画回来源栅格
    hi = grid.render(d)
    if not hi.any():
        raise RuntimeError("自检栅格为空：Grid 坐标映射有误")
    hi_iou, dev_mean, dev_max = boundary_deviation(hi, raw_cut)
    return {
        "iou_vs_source": round(iou, 4),
        "iou_shift": [dx, dy],
        "vs_raw_contour": {
            "iou": round(hi_iou, 5),
            "mean_dev_px": round(dev_mean / upscale, 4),
            "max_dev_px": round(dev_max / upscale, 4),
        },
    }


# ==============================================================================
# 6. 数据模块同步 (nikonGlyphsData.ts)
# ==============================================================================

# Z_GLYPHS 的一个条目，固定 5 行：
#   "c": {
#     "width": 169.66,
#     "height": 185.2,
#     "d": "M ..."
#   },
ENTRY_RE = re.compile(
    r'  "(?P<key>[^"]+)": \{\n'
    r'    "width": (?P<width>[\d.]+),\n'
    r'    "height": (?P<height>[\d.]+),\n'
    r'    "d": "(?P<d>(?:[^"\\]|\\.)*)"\n'
    r'  \}(?P<comma>,?)\n'
)


def sync_data_module(data_path: str, key: str, width: float, height: float, d: str) -> str:
    """把一个字形写进 nikonGlyphsData.ts 的 Z_GLYPHS (有则替换，无则按键名排序插入)。

    返回 "replaced" 或 "inserted"。整段按原格式重建，未改动的条目逐字节不变；
    条目之间只要出现正则认不出的内容就直接报错，避免静默改坏文件。
    """
    with open(data_path, encoding="utf-8") as f:
        text = f.read()
    head = "export const Z_GLYPHS: Record<string, GlyphInfo> = {\n"
    start = text.index(head) + len(head)
    end = text.index("\n};", start) + 1  # 指向结尾 "};" 里 "}" 的位置
    block = text[start:end]

    entries = []
    pos = 0
    for m in ENTRY_RE.finditer(block):
        assert m.start() == pos, f"Z_GLYPHS 有无法识别的内容: {block[pos:m.start()]!r}"
        entries.append([m.group("key"), m.group("width"), m.group("height"), m.group("d")])
        pos = m.end()
    assert entries and pos == len(block), f"Z_GLYPHS 末尾有无法识别的内容: {block[pos:]!r}"

    new = [key, json.dumps(round(width, 2)), json.dumps(round(height, 2)), d]
    keys = [e[0] for e in entries]
    if key in keys:
        entries[keys.index(key)] = new
        action = "replaced"
    else:
        entries.append(new)
        entries.sort(key=lambda e: e[0])  # 与 JS 对象键的默认顺序一致 (码元序)
        action = "inserted"

    rebuilt = "".join(
        f'  "{k}": {{\n    "width": {w},\n    "height": {h},\n    "d": "{d_}"\n  }}'
        f'{"," if i < len(entries) - 1 else ""}\n'
        for i, (k, w, h, d_) in enumerate(entries)
    )
    with open(data_path, "w", encoding="utf-8") as f:
        f.write(text[:start] + rebuilt + text[end:])
    return action


# ==============================================================================
# 7. 自测 (对已知矢量)
# ==============================================================================

SELFTEST_HI = 16        # 自测比较用的放大倍数
SELFTEST_SIZE = 200     # 自测真值的边长 (像素)
SELFTEST_HALF_ANGLE = 42.0
# 圆心的亚像素偏移。顶点恰好压在像素边界上时，最外一行的覆盖率非 0 即 1，测不出顶点
# 处的亚像素误差，所以必须错开相位、取最坏情况。
SELFTEST_PHASES = ((0.25, 0.25), (0.5, 0.5), (0.75, 0.75), (0.25, 0.75))


def _sector_svg(size: int, phase: tuple[float, float]) -> tuple[str, float, float, float, float]:
    """自测真值：环扇形 —— 真圆弧 + 四个尖角，开口朝右，形如小写 c。

    返回 (svg, 圆心 x, 圆心 y, 外半径, 内半径)。
    """
    cx, cy = size / 2 + phase[0], size / 2 + phase[1]
    ro, ri = 0.40 * size, 0.235 * size
    a = np.deg2rad(SELFTEST_HALF_ANGLE)
    po0 = (cx + ro * np.cos(-a), cy + ro * np.sin(-a))   # 外弧，右上端
    po1 = (cx + ro * np.cos(a), cy + ro * np.sin(a))     # 外弧，右下端
    pi1 = (cx + ri * np.cos(a), cy + ri * np.sin(a))     # 内弧，右下端
    pi0 = (cx + ri * np.cos(-a), cy + ri * np.sin(-a))   # 内弧，右上端
    # 两段弧都从左侧绕远路：屏幕坐标 (y 向下) 下外弧为逆时针 (sweep 0)，内弧为顺时针 (sweep 1)
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}">'
        f'<path fill="#000" fill-rule="evenodd" d="M {po0[0]:.4f} {po0[1]:.4f} '
        f'A {ro:.4f} {ro:.4f} 0 1 0 {po1[0]:.4f} {po1[1]:.4f} '
        f'L {pi1[0]:.4f} {pi1[1]:.4f} '
        f'A {ri:.4f} {ri:.4f} 0 1 1 {pi0[0]:.4f} {pi0[1]:.4f} Z"/></svg>'
    )
    return svg, cx, cy, ro, ri


def _selftest_case(phase: tuple[float, float], upscale: int, smooth: float, alphamax: float,
                   opttol: float) -> dict:
    """一个相位下的全部误差指标，单位源像素。"""
    size, hi = SELFTEST_SIZE, SELFTEST_HI
    svg, cx, cy, ro, ri = _sector_svg(size, phase)
    alpha = render_svg(svg, size, size)[..., 3] / 255.0
    comps, _ = components(alpha >= 0.5)
    assert len(comps) == 1, "自测真值必须是单连通域"
    # 任意一个自洽的 "ℤ 高" 即可定出比例
    subpaths, _, h, _, grid = trace(alpha, comps[0], size * 0.7575, upscale, smooth,
                                    alphamax, opttol)
    d = path_d(subpaths)

    full = render_svg(svg, size * hi, size * hi)[..., 3] >= 127.5
    truth = full[grid.y0 * hi:(grid.y0 + grid.h) * hi, grid.x0 * hi:(grid.x0 + grid.w) * hi]
    traced = grid.render(d, hi)
    iou, mean, worst = boundary_deviation(traced, truth)

    mism = np.logical_xor(traced, truth)
    ys, xs = np.nonzero(mism)
    dx = (xs + 0.5) / hi + grid.x0 - cx
    dy = (ys + 0.5) / hi + grid.y0 - cy
    r = np.hypot(dx, dy)
    ang = np.degrees(np.arctan2(dy, dx))
    near_end = np.minimum(np.abs(ang - SELFTEST_HALF_ANGLE),
                          np.abs(ang + SELFTEST_HALF_ANGLE)) < 4.0
    r_true = np.where(r > (ro + ri) / 2, ro, ri)
    arc_err = np.abs(r - r_true)[~near_end]

    end_mask = np.zeros(mism.shape, dtype=bool)
    end_mask[ys[near_end], xs[near_end]] = True
    extra = traced & ~truth & end_mask      # 描多的墨迹：量到真值的距离
    missing = truth & ~traced & end_mask    # 描漏的墨迹：量到描摹结果的距离
    reach_truth, reach_traced = truth.copy(), traced.copy()
    shifts: list[int] = []
    step = 0
    while (extra | missing).any() and step < 32:
        step += 1
        reach_truth, reach_traced = dilate8(reach_truth), dilate8(reach_traced)
        got_extra, got_missing = extra & reach_truth, missing & reach_traced
        shifts.extend([step] * int(got_extra.sum() + got_missing.sum()))
        extra, missing = extra & ~got_extra, missing & ~got_missing

    # 顶、底、左三个极值点都在最外圆弧上，真值已知：它们的偏差反映顶点被磨平的程度
    top = grid.y0 + grid.iy / grid.upscale + grid.by / grid.k
    left = grid.x0 + grid.ix / grid.upscale + grid.bx / grid.k
    bottom = top + h / grid.k
    extent_err = max(abs(top - (cy - ro)), abs(bottom - (cy + ro)), abs(left - (cx - ro)))

    # r 与 arc_err 已是源像素单位；shifts 是 hi 倍栅格上的步数，要除回 hi
    return {
        "segments": sum(len(sp) - 1 for sp in subpaths),
        "d_length": len(d),
        "iou": iou,
        "mean": mean / hi,
        "worst": worst / hi,
        "arc_rms": float(np.sqrt(np.mean(arc_err ** 2))) if arc_err.size else 0.0,
        "arc_max": float(arc_err.max()) if arc_err.size else 0.0,
        "end_mean": float(np.mean(shifts)) / hi if shifts else 0.0,
        "end_max": float(np.max(shifts)) / hi if shifts else 0.0,
        "extent_err": float(extent_err),
    }


def selftest(upscale: int, smooth: float, alphamax: float, opttol: float) -> int:
    """把已知矢量渲染成抗锯齿位图再描回去，与真值在高倍栅格上比较，取各相位的最坏值。

    误差分三处看：圆弧带的径向误差反映纹波；端角区的边界位移反映磨角；
    顶 / 底 / 左三个极值点的位置误差反映顶点被磨平 (potrace 的拟合走廊)。
    """
    size = SELFTEST_SIZE
    cases = [_selftest_case(p, upscale, smooth, alphamax, opttol) for p in SELFTEST_PHASES]
    worst_case = max(cases, key=lambda c: c["arc_rms"])
    w = {k: max(c[k] for c in cases)
         for k in ("arc_max", "end_mean", "end_max", "extent_err", "mean", "worst")}
    print(f"selftest: 环扇形 {size}px x {len(cases)} 个亚像素相位，取最坏值；"
          f"参数 {upscale}x / sigma {smooth:g} / alphamax {alphamax:g} / opttol {opttol:g}")
    print(f"          {worst_case['segments']} 段，d 长 {worst_case['d_length']} 字符；"
          f"圆弧径向误差 RMS {worst_case['arc_rms']:.3f}px / 最大 {w['arc_max']:.3f}px；"
          f"极值点偏差 {w['extent_err']:.3f}px")
    print(f"          端角边界位移 平均 {w['end_mean']:.3f}px / 最大 {w['end_max']:.3f}px；"
          f"整体 平均 {w['mean']:.3f}px / 最大 {w['worst']:.3f}px")
    # 默认参数 (8x, sigma 4) 在四个相位上的实测最坏值：圆弧 0.04 / 0.15，极值点 0.13，
    # 端角 0.56，115 段。上限按「方法能做到什么」来定：段数上限抓「平滑失效」(不平滑时
    # 会追着纹波走到 300 段以上)，极值点与端角上限抓磨平过度。
    limits = {
        "arc_rms": (worst_case["arc_rms"], 0.05),
        "arc_max": (w["arc_max"], 0.20),
        "end_max": (w["end_max"], 0.75),
        "extent_err": (w["extent_err"], 0.20),
        "segments": (worst_case["segments"], 150),
    }
    failed = [f"{k} {v:.3f} >= {lim:g}" for k, (v, lim) in limits.items() if v >= lim]
    print("          " + ("PASS" if not failed else "FAIL: " + "; ".join(failed)))
    return 0 if not failed else 1


# ==============================================================================
# 8. CLI
# ==============================================================================

def print_lockup_table(alpha: np.ndarray, upscale: int = MEASURE_UPSCALE) -> None:
    """排版测量表：各连通域的字形网格尺寸与间距，供拼装器取常数。"""
    comps, _ = components(upsample(alpha, upscale) >= 0.5)
    assert comps, "图中没有墨迹"
    s = upscale
    # 连续坐标：像素行 r 覆盖 [r, r+1)
    boxes = [(c["x0"] / s, (c["x1"] + 1) / s, c["y0"] / s, (c["y1"] + 1) / s) for c in comps]
    zx0, zx1, zy0, zy1 = boxes[0]  # 最左侧即双线 ℤ
    k = GLYPH_Z_HEIGHT / (zy1 - zy0)
    print(f"{len(boxes)} 个连通域；ℤ 高 {zy1 - zy0:.3f}px -> {k:.5f} 字形单位/px\n")
    print(f"{'#':>2} {'x0':>8} {'x1':>8} {'y0':>8} {'y1':>8} | {'w':>7} {'h':>7}"
          f" | {'top-Ztop':>9} {'bot-base':>8} {'gap':>7}   (字形单位)")
    prev_x1 = None
    for i, (x0, x1, y0, y1) in enumerate(boxes):
        gap = "" if prev_x1 is None else f"{(x0 - prev_x1) * k:7.2f}"
        print(f"{i:>2} {x0:8.3f} {x1:8.3f} {y0:8.3f} {y1:8.3f}"
              f" | {(x1 - x0) * k:7.2f} {(y1 - y0) * k:7.2f}"
              f" | {(y0 - zy0) * k:9.2f} {(y1 - zy1) * k:8.2f} {gap:>7}")
        prev_x1 = x1
    print("\n坐标为源图像素，每条边有 ±1/8 像素的量化误差 (需要更准的极值位置时，直接描出来取路径"
          "包围盒)。\ntop-Ztop: 顶边到 ℤ 顶边的距离；bot-base: 底边到基线 (ℤ 底边) 的距离，正值表示伸出"
          "基线以下；\ngap: 与左侧相邻字形墨迹右边缘的间距。")


def main() -> int:
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(
        description="Nikon Z 系列字形矢量化工具 (Raster -> Vector Glyph Tracer)")
    ap.add_argument("source", nargs="?", help="型号 Logo 源图，如 ../../Z52C.png")
    ap.add_argument("--measure", action="store_true", help="只输出排版测量表，不描摹")
    ap.add_argument("--selftest", action="store_true", help="对已知矢量做精度自测")
    ap.add_argument("--comp", type=int, help="要描的连通域序号 (--measure 输出的 # 列)")
    ap.add_argument("--key", help="字形键名，如 c_roman")
    ap.add_argument("--source-name", help="写入 SVG 注释的源图文件名，如 Z52C.png")
    ap.add_argument("--out-dir", default=os.path.join(here, "z_glyphs"))
    ap.add_argument("--data", default=os.path.join(here, "..", "renderer", "nikonGlyphsData.ts"),
                    help="要同步的 nikonGlyphsData.ts；传空字符串可跳过")
    ap.add_argument("--upscale", type=int, default=8, help="上采样倍数")
    ap.add_argument("--smooth", type=float, default=4.0,
                    help="高斯 sigma (上采样像素)；默认 4 即 0.5 个源像素")
    ap.add_argument("--alphamax", type=float, default=1.0, help="potrace 角点阈值")
    ap.add_argument("--opttol", type=float, default=0.3, help="potrace 曲线优化容差 (上采样像素)")
    ap.add_argument("--local-bg", action="store_true", help="Logo 压在非单色底上时估计背景色场")
    ap.add_argument("--check", help="把源图与描摹结果的差异图写到该 PNG")
    args = ap.parse_args()

    if args.selftest:
        return selftest(args.upscale, args.smooth, args.alphamax, args.opttol)
    if not args.source:
        ap.error("需要源图路径，或使用 --selftest")

    alpha = source_alpha(args.source, args.local_bg)
    if args.measure:
        print_lockup_table(alpha)
        return 0

    if args.comp is None or not args.key or not args.source_name:
        ap.error("描摹需要 --comp、--key、--source-name (先用 --measure 查看连通域序号)")
    comps, lab = components(alpha >= 0.5)
    if not 0 <= args.comp < len(comps):
        ap.error(f"--comp 超出范围：图中只有 {len(comps)} 个连通域 (0..{len(comps) - 1})")
    comp = comps[args.comp]
    z_h_px = z_height(alpha, comps[0])

    subpaths, w, h, raw_cut, grid = trace(alpha, comp, z_h_px, args.upscale, args.smooth,
                                          args.alphamax, args.opttol)
    d = path_d(subpaths)
    write_glyph(subpaths, w, h, args.key, args.source_name, args.out_dir)
    tight_path = os.path.join(args.out_dir, f"glyph_{args.key}.svg")
    checks = self_check(tight_path, d, alpha, comp, lab, z_h_px, args.upscale, raw_cut,
                        grid, args.check)

    segments = sum(len(sp) - 1 for sp in subpaths)
    print(json.dumps({
        "key": args.key,
        "source": args.source_name,
        "component": args.comp,
        "params": {"upscale": args.upscale, "smooth": args.smooth,
                   "alphamax": args.alphamax, "opttol": args.opttol},
        "z_height_px": round(z_h_px, 4),
        "units_per_px": round(grid.k, 6),
        "width": round(w, 2),
        "height": round(h, 2),
        "subpaths": len(subpaths),
        "segments": segments,
        "d_length": len(d),
        **checks,
    }, ensure_ascii=False, indent=2))
    print(f"已写出 {os.path.relpath(tight_path)} 与 glyph_{args.key}_aligned.svg")

    if args.data:
        action = sync_data_module(args.data, args.key, w, h, d)
        print(f"{os.path.relpath(args.data)}: {action} Z_GLYPHS[\"{args.key}\"]")
    return 0


if __name__ == "__main__":
    sys.exit(main())
