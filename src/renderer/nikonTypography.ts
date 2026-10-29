import type { ModelMarkProvider } from './modelMarks';

interface GlyphInfo {
  d: string;
  width: number;
  height: number;
}

interface NikonGlyphModule {
  D_GLYPHS: Record<string, GlyphInfo>;
  Z_GLYPHS: Record<string, GlyphInfo>;
  NIKON_OFFICIAL_MODELS: { z_series_mirrorless: string[]; d_series_dslr: string[] };
}

// The ~112KB glyph database is dynamically imported on first Nikon render,
// keeping it out of the startup chunk entirely.
let glyphs: NikonGlyphModule | null = null;
let glyphsPromise: Promise<NikonGlyphModule> | null = null;

function ensureGlyphs(): Promise<NikonGlyphModule> {
  if (!glyphsPromise) {
    glyphsPromise = import('./nikonGlyphsData').then((m) => {
      glyphs = m;
      return m;
    });
  }
  return glyphsPromise;
}

export interface NikonModelMatch {
  officialName: string;
  system: 'd' | 'z';
}

const imageCache: Map<string, HTMLImageElement> = new Map();

/**
 * 判断当前 EXIF 数据是否来自 Nikon 相机
 */
export function isNikonCamera(make?: string, model?: string): boolean {
  const text = `${make || ''} ${model || ''}`.trim().toLowerCase();
  return text.includes('nikon');
}

/**
 * Model string as it should be typeset: the brand prefix and the EXIF firmware
 * generation form (Z 6_2) are folded into what the body actually prints (Z 6II).
 */
export function formatModelText(raw: string): string {
  return raw
    .replace(/^NIKON_CORPORATION\s+/i, '')
    .replace(/^NIKON\s+/i, '')
    .trim()
    .replace(/_2$/i, 'II')
    .replace(/_3$/i, 'III')
    .replace(/_II$/i, 'II')
    .replace(/_III$/i, 'III')
    .replace(/\s+II$/i, 'II')
    .replace(/\s+III$/i, 'III');
}

/** Nikon as a model-mark provider — see modelMarks.ts for the contract. */
export const nikonModelMarkProvider: ModelMarkProvider = {
  id: 'nikon',
  matches: (make, model, brandId) => isNikonCamera(make, model) || brandId === 'nikon',
  load: (model, make, isDarkTheme) => loadNikonModelLogoImage(model, make, isDarkTheme),
  formatModelText,
};

/**
 * 标准化并解析 Nikon 相机型号
 * 若机型不在官方支持库内（例如 COOLPIX 系列、Nikon 1 微单等），则返回 null 触发纯文本 fallback
 */
async function resolveNikonModel(rawModel?: string, rawMake?: string): Promise<NikonModelMatch | null> {
  if (!rawModel && !rawMake) return null;

  let text = (rawModel || '').trim();
  if (!text && rawMake) text = rawMake.trim();
  text = formatModelText(text);

  const normKey = text.replace(/[\s_\-]/g, '').toLowerCase();

  const models = (await ensureGlyphs()).NIKON_OFFICIAL_MODELS;

  // 1. 匹配 Z 系列微单官方白名单
  for (const z of models.z_series_mirrorless) {
    const zNorm = z.replace(/[\s_\-]/g, '').toLowerCase();
    if (normKey === zNorm) {
      return { officialName: z, system: 'z' };
    }
  }

  // 2. 匹配 D 系列单反官方白名单
  for (const d of models.d_series_dslr) {
    const dNorm = d.replace(/[\s_\-]/g, '').toLowerCase();
    if (normKey === dNorm) {
      return { officialName: d, system: 'd' };
    }
  }

  // 3. 不在支持名单中（如 COOLPIX P1000, Nikon 1 J5 等），返回 null 走默认纯文本逻辑
  return null;
}

/**
 * 拼装 D 系列单反型号矢量 SVG
 */
export function composeNikonD(g: NikonGlyphModule, modelName: string, fillColor: string, kerning: number = 24.5): string | null {
  const cleanText = modelName.trim();
  const upper = cleanText.toUpperCase().replace(/[\s_\-]/g, '');

  // 特殊复古单反: Nikon Df
  if (upper === 'DF' || upper === 'D_F') {
    return composeDf(g, fillColor);
  }

  const standardCapH = 395.0;
  const padY = 20.0;
  const padX = 20.0;

  // 仅当为单数字顶级旗舰机型时 (D1~D6, D2H, D2Hs, D2X, D2Xs, D3, D3S, D3X, D4, D4S, D5, D6)
  // 规则：紧随 'D' 之后只有一位数字 1~6 且后续无其他数字 (如 D200, D300, D3000, D5600 均为普通数字机型)
  const isFlagship = /^D[1-6]([A-Z]*)$/.test(upper);
  let currentX = 0.0;
  const charNodes: string[] = [];

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    let glyphKey = ch;

    // 顶级旗舰数字双线空心替换 (仅替换 D 之后的第一位数字，如 D2H 中的 2, D6 中的 6)
    if (isFlagship && i === 1 && ['2', '3', '4', '5', '6'].includes(ch)) {
      if (`${ch}_flagship` in g.D_GLYPHS) {
        glyphKey = `${ch}_flagship`;
      } else if (`${ch}_outline` in g.D_GLYPHS) {
        glyphKey = `${ch}_outline`;
      }
    }

    // 旗舰后缀 S 字母替换
    if (isFlagship && i > 1 && ch.toUpperCase() === 'S') {
      if ('S_flagship' in g.D_GLYPHS) {
        glyphKey = 'S_flagship';
      } else if ('s' in g.D_GLYPHS) {
        glyphKey = 's';
      }
    }

    if (!(glyphKey in g.D_GLYPHS)) {
      if (ch.toUpperCase() in g.D_GLYPHS) glyphKey = ch.toUpperCase();
      else if (ch.toLowerCase() in g.D_GLYPHS) glyphKey = ch.toLowerCase();
      else return null;
    }

    const gInfo = g.D_GLYPHS[glyphKey];
    const offsetY = padY + (standardCapH - gInfo.height);
    charNodes.push(
      `<g id="d-glyph-${glyphKey}" transform="translate(${currentX.toFixed(2)}, ${offsetY.toFixed(2)})"><path d="${gInfo.d}" /></g>`
    );
    currentX += gInfo.width + kerning;
  }

  const totalWidth = +(currentX - kerning).toFixed(2);
  const totalHeight = +(standardCapH + padY * 2).toFixed(2);
  const viewBoxW = +(totalWidth + padX * 2).toFixed(2);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewBoxW} ${totalHeight}" width="${viewBoxW}" height="${totalHeight}">
  <g id="nikon-${cleanText}" transform="translate(${padX.toFixed(2)}, 0)" fill="${fillColor}" fill-rule="evenodd">
    ${charNodes.join('\n    ')}
  </g>
</svg>`;
}

function composeDf(g: NikonGlyphModule, fillColor: string): string {
  const gD = g.D_GLYPHS['D'];
  const gF = g.D_GLYPHS['f'];
  const padX = 25.0;
  const padTop = 20.0;
  const standardCapH = 395.0;
  const yBase = padTop + standardCapH;

  const posYD = +(yBase - gD.height).toFixed(2);
  const posYF = +(yBase - 265.05).toFixed(2);
  const posXF = +(gD.width - 12.0).toFixed(2);
  const totalW = +(posXF + gF.width).toFixed(2);
  const totalH = +(yBase + 60.20 + 20.0).toFixed(2);
  const viewW = +(totalW + padX * 2).toFixed(2);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewW} ${totalH}" width="${viewW}" height="${totalH}">
  <g id="nikon-Df" transform="translate(${padX.toFixed(2)}, 0)" fill="${fillColor}" fill-rule="evenodd">
    <g id="glyph-D" transform="translate(0.00, ${posYD})"><path d="${gD.d}" /></g>
    <g id="glyph-f" transform="translate(${posXF}, ${posYF})"><path d="${gF.d}" /></g>
  </g>
</svg>`;
}

/**
 * 拼装 Z 系列微单型号矢量 SVG
 */
export function composeNikonZ(g: NikonGlyphModule, modelName: string, fillColor: string): string | null {
  const cleanText = modelName.trim();
  const upper = cleanText.toUpperCase().replace(/[\s_\-]/g, '');

  if (upper === 'ZF' || upper === 'Z_F') {
    return composeZf(g, fillColor);
  }
  if (upper === 'ZFC' || upper === 'Z_FC') {
    return composeZfc(g, fillColor);
  }

  let t = cleanText.replace(/[\s_\-]/g, '');
  const tokens: string[] = [];
  if (t.startsWith('Z') || t.startsWith('z')) {
    tokens.push('Z');
    t = t.substring(1);
  }

  let gen = '';
  if (t.endsWith('III') || t.endsWith('iii')) {
    gen = 'III';
    t = t.slice(0, -3);
  } else if (t.endsWith('II') || t.endsWith('ii')) {
    gen = 'II';
    t = t.slice(0, -2);
  }

  for (const char of t) {
    tokens.push(char);
  }
  if (gen) {
    tokens.push(gen);
  }

  const standardCapH = 395.0;
  const padX = 25.0;
  const padTop = 20.0;
  const yBase = padTop + standardCapH;

  let currentX = 0.0;
  const charNodes: string[] = [];

  for (const token of tokens) {
    if (!(token in g.Z_GLYPHS)) {
      return null;
    }
    const gInfo = g.Z_GLYPHS[token];
    if (token === 'Z') {
      const posY = +(yBase - standardCapH).toFixed(2);
      charNodes.push(
        `<g id="z-glyph-Z" transform="translate(${currentX.toFixed(2)}, ${posY})"><path d="${gInfo.d}" /></g>`
      );
      currentX += gInfo.width + 60.0;
    } else if (token === 'II' || token === 'III') {
      const posY = +(yBase - gInfo.height).toFixed(2);
      currentX += 15.0;
      charNodes.push(
        `<g id="z-generation-${token}" transform="translate(${currentX.toFixed(2)}, ${posY})"><path d="${gInfo.d}" /></g>`
      );
      currentX += gInfo.width;
    } else {
      const posY = +(yBase - gInfo.height).toFixed(2);
      charNodes.push(
        `<g id="z-glyph-${token}" transform="translate(${currentX.toFixed(2)}, ${posY})"><path d="${gInfo.d}" /></g>`
      );
      currentX += gInfo.width + 12.0;
    }
  }

  const lastToken = tokens[tokens.length - 1];
  const totalWidth = +(currentX - (!['Z', 'II', 'III'].includes(lastToken) ? 12.0 : 0.0)).toFixed(2);
  const totalHeight = +(yBase + 25.0).toFixed(2);
  const viewBoxW = +(totalWidth + padX * 2).toFixed(2);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewBoxW} ${totalHeight}" width="${viewBoxW}" height="${totalHeight}">
  <g id="nikon-${cleanText}" transform="translate(${padX.toFixed(2)}, 0)" fill="${fillColor}" fill-rule="evenodd">
    ${charNodes.join('\n    ')}
  </g>
</svg>`;
}

function composeZf(g: NikonGlyphModule, fillColor: string): string {
  const gZ = g.Z_GLYPHS['Z'];
  const gF = g.Z_GLYPHS['f'] || g.Z_GLYPHS['F'];
  const padX = 25.0;
  const padTop = 20.0;
  const standardCapH = 395.0;
  const yBase = padTop + standardCapH;

  const posYZ = +(yBase - standardCapH).toFixed(2);
  const posYF = +(yBase - 249.13).toFixed(2);
  const posXF = +(gZ.width + 78.74).toFixed(2);
  const totalW = +(posXF + gF.width).toFixed(2);
  const totalH = +(yBase + 89.07 + 25.0).toFixed(2);
  const viewW = +(totalW + padX * 2).toFixed(2);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewW} ${totalH}" width="${viewW}" height="${totalH}">
  <g id="nikon-Z-f" transform="translate(${padX.toFixed(2)}, 0)" fill="${fillColor}" fill-rule="evenodd">
    <g id="glyph-Z" transform="translate(0.00, ${posYZ})"><path d="${gZ.d}" /></g>
    <g id="glyph-f" transform="translate(${posXF}, ${posYF})"><path d="${gF.d}" /></g>
  </g>
</svg>`;
}

function composeZfc(g: NikonGlyphModule, fillColor: string): string {
  const gZ = g.Z_GLYPHS['Z'];
  const gF = g.Z_GLYPHS['f'] || g.Z_GLYPHS['F'];
  const gC = g.Z_GLYPHS['c'];
  const padX = 25.0;
  const padTop = 20.0;
  const standardCapH = 395.0;
  const yBase = padTop + standardCapH;

  const posYZ = +(yBase - standardCapH).toFixed(2);
  const posYF = +(yBase - 249.13).toFixed(2);
  const posYC = +(yBase - 166.52).toFixed(2);
  const posXF = +(gZ.width + 78.74).toFixed(2);
  const posXC = +(posXF + gF.width).toFixed(2);
  const totalW = +(posXC + gC.width).toFixed(2);
  const totalH = +(yBase + 89.07 + 25.0).toFixed(2);
  const viewW = +(totalW + padX * 2).toFixed(2);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewW} ${totalH}" width="${viewW}" height="${totalH}">
  <g id="nikon-Z-fc" transform="translate(${padX.toFixed(2)}, 0)" fill="${fillColor}" fill-rule="evenodd">
    <g id="glyph-Z" transform="translate(0.00, ${posYZ})"><path d="${gZ.d}" /></g>
    <g id="glyph-f" transform="translate(${posXF}, ${posYF})"><path d="${gF.d}" /></g>
    <g id="glyph-c" transform="translate(${posXC}, ${posYC})"><path d="${gC.d}" /></g>
  </g>
</svg>`;
}

/**
 * 异步加载并生成 Nikon 机型 Logo 图像对象
 */
export async function loadNikonModelLogoImage(
  rawModel?: string,
  rawMake?: string,
  isDarkTheme: boolean = false
): Promise<HTMLImageElement | null> {
  const match = await resolveNikonModel(rawModel, rawMake);
  if (!match || !glyphs) return null;

  const fillColor = isDarkTheme ? '#f3f4f6' : '#111827';
  const cacheKey = `${match.system}-${match.officialName}-${fillColor}`;

  if (imageCache.has(cacheKey)) {
    return imageCache.get(cacheKey)!;
  }

  let svgStr: string | null = null;
  if (match.system === 'z') {
    svgStr = composeNikonZ(glyphs, match.officialName, fillColor);
  } else {
    svgStr = composeNikonD(glyphs, match.officialName, fillColor);
  }

  if (!svgStr) return null;

  return new Promise((resolve) => {
    const img = new Image();
    const blob = new Blob([svgStr!], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);

    img.onload = () => {
      URL.revokeObjectURL(url);
      imageCache.set(cacheKey, img);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}
