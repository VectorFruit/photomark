import {
  DEFAULT_VIEWFINDER_FONT_STYLE,
  ExifData,
  FocalLengthMode,
  FrameConfig,
  PhotoSource,
  ViewfinderFontStyle,
} from '../types';
import { detectBrandId, loadLogoImage } from './logoManager';
import { drawDeepFrostedBackground } from './blurEngine';
import { hasModelMark, loadModelMark, modelMarkText } from './modelMarks';
import { getStoredLang } from '../i18n';

/**
 * Size the render surface for a frame. Assigning canvas.width/height always
 * reallocates the backing store (and clears all 2D state), which is wasted
 * work when the next frame has the same dimensions — e.g. every slider drag.
 * Reset the state a template could have left behind explicitly instead.
 */
function prepareCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.clearRect(0, 0, width, height);
}

function formatFocalLength(exif: ExifData, mode: FocalLengthMode): string {
  const physical = exif.focal_length;
  const equiv = exif.focal_length_35mm;

  if (!physical && !equiv) return '';

  if (mode === 'equiv35mm') {
    return equiv || physical || '';
  }

  if (mode === 'both') {
    if (physical && equiv && physical !== equiv) {
      const label = getStoredLang() === 'en' ? 'equiv.' : '等效';
      return `${physical} (${label} ${equiv})`;
    }
    return physical || equiv || '';
  }

  // Default 'physical'
  return physical || equiv || '';
}

/**
 * Portrait photos derive bar/padding scale from an equivalent-landscape
 * reference height so bars keep proportions close to landscape (fonts always
 * scale with imgW; a taller factor gives the bar more presence in the tall
 * portrait composition without overflowing the narrower width).
 * Landscape and square photos are unaffected.
 */
function verticalReferenceHeight(imgW: number, imgH: number, portraitFactor = 0.9): number {
  return imgH > imgW ? Math.round(imgW * portraitFactor) : imgH;
}

/**
 * Map config.contentVerticalOffset (-100..100, 0 = default layout) onto the
 * free space of a content area: negative moves content up, positive down,
 * clamped so content stays inside its area.
 */
function contentVerticalShift(offset: number, halfFree: number): number {
  if (!offset || halfFree <= 0) return 0;
  return Math.max(-halfFree, Math.min(halfFree, (offset / 100) * halfFree));
}

/**
 * Test whether a hex color string is perceptually dark using ITU-R BT.601 luminance.
 */
function isColorDark(hexColor?: string): boolean {
  if (!hexColor) return false;
  let hex = hexColor.replace('#', '').trim();
  if (hex.length === 3) {
    hex = hex.split('').map((c) => c + c).join('');
  }
  if (hex.length === 6) {
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    if (!isNaN(r) && !isNaN(g) && !isNaN(b)) {
      return (0.299 * r + 0.587 * g + 0.114 * b) < 140;
    }
  }
  return false;
}

/**
 * Fit a string to maxWidth: shrink ctx.font proportionally (floor 80%), then
 * truncate with an ellipsis as a last resort. Pure with respect to ctx (font
 * is restored), so callers can either draw the spec or just measure it.
 */
function fitTextSpec(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): { text: string; font: string; width: number } {
  if (!text) return { text: '', font: ctx.font, width: 0 };
  const baseFont = ctx.font;
  let font = baseFont;
  let width = ctx.measureText(text).width;
  if (width > maxWidth && width > 0) {
    const scale = maxWidth / width;
    if (scale > 0.8) {
      const m = baseFont.match(/^(.*\s)?(\d+(?:\.\d+)?)px(.*)$/);
      if (m) {
        font = `${m[1] || ''}${(parseFloat(m[2]) * scale).toFixed(1)}px${m[3]}`;
        ctx.font = font;
        width = ctx.measureText(text).width;
      }
    }
    if (width > maxWidth) {
      const chars = [...text];
      while (chars.length > 1 && ctx.measureText(chars.join('') + '…').width > maxWidth) {
        chars.pop();
      }
      text = chars.join('').trimEnd() + '…';
      width = ctx.measureText(text).width;
    }
  }
  ctx.font = baseFont;
  return { text, font, width };
}

/** Measure a string exactly as drawFittedText would render it, without drawing. */
function measureFittedText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): number {
  if (!text) return 0;
  const baseFont = ctx.font;
  const spec = fitTextSpec(ctx, text, maxWidth);
  ctx.font = spec.font;
  const width = ctx.measureText(spec.text).width;
  ctx.font = baseFont;
  return width;
}

/**
 * Lettering pressed into card or plastic: the ink plus a light edge just
 * below-right of it, which is what makes debossed type read as depth.
 */
function drawDebossedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  align: CanvasTextAlign,
  ink: string,
  edge: string
): number {
  if (!text) return 0;
  const size = parseFloat(ctx.font.match(/(\d+(?:\.\d+)?)px/)?.[1] || '12');
  const d = Math.max(Math.round(size * 0.09), 1);
  ctx.fillStyle = edge;
  drawFittedText(ctx, text, x + d, y + d, maxWidth, align);
  ctx.fillStyle = ink;
  return drawFittedText(ctx, text, x, y, maxWidth, align);
}

/** Draw text with overflow protection (see fitTextSpec). Returns drawn width. */
function drawFittedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  align: CanvasTextAlign = 'left'
): number {
  if (!text) return 0;
  const baseFont = ctx.font;
  const spec = fitTextSpec(ctx, text, maxWidth);
  if (!spec.text) return 0;
  const prevAlign = ctx.textAlign;
  ctx.textAlign = align;
  ctx.font = spec.font;
  ctx.fillText(spec.text, x, y);
  ctx.font = baseFont;
  ctx.textAlign = prevAlign;
  return spec.width;
}

/** Total width of a per-character tracked string (see drawTrackedText). */
function measureTrackedText(ctx: CanvasRenderingContext2D, text: string, tracking: number): number {
  if (!text) return 0;
  const chars = [...text];
  let total = 0;
  for (const c of chars) total += ctx.measureText(c).width;
  return total + tracking * Math.max(0, chars.length - 1);
}

/**
 * Draw text with manual letter spacing — canvas letterSpacing support is
 * uneven across WebView engines, so tracking is applied char by char.
 * Returns total drawn width including tracking.
 */
function drawTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  tracking: number,
  align: CanvasTextAlign = 'center'
): number {
  if (!text) return 0;
  const chars = [...text];
  const total = measureTrackedText(ctx, text, tracking);
  let cursor = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
  const prevAlign = ctx.textAlign;
  ctx.textAlign = 'left';
  for (const c of chars) {
    ctx.fillText(c, cursor, y);
    cursor += ctx.measureText(c).width + tracking;
  }
  ctx.textAlign = prevAlign;
  return total;
}

/**
 * Film-roll exposure label: text that already mentions EXP is kept verbatim
 * (anywhere in the string — the default '24 · EXP 36' carries its own EXP),
 * anything else gets the prefix. Empty input passes through as empty.
 */
function formatFilmExp(raw: string): string {
  const text = (raw || '').trim();
  if (!text) return '';
  return /\bexp\b/i.test(text) ? text : `EXP ${text}`;
}

/**
 * Canvas fillText never triggers webfont loading (only DOM usage does), and
 * the UI chrome uses system fonts — so without an explicit load the embedded
 * Noto/Brass faces are never fetched and font switching silently falls back.
 * Load once per family+weight before any render; later calls resolve instantly.
 */
const loadedFonts = new Set<string>();

/** Families shipped as webfonts; anything else (e.g. installed system fonts)
 *  resolves natively in canvas and needs no loading. */
const EMBEDDED_FONTS = ['Noto Sans SC', 'Noto Serif SC', 'Brass Mono', 'DSEG7 Classic'];

/**
 * Viewfinder font styles: the bundled faces each one needs, the stack for the
 * clean-text meta line, and the Latin face shared by the small tag glyphs
 * (ISO / inch mark). Bundled fonts keep the strip identical on every
 * machine. 'classic' has no entry: it follows the template-wide font picker
 * and the system UI stack, as before these styles existed.
 */
interface ViewfinderFontStyleSpec {
  meta: string;
  tag: string;
  families: string[];
}

const VIEWFINDER_FONT_STYLES: Record<Exclude<ViewfinderFontStyle, 'classic'>, ViewfinderFontStyleSpec> = {
  engraving_lite: {
    meta: '"Barlow Semi Condensed", "Noto Sans SC"',
    tag: '"Barlow Semi Condensed"',
    families: ['Barlow Semi Condensed'],
  },
  engraving: {
    meta: '"Barlow Semi Condensed", "Glow Sans SC", "Noto Sans SC"',
    tag: '"Barlow Semi Condensed"',
    families: ['Barlow Semi Condensed', 'Glow Sans SC'],
  },
  digital: {
    meta: '"Rajdhani", "Glow Sans SC", "Noto Sans SC"',
    tag: '"Rajdhani"',
    families: ['Rajdhani', 'Glow Sans SC'],
  },
  readout: {
    meta: '"Share Tech Mono", "Noto Sans SC"',
    tag: '"Share Tech Mono"',
    families: ['Share Tech Mono'],
  },
  brand: {
    meta: '"Smiley Sans", "Noto Sans SC"',
    tag: '"Smiley Sans"',
    families: ['Smiley Sans'],
  },
};

/** null for 'classic'. A missing key (config stored before the styles existed)
 *  or an unknown one resolves to the default style. */
function resolveViewfinderFontStyle(config: FrameConfig): ViewfinderFontStyleSpec | null {
  const key = config.viewfinderFontStyle ?? DEFAULT_VIEWFINDER_FONT_STYLE;
  if (key === 'classic') return null;
  return VIEWFINDER_FONT_STYLES[key] ?? VIEWFINDER_FONT_STYLES[DEFAULT_VIEWFINDER_FONT_STYLE];
}

async function ensureFontsLoaded(config: FrameConfig): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  const family = config.fontFamily || 'Noto Sans SC';
  const embedded = EMBEDDED_FONTS.includes(family);
  const viewfinder = config.template === 'viewfinder';
  if (!embedded && !viewfinder) return;

  const families: string[] = [];
  if (embedded) families.push(family);
  if (viewfinder) {
    families.push('DSEG7 Classic');
    for (const fam of resolveViewfinderFontStyle(config)?.families ?? []) {
      if (!families.includes(fam)) families.push(fam);
    }
  }

  const weights = new Set<number>([config.fontWeight || 500, config.secondaryFontWeight || 400, 700]);
  const pending: Array<{ fam: string; weight: number }> = [];
  for (const fam of families) {
    for (const weight of weights) {
      if (!loadedFonts.has(`${fam}|${weight}`)) pending.push({ fam, weight });
    }
  }
  // Steady state after the first render: nothing left to load, skip the
  // microtask/rejected-promise churn entirely.
  if (pending.length === 0) return;

  await Promise.all(
    pending.map(async ({ fam, weight }) => {
      const key = `${fam}|${weight}`;
      try {
        // Race a timeout: a stuck font fetch must never block rendering —
        // the canvas falls back to system fonts until the face arrives.
        await Promise.race([
          Promise.all([
            document.fonts.load(`italic ${weight} 32px "${fam}"`, '2o25- 12-o6 F/4.o 1/3os 12omm iso 2oo 预览Preview 0123'),
            document.fonts.load(`${weight} 32px "${fam}"`, '2o25- 12-o6 F/4.o 1/3os 12omm iso 2oo 预览Preview 0123'),
          ]),
          new Promise((res) => setTimeout(res, 3000)),
        ]);
        loadedFonts.add(key);
      } catch {
        loadedFonts.add(key);
      }
    })
  );
}

export async function renderPhotoFrame(
  image: PhotoSource,
  exif: ExifData,
  config: FrameConfig,
  targetCanvas?: HTMLCanvasElement
): Promise<HTMLCanvasElement> {
  await ensureFontsLoaded(config);
  const canvas = targetCanvas || document.createElement('canvas');
  // No willReadFrequently here: it pins the whole render surface to a
  // software-backed canvas, CPU-rasterizing every draw. Pixel readbacks go
  // through tiny dedicated probe canvases instead.
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not get canvas 2D context');

  // A canvas source (downscaled preview) reports its size on width/height.
  const imgW = 'naturalWidth' in image ? image.naturalWidth : image.width;
  const imgH = 'naturalHeight' in image ? image.naturalHeight : image.height;

  // Determine theme and colors: the frosted blur bakes a dark tint over the
  // blurred photo, so it takes the dark chrome (light text, light logos).
  const isFrosted = config.backgroundType === 'frosted_blur';
  const isCustomDark = config.backgroundType === 'custom' && isColorDark(config.customBackgroundColor);
  const isDark = config.backgroundType === 'dark' || isFrosted || isCustomDark;

  const textColor = isDark ? '#f3f4f6' : '#111827';
  const subTextColor = isDark ? '#9ca3af' : '#6b7280';
  const dividerColor = isDark ? 'rgba(255, 255, 255, 0.25)' : 'rgba(0, 0, 0, 0.12)';

  // Determine Logo (minimal badge is a glass pill, so keep both color variants available)
  const brandId = config.selectedLogo === 'auto' ? detectBrandId(exif.make, exif.model) : config.selectedLogo;
  const isMinimalBadge = config.template === 'minimal_badge';
  // Normalize consolidated templates & legacy aliases
  let effectiveTemplate = config.template;
  if ((effectiveTemplate as string) === 'floating_frame') effectiveTemplate = 'museum_matte';
  else if ((effectiveTemplate as string) === 'contact_sheet') effectiveTemplate = 'film_roll';
  else if ((effectiveTemplate as string) === 'recipe_card') effectiveTemplate = 'street_split';
  else if ((effectiveTemplate as string) === 'split_footer') effectiveTemplate = 'bottom_bar';
  else if ((effectiveTemplate as string) === 'center_footer') effectiveTemplate = 'bottom_bar';
  else if ((effectiveTemplate as string) === 'spec_strip') effectiveTemplate = 'bottom_bar';
  else if ((effectiveTemplate as string) === 'card') effectiveTemplate = 'bottom_bar';

  // Cinematic, film_roll, and viewfinder paint their own fixed dark chrome regardless of the
  // background setting — the light (dark-background) logo variant must be used.
  const darkChrome = isDark || effectiveTemplate === 'cinematic' || effectiveTemplate === 'film_roll' || effectiveTemplate === 'viewfinder';
  const logoLightImg = config.showLogo ? await loadLogoImage(brandId, true, config.customLogoDataUrl) : null;
  const logoDarkImg = config.showLogo ? await loadLogoImage(brandId, false, config.customLogoDataUrl) : null;
  const logoImg = isMinimalBadge ? null : (darkChrome ? logoLightImg : logoDarkImg);

  // Model mark: the official model badge of the brand, when a provider can
  // build one. Keeping both variants lets the minimal badge pick by luminance.
  const wantsModelMark = config.showModel && hasModelMark(brandId, exif.make, exif.model);
  const modelMarkLightImg = wantsModelMark ? await loadModelMark(brandId, exif.make, exif.model, true) : null;
  const modelMarkDarkImg = wantsModelMark ? await loadModelMark(brandId, exif.make, exif.model, false) : null;
  const modelMarkImg = isMinimalBadge ? null : (darkChrome ? modelMarkLightImg : modelMarkDarkImg);

  // Build text strings. The typeset fallback is normalised once, here, so every
  // frame prints the same model string instead of each template re-casing it.
  const modelText = config.showModel
    ? modelMarkText(exif.make, exif.model, !!logoImg)
    : (config.showMake ? modelMarkText(exif.make, undefined, false) : '');

  const lensText = config.showLens && exif.lens_model ? exif.lens_model : '';

  const paramParts: string[] = [];
  if (config.showParams) {
    const focalText = formatFocalLength(exif, config.focalLengthMode || 'physical');
    if (focalText) paramParts.push(focalText);
    if (exif.f_number) paramParts.push(exif.f_number);
    if (exif.exposure_time) paramParts.push(exif.exposure_time);
    if (exif.iso) paramParts.push(exif.iso);
    if (exif.exposure_bias && exif.exposure_bias !== '0 EV') paramParts.push(exif.exposure_bias);
  }
  const paramsText = paramParts.join('  ');

  const dateText = config.showDate && exif.datetime ? exif.datetime : '';
  // Custom signature/note follows the same "empty hides it" convention as the
  // other free-text fields (film sim, cine meta, ...): typing text shows it.
  const noteText = config.customNote ? config.customNote : '';

  switch (effectiveTemplate) {
    case 'bottom_bar':
      renderBottomBar(
        canvas,
        ctx,
        image,
        imgW,
        imgH,
        config,
        isFrosted,
        textColor,
        subTextColor,
        dividerColor,
        modelText,
        lensText,
        paramsText,
        dateText,
        noteText,
        logoImg,
        modelMarkImg
      );
      break;
    case 'border':
      renderBorderFrame(
        canvas,
        ctx,
        image,
        imgW,
        imgH,
        config,
        isFrosted,
        textColor,
        subTextColor,
        modelText,
        lensText,
        paramsText,
        dateText,
        noteText,
        logoImg,
        modelMarkImg
      );
      break;
    case 'center_brand':
      renderCenterBrandFrame(
        canvas,
        ctx,
        image,
        imgW,
        imgH,
        config,
        isFrosted,
        textColor,
        subTextColor,
        modelText,
        lensText,
        paramsText,
        dateText,
        noteText,
        logoImg,
        modelMarkImg
      );
      break;
    case 'cinematic':
      renderCinematicFrame(
        canvas,
        ctx,
        image,
        imgW,
        imgH,
        config,
        modelText,
        lensText,
        paramsText,
        dateText,
        noteText,
        logoImg,
        modelMarkImg
      );
      break;
    case 'film_roll':
      renderFilmRollFrame(
        canvas,
        ctx,
        image,
        imgW,
        imgH,
        config,
        exif,
        modelText,
        lensText,
        paramsText,
        dateText,
        noteText,
        logoImg,
        modelMarkImg
      );
      break;
    case 'polaroid':
      renderPolaroid(
        canvas,
        ctx,
        image,
        imgW,
        imgH,
        config,
        isFrosted,
        textColor,
        subTextColor,
        modelText,
        lensText,
        paramsText,
        dateText,
        noteText,
        logoImg,
        modelMarkImg
      );
      break;
    case 'medium_format':
      renderMediumFormatFrame(
        canvas,
        ctx,
        image,
        imgW,
        imgH,
        config,
        exif,
        isDark,
        modelText,
        lensText,
        paramsText,
        dateText,
        noteText,
        logoImg,
        modelMarkImg
      );
      break;
    case 'museum_matte':
      renderMuseumMatteFrame(
        canvas,
        ctx,
        image,
        imgW,
        imgH,
        config,
        exif,
        isFrosted,
        textColor,
        subTextColor,
        modelText,
        lensText,
        paramsText,
        dateText,
        noteText,
        logoImg,
        modelMarkImg
      );
      break;
    case 'street_split':
      renderStreetSplitFrame(
        canvas,
        ctx,
        image,
        imgW,
        imgH,
        config,
        exif,
        isFrosted,
        textColor,
        subTextColor,
        modelText,
        lensText,
        paramsText,
        dateText,
        noteText,
        logoImg,
        modelMarkImg
      );
      break;
    case 'slide_mount':
      renderSlideMountFrame(
        canvas,
        ctx,
        image,
        imgW,
        imgH,
        config,
        exif,
        modelText,
        lensText,
        paramsText,
        dateText,
        noteText,
        logoImg,
        modelMarkImg
      );
      break;
    case 'minimal_badge':
    default:
      renderMinimalBadge(
        canvas,
        ctx,
        image,
        imgW,
        imgH,
        config,
        modelText,
        paramsText,
        dateText,
        noteText,
        logoLightImg,
        logoDarkImg,
        modelMarkLightImg,
        modelMarkDarkImg
      );
      break;
    case 'viewfinder':
      renderViewfinderFrame(
        canvas,
        ctx,
        image,
        imgW,
        imgH,
        config,
        exif,
        modelText,
        lensText,
        dateText,
        noteText,
        logoImg,
        modelMarkImg
      );
      break;
  }

  return canvas;
}

// -----------------------------------------------------------------------------
// 1. Template: Classic Bottom Bar (经典底栏 / 支持可调深度液态玻璃相框)
// -----------------------------------------------------------------------------
function renderBottomBar(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  imgW: number,
  imgH: number,
  config: FrameConfig,
  isFrosted: boolean,
  textColor: string,
  subTextColor: string,
  dividerColor: string,
  modelText: string,
  lensText: string,
  paramsText: string,
  dateText: string,
  noteText: string,
  logoImg: HTMLImageElement | null,
  modelMarkImg: HTMLImageElement | null
) {
  const padX = Math.round(imgW * (config.paddingPercent / 100));
  // Portrait: uniform mat (padding slider widens all four photo margins
  // equally) and a bottom band sized off the photo WIDTH with polaroid-grade
  // presence (16% of width at the default bar height) — thin landscape-style
  // strips read as broken on a tall composition. Landscape is unchanged.
  const isPortrait = imgH > imgW;
  const padTop = isPortrait ? padX : Math.round(imgH * (config.paddingPercent / 100));
  const barHeight = isPortrait
    ? Math.round(imgW * 0.16 * (config.bottomBarHeightPercent / 12))
    : Math.round(imgH * (config.bottomBarHeightPercent / 100));

  const canvasW = imgW + padX * 2;
  const canvasH = imgH + padTop + barHeight;

  prepareCanvas(canvas, ctx, canvasW, canvasH);

  // Background
  if (isFrosted) {
    drawDeepFrostedBackground(ctx, img, canvasW, canvasH, config.blurIntensity);
  } else if (config.backgroundType === 'dark') {
    ctx.fillStyle = '#14151a';
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else if (config.backgroundType === 'custom') {
    ctx.fillStyle = config.customBackgroundColor || '#ffffff';
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvasW, canvasH);
  }

  // Draw Photo
  const photoX = padX;
  const photoY = padTop;
  const shadow = photoShadowFor(config, isFrosted);

  drawPhotoWithOptionalShadow(
    ctx,
    img,
    photoX,
    photoY,
    imgW,
    imgH,
    config.borderRadius,
    shadow.blur,
    shadow.opacity,
    shadow.offsetX
  );

  // Bottom Bar Content Area
  const contentY = photoY + imgH;
  const contentH = barHeight;

  const fontScale = (imgW / 1200) * config.fontSizeScale;
  const mainFontSize = Math.max(Math.round(22 * fontScale), 16);
  const subFontSize = Math.max(Math.round(15 * fontScale), 12);
  const fontFam = config.fontFamily || 'Noto Sans SC';
  const mainWeight = config.fontWeight || 500;
  const subWeight = config.secondaryFontWeight || 400;

  // Watermark content (text + logo) vertical position within the bar
  const midY =
    contentY +
    contentH / 2 +
    contentVerticalShift(config.contentVerticalOffset || 0, Math.max(0, contentH / 2 - mainFontSize * 1.1));

  // If frosted blur, apply text drop shadow for pristine legibility
  if (isFrosted) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 2;
  }

  // Left Section: Model & Lens — each column is block-centered on the bar
  // centerline so multi-line stacks share one optical middle with the logo.
  const leftX = photoX + Math.round(padX * 0.5);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  const hasLens = !!lensText;
  const hasModel = !!modelText || !!modelMarkImg;
  const stackGap = Math.round(subFontSize * 0.5);

  if (modelMarkImg) {
    const modelLogoH = Math.round(barHeight * (hasLens ? 0.30 : 0.36));
    const modelLogoW = Math.round((modelMarkImg.width / modelMarkImg.height) * modelLogoH);

    if (hasLens) {
      const stackH = modelLogoH + stackGap + subFontSize;
      const stackTop = midY - stackH / 2;
      ctx.drawImage(modelMarkImg, leftX, stackTop, modelLogoW, modelLogoH);

      ctx.font = `${subWeight} ${subFontSize}px ${fontFam}`;
      ctx.fillStyle = subTextColor;
      ctx.fillText(lensText, leftX, stackTop + modelLogoH + stackGap + subFontSize / 2);
    } else {
      ctx.drawImage(modelMarkImg, leftX, midY - modelLogoH / 2, modelLogoW, modelLogoH);
    }
  } else if (hasModel && hasLens) {
    const stackH = mainFontSize + stackGap + subFontSize;
    const stackTop = midY - stackH / 2;

    ctx.font = `${mainWeight} ${mainFontSize}px ${fontFam}`;
    ctx.fillStyle = textColor;
    ctx.fillText(modelText, leftX, stackTop + mainFontSize / 2);

    ctx.font = `${subWeight} ${subFontSize}px ${fontFam}`;
    ctx.fillStyle = subTextColor;
    ctx.fillText(lensText, leftX, stackTop + mainFontSize + stackGap + subFontSize / 2);
  } else if (hasModel || hasLens) {
    ctx.font = `${mainWeight} ${mainFontSize * 1.05}px ${fontFam}`;
    ctx.fillStyle = textColor;
    ctx.fillText(modelText || lensText, leftX, midY);
  }

  // Right Section: Logo & Params
  const rightX = photoX + imgW - Math.round(padX * 0.5);
  let currentRightX = rightX;

  // Draw Logo if available
  if (logoImg) {
    const logoScale = config.logoSizeScale ?? 1.0;
    const logoHeight = Math.round(barHeight * 0.38 * logoScale);
    const logoWidth = Math.round((logoImg.width / logoImg.height) * logoHeight);
    const logoX = currentRightX - logoWidth;
    const logoY = midY - logoHeight / 2;

    ctx.drawImage(logoImg, logoX, logoY, logoWidth, logoHeight);
    currentRightX = logoX - Math.round(24 * fontScale);

    // Divider Line
    ctx.strokeStyle = dividerColor;
    ctx.lineWidth = Math.max(1, Math.round(1.5 * fontScale));
    ctx.beginPath();
    ctx.moveTo(currentRightX, midY - logoHeight * 0.45);
    ctx.lineTo(currentRightX, midY + logoHeight * 0.45);
    ctx.stroke();

    currentRightX -= Math.round(24 * fontScale);
  }

  // Draw Parameters, Date & Signature
  ctx.textAlign = 'right';
  const subMetaParts: string[] = [];
  if (noteText) subMetaParts.push(noteText);
  if (dateText) subMetaParts.push(dateText);
  const rightSubText = subMetaParts.join('   •   ');

  if (rightSubText) {
    const stackH = mainFontSize + stackGap + subFontSize;
    const stackTop = midY - stackH / 2;

    ctx.font = `${mainWeight} ${mainFontSize}px ${fontFam}`;
    ctx.fillStyle = textColor;
    ctx.fillText(paramsText, currentRightX, stackTop + mainFontSize / 2);

    ctx.font = `${subWeight} ${subFontSize}px ${fontFam}`;
    ctx.fillStyle = subTextColor;
    ctx.fillText(rightSubText, currentRightX, stackTop + mainFontSize + stackGap + subFontSize / 2);
  } else {
    ctx.font = `${mainWeight} ${mainFontSize * 1.05}px ${fontFam}`;
    ctx.fillStyle = textColor;
    ctx.fillText(paramsText, currentRightX, midY);
  }

  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
}

// -----------------------------------------------------------------------------
// 2. Template: Gallery Border (画廊全包相框 / 支持可调深度液态玻璃相框)
// -----------------------------------------------------------------------------
function renderBorderFrame(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  imgW: number,
  imgH: number,
  config: FrameConfig,
  isFrosted: boolean,
  textColor: string,
  subTextColor: string,
  modelText: string,
  lensText: string,
  paramsText: string,
  dateText: string,
  noteText: string,
  logoImg: HTMLImageElement | null,
  modelMarkImg: HTMLImageElement | null
) {
  const pad = Math.round(Math.min(imgW, imgH) * (config.paddingPercent / 100));
  const subMetaParts = [noteText, dateText].filter(Boolean);
  const subMetaLine = subMetaParts.join('  •  ');
  // Portrait: size the caption band off the photo WIDTH (16% with a sub-line,
  // 12% single-line) so it carries the same presence as the polaroid chin;
  // the pad-anchored band is too thin on a tall composition.
  const isPortrait = imgH > imgW;
  const bottomExtra = isPortrait
    ? Math.max(Math.round(imgW * (subMetaLine ? 0.16 : 0.12)) - pad, Math.round(pad * 1.2))
    : subMetaLine
      ? Math.round(pad * 1.6)
      : Math.round(pad * 1.2);

  const canvasW = imgW + pad * 2;
  const canvasH = imgH + pad * 2 + bottomExtra;

  prepareCanvas(canvas, ctx, canvasW, canvasH);

  // Background
  if (isFrosted) {
    drawDeepFrostedBackground(ctx, img, canvasW, canvasH, config.blurIntensity);
  } else if (config.backgroundType === 'dark') {
    ctx.fillStyle = '#14151a';
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else if (config.backgroundType === 'custom') {
    ctx.fillStyle = config.customBackgroundColor || '#fafafa';
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else {
    ctx.fillStyle = '#fafafa';
    ctx.fillRect(0, 0, canvasW, canvasH);
  }

  // Draw Photo with shadow
  const shadow = photoShadowFor(config, isFrosted);

  drawPhotoWithOptionalShadow(
    ctx,
    img,
    pad,
    pad,
    imgW,
    imgH,
    config.borderRadius,
    shadow.blur,
    shadow.opacity,
    shadow.offsetX
  );

  // Centered Caption at Bottom
  const bottomAreaY = pad + imgH;
  const captionH = pad + bottomExtra;
  const fontScale = (imgW / 1200) * config.fontSizeScale;
  const fontSize = Math.max(Math.round(18 * fontScale), 14);
  const subFontSize = Math.max(Math.round(13 * fontScale), 11);
  const fontFam = config.fontFamily || 'Noto Sans SC';
  const mainWeight = config.fontWeight || 500;
  const subWeight = config.secondaryFontWeight || 400;

  // If frosted blur, apply text drop shadow for pristine legibility
  if (isFrosted) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 2;
  }

  const remainingParts = [modelMarkImg ? '' : modelText, lensText, paramsText].filter(Boolean);
  const remainingText = remainingParts.join('  •  ');
  const hasSubLine = !!subMetaLine;
  const mainY =
    (hasSubLine ? bottomAreaY + captionH * 0.36 : bottomAreaY + captionH * 0.44) +
    contentVerticalShift(config.contentVerticalOffset || 0, Math.max(0, captionH / 2 - fontSize * 1.6));

  ctx.font = `${mainWeight} ${fontSize}px ${fontFam}`;
  const spacing = Math.round(14 * fontScale);
  const textWidth = remainingText ? ctx.measureText(remainingText).width : 0;

  const logoScale = config.logoSizeScale ?? 1.0;
  const logoH = Math.round(fontSize * 1.25 * logoScale);
  const logoW = logoImg ? Math.round((logoImg.width / logoImg.height) * logoH) : 0;

  const modelLogoH = Math.round(fontSize * 1.15 * logoScale);
  const modelLogoW = modelMarkImg ? Math.round((modelMarkImg.width / modelMarkImg.height) * modelLogoH) : 0;

  let totalWidth = 0;
  if (logoImg) totalWidth += logoW;
  if (modelMarkImg) totalWidth += (totalWidth > 0 ? spacing : 0) + modelLogoW;
  if (remainingText) totalWidth += (totalWidth > 0 ? spacing : 0) + textWidth;

  let curX = (canvasW - totalWidth) / 2;

  if (logoImg) {
    ctx.drawImage(logoImg, curX, mainY - logoH / 2, logoW, logoH);
    curX += logoW + spacing;
  }

  if (modelMarkImg) {
    ctx.drawImage(modelMarkImg, curX, mainY - modelLogoH / 2, modelLogoW, modelLogoH);
    curX += modelLogoW + (remainingText ? spacing : 0);
  }

  if (remainingText) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = textColor;
    ctx.fillText(remainingText, curX, mainY);
  }

  if (hasSubLine) {
    ctx.font = `${subWeight} ${subFontSize}px ${fontFam}`;
    ctx.fillStyle = subTextColor;
    ctx.textAlign = 'center';
    ctx.fillText(subMetaLine, canvasW / 2, mainY + fontSize * 1.25);
  }

  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
}

// -----------------------------------------------------------------------------
// 3. Template: Polaroid (拍立得即显照片)
// -----------------------------------------------------------------------------
function renderPolaroid(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  imgW: number,
  imgH: number,
  config: FrameConfig,
  isFrosted: boolean,
  textColor: string,
  subTextColor: string,
  modelText: string,
  lensText: string,
  paramsText: string,
  dateText: string,
  noteText: string,
  logoImg: HTMLImageElement | null,
  modelMarkImg: HTMLImageElement | null
) {
  const pad = Math.round(imgW * 0.06);
  // Portrait photos: keep the classic chin proportion of a physical instant
  // film frame (~16% of the width), otherwise the bottom area grows with imgH.
  const vRef = verticalReferenceHeight(imgW, imgH, 2 / 3);
  // SX-70 / 600 integral film: ~4.5mm sides over a 79mm image, and a ~24mm
  // chin — the print's signature, so the chin is a third of the image taller.
  const bottomExtra = Math.round(vRef * 0.28);

  const canvasW = imgW + pad * 2;
  const canvasH = imgH + pad + bottomExtra;

  prepareCanvas(canvas, ctx, canvasW, canvasH);

  const isDarkBg = config.backgroundType === 'dark' || isFrosted;

  if (isFrosted) {
    drawDeepFrostedBackground(ctx, img, canvasW, canvasH, config.blurIntensity);
  } else if (config.backgroundType === 'dark') {
    ctx.fillStyle = '#14151a';
    ctx.fillRect(0, 0, canvasW, canvasH);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0, 0, canvasW, canvasH);
  } else if (config.backgroundType === 'custom') {
    ctx.fillStyle = config.customBackgroundColor || '#fbfaf8';
    ctx.fillRect(0, 0, canvasW, canvasH);
    ctx.strokeStyle = 'rgba(0,0,0,0.06)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0, 0, canvasW, canvasH);
  } else {
    // Warm paper with a faint top-to-bottom falloff, like a print under a lamp.
    const paper = ctx.createLinearGradient(0, 0, 0, canvasH);
    paper.addColorStop(0, '#fdfcf9');
    paper.addColorStop(0.6, '#f8f6f0');
    paper.addColorStop(1, '#efebe2');
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, canvasW, canvasH);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.07)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0, 0, canvasW, canvasH);
  }

  const shadow = photoShadowFor(config, isFrosted, true);

  drawPhotoWithOptionalShadow(ctx, img, pad, pad, imgW, imgH, config.borderRadius, shadow.blur, shadow.opacity, shadow.offsetX);

  // The image sits in a recessed window: the cut edge of the film's glossy
  // layer shades the top and left, the paper's own edge catches light along
  // the bottom and right.
  const lip = Math.max(Math.round(imgW * 0.004), 2);
  const shadeTop = ctx.createLinearGradient(0, pad, 0, pad + lip * 3);
  shadeTop.addColorStop(0, 'rgba(0, 0, 0, 0.34)');
  shadeTop.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = shadeTop;
  ctx.fillRect(pad, pad, imgW, lip * 3);
  const shadeLeft = ctx.createLinearGradient(pad, 0, pad + lip * 3, 0);
  shadeLeft.addColorStop(0, 'rgba(0, 0, 0, 0.26)');
  shadeLeft.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = shadeLeft;
  ctx.fillRect(pad, pad, lip * 3, imgH);

  ctx.strokeStyle = isDarkBg ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.9)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad - 1, pad + imgH + 1);
  ctx.lineTo(pad + imgW + 1, pad + imgH + 1);
  ctx.lineTo(pad + imgW + 1, pad - 1);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(0, 0, 0, 0.20)';
  ctx.lineWidth = 1;
  ctx.strokeRect(pad - 0.5, pad - 0.5, imgW + 1, imgH + 1);

  // The chin: the reagent pod leaves a soft shadow right under the image.
  const podH = Math.round(bottomExtra * 0.3);
  const pod = ctx.createLinearGradient(0, pad + imgH, 0, pad + imgH + podH);
  pod.addColorStop(0, isDarkBg ? 'rgba(0, 0, 0, 0.22)' : 'rgba(60, 45, 20, 0.07)');
  pod.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = pod;
  ctx.fillRect(pad, pad + imgH + 1, imgW, podH);

  const fontScale = (imgW / 1200) * config.fontSizeScale;
  const fontSize = Math.max(Math.round(20 * fontScale), 15);
  const subFontSize = Math.max(Math.round(14 * fontScale), 12);
  const fontFam = config.fontFamily || 'Noto Serif SC';
  const mainWeight = config.fontWeight || 500;
  const subWeight = config.secondaryFontWeight || 400;

  const bottomAreaY = pad + imgH;
  const bottomAreaH = bottomExtra - pad * 0.5;
  const midY =
    bottomAreaY +
    bottomAreaH / 2 +
    contentVerticalShift(config.contentVerticalOffset || 0, Math.max(0, bottomAreaH / 2 - fontSize * 1.6));

  const leftX = pad + Math.round(pad * 0.4);
  const rightX = canvasW - pad - Math.round(pad * 0.4);

  // If frosted blur, apply text drop shadow for pristine legibility
  if (isFrosted) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 2;
  }

  // Left Content: Model + (Lens | Params) + Signature Note, laid out as one
  // vertically centered stack with an even, comfortable gap between rows
  // (the old fixed offsets packed the model line against the EXIF line).
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  const subLine = [lensText, paramsText].filter(Boolean).join('  |  ');
  const hasNote = !!noteText;
  const stackGap = Math.round(subFontSize * 1.0);

  const entries: { h: number; draw: (cy: number) => void }[] = [];

  if (modelMarkImg) {
    const modelLogoH = Math.round(fontSize * 1.3);
    const modelLogoW = Math.round((modelMarkImg.width / modelMarkImg.height) * modelLogoH);
    entries.push({
      h: modelLogoH,
      draw: (cy) => ctx.drawImage(modelMarkImg, leftX, cy - modelLogoH / 2, modelLogoW, modelLogoH),
    });
  } else if (modelText) {
    entries.push({
      h: fontSize,
      draw: (cy) => {
        ctx.font = `${mainWeight} ${fontSize * 1.05}px ${fontFam}`;
        ctx.fillStyle = textColor;
        ctx.fillText(modelText, leftX, cy);
      },
    });
  }

  if (subLine) {
    entries.push({
      h: subFontSize,
      draw: (cy) => {
        ctx.font = `${subWeight} ${subFontSize}px ${fontFam}`;
        ctx.fillStyle = subTextColor;
        ctx.fillText(subLine, leftX, cy);
      },
    });
  }

  if (hasNote) {
    entries.push({
      h: subFontSize,
      draw: (cy) => drawSignatureNote(ctx, noteText, leftX, cy, subFontSize, isDarkBg),
    });
  }

  if (entries.length === 1) {
    entries[0].draw(midY);
  } else if (entries.length > 1) {
    const stackH = entries.reduce((s, e) => s + e.h, 0) + stackGap * (entries.length - 1);
    let cy = midY - stackH / 2;
    for (const e of entries) {
      e.draw(cy + e.h / 2);
      cy += e.h + stackGap;
    }
  }

  // Right Content: Logo + Vintage Date Stamp
  const logoScale = config.logoSizeScale ?? 1.0;
  if (logoImg && dateText) {
    const logoH = Math.round(fontSize * 1.25 * logoScale);
    const logoW = Math.round((logoImg.width / logoImg.height) * logoH);
    ctx.drawImage(logoImg, rightX - logoW, midY - logoH * 1.05, logoW, logoH);

    ctx.textAlign = 'right';
    ctx.font = `${subWeight} ${subFontSize * 0.95}px 'Courier New', Courier, monospace`;
    ctx.fillStyle = isDarkBg ? '#fdba74' : '#c2410c';
    ctx.fillText(dateText, rightX, midY + subFontSize * 0.85);
  } else if (logoImg) {
    const logoH = Math.round(fontSize * 1.5 * logoScale);
    const logoW = Math.round((logoImg.width / logoImg.height) * logoH);
    ctx.drawImage(logoImg, rightX - logoW, midY - logoH / 2, logoW, logoH);
  } else if (dateText) {
    ctx.textAlign = 'right';
    ctx.font = `${subWeight} ${subFontSize}px 'Courier New', Courier, monospace`;
    ctx.fillStyle = isDarkBg ? '#fdba74' : '#c2410c';
    ctx.fillText(dateText, rightX, midY);
  }

  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
}

// -----------------------------------------------------------------------------
// 4. Template: Minimal Badge (极简微章)
// -----------------------------------------------------------------------------
function renderMinimalBadge(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  imgW: number,
  imgH: number,
  config: FrameConfig,
  modelText: string,
  paramsText: string,
  dateText: string,
  noteText: string,
  logoLightImg: HTMLImageElement | null,
  logoDarkImg: HTMLImageElement | null,
  modelMarkLightImg: HTMLImageElement | null,
  modelMarkDarkImg: HTMLImageElement | null
) {
  prepareCanvas(canvas, ctx, imgW, imgH);

  ctx.drawImage(img, 0, 0, imgW, imgH);

  const fontScale = (imgW / 1200) * config.fontSizeScale;
  const fontSize = Math.max(Math.round(15 * fontScale), 12);
  const fontFam = config.fontFamily || 'Noto Sans SC';
  const mainWeight = config.fontWeight || 500;

  // Sample the bottom-right corner and pick a glass style that keeps contrast
  let useLightBadge = false;
  try {
    // Downsample the corner into a tiny probe canvas: reading back 35%×18% of
    // the render surface cost ~0.5 MP of getImageData per render. The answer
    // only depends on the photo, so it is memoised per image and slider drags
    // stop paying for the readback entirely.
    let lum = badgeLuminanceCache.get(img);
    if (lum === undefined) {
      lum = 0;
      const probe = document.createElement('canvas');
      probe.width = 48;
      probe.height = 24;
      const pctx = probe.getContext('2d', { willReadFrequently: true });
      if (pctx) {
        const sampleW = Math.max(1, Math.round(imgW * 0.35));
        const sampleH = Math.max(1, Math.round(imgH * 0.18));
        pctx.drawImage(img, imgW - sampleW, imgH - sampleH, sampleW, sampleH, 0, 0, 48, 24);
        const sample = pctx.getImageData(0, 0, 48, 24).data;
        let sum = 0;
        let count = 0;
        for (let i = 0; i < sample.length; i += 4) {
          sum += 0.2126 * sample[i] + 0.7152 * sample[i + 1] + 0.0722 * sample[i + 2];
          count++;
        }
        lum = sum / count;
      }
      badgeLuminanceCache.set(img, lum);
    }
    useLightBadge = lum < 128;
  } catch {
    useLightBadge = false;
  }

  const logoImg = useLightBadge ? logoDarkImg : logoLightImg;
  const modelImg = useLightBadge ? modelMarkDarkImg : modelMarkLightImg;

  const extraParts = [noteText, dateText].filter(Boolean).join('  ');
  const summary = [modelImg ? '' : modelText, paramsText, extraParts].filter(Boolean).join('  |  ');

  // No text and no logo: keep the photo untouched instead of an empty badge
  if (!summary && !logoImg && !modelImg) return;

  ctx.font = mainWeight + ' ' + fontSize + 'px ' + fontFam;
  const textW = summary ? ctx.measureText(summary).width : 0;
  const logoScale = config.logoSizeScale ?? 1.0;
  const logoH = Math.round(fontSize * 1.1 * logoScale);
  const logoW = logoImg ? Math.round((logoImg.width / logoImg.height) * logoH) : 0;
  const modelLogoH = Math.round(fontSize * 1.05 * logoScale);
  const modelLogoW = modelImg ? Math.round((modelImg.width / modelImg.height) * modelLogoH) : 0;
  const pad = Math.round(fontSize * 0.8);
  const spacing = Math.round(pad * 0.6);

  let contentW = 0;
  if (logoW) contentW += logoW;
  if (modelLogoW) contentW += (contentW > 0 ? spacing : 0) + modelLogoW;
  if (textW) contentW += (contentW > 0 ? spacing : 0) + textW;

  const badgeW = contentW + pad * 2;
  const badgeH = fontSize * 2.2;
  const badgeX = imgW - badgeW - Math.round(imgW * 0.03);
  // 0 keeps the default bottom-right spot; positive offset slides the badge up
  // along the right edge, clamped so it never leaves the photo.
  const vMargin = Math.round(imgH * 0.03);
  const vTravel = Math.max(0, imgH - badgeH - vMargin * 2);
  const upShift = Math.max(0, Math.min(vTravel, ((config.contentVerticalOffset || 0) / 100) * vTravel));
  const badgeY = imgH - badgeH - vMargin - upShift;

  ctx.save();
  if (useLightBadge) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.12)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.18)';
  } else {
    ctx.fillStyle = 'rgba(15, 17, 23, 0.75)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
  }
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;
  ctx.lineWidth = 1;
  roundRect(ctx, badgeX, badgeY, badgeW, badgeH, Math.round(badgeH / 2));
  ctx.fill();
  ctx.stroke();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;

  let curX = badgeX + pad;
  const midY = badgeY + badgeH / 2;

  if (logoImg) {
    ctx.drawImage(logoImg, curX, midY - logoH / 2, logoW, logoH);
    curX += logoW + spacing;
  }

  if (modelImg) {
    ctx.drawImage(modelImg, curX, midY - modelLogoH / 2, modelLogoW, modelLogoH);
    curX += modelLogoW + (textW ? spacing : 0);
  }

  if (summary) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = useLightBadge ? '#111827' : '#ffffff';
    ctx.fillText(summary, curX, midY);
  }
  ctx.restore();
}

// Handwritten-style signature note (polaroid template):
// script font stack with graceful fallbacks + a subtle hand-drawn underline.
const SIGNATURE_FONT_STACK =
  "'Snell Roundhand', 'Apple Chancery', 'Brush Script MT', 'Segoe Script', 'Ink Free', 'URW Chancery L', 'Z003', cursive";

function drawSignatureNote(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  isLightText: boolean
) {
  const color = isLightText ? '#ece9e3' : '#4b5563';
  ctx.font = `italic 500 ${Math.round(size * 0.95)}px ${SIGNATURE_FONT_STACK}`;
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);

  const w = ctx.measureText(text).width;
  if (w > 4) {
    ctx.save();
    ctx.globalAlpha = 0.4;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, Math.round(size * 0.07));
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y + size * 0.5);
    ctx.quadraticCurveTo(x + w * 0.5, y + size * 0.3, x + w, y + size * 0.5);
    ctx.stroke();
    ctx.restore();
  }
}

interface PhotoShadow {
  blur: number;
  opacity: number;
  offsetX: number;
}

/**
 * Shadow the photo casts on the active background material.
 *
 * The frosted blur carries a strong centered drop shadow (the old deep-frosted
 * look, no X offset). Other translucent/light backgrounds float the photo with
 * a wide, soft shadow angled to the lower right, as if lit from the upper left.
 * flatWhenOpaque covers templates (polaroid) that only lift the photo off the
 * glass, never off solid paper.
 */
function photoShadowFor(config: FrameConfig, isFrosted: boolean, flatWhenOpaque = false): PhotoShadow {
  if (isFrosted) {
    return {
      blur: Math.max(config.shadowRadius, 34),
      opacity: Math.max(config.shadowOpacity, 0.4),
      offsetX: 0,
    };
  }
  return flatWhenOpaque
    ? { blur: 0, opacity: 0, offsetX: 0 }
    : { blur: config.shadowRadius, opacity: config.shadowOpacity, offsetX: 0 };
}

/**
 * A photo shadow is a Gaussian-blurred silhouette; ctx.shadowBlur re-runs that
 * blur on every draw. Baking the silhouette once per (size, radius, blur,
 * opacity, offset) turns every later frame into a single drawImage.
 *
 * The bake runs at most SHADOW_BAKE_MAX_EDGE wide and is scaled back up at
 * draw time: a soft shadow carries no high-frequency detail, so a half-res (or
 * lower) bake is visually identical while cutting the blur and fill cost by
 * 4x+, and it keeps full-res exports from allocating tens of MB per entry.
 *
 * radius == 0 shadows whatever alpha the photo itself has. An opaque photo's
 * silhouette is its rect, so it bakes into a flat fill; a transparent PNG falls
 * back to the live ctx.shadowBlur path, where the alpha is exact — baking the
 * image into the shadow canvas would composite the photo's translucent pixels
 * twice and darken its edges.
 */
const shadowCache = new Map<string, { canvas: HTMLCanvasElement; pad: number; scale: number }>();
const SHADOW_CACHE_MAX = 8;
const SHADOW_BAKE_MAX_EDGE = 1024;

// Per-photo probes (corner luminance for the glass badge, 16x16 palette for
// street_split, opacity for the photo shadow). Keyed by image identity so a
// slider drag reuses them instead of forcing a GPU readback every frame.
const badgeLuminanceCache = new WeakMap<PhotoSource, number>();
const paletteCache = new WeakMap<PhotoSource, string[]>();
const opaqueImageCache = new WeakMap<PhotoSource, boolean>();

/** True when every sampled pixel is fully opaque (a JPEG, or a flattened PNG). */
function isOpaqueImage(img: PhotoSource): boolean {
  const cached = opaqueImageCache.get(img);
  if (cached !== undefined) return cached;

  let opaque = false;
  try {
    const probe = document.createElement('canvas');
    probe.width = 64;
    probe.height = 64;
    const pctx = probe.getContext('2d', { willReadFrequently: true });
    if (pctx) {
      pctx.drawImage(img, 0, 0, 64, 64);
      const data = pctx.getImageData(0, 0, 64, 64).data;
      opaque = true;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] < 250) {
          opaque = false;
          break;
        }
      }
    }
  } catch {
    opaque = false;
  }
  opaqueImageCache.set(img, opaque);
  return opaque;
}

function getBakedPhotoShadow(
  img: PhotoSource,
  w: number,
  h: number,
  radius: number,
  shadowBlur: number,
  shadowOpacity: number,
  shadowOffsetX: number
): { canvas: HTMLCanvasElement; pad: number; scale: number } | null {
  if (radius === 0 && !isOpaqueImage(img)) return null;

  const scale = Math.min(1, SHADOW_BAKE_MAX_EDGE / Math.max(w, h));
  const bw = Math.max(1, Math.round(w * scale));
  const bh = Math.max(1, Math.round(h * scale));
  const blur = shadowBlur * scale;
  const offsetX = shadowOffsetX * scale;
  const offsetY = Math.round(shadowBlur * 0.38) * scale;
  const pad = Math.ceil(blur * 1.5 + offsetY + 4);
  const bakeRadius = Math.max(0, radius * scale);

  // The silhouette is a rounded rect in every baked case, so the key is pure
  // geometry (all values in bake pixels).
  const key = `${bw}x${bh}|${bakeRadius.toFixed(2)}|${blur.toFixed(2)}|${offsetX.toFixed(2)}|${offsetY.toFixed(
    2
  )}|${shadowOpacity}`;
  const hit = shadowCache.get(key);
  if (hit) return hit;

  const canvas = document.createElement('canvas');
  canvas.width = bw + pad * 2;
  canvas.height = bh + pad * 2;
  const sctx = canvas.getContext('2d');
  if (!sctx) return null;

  sctx.shadowColor = `rgba(0, 0, 0, ${shadowOpacity})`;
  sctx.shadowBlur = blur;
  sctx.shadowOffsetX = offsetX;
  sctx.shadowOffsetY = offsetY;
  sctx.fillStyle = '#000000';
  roundRect(sctx, pad, pad, bw, bh, bakeRadius);
  sctx.fill();

  const entry = { canvas, pad, scale };
  shadowCache.set(key, entry);
  if (shadowCache.size > SHADOW_CACHE_MAX) {
    const oldest = shadowCache.keys().next().value;
    if (oldest !== undefined) shadowCache.delete(oldest);
  }
  return entry;
}

function drawPhotoWithOptionalShadow(
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  shadowBlur: number,
  shadowOpacity: number,
  shadowOffsetX = 0
) {
  ctx.save();

  if (shadowBlur > 0 && shadowOpacity > 0) {
    const baked = getBakedPhotoShadow(img, w, h, radius, shadowBlur, shadowOpacity, shadowOffsetX);
    if (baked) {
      const inv = 1 / baked.scale;
      const bleed = baked.pad * inv;
      ctx.drawImage(baked.canvas, x - bleed, y - bleed, w + bleed * 2, h + bleed * 2);
      if (radius > 0) {
        roundRect(ctx, x, y, w, h, radius);
        ctx.clip();
      }
      ctx.drawImage(img, x, y, w, h);
      ctx.restore();
      return;
    }

    ctx.shadowColor = `rgba(0, 0, 0, ${shadowOpacity})`;
    ctx.shadowBlur = shadowBlur;
    ctx.shadowOffsetX = shadowOffsetX;
    ctx.shadowOffsetY = Math.round(shadowBlur * 0.38);
  }

  if (radius > 0) {
    roundRect(ctx, x, y, w, h, radius);
    ctx.fillStyle = '#000000';
    ctx.fill();
    ctx.clip();
  }

  ctx.drawImage(img, x, y, w, h);
  ctx.restore();
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}


// -----------------------------------------------------------------------------
// -----------------------------------------------------------------------------
// 5. Template: Center Brand (画廊典藏居中大标 / 艺术展签对称装裱)
// -----------------------------------------------------------------------------
function renderCenterBrandFrame(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  imgW: number,
  imgH: number,
  config: FrameConfig,
  isFrosted: boolean,
  textColor: string,
  subTextColor: string,
  modelText: string,
  lensText: string,
  paramsText: string,
  dateText: string,
  noteText: string,
  logoImg: HTMLImageElement | null,
  modelMarkImg?: HTMLImageElement | null
) {
  const pad = Math.round(Math.min(imgW, imgH) * (config.paddingPercent / 100));
  const isPortrait = imgH > imgW;
  // The plaque carries a mark, a title, a rule and two data lines, so the band
  // needs a little more room than a one-line caption would.
  const bottomExtra = isPortrait
    ? Math.round(imgW * 0.20 * (config.bottomBarHeightPercent / 10))
    : Math.round(imgH * 0.175 * (config.bottomBarHeightPercent / 10));

  const canvasW = imgW + pad * 2;
  const canvasH = imgH + pad * 2 + bottomExtra;

  prepareCanvas(canvas, ctx, canvasW, canvasH);

  const isDark = config.backgroundType === 'dark' || isFrosted;

  // 1. Background
  if (isFrosted) {
    drawDeepFrostedBackground(ctx, img, canvasW, canvasH, config.blurIntensity);
  } else if (config.backgroundType === 'dark') {
    ctx.fillStyle = '#121316';
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else if (config.backgroundType === 'custom') {
    ctx.fillStyle = config.customBackgroundColor || '#fafafa';
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else {
    ctx.fillStyle = '#faf9f6';
    ctx.fillRect(0, 0, canvasW, canvasH);
  }

  // 2. Subtle Passe-partout deboss keyline (gallery matting accent)
  if (!isFrosted && pad >= 6) {
    const keylineOffset = Math.max(Math.round(pad * 0.18), 3);
    ctx.save();
    ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.06)';
    ctx.lineWidth = 1;
    if (config.borderRadius > 0) {
      roundRect(
        ctx,
        pad - keylineOffset + 0.5,
        pad - keylineOffset + 0.5,
        imgW + keylineOffset * 2,
        imgH + keylineOffset * 2,
        config.borderRadius + keylineOffset
      );
      ctx.stroke();
    } else {
      ctx.strokeRect(
        pad - keylineOffset + 0.5,
        pad - keylineOffset + 0.5,
        imgW + keylineOffset * 2,
        imgH + keylineOffset * 2
      );
    }
    ctx.restore();
  }

  // 3. Draw Photo with optional shadow
  const shadow = photoShadowFor(config, isFrosted);
  drawPhotoWithOptionalShadow(ctx, img, pad, pad, imgW, imgH, config.borderRadius, shadow.blur, shadow.opacity, shadow.offsetX);

  // 4. Centred exhibition label. A gallery label reads top-down — mark, title,
  //    rule, then the supporting data — so the stack is measured line by line
  //    (the old height bookkeeping dropped a line and drifted off centre) and
  //    spaced by group instead of one uniform gap.
  const bottomAreaY = pad + imgH;
  const captionH = pad + bottomExtra;
  const fontScale = (imgW / 1200) * config.fontSizeScale;
  const fontFam = config.fontFamily || 'Noto Sans SC';
  const mainWeight = config.fontWeight || 600;
  const subWeight = config.secondaryFontWeight || 400;

  const titleFontSize = Math.max(Math.round(21 * fontScale), 15);
  const subFontSize = Math.max(Math.round(13.5 * fontScale), 11.5);
  const microFontSize = Math.max(Math.round(10.5 * fontScale), 9.5);
  const textMaxW = Math.round(canvasW - pad * 1.6);

  // If frosted blur, apply text drop shadow for pristine legibility
  if (isFrosted) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 2;
  }

  const filmLabel = config.filmSimulation ? `[${config.filmSimulation}]` : '';
  const titleText = [modelText, filmLabel].filter(Boolean).join('  ');
  const subText = [lensText, paramsText].filter(Boolean).join('   ·   ');
  const microText = [dateText, noteText].filter(Boolean).join('   ·   ');

  const hasModelLogo = !!modelMarkImg;
  const displayTitle = hasModelLogo ? '' : (titleText || noteText);
  const centerLogo = logoImg;
  // A brand wordmark and the official model glyph are two logos: stacked they
  // read as a double badge, so they share one lockup row with a hairline
  // between. A wordmark above a typeset title is fine and stays stacked.
  const markLockup = !!centerLogo && hasModelLogo;

  const logoScale = config.logoSizeScale ?? 1.0;
  const markH = centerLogo
    ? Math.round((markLockup
      ? Math.min(Math.round(captionH * 0.26), Math.round(34 * fontScale))
      : Math.min(Math.round(captionH * 0.30), Math.round(42 * fontScale))) * logoScale)
    : 0;
  const logoW = centerLogo ? Math.round((centerLogo.width / centerLogo.height) * markH) : 0;
  const glyphH = hasModelLogo ? (markLockup ? Math.max(Math.round(markH * 1.04), 11) : Math.round(titleFontSize * 1.3)) : 0;
  const glyphW = hasModelLogo && modelMarkImg ? Math.round((modelMarkImg.width / modelMarkImg.height) * glyphH) : 0;
  const dividerGap = Math.max(Math.round(markH * 0.42), 6);
  const markRowH = markLockup ? Math.max(markH, glyphH) : (centerLogo ? markH : glyphH);
  const ruleH = Math.max(Math.round(titleFontSize * 0.9), 14);

  const titleGap = Math.round(titleFontSize * 0.55);
  const metaGap = Math.round(titleFontSize * 0.85);

  const markGap = displayTitle ? titleGap * 1.6 : metaGap;
  const stack: Array<{ h: number; gap: number }> = [];
  if (centerLogo || hasModelLogo) stack.push({ h: markRowH, gap: markGap });
  if (displayTitle) stack.push({ h: titleFontSize, gap: titleGap * 1.5 });
  stack.push({ h: ruleH, gap: subText ? metaGap : 0 });
  if (subText) stack.push({ h: subFontSize, gap: microText ? titleGap : 0 });
  if (microText) stack.push({ h: microFontSize, gap: 0 });

  // Squeeze the gaps (never the type) if a large font or a short band would
  // otherwise overflow the plaque.
  const sumHeights = stack.reduce((sum, line) => sum + line.h, 0);
  const sumGaps = stack.reduce((sum, line) => sum + line.gap, 0);
  const budget = captionH * 0.88;
  const gapScale = sumHeights + sumGaps > budget ? Math.max(0.35, (budget - sumHeights) / Math.max(1, sumGaps)) : 1;
  const gap = (value: number) => value * gapScale;

  const totalContentH = sumHeights + sumGaps * gapScale;
  const shiftY = contentVerticalShift(config.contentVerticalOffset || 0, Math.max(0, captionH * 0.25));
  let curY = bottomAreaY + (captionH - totalContentH) / 2 + shiftY;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  // The mark this frame is named after, given room to read as the hero
  if (markLockup && centerLogo && modelMarkImg) {
    // Wordmark and model glyph on one line, as a camera badge reads
    const rowW = logoW + dividerGap * 2 + 1 + glyphW;
    const rowX = (canvasW - rowW) / 2;
    const mid = curY + markRowH / 2;
    ctx.drawImage(centerLogo, rowX, mid - markH / 2, logoW, markH);
    ctx.save();
    ctx.strokeStyle = isDark
      ? 'rgba(255, 255, 255, 0.24)'
      : isFrosted
        ? 'rgba(0, 0, 0, 0.32)'
        : 'rgba(0, 0, 0, 0.20)';
    ctx.lineWidth = 1;
    const dividerX = Math.round(rowX + logoW + dividerGap) + 0.5;
    ctx.beginPath();
    ctx.moveTo(dividerX, mid - markH * 0.42);
    ctx.lineTo(dividerX, mid + markH * 0.42);
    ctx.stroke();
    ctx.restore();
    ctx.drawImage(modelMarkImg, rowX + logoW + dividerGap * 2 + 1, mid - glyphH / 2, glyphW, glyphH);
    curY += markRowH + gap(markGap);
  } else if (centerLogo) {
    ctx.drawImage(centerLogo, (canvasW - logoW) / 2, curY, logoW, markH);
    curY += markRowH + gap(markGap);
  } else if (hasModelLogo && modelMarkImg) {
    ctx.drawImage(modelMarkImg, (canvasW - glyphW) / 2, curY, glyphW, glyphH);
    curY += markRowH + gap(markGap);
  }

  // Title: the camera, tracked like a printed label
  if (displayTitle) {
    ctx.font = `${mainWeight} ${titleFontSize}px ${fontFam}`;
    ctx.fillStyle = textColor;
    const tracking = titleFontSize * 0.06;
    if (measureTrackedText(ctx, displayTitle, tracking) <= textMaxW) {
      drawTrackedText(ctx, displayTitle, canvasW / 2, curY, tracking, 'center');
    } else {
      drawFittedText(ctx, displayTitle, canvasW / 2, curY, textMaxW, 'center');
    }
    curY += titleFontSize + gap(titleGap * 1.5);
  }

  // One hairline splits the title from the data; with no mark to anchor the
  // label a small diamond rides the line instead of flanking rules either side.
  {
    const ruleW = Math.min(Math.round(imgW * 0.26), Math.round(textMaxW * 0.6));
    const midY = Math.round(curY + ruleH / 2) + 0.5;
    const diamond = Math.max(Math.round(titleFontSize * 0.16), 3);
    const ruleInk = isDark
      ? 'rgba(255, 255, 255, 0.22)'
      : isFrosted
        ? 'rgba(0, 0, 0, 0.34)'
        : 'rgba(0, 0, 0, 0.20)';
    ctx.save();
    ctx.strokeStyle = ruleInk;
    ctx.fillStyle = ruleInk;
    ctx.lineWidth = 1;
    if (centerLogo) {
      ctx.beginPath();
      ctx.moveTo(canvasW / 2 - ruleW / 2, midY);
      ctx.lineTo(canvasW / 2 + ruleW / 2, midY);
      ctx.stroke();
    } else {
      const notch = diamond * 2;
      ctx.beginPath();
      ctx.moveTo(canvasW / 2 - ruleW / 2, midY);
      ctx.lineTo(canvasW / 2 - notch, midY);
      ctx.moveTo(canvasW / 2 + notch, midY);
      ctx.lineTo(canvasW / 2 + ruleW / 2, midY);
      ctx.stroke();
      ctx.translate(canvasW / 2, midY);
      ctx.rotate(Math.PI / 4);
      ctx.fillRect(-diamond / 2, -diamond / 2, diamond, diamond);
    }
    ctx.restore();
    curY += ruleH + gap(subText ? metaGap : 0);
  }

  // Supporting data: technique line, then the tracked date/credit line
  if (subText) {
    ctx.font = `${subWeight} ${subFontSize}px ${fontFam}`;
    ctx.fillStyle = subTextColor;
    drawFittedText(ctx, subText, canvasW / 2, curY, textMaxW, 'center');
    curY += subFontSize + gap(microText ? titleGap : 0);
  }

  if (microText) {
    ctx.font = `${subWeight} ${microFontSize}px ${fontFam}`;
    ctx.fillStyle = isDark
      ? 'rgba(255, 255, 255, 0.50)'
      : isFrosted
        ? '#171e2c'
        : 'rgba(0, 0, 0, 0.45)';
    const tracking = microFontSize * 0.14;
    if (measureTrackedText(ctx, microText, tracking) <= textMaxW) {
      drawTrackedText(ctx, microText, canvasW / 2, curY, tracking, 'center');
    } else {
      drawFittedText(ctx, microText, canvasW / 2, curY, textMaxW, 'center');
    }
  }

  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
}

// -----------------------------------------------------------------------------
// 6. Template: Cinematic (电影宽银幕 2.39:1 / 导演监视器与对白剧照)
// -----------------------------------------------------------------------------
let grainTile: HTMLCanvasElement | null = null;
function getGrainTile(): HTMLCanvasElement | null {
  if (grainTile) return grainTile;
  if (typeof document === 'undefined') return null;
  const tile = document.createElement('canvas');
  tile.width = 96;
  tile.height = 96;
  const tctx = tile.getContext('2d');
  if (!tctx) return null;
  const timg = tctx.createImageData(96, 96);
  let seed = 31;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < timg.data.length; i += 4) {
    const v = Math.round(rand() * 255);
    timg.data[i] = timg.data[i + 1] = timg.data[i + 2] = v;
    timg.data[i + 3] = 255;
  }
  tctx.putImageData(timg, 0, 0);
  grainTile = tile;
  return tile;
}

function renderCinematicFrame(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  imgW: number,
  imgH: number,
  config: FrameConfig,
  modelText: string,
  lensText: string,
  paramsText: string,
  dateText: string,
  noteText: string,
  logoImg: HTMLImageElement | null,
  modelMarkImg?: HTMLImageElement | null
) {
  // Cinema letterbox flush with photo: height is proportional to image height,
  // creating classic widescreen letterboxing without ballooning the photo into a square!
  const canvasW = imgW;
  const letterboxH = Math.max(
    Math.round(imgH * (config.bottomBarHeightPercent / 100)),
    Math.round(imgH * 0.085),
    54
  );
  const canvasH = imgH + letterboxH * 2;

  prepareCanvas(canvas, ctx, canvasW, canvasH);

  // Solid deep cinematic obsidian black
  ctx.fillStyle = '#08080a';
  ctx.fillRect(0, 0, canvasW, canvasH);

  // Photo: drawn cleanly with NO muddy gradient destruction!
  ctx.drawImage(img, 0, letterboxH, imgW, imgH);

  // Crisp, elegant matte dividing hairlines
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, letterboxH - 0.5);
  ctx.lineTo(canvasW, letterboxH - 0.5);
  ctx.moveTo(0, letterboxH + imgH + 0.5);
  ctx.lineTo(canvasW, letterboxH + imgH + 0.5);
  ctx.stroke();

  // Film grain: fine texture overlay on photo if requested
  if (config.showFilmGrain) {
    const tile = getGrainTile();
    const pattern = tile ? ctx.createPattern(tile, 'repeat') : null;
    if (pattern) {
      ctx.save();
      ctx.globalAlpha = 0.06;
      ctx.globalCompositeOperation = 'overlay';
      ctx.fillStyle = pattern;
      ctx.fillRect(0, letterboxH, canvasW, imgH);
      ctx.restore();
    }
  }

  const fontScale = (imgW / 1200) * config.fontSizeScale;
  const padX = Math.max(Math.round(imgW * 0.035), 24);

  // ---------------------------------------------------------------------------
  // Top: Director's Production Monitor Header
  // ---------------------------------------------------------------------------
  const topY = letterboxH / 2;
  const topFontSize = Math.max(Math.round(12 * fontScale), 10);
  ctx.font = `500 ${topFontSize}px 'Brass Mono', 'Courier New', monospace`;
  ctx.textBaseline = 'middle';

  // Top Left: Red REC Indicator + timecode (falls back gracefully to real time/date)
  const redDotR = Math.max(Math.round(3.5 * fontScale), 3);
  let topLeftText = '';
  const timeMatch = dateText.match(/(\d{2}):(\d{2}):(\d{2})/);
  if (timeMatch) {
    topLeftText = `REC  TC ${timeMatch[1]}:${timeMatch[2]}:${timeMatch[3]}`;
  } else if (dateText) {
    topLeftText = `REC  ${dateText.split(' ')[0].replace(/:/g, '.')}`;
  } else {
    topLeftText = 'REC  TC 01:24:16:08';
  }

  // Top Center: authentic photo/cinema aspect ratio + film-simulation tag
  const photoRatio = imgW / imgH;
  let ratioTag = '';
  if (photoRatio >= 2.2) ratioTag = '2.39:1 SCOPE';
  else if (photoRatio >= 1.7) ratioTag = '16:9 WIDE';
  else if (photoRatio >= 1.4) ratioTag = '3:2 VISTAVISION';
  else if (photoRatio >= 1.25) ratioTag = '4:3 ACADEMY';
  else if (photoRatio >= 0.95 && photoRatio <= 1.05) ratioTag = '1:1 SQUARE';
  else if (photoRatio <= 0.6) ratioTag = '9:16 VERTICAL';
  else if (photoRatio <= 0.72) ratioTag = '2:3 VERTICAL';
  else if (photoRatio <= 0.85) ratioTag = '4:5 PORTRAIT';
  else ratioTag = `${photoRatio.toFixed(2)}:1`;
  const filmTag = config.filmSimulation ? `  ·  ${config.filmSimulation.toUpperCase()}` : '';
  const topCenterText = `${ratioTag}${filmTag}`;

  // Top Right: editable decorative meta
  const topRightText = config.cineMetaText.trim() || '180.0° · 24 FPS';

  const sideMaxW = Math.round(canvasW * 0.38);
  const minGap = Math.round(14 * fontScale);

  let leftExtent = padX;
  if (topLeftText) {
    const leftTextW = measureFittedText(ctx, topLeftText, sideMaxW);
    // Soft red halo + solid dot
    const redDotX = padX + redDotR;
    ctx.beginPath();
    ctx.arc(redDotX, topY, redDotR * 2.2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(239, 68, 68, 0.28)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(redDotX, topY, redDotR, 0, Math.PI * 2);
    ctx.fillStyle = '#ef4444';
    ctx.fill();
    // Timecode text
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    drawFittedText(ctx, topLeftText, padX + redDotR * 4, topY, sideMaxW, 'left');
    leftExtent = padX + redDotR * 4 + leftTextW;
  }

  const rightTextW = topRightText ? measureFittedText(ctx, topRightText, sideMaxW) : 0;
  const rightStart = canvasW - padX - rightTextW;
  const centerW = topCenterText ? measureFittedText(ctx, topCenterText, Math.round(canvasW * 0.35)) : 0;
  const centerFits =
    centerW > 0 &&
    canvasW / 2 - centerW / 2 - leftExtent >= minGap &&
    rightStart - (canvasW / 2 + centerW / 2) >= minGap;

  if (centerFits) {
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    drawFittedText(ctx, topCenterText, canvasW / 2, topY, Math.round(canvasW * 0.35), 'center');
  }

  if (topRightText) {
    const rightMaxW = Math.min(sideMaxW, Math.max(0, rightStart - minGap - leftExtent));
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.50)';
    drawFittedText(ctx, topRightText, canvasW - padX, topY, rightMaxW, 'right');
  }

  // ---------------------------------------------------------------------------
  // Viewfinder Framelines (Four-Corner Brackets, NO invasive center crosshair)
  // ---------------------------------------------------------------------------
  const cornerLen = Math.round(imgW * 0.022);
  const cornerOffset = Math.max(Math.round(imgW * 0.018), 14);
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 1.5;

  // Top-left
  ctx.beginPath();
  ctx.moveTo(cornerOffset, letterboxH + cornerOffset + cornerLen);
  ctx.lineTo(cornerOffset, letterboxH + cornerOffset);
  ctx.lineTo(cornerOffset + cornerLen, letterboxH + cornerOffset);
  ctx.stroke();

  // Top-right
  ctx.beginPath();
  ctx.moveTo(canvasW - cornerOffset - cornerLen, letterboxH + cornerOffset);
  ctx.lineTo(canvasW - cornerOffset, letterboxH + cornerOffset);
  ctx.lineTo(canvasW - cornerOffset, letterboxH + cornerOffset + cornerLen);
  ctx.stroke();

  // Bottom-left
  ctx.beginPath();
  ctx.moveTo(cornerOffset, letterboxH + imgH - cornerOffset - cornerLen);
  ctx.lineTo(cornerOffset, letterboxH + imgH - cornerOffset);
  ctx.lineTo(cornerOffset + cornerLen, letterboxH + imgH - cornerOffset);
  ctx.stroke();

  // Bottom-right
  ctx.beginPath();
  ctx.moveTo(canvasW - cornerOffset - cornerLen, letterboxH + imgH - cornerOffset);
  ctx.lineTo(canvasW - cornerOffset, letterboxH + imgH - cornerOffset);
  ctx.lineTo(canvasW - cornerOffset, letterboxH + imgH - cornerOffset - cornerLen);
  ctx.stroke();
  ctx.restore();

  // ---------------------------------------------------------------------------
  // Movie Subtitle (电影对白字幕: 电影黄带投影)
  // ---------------------------------------------------------------------------
  if (noteText) {
    ctx.save();
    const subFontSize = Math.max(Math.round(18 * fontScale), 14);
    ctx.font = `500 ${subFontSize}px 'Noto Sans SC', sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = '#fef08a'; // Classic cinema subtitle pale yellow
    ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
    ctx.shadowBlur = Math.round(6 * fontScale);
    ctx.shadowOffsetY = Math.round(2 * fontScale);

    const subtitleY = letterboxH + imgH - Math.round(letterboxH * 0.25);
    drawFittedText(ctx, noteText, canvasW / 2, subtitleY, canvasW - padX * 2, 'center');
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // Bottom: Production & Lens Info Bar
  // ---------------------------------------------------------------------------
  const bottomY = letterboxH + imgH + letterboxH / 2;
  const mainFontSize = Math.max(Math.round(14 * fontScale), 11);
  const fontFam = config.fontFamily || 'Noto Sans SC';

  ctx.textBaseline = 'middle';

  const brandLogo = logoImg;
  const logoScale = config.logoSizeScale ?? 1.0;
  const logoH = brandLogo ? Math.round(mainFontSize * 1.3 * logoScale) : 0;
  const logoW = brandLogo ? Math.round((brandLogo.width / brandLogo.height) * logoH) : 0;
  const logoGap = Math.round(12 * fontScale);

  let leftCursor = padX;
  if (brandLogo) {
    ctx.drawImage(brandLogo, leftCursor, bottomY - logoH / 2, logoW, logoH);
    leftCursor += logoW + logoGap;
  }

  const rightText = paramsText;
  const bottomRightW = rightText ? measureFittedText(ctx, rightText, Math.round(canvasW * 0.46)) : 0;

  if (modelMarkImg) {
    const modelLogoH = Math.round(mainFontSize * 1.15 * logoScale);
    const modelLogoW = Math.round((modelMarkImg.width / modelMarkImg.height) * modelLogoH);
    ctx.drawImage(modelMarkImg, leftCursor, bottomY - modelLogoH / 2, modelLogoW, modelLogoH);
    leftCursor += modelLogoW + (lensText ? logoGap : 0);
    if (lensText) {
      const leftAvail = Math.max(0, canvasW - leftCursor - padX - (bottomRightW ? bottomRightW + minGap : 0));
      ctx.font = `500 ${mainFontSize}px ${fontFam}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.90)';
      drawFittedText(ctx, `·   ${lensText}`, leftCursor, bottomY, leftAvail, 'left');
    }
  } else {
    const leftParts = [modelText, lensText].filter(Boolean);
    const leftText = leftParts.join('   ·   ');
    const leftAvail = Math.max(0, canvasW - leftCursor - padX - (bottomRightW ? bottomRightW + minGap : 0));
    if (leftText) {
      ctx.font = `500 ${mainFontSize}px ${fontFam}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.90)';
      drawFittedText(ctx, leftText, leftCursor, bottomY, leftAvail, 'left');
    }
  }

  if (rightText) {
    ctx.font = `400 ${mainFontSize}px 'Brass Mono', ${fontFam}, monospace`;
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    drawFittedText(ctx, rightText, canvasW - padX, bottomY, Math.round(canvasW * 0.46), 'right');
  }

  // Optical Sound Track (光学声轨)
  if (config.showSoundTrack) {
    const trackBaseY = canvasH - Math.max(Math.round(letterboxH * 0.16), 8);
    const amp = Math.max(Math.round(letterboxH * 0.10), 4);
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    let wSeed = 97;
    const wrand = () => {
      wSeed = (wSeed * 16807) % 2147483647;
      return wSeed / 2147483647;
    };
    const span = canvasW - padX * 2;
    const step = Math.max(Math.round(span / 160), 6);
    const steps = Math.floor(span / step);
    let prev = 0;
    for (let i = 0; i <= steps; i++) {
      const x = padX + i * step;
      const t = i / Math.max(1, steps);
      const env = 0.35 + 0.65 * Math.abs(Math.sin(t * Math.PI * 7) * 0.6 + Math.sin(t * Math.PI * 23 + 1.7) * 0.4);
      prev = prev * 0.72 + (wrand() * 2 - 1) * 0.28;
      const y = trackBaseY + prev * amp * env;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * How a stock's strip looks on a light table. The rebate around the frames
 * was exposed in manufacture, so it is near black whatever the stock; what
 * differs is the edge print and what glows through the perforations — the
 * orange mask of a C-41 colour negative, the clear base of slide and B&W
 * film. Shared by the film templates so the same stock never appears on two
 * different bases.
 */
function filmBaseFor(
  filmSimulation: string,
  make: string
): { base: string; ink: string; dimInk: string; hole: string; holeShade: string; negative: boolean } {
  const tag = filmSimulation + ' ' + make;
  const slide = /velvia|provia|ektachrome|astia|sensia|e100|e-6|slide|chrome/i.test(tag);
  // A Leica body with no film simulation falls back to Monopan, so it has to
  // read as B&W even though the stock name never reaches the config.
  const bw =
    /tri-x|trix|t-max|tmax|hp5|fp4|acros|monopan|xp2|delta|neopan|b\/w/i.test(tag) ||
    (!filmSimulation && /leica/i.test(make));
  const fuji = /fuji|provia|velvia|eterna|classic|astia/i.test(tag);
  if (!slide && !bw) {
    // Kodak prints its edge data in amber, Fuji in green.
    const ink = fuji ? '#4ade80' : '#f5a524';
    return {
      base: '#17110c',
      ink,
      dimInk: fuji ? 'rgba(74, 222, 128, 0.5)' : 'rgba(245, 165, 36, 0.55)',
      hole: '#cf7a30',
      holeShade: '#8f4f1c',
      negative: true,
    };
  }
  if (bw) {
    return {
      base: '#18191c',
      ink: '#e9e4d6',
      dimInk: 'rgba(233, 228, 214, 0.5)',
      hole: '#d6d0c2',
      holeShade: '#9a958a',
      negative: false,
    };
  }
  return {
    base: '#0a0a0c',
    ink: fuji ? '#34d399' : '#f2c14e',
    dimInk: fuji ? 'rgba(52, 211, 153, 0.45)' : 'rgba(242, 193, 78, 0.5)',
    hole: '#ded8ca',
    holeShade: '#a39e93',
    negative: false,
  };
}

// -----------------------------------------------------------------------------
// 7. Template: Film Roll (复古 35mm 胶卷负片 / 真实齿孔、DX 条形码与冲印记号)
// -----------------------------------------------------------------------------
function renderFilmRollFrame(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  imgW: number,
  imgH: number,
  config: FrameConfig,
  exif: ExifData,
  modelText: string,
  lensText: string,
  paramsText: string,
  dateText: string,
  noteText: string,
  logoImg: HTMLImageElement | null,
  modelMarkImg?: HTMLImageElement | null
) {
  // Proportions: true 35mm strip rebate bands top and bottom, plus the
  // neighbouring exposures the strip continues into when that option is on.
  const padTop = Math.max(Math.round(imgW * 0.085), 64);
  const padBottom = Math.max(Math.round(imgW * 0.085), 64);
  const padX = Math.max(Math.round(imgW * 0.035), 24);
  const neighborW = config.showNeighborFrames ? Math.max(Math.round(imgW * 0.14), 24) : 0;

  const canvasW = imgW + (padX + neighborW) * 2;
  const canvasH = imgH + padTop + padBottom;

  prepareCanvas(canvas, ctx, canvasW, canvasH);

  const photoTop = padTop;
  const photoX = padX + neighborW;

  // 1. Film base: the material this stock was developed onto
  const film = filmBaseFor(config.filmSimulation || '', exif.make || '');
  ctx.fillStyle = film.base;
  ctx.fillRect(0, 0, canvasW, canvasH);

  // Subtle sheen across both rebate bands
  const sheenTop = ctx.createLinearGradient(0, 0, 0, padTop);
  sheenTop.addColorStop(0, 'rgba(255, 255, 255, 0.03)');
  sheenTop.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sheenTop;
  ctx.fillRect(0, 0, canvasW, padTop);
  const sheenBottom = ctx.createLinearGradient(0, canvasH - padBottom, 0, canvasH);
  sheenBottom.addColorStop(0, 'rgba(255, 255, 255, 0)');
  sheenBottom.addColorStop(1, 'rgba(255, 255, 255, 0.03)');
  ctx.fillStyle = sheenBottom;
  ctx.fillRect(0, canvasH - padBottom, canvasW, padBottom);

  // 1b. The neighbouring exposures: a real strip runs edge to edge, so the
  //     frames either side of this one are cropped by the canvas. Each is the
  //     same negative at true scale — slicing this frame instead would wreck
  //     its geometry — shaded back so this exposure stays the subject.
  if (neighborW > 0) {
    const slivers = [
      { keepX: 0, imgX: neighborW - imgW, seamX: neighborW },
      { keepX: canvasW - neighborW, imgX: canvasW - neighborW, seamX: canvasW - neighborW },
    ];
    slivers.forEach(({ keepX, imgX, seamX }) => {
      ctx.drawImage(img, imgX, photoTop, imgW, imgH);

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 1;
      ctx.strokeRect(imgX - 0.5, photoTop - 0.5, imgW + 1, imgH + 1);

      const outerX = seamX === neighborW ? 0 : canvasW;
      const shade = ctx.createLinearGradient(outerX, 0, seamX, 0);
      shade.addColorStop(0, 'rgba(6, 6, 8, 0.78)');
      shade.addColorStop(1, 'rgba(6, 6, 8, 0.44)');
      ctx.fillStyle = shade;
      ctx.fillRect(keepX, photoTop, neighborW, imgH);
    });
  }

  // 2. Draw Main Photo (undistorted, full quality)
  ctx.drawImage(img, photoX, photoTop, imgW, imgH);

  // Crisp photo boundary hairline
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.strokeRect(photoX - 0.5, photoTop - 0.5, imgW + 1, imgH + 1);

  // 3. Authentic KS-1870 Sprocket Holes (~8 per 35mm frame exposure width)
  const targetHoles = Math.max(Math.round(canvasW / (imgW * 0.12)), 8);
  const pitch = Math.round(canvasW / (targetHoles + 0.5));
  const holeW = Math.max(Math.round(pitch * 0.40), 16);
  const holeH = Math.max(Math.round(padTop * 0.38), 22);
  const holeRadius = Math.round(holeW * 0.28);
  const totalHoles = Math.floor(canvasW / pitch);
  const startX = Math.round((canvasW - totalHoles * pitch) / 2);

  const drawSprockets = (yCenter: number) => {
    const rim = Math.max(Math.round(holeH * 0.045), 1);
    for (let i = 0; i < totalHoles; i++) {
      const hx = startX + i * pitch;
      const hy = yCenter - holeH / 2;

      // Light through the perforation: the stock's own base colour, darker
      // under the thickness of the film at the top edge.
      const glow = ctx.createLinearGradient(0, hy, 0, hy + holeH);
      glow.addColorStop(0, film.holeShade);
      glow.addColorStop(0.4, film.hole);
      glow.addColorStop(1, film.hole);
      ctx.fillStyle = glow;
      roundRect(ctx, hx, hy, holeW, holeH, holeRadius);
      ctx.fill();

      // Punch-cut rim
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
      ctx.lineWidth = rim;
      roundRect(ctx, hx, hy, holeW, holeH, holeRadius);
      ctx.stroke();
    }
  };

  const topSprocketY = padTop * 0.36;
  const bottomSprocketY = canvasH - padBottom * 0.36;
  drawSprockets(topSprocketY);
  drawSprockets(bottomSprocketY);

  // 3b. Optional ambient light leak wash
  if (config.showLightLeak) {
    const leakR = Math.max(canvasW, canvasH) * 0.55;
    const amber = ctx.createRadialGradient(canvasW * 0.88, 0, 0, canvasW * 0.88, 0, leakR);
    amber.addColorStop(0, 'rgba(255, 138, 60, 0.16)');
    amber.addColorStop(0.5, 'rgba(255, 138, 60, 0.05)');
    amber.addColorStop(1, 'rgba(255, 138, 60, 0)');
    ctx.fillStyle = amber;
    ctx.fillRect(0, 0, canvasW, canvasH);
  }

  // 4. Determine Authentic Film Tone
  const isFuji = /fuji|provia|velvia|eterna|classic|astia/i.test(config.filmSimulation || exif.make || '');
  // Edge print has to carry on the base the stock was developed onto
  const filmColor = film.ink;
  const filmDimColor = film.dimInk;

  const fontScale = (imgW / 1200) * config.fontSizeScale;
  const fontSize = Math.max(Math.round(12.5 * fontScale), 10);
  ctx.font = `600 ${fontSize}px 'Brass Mono', 'Courier New', monospace`;
  ctx.textBaseline = 'middle';

  // 5. Top Rebate Markings
  const topTextY = padTop * 0.78;
  let defaultFilm = 'KODAK PORTRA 400';
  if (isFuji) defaultFilm = 'FUJIFILM PROVIA 100F';
  else if (/leica/i.test(exif.make || '')) defaultFilm = 'LEICA MONOPAN 400';
  const filmName = (config.filmSimulation || defaultFilm).toUpperCase();

  const topLeftBits = [`▶ ${filmName} · SAFETY FILM`];
  if (config.filmCode.trim()) topLeftBits.push(config.filmCode.trim().toUpperCase());
  const topLeftText = topLeftBits.join(' · ');
  const topCenterText = modelText ? `[ ${modelText} ]` : '';

  // Film-roll exposure label: keep text that already mentions EXP verbatim,
  // otherwise prefix it. The default '24 · EXP 36' must not render as
  // 'EXP 24 · EXP 36'.
  const rawExp = config.filmExp.trim();
  const expFormatted = rawExp ? formatFilmExp(rawExp) : (exif.iso ? `ISO ${exif.iso}` : 'EXP 36');
  const topRightText = `▶ ${expFormatted} ▷ ▷ ▷`;

  const sideMaxW = Math.round(canvasW * 0.38);
  const minGap = Math.round(10 * fontScale);

  ctx.textAlign = 'left';
  const topLeftW = measureFittedText(ctx, topLeftText, sideMaxW);
  const topRightW = topRightText ? measureFittedText(ctx, topRightText, Math.round(canvasW * 0.30)) : 0;
  const topCenterW = modelMarkImg
    ? Math.round((modelMarkImg.width / modelMarkImg.height) * Math.round(fontSize * 1.15))
    : (topCenterText ? measureFittedText(ctx, topCenterText, Math.round(canvasW * 0.34)) : 0);
  const topLeftEnd = photoX + topLeftW;
  const topRightStart = photoX + imgW - topRightW;
  const topCenterFits =
    topCenterW > 0 &&
    canvasW / 2 - topCenterW / 2 - topLeftEnd >= minGap &&
    topRightStart - (canvasW / 2 + topCenterW / 2) >= minGap;

  ctx.fillStyle = filmColor;
  drawFittedText(ctx, topLeftText, photoX, topTextY, sideMaxW, 'left');
  if (modelMarkImg && topCenterFits) {
    const modelH = Math.round(fontSize * 1.15);
    const modelW = Math.round((modelMarkImg.width / modelMarkImg.height) * modelH);
    ctx.drawImage(modelMarkImg, Math.round(canvasW / 2 - modelW / 2), Math.round(topTextY - modelH / 2), modelW, modelH);
  } else if (topCenterText && topCenterFits) {
    ctx.fillStyle = filmDimColor;
    drawFittedText(ctx, topCenterText, canvasW / 2, topTextY, Math.round(canvasW * 0.34), 'center');
  }
  if (topRightText) {
    ctx.fillStyle = filmColor;
    drawFittedText(ctx, topRightText, photoX + imgW, topTextY, Math.round(canvasW * 0.30), 'right');
  }

  // 6. Bottom Rebate Markings
  const bottomTextY = photoTop + imgH + padBottom * 0.24;
  const brandLogo = logoImg;

  let leftCursor = photoX;
  const frameNoText = config.filmFrameNo.trim() ? `◀◀ ${config.filmFrameNo.trim()}` : '◀◀ 24A';
  ctx.fillStyle = filmColor;
  const w = drawFittedText(ctx, frameNoText, leftCursor, bottomTextY, Math.round(canvasW * 0.16), 'left');
  leftCursor += w + Math.round(10 * fontScale);

  const logoScale = config.logoSizeScale ?? 1.0;
  const logoH = brandLogo ? Math.max(Math.round(fontSize * 1.4 * logoScale), 8) : 0;
  const logoW = brandLogo ? Math.round((brandLogo.width / brandLogo.height) * logoH) : 0;
  if (brandLogo) {
    ctx.drawImage(brandLogo, leftCursor, bottomTextY - logoH / 2, logoW, logoH);
    leftCursor += logoW + Math.round(10 * fontScale);
  }

  if (config.showDxBarcode) {
    const barPattern = [3, 1, 4, 2, 1, 3, 2, 1, 4, 1, 2, 3, 1, 1, 4, 2, 1, 3, 1, 2, 4];
    const barStep = Math.max(Math.round(1.5 * fontScale), 1);
    const barcodeH = Math.max(Math.round(13 * fontScale), 11);
    let barcodeW = 0;
    for (let i = 0; i < barPattern.length; i++) {
      barcodeW += Math.max(Math.round(barPattern[i] * 0.7 * fontScale), 1) + barStep;
    }
    const barcodeAvail = Math.max(0, canvasW * 0.48 - leftCursor);
    if (barcodeW <= barcodeAvail) {
      ctx.fillStyle = filmColor;
      let curBx = leftCursor;
      for (let i = 0; i < barPattern.length; i++) {
        const bW = Math.max(Math.round(barPattern[i] * 0.7 * fontScale), 1);
        if (i % 2 === 0) {
          ctx.fillRect(curBx, bottomTextY - barcodeH / 2, bW, barcodeH);
        }
        curBx += bW + barStep;
      }
      leftCursor = curBx;
    }
  }
  const bottomLeftEnd = leftCursor;

  const bottomMetaParts = [lensText, paramsText].filter(Boolean);
  const bottomCenterText = bottomMetaParts.length ? `[ ${bottomMetaParts.join('  ·  ')} ]` : '';
  const dateShort = dateText ? dateText.split(' ')[0].replace(/:/g, '.').replace(/-/g, '.') : '';
  const bottomRightText = [dateShort, noteText].filter(Boolean).join('  ');

  const bottomRightW = bottomRightText ? measureFittedText(ctx, bottomRightText, Math.round(canvasW * 0.36)) : 0;
  const bottomRightStart = photoX + imgW - bottomRightW;
  const bottomCenterW = bottomCenterText ? measureFittedText(ctx, bottomCenterText, Math.round(canvasW * 0.40)) : 0;
  const bottomCenterFits =
    bottomCenterW > 0 &&
    canvasW / 2 - bottomCenterW / 2 - bottomLeftEnd >= minGap &&
    bottomRightStart - (canvasW / 2 + bottomCenterW / 2) >= minGap;

  if (bottomCenterText && bottomCenterFits) {
    ctx.fillStyle = filmDimColor;
    drawFittedText(ctx, bottomCenterText, canvasW / 2, bottomTextY, Math.round(canvasW * 0.40), 'center');
  }
  if (bottomRightText) {
    ctx.fillStyle = filmColor;
    drawFittedText(ctx, bottomRightText, photoX + imgW, bottomTextY, Math.round(canvasW * 0.36), 'right');
  }

  // 7. Quartz Date Stamp burned into photo corner
  if (config.showDateStamp && dateText) {
    const dateMatch = dateText.split(' ')[0].match(/(\d{2,4})[:.\-](\d{1,2})[:.\-](\d{1,2})/);
    if (dateMatch) {
      const stampText = `'${dateMatch[1].slice(-2)} ${parseInt(dateMatch[2], 10)} ${parseInt(dateMatch[3], 10)}`;
      const stampSize = Math.max(Math.round(imgW * 0.020), 12);
      const inset = Math.max(Math.round(imgW * 0.018), 10);
      ctx.save();
      ctx.font = `500 ${stampSize}px 'Brass Mono', 'Courier New', monospace`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = 'rgba(255, 149, 54, 0.88)';
      ctx.shadowColor = 'rgba(255, 120, 30, 0.55)';
      ctx.shadowBlur = Math.round(stampSize * 0.35);
      ctx.fillText(stampText, photoX + imgW - inset, photoTop + imgH - inset);
      ctx.restore();
    }
  }
}

// -----------------------------------------------------------------------------
// 8. Template: Medium Format (中画幅胶片 / 经典 Hasselblad 500C/M 120 胶片相框)
// -----------------------------------------------------------------------------
function renderMediumFormatFrame(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  imgW: number,
  imgH: number,
  config: FrameConfig,
  exif: ExifData,
  isDark: boolean,
  modelText: string,
  lensText: string,
  paramsText: string,
  dateText: string,
  noteText: string,
  logoImg: HTMLImageElement | null,
  modelMarkImg?: HTMLImageElement | null
) {
  const fontScale = (imgW / 1200) * config.fontSizeScale;
  const padX = Math.max(Math.round(imgW * Math.max(config.paddingPercent / 100, 0.05)), 28);
  const topRebateH = Math.max(Math.round(imgH * 0.065), Math.round(40 * fontScale));
  const bottomRebateH = Math.max(Math.round(imgH * 0.12), Math.round(88 * fontScale));
  const filmGapH = Math.max(Math.round(14 * fontScale), 10);
  // The negative is one piece resting on the mat: the frame plus a rebate above
  // and below it, and a thin film edge either side to carry the gate notches.
  const sideRebate = Math.max(Math.round(imgW * 0.028), 14);
  const lowerRebateH = Math.max(Math.round(imgH * 0.045), 22);

  const canvasW = imgW + (padX + sideRebate) * 2;
  const canvasH = imgH + padX + topRebateH + bottomRebateH + filmGapH + lowerRebateH;

  prepareCanvas(canvas, ctx, canvasW, canvasH);

  const photoX = padX + sideRebate;
  const photoY = topRebateH + Math.round(padX * 0.4);
  const filmX = photoX - sideRebate;
  const filmY = photoY - topRebateH;
  const filmW = imgW + sideRebate * 2;
  const filmH = topRebateH + imgH + lowerRebateH;
  const filmBottom = photoY + imgH + lowerRebateH;

  // Background - Authentic medium format carbon rebate or clean gallery white/custom
  if (config.backgroundType === 'frosted_blur') {
    drawDeepFrostedBackground(ctx, img, canvasW, canvasH, config.blurIntensity);
  } else if (config.backgroundType === 'custom') {
    ctx.fillStyle = config.customBackgroundColor || (isDark ? '#0b0c0e' : '#ffffff');
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else if (config.backgroundType === 'white') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else {
    ctx.fillStyle = '#0b0c0e';
    ctx.fillRect(0, 0, canvasW, canvasH);
  }

  // The negative itself: base colour of the stock, lifted off the board with a
  // shadow so it reads as a physical piece of film on the mat.
  const film = filmBaseFor(config.filmSimulation || '', exif.make || '');
  ctx.save();
  ctx.shadowColor = isDark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(0, 0, 0, 0.20)';
  ctx.shadowBlur = Math.max(Math.round(padX * 0.35), 8);
  ctx.shadowOffsetY = Math.max(Math.round(padX * 0.12), 3);
  ctx.fillStyle = film.base;
  ctx.fillRect(filmX, filmY, filmW, filmH);
  ctx.restore();
  // Hairline so the film still separates from a dark mat
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
  ctx.lineWidth = 1;
  ctx.strokeRect(filmX - 0.5, filmY - 0.5, filmW + 1, filmH + 1);

  // Draw photo with the shadow of the active background material
  const isFrosted = config.backgroundType === 'frosted_blur';
  const shadow = photoShadowFor(config, isFrosted);
  drawPhotoWithOptionalShadow(ctx, img, photoX, photoY, imgW, imgH, config.borderRadius, shadow.blur, shadow.opacity, shadow.offsetX);

  // Crisp frame edge where the exposure sits on the film
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.strokeRect(photoX - 0.5, photoY - 0.5, imgW + 1, imgH + 1);

  // Authentic Hasselblad 500C/M film gate V-notches on left photo border
  const notchW = Math.max(Math.round(imgW * 0.013), 9);
  const notchH = Math.max(Math.round(notchW * 1.5), 14);
  const notchY1 = photoY + imgH * 0.35;
  const notchY2 = photoY + imgH * 0.65;

  const drawNotch = (ny: number) => {
    ctx.save();
    // The gate notch masks the exposure, so the unexposed film base shows here
    ctx.fillStyle = film.base;
    ctx.beginPath();
    ctx.moveTo(photoX - 1, ny - notchH / 2);
    ctx.lineTo(photoX + notchW, ny);
    ctx.lineTo(photoX - 1, ny + notchH / 2);
    ctx.closePath();
    ctx.fill();

    // Delicate highlight stroke on notch rim
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(photoX - 0.5, ny - notchH / 2);
    ctx.lineTo(photoX + notchW, ny);
    ctx.lineTo(photoX - 0.5, ny + notchH / 2);
    ctx.stroke();
    ctx.restore();
  };

  drawNotch(notchY1);
  drawNotch(notchY2);

  // Top 120 rebate markings: the backing/film edge carries the stock and the
  // format (6×4.5 … 6×17), never the camera's gate name.
  const ratio = imgW / imgH;
  let gateName = '6×6';
  if (ratio > 1.08 && ratio <= 1.28) gateName = '6×7';
  else if (ratio > 1.28 && ratio <= 1.42) gateName = '6×4.5';
  else if (ratio > 1.42 && ratio <= 1.85) gateName = '6×9';
  else if (ratio > 1.85) gateName = '6×17';
  else if (ratio < 0.92) gateName = '6×4.5';

  const topTextY = filmY + Math.round(topRebateH * 0.5);
  const fontSizeTop = Math.max(Math.round(12 * fontScale), 10);
  ctx.font = `500 ${fontSizeTop}px 'Brass Mono', 'Courier New', monospace`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = film.ink;

  const topLeftText = `120 · ${gateName}`;
  // The stock named on the edge has to match the ink it is printed in.
  const defaultStock = /leica/i.test(exif.make || '')
    ? 'LEICA MONOPAN 400'
    : /fuji/i.test(exif.make || '')
      ? 'FUJICOLOR PRO 400H'
      : 'KODAK PORTRA 400';
  const filmStock = (config.filmSimulation || defaultStock).toUpperCase();
  const topCenterText = `[ ${filmStock} ]`;
  const frameCounter = config.filmFrameNo ? `№ ${config.filmFrameNo.trim()}` : (config.filmExp ? formatFilmExp(config.filmExp) : 'EXP 12');
  const topRightText = `▶ ${frameCounter} ▷`;

  drawFittedText(ctx, topLeftText, photoX, topTextY, Math.round(canvasW * 0.30), 'left');
  drawFittedText(ctx, topCenterText, canvasW / 2, topTextY, Math.round(canvasW * 0.34), 'center');
  drawFittedText(ctx, topRightText, canvasW - photoX, topTextY, Math.round(canvasW * 0.30), 'right');

  // Lower rebate: the frame index rides the film edge beside the frame
  const lowerTextY = photoY + imgH + Math.round(lowerRebateH * 0.5);
  ctx.fillStyle = film.dimInk;
  drawFittedText(ctx, `▷ ${config.filmFrameNo.trim() || '12'} ◁`, canvasW / 2, lowerTextY, Math.round(imgW * 0.5), 'center');

  // Bottom Information Area
  const bottomAreaY = filmBottom + Math.round(filmGapH * 0.6);
  const bottomContentH = canvasH - bottomAreaY - Math.round(padX * 0.3);
  const shiftY = contentVerticalShift(config.contentVerticalOffset || 0, Math.max(0, bottomContentH * 0.2));
  const lineY1 = bottomAreaY + Math.round(bottomContentH * 0.35) + shiftY;
  const lineY2 = bottomAreaY + Math.round(bottomContentH * 0.72) + shiftY;

  const mainFontSize = Math.max(Math.round(17 * fontScale), 13);
  const subFontSize = Math.max(Math.round(13 * fontScale), 11);
  const fontFam = config.fontFamily || 'Noto Sans SC';

  // Left: Camera Model & Lens
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  if (modelMarkImg) {
    const modelLogoH = Math.round(mainFontSize * 1.25);
    const modelLogoW = Math.round((modelMarkImg.width / modelMarkImg.height) * modelLogoH);
    ctx.drawImage(modelMarkImg, photoX, lineY1 - modelLogoH / 2, modelLogoW, modelLogoH);
  } else if (modelText) {
    ctx.font = `600 ${mainFontSize}px '${fontFam}', sans-serif`;
    ctx.fillStyle = isDark ? '#f3f4f6' : '#0f172a';
    drawFittedText(ctx, modelText, photoX, lineY1, Math.round(imgW * 0.40), 'left');
  }

  const leftSubText = [lensText, noteText].filter(Boolean).join('  ·  ');
  if (leftSubText) {
    ctx.font = `400 ${subFontSize}px '${fontFam}', sans-serif`;
    ctx.fillStyle = isDark ? 'rgba(209, 213, 219, 0.65)' : 'rgba(75, 85, 99, 0.85)';
    drawFittedText(ctx, leftSubText, photoX, lineY2, Math.round(imgW * 0.40), 'left');
  }

  // Center: Camera Brand Logo
  const brandLogo = logoImg;
  if (brandLogo) {
    const logoScale = config.logoSizeScale ?? 1.0;
    const logoMaxH = Math.max(Math.round(mainFontSize * 1.6 * logoScale), 10);
    const logoW = Math.round((brandLogo.width / brandLogo.height) * logoMaxH);
    const logoX = Math.round(canvasW / 2 - logoW / 2);
    const logoY = Math.round((lineY1 + lineY2) / 2 - logoMaxH / 2);
    ctx.drawImage(brandLogo, logoX, logoY, logoW, logoMaxH);
  }

  // Right: Exposure parameters & Date
  if (paramsText) {
    ctx.font = `500 ${mainFontSize}px 'Brass Mono', 'Courier New', monospace`;
    ctx.fillStyle = isDark ? '#f3f4f6' : '#0f172a';
    drawFittedText(ctx, paramsText, canvasW - photoX, lineY1, Math.round(imgW * 0.40), 'right');
  }

  if (dateText) {
    ctx.font = `400 ${subFontSize}px 'Brass Mono', 'Courier New', monospace`;
    ctx.fillStyle = isDark ? 'rgba(209, 213, 219, 0.65)' : 'rgba(75, 85, 99, 0.85)';
    drawFittedText(ctx, dateText, canvasW - photoX, lineY2, Math.round(imgW * 0.40), 'right');
  }

  // Quartz Date Stamp on photo corner if enabled
  if (config.showDateStamp && dateText) {
    const dateMatch = dateText.split(' ')[0].match(/(\d{2,4})[:.\-](\d{1,2})[:.\-](\d{1,2})/);
    if (dateMatch) {
      const stampText = `'${dateMatch[1].slice(-2)} ${parseInt(dateMatch[2], 10)} ${parseInt(dateMatch[3], 10)}`;
      const stampSize = Math.max(Math.round(imgW * 0.020), 12);
      const inset = Math.max(Math.round(imgW * 0.018), 10);
      ctx.save();
      ctx.font = `500 ${stampSize}px 'Brass Mono', 'Courier New', monospace`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = 'rgba(255, 149, 54, 0.88)';
      ctx.shadowColor = 'rgba(255, 120, 30, 0.55)';
      ctx.shadowBlur = Math.round(stampSize * 0.35);
      ctx.fillText(stampText, photoX + imgW - inset, photoY + imgH - inset);
      ctx.restore();
    }
  }
}

// -----------------------------------------------------------------------------
// 9. Template: Museum Matte (画廊典藏展签 / 45° 倒角卡纸微浮雕展签与立体悬浮装裱)
// -----------------------------------------------------------------------------
function renderMuseumMatteFrame(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  imgW: number,
  imgH: number,
  config: FrameConfig,
  exif: ExifData,
  isFrosted: boolean,
  textColor: string,
  subTextColor: string,
  modelText: string,
  lensText: string,
  paramsText: string,
  dateText: string,
  noteText: string,
  logoImg: HTMLImageElement | null,
  modelMarkImg?: HTMLImageElement | null
) {
  const fontScale = (imgW / 1200) * config.fontSizeScale;
  const padX = Math.max(Math.round(imgW * Math.max(config.paddingPercent / 100, 0.07)), 36);
  const padTop = Math.max(Math.round(imgH * Math.max(config.paddingPercent / 100, 0.07)), 36);
  const padBottom = Math.max(Math.round(padTop + imgH * 0.12), Math.round(92 * fontScale));

  const canvasW = imgW + padX * 2;
  const canvasH = imgH + padTop + padBottom;

  prepareCanvas(canvas, ctx, canvasW, canvasH);

  const isDark = config.backgroundType === 'dark' || isFrosted;

  // Background - Museum cotton-rag archival warm off-white or deep museum black
  if (isFrosted) {
    drawDeepFrostedBackground(ctx, img, canvasW, canvasH, config.blurIntensity);
  } else if (config.backgroundType === 'dark') {
    ctx.fillStyle = '#141417';
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else if (config.backgroundType === 'custom') {
    ctx.fillStyle = config.customBackgroundColor || '#f7f6f2';
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else {
    ctx.fillStyle = '#f7f6f2';
    ctx.fillRect(0, 0, canvasW, canvasH);
  }

  // Draw Photo cleanly without muddy outer shadow clashing with the mat cut
  drawPhotoWithOptionalShadow(ctx, img, padX, padTop, imgW, imgH, config.borderRadius, 0, 0);

  // 45-degree Beveled Mat Board Cutout Effect
  const bevelDepth = Math.max(Math.round(4 * fontScale), 3);
  const topGrad = ctx.createLinearGradient(padX, padTop, padX, padTop + bevelDepth * 2.5);
  topGrad.addColorStop(0, 'rgba(0, 0, 0, 0.32)');
  topGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = topGrad;
  ctx.fillRect(padX, padTop, imgW, bevelDepth * 2.5);

  const leftGrad = ctx.createLinearGradient(padX, padTop, padX + bevelDepth * 2.5, padTop);
  leftGrad.addColorStop(0, 'rgba(0, 0, 0, 0.32)');
  leftGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = leftGrad;
  ctx.fillRect(padX, padTop, bevelDepth * 2.5, imgH);

  // Bottom & Right bevel highlight rim
  ctx.save();
  ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.18)' : 'rgba(255, 255, 255, 0.85)';
  ctx.lineWidth = Math.max(Math.round(1.5 * fontScale), 1);
  ctx.beginPath();
  ctx.moveTo(padX, padTop + imgH);
  ctx.lineTo(padX + imgW, padTop + imgH);
  ctx.lineTo(padX + imgW, padTop);
  ctx.stroke();

  // Subtle outer archival border hairline
  if (!isFrosted) {
    const borderInset = Math.max(Math.round(padX * 0.28), 12);
    ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.05)';
    ctx.lineWidth = 1;
    ctx.strokeRect(borderInset - 0.5, borderInset - 0.5, canvasW - borderInset * 2 + 1, canvasH - borderInset * 2 + 1);
  }
  ctx.restore();

  // Baseline divider rule (from floating_frame integration)
  const bottomAreaY = padTop + imgH;
  const baselineY = bottomAreaY + Math.round(padBottom * 0.28);
  ctx.save();
  ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX, baselineY);
  ctx.lineTo(canvasW - padX, baselineY);
  ctx.stroke();
  ctx.restore();

  // Bottom Archival Plaque Typography
  const plaqueContentH = canvasH - baselineY;
  const shiftY = contentVerticalShift(config.contentVerticalOffset || 0, Math.max(0, plaqueContentH * 0.2));
  const plaqueY1 = baselineY + Math.round(plaqueContentH * 0.32) + shiftY;
  const plaqueY2 = baselineY + Math.round(plaqueContentH * 0.68) + shiftY;

  const titleFontSize = Math.max(Math.round(15 * fontScale), 12);
  const metaFontSize = Math.max(Math.round(11.5 * fontScale), 9.5);
  const fontFam = config.fontFamily || 'Noto Serif SC';

  ctx.textBaseline = 'middle';

  const brandLogo = logoImg;
  const logoScale = config.logoSizeScale ?? 1.0;
  const logoH = brandLogo ? Math.max(Math.round(titleFontSize * 1.5 * logoScale), 10) : 0;
  const logoW = brandLogo ? Math.round((brandLogo.width / brandLogo.height) * logoH) : 0;
  const maxWingW = Math.round(canvasW / 2 - logoW / 2 - padX - Math.round(18 * fontScale));

  // Left Wing: Archival edition & artist note
  const editionTitle = (noteText || 'FINE ART ARCHIVAL PRINT').toUpperCase();
  ctx.font = `600 ${metaFontSize}px '${fontFam}', serif`;
  ctx.fillStyle = isDark ? '#e5e7eb' : '#27272a';
  drawFittedText(ctx, editionTitle, padX, plaqueY1, maxWingW, 'left');

  const makeDateStr = [exif.make?.toUpperCase(), dateText].filter(Boolean).join('  ·  ') || 'EDITION 1 OF 25';
  ctx.font = `400 ${metaFontSize * 0.9}px '${fontFam}', serif`;
  ctx.fillStyle = subTextColor;
  drawFittedText(ctx, makeDateStr, padX, plaqueY2, maxWingW, 'left');

  // Right Wing: Artwork title (model) & exposure specifications
  if (modelMarkImg) {
    const modelLogoH = Math.round(titleFontSize * 1.15);
    const modelLogoW = Math.round((modelMarkImg.width / modelMarkImg.height) * modelLogoH);
    ctx.drawImage(modelMarkImg, canvasW - padX - modelLogoW, plaqueY1 - modelLogoH / 2, modelLogoW, modelLogoH);
  } else {
    const workTitle = (modelText || 'UNTITLED').toUpperCase();
    ctx.font = `600 ${titleFontSize}px '${fontFam}', serif`;
    ctx.fillStyle = textColor;
    drawFittedText(ctx, workTitle, canvasW - padX, plaqueY1, maxWingW, 'right');
  }

  const rightMeta = [lensText, paramsText].filter(Boolean).join('   ');
  if (rightMeta) {
    ctx.font = `400 ${metaFontSize}px 'Brass Mono', 'Courier New', monospace`;
    ctx.fillStyle = subTextColor;
    drawFittedText(ctx, rightMeta, canvasW - padX, plaqueY2, maxWingW, 'right');
  }

  // Center: Minimal artist brand logo
  if (brandLogo) {
    const logoX = Math.round(canvasW / 2 - logoW / 2);
    const logoY = Math.round((plaqueY1 + plaqueY2) / 2 - logoH / 2);
    ctx.drawImage(brandLogo, logoX, logoY, logoW, logoH);
  }
}

function extractPhotoPalette(img: PhotoSource): string[] {
  const cached = paletteCache.get(img);
  if (cached) return cached;
  const fallback = ['#1e293b', '#e11d48', '#3b82f6', '#f8fafc'];
  try {
    const probe = document.createElement('canvas');
    probe.width = 16;
    probe.height = 16;
    const ctx = probe.getContext('2d', { willReadFrequently: true });
    if (!ctx) return fallback;
    ctx.drawImage(img, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;

    interface ColorSample { r: number; g: number; b: number; sat: number; lum: number }
    const samples: ColorSample[] = [];
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const max = Math.max(r, g, b) / 255;
      const min = Math.min(r, g, b) / 255;
      const lum = (max + min) / 2;
      const sat = max === min ? 0 : (lum > 0.5 ? (max - min) / (2 - max - min) : (max - min) / (max + min));
      samples.push({ r, g, b, sat, lum });
    }

    samples.sort((a, b) => a.lum - b.lum);
    const shadow = samples[Math.floor(samples.length * 0.12)] || samples[0];
    const highlight = samples[Math.floor(samples.length * 0.88)] || samples[samples.length - 1];
    const midtone = samples[Math.floor(samples.length * 0.50)] || samples[0];

    let vibrant = samples[0];
    for (const s of samples) {
      if (s.sat > vibrant.sat && s.lum > 0.15 && s.lum < 0.85) {
        vibrant = s;
      }
    }

    const toHex = (s: ColorSample) =>
      `#${s.r.toString(16).padStart(2, '0')}${s.g.toString(16).padStart(2, '0')}${s.b.toString(16).padStart(2, '0')}`;

    const palette = [toHex(shadow), toHex(vibrant), toHex(midtone), toHex(highlight)];
    paletteCache.set(img, palette);
    return palette;
  } catch {
    return fallback;
  }
}

// -----------------------------------------------------------------------------
// 10. Template: Street Split & Recipe Matrix (现代街拍色彩与胶片配方矩阵卡)
// -----------------------------------------------------------------------------
function renderStreetSplitFrame(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  imgW: number,
  imgH: number,
  config: FrameConfig,
  exif: ExifData,
  isFrosted: boolean,
  textColor: string,
  subTextColor: string,
  modelText: string,
  lensText: string,
  paramsText: string,
  dateText: string,
  noteText: string,
  logoImg: HTMLImageElement | null,
  modelMarkImg: HTMLImageElement | null
) {
  const fontScale = (imgW / 1200) * config.fontSizeScale;
  const padX = Math.max(Math.round(imgW * Math.max(config.paddingPercent / 100, 0.045)), 22);
  const barH = Math.max(Math.round(imgH * (config.bottomBarHeightPercent / 100)), Math.round(96 * fontScale));

  const canvasW = imgW + padX * 2;
  const canvasH = imgH + padX + barH;

  prepareCanvas(canvas, ctx, canvasW, canvasH);

  const isDark = config.backgroundType === 'dark' || isFrosted;

  // Background
  if (isFrosted) {
    drawDeepFrostedBackground(ctx, img, canvasW, canvasH, config.blurIntensity);
  } else if (config.backgroundType === 'dark') {
    ctx.fillStyle = '#111215';
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else if (config.backgroundType === 'custom') {
    ctx.fillStyle = config.customBackgroundColor || '#f8f9fa';
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else {
    ctx.fillStyle = '#f8f9fa';
    ctx.fillRect(0, 0, canvasW, canvasH);
  }

  // Draw Photo with optional shadow & border radius
  const shadow = photoShadowFor(config, isFrosted);
  drawPhotoWithOptionalShadow(ctx, img, padX, padX, imgW, imgH, config.borderRadius, shadow.blur, shadow.opacity, shadow.offsetX);

  // Subtle photo hairline border
  ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.08)';
  ctx.lineWidth = 1;
  ctx.strokeRect(padX - 0.5, padX - 0.5, imgW + 1, imgH + 1);

  // Bottom Bar Split Layout
  const barY = padX + imgH;
  const splitRatio = 0.46;
  const splitX = padX + Math.round(imgW * splitRatio);
  const divY1 = barY + Math.round(barH * 0.16);
  const divY2 = barY + Math.round(barH * 0.84);

  // Vertical Divider Line
  ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(0, 0, 0, 0.10)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(splitX, divY1);
  ctx.lineTo(splitX, divY2);
  ctx.stroke();

  const fontFam = config.fontFamily || 'Noto Sans SC';
  const mainFontSize = Math.max(Math.round(17 * fontScale), 13);
  const subFontSize = Math.max(Math.round(12.5 * fontScale), 10);
  const rightMaxW = canvasW - padX - splitX - Math.round(16 * fontScale);

  const shiftY = contentVerticalShift(config.contentVerticalOffset || 0, Math.max(0, barH * 0.2));
  const lineY1 = barY + Math.round(barH * 0.36) + shiftY;
  const lineY2 = barY + Math.round(barH * 0.70) + shiftY;

  ctx.textBaseline = 'middle';

  // --- Left Wing: Model Identity & 4-Color Extracted Palette Swatch + Recipe Badge ---
  let leftCursor = padX;
  const brandLogo = logoImg;
  const logoScale = config.logoSizeScale ?? 1.0;
  if (brandLogo) {
    const logoH = Math.max(Math.round(mainFontSize * 1.4 * logoScale), 8);
    const logoW = Math.round((brandLogo.width / brandLogo.height) * logoH);
    ctx.drawImage(brandLogo, leftCursor, lineY1 - logoH / 2, logoW, logoH);
    leftCursor += logoW + Math.round(8 * fontScale);
  }

  if (modelMarkImg) {
    const modelLogoH = Math.round(mainFontSize * 1.15 * logoScale);
    const modelLogoW = Math.round((modelMarkImg.width / modelMarkImg.height) * modelLogoH);
    const availW = Math.max(splitX - leftCursor - Math.round(12 * fontScale), 40);
    if (modelLogoW <= availW) {
      ctx.drawImage(modelMarkImg, leftCursor, lineY1 - modelLogoH / 2, modelLogoW, modelLogoH);
    } else {
      ctx.drawImage(modelMarkImg, leftCursor, lineY1 - modelLogoH / 2, availW, (availW / modelLogoW) * modelLogoH);
    }
  } else if (modelText) {
    ctx.font = `700 ${mainFontSize}px '${fontFam}', sans-serif`;
    ctx.fillStyle = textColor;
    const availW = Math.max(splitX - leftCursor - Math.round(12 * fontScale), 40);
    drawFittedText(ctx, modelText, leftCursor, lineY1, availW, 'left');
  }

  // Row 2 Left: Extracted 4-color palette swatch dots
  const palette = extractPhotoPalette(img);
  const dotR = Math.max(Math.round(mainFontSize * 0.36), 5);
  const dotGap = Math.round(dotR * 2.5);
  let dotX = padX + dotR;
  for (const col of palette) {
    ctx.beginPath();
    ctx.arc(dotX, lineY2, dotR, 0, 2 * Math.PI);
    ctx.fillStyle = col;
    ctx.fill();
    ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(0, 0, 0, 0.15)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    dotX += dotGap;
  }

  // Film simulation recipe badge or street tag
  const leftBadgeText = config.filmSimulation ? config.filmSimulation.toUpperCase() : (noteText || 'STREET RECIPE');
  if (leftBadgeText) {
    ctx.font = `600 ${subFontSize}px 'Brass Mono', 'Courier New', monospace`;
    ctx.fillStyle = subTextColor;
    const badgeX = dotX + Math.round(4 * fontScale);
    const badgeW = splitX - badgeX - Math.round(8 * fontScale);
    if (badgeW > 20) {
      drawFittedText(ctx, `· ${leftBadgeText}`, badgeX, lineY2, badgeW, 'left');
    }
  }

  // --- Right Wing: Tabular Exposure Matrix & Lens/Recipe Specs ---
  const rightStartX = splitX + Math.round(16 * fontScale);
  const rightMetaStr = [lensText, dateText].filter(Boolean).join('  ·  ');

  const focalVal = formatFocalLength(exif, config.focalLengthMode || 'physical') || '--';
  const apVal = exif.f_number || '--';
  const ssVal = exif.exposure_time || '--';
  // Strip any duplicate 'ISO' prefixes from raw EXIF string
  const isoVal = exif.iso ? String(exif.iso).replace(/^iso\s*/i, '').trim() : '--';

  const drawMatrixCell = (label: string, val: string, x: number, y: number, maxW: number) => {
    ctx.font = `500 ${subFontSize * 0.85}px 'Brass Mono', monospace`;
    ctx.fillStyle = isDark
      ? 'rgba(255, 255, 255, 0.55)'
      : isFrosted
        ? '#151c2a'
        : 'rgba(0, 0, 0, 0.50)';
    const lblW = ctx.measureText(label).width;
    ctx.fillText(label, x, y);

    ctx.font = `600 ${subFontSize * 1.05}px 'Brass Mono', monospace`;
    ctx.fillStyle = textColor;
    drawFittedText(ctx, val, x + lblW + Math.round(5 * fontScale), y, maxW - lblW - Math.round(5 * fontScale), 'left');
  };

  const isNarrow = rightMaxW < 440 || (imgW / imgH) < 0.85;
  if (config.showParams && !isNarrow) {
    const colStep = Math.round(rightMaxW / 4);
    drawMatrixCell('FL', focalVal, rightStartX, lineY1, colStep);
    drawMatrixCell('AP', apVal, rightStartX + colStep, lineY1, colStep);
    drawMatrixCell('SS', ssVal, rightStartX + colStep * 2, lineY1, colStep);
    drawMatrixCell('ISO', isoVal, rightStartX + colStep * 3, lineY1, colStep);

    // Row 2: Lens / Date / Recipe tuning
    ctx.font = `400 ${subFontSize}px 'Brass Mono', 'Courier New', monospace`;
    ctx.fillStyle = subTextColor;
    drawFittedText(ctx, rightMetaStr, rightStartX, lineY2, rightMaxW, 'left');
  } else if (config.showParams && isNarrow) {
    // 2x2 matrix on portrait / narrow screen
    const col1X = rightStartX;
    const col2X = rightStartX + Math.round(rightMaxW * 0.50);
    const cellW = Math.round(rightMaxW * 0.48);

    drawMatrixCell('FL', focalVal, col1X, lineY1, cellW);
    drawMatrixCell('AP', apVal, col2X, lineY1, cellW);
    drawMatrixCell('SS', ssVal, col1X, lineY2, cellW);
    drawMatrixCell('ISO', isoVal, col2X, lineY2, cellW);
  } else if (paramsText) {
    ctx.font = `600 ${subFontSize}px 'Brass Mono', monospace`;
    ctx.fillStyle = textColor;
    drawFittedText(ctx, paramsText, rightStartX, lineY1, rightMaxW, 'left');

    ctx.font = `400 ${subFontSize}px 'Brass Mono', 'Courier New', monospace`;
    ctx.fillStyle = subTextColor;
    drawFittedText(ctx, rightMetaStr, rightStartX, lineY2, rightMaxW, 'left');
  }
}

// -----------------------------------------------------------------------------
// 11. Template: Slide Mount (135 反转片幻灯卡 / Kodachrome & Velvia 装框片)
// -----------------------------------------------------------------------------
function renderSlideMountFrame(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  imgW: number,
  imgH: number,
  config: FrameConfig,
  _exif: ExifData,
  modelText: string,
  lensText: string,
  paramsText: string,
  dateText: string,
  noteText: string,
  logoImg: HTMLImageElement | null,
  modelMarkImg?: HTMLImageElement | null
) {
  const fontScale = (imgW / 1200) * config.fontSizeScale;
  const padX = Math.max(Math.round(imgW * Math.max(config.paddingPercent / 100, 0.07)), 34);
  const topBarH = Math.max(Math.round(imgH * 0.09), Math.round(54 * fontScale));
  const bottomBarH = Math.max(Math.round(imgH * 0.13), Math.round(80 * fontScale));

  const canvasW = imgW + padX * 2;
  const canvasH = imgH + padX + topBarH + bottomBarH;

  prepareCanvas(canvas, ctx, canvasW, canvasH);

  const photoX = padX;
  const photoY = topBarH + Math.round(padX * 0.4);

  const isDark = config.backgroundType === 'dark';

  // Background - Ivory White or Black Slide Plastic
  if (config.backgroundType === 'frosted_blur') {
    drawDeepFrostedBackground(ctx, img, canvasW, canvasH, config.blurIntensity);
  } else if (config.backgroundType === 'dark') {
    ctx.fillStyle = '#1b1c20';
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else if (config.backgroundType === 'custom') {
    ctx.fillStyle = config.customBackgroundColor || '#f0ece3';
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else {
    ctx.fillStyle = '#f0ece3';
    ctx.fillRect(0, 0, canvasW, canvasH);
  }

  // Outer Mold Guide Hairline (plastic slide injection mold frame)
  const moldInset = Math.max(Math.round(padX * 0.22), 8);
  ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(0, 0, 0, 0.08)';
  ctx.lineWidth = 1;
  ctx.strokeRect(moldInset - 0.5, moldInset - 0.5, canvasW - moldInset * 2 + 1, canvasH - moldInset * 2 + 1);

  // The mount's window is cut a little larger than the frame, so the film base
  // shows as a thin black edge inside it — the look of a mounted transparency.
  const filmEdge = Math.max(Math.round(imgW * 0.011), 4);
  const winX = photoX - filmEdge;
  const winY = photoY - filmEdge;
  const winW = imgW + filmEdge * 2;
  const winH = imgH + filmEdge * 2;
  const winR = Math.max(Math.round(imgW * 0.012), 4);

  ctx.save();
  roundRect(ctx, winX, winY, winW, winH, winR);
  ctx.fillStyle = '#0b0b0d';
  ctx.fill();
  ctx.clip();
  drawPhotoWithOptionalShadow(ctx, img, photoX, photoY, imgW, imgH, config.borderRadius, 0, 0);

  // Inset Aperture Bevel Cutout Shadow: the card's thickness above the film
  const bevelW = Math.max(Math.round(4 * fontScale), 3);
  const topAperture = ctx.createLinearGradient(0, winY, 0, winY + bevelW * 2);
  topAperture.addColorStop(0, 'rgba(0, 0, 0, 0.45)');
  topAperture.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = topAperture;
  ctx.fillRect(winX, winY, winW, bevelW * 2);

  const leftAperture = ctx.createLinearGradient(winX, 0, winX + bevelW * 2, 0);
  leftAperture.addColorStop(0, 'rgba(0, 0, 0, 0.45)');
  leftAperture.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = leftAperture;
  ctx.fillRect(winX, winY, bevelW * 2, winH);
  ctx.restore();

  // Bottom & Right aperture rim highlight
  ctx.save();
  ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.8)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(winX + winR, winY + winH + 1);
  ctx.lineTo(winX + winW - winR, winY + winH + 1);
  ctx.quadraticCurveTo(winX + winW + 1, winY + winH + 1, winX + winW + 1, winY + winH - winR);
  ctx.lineTo(winX + winW + 1, winY + winR);
  ctx.stroke();
  ctx.restore();

  // Top Mold Markings (Debossed lettering)
  const topTextY = Math.round(topBarH * 0.52);
  const fontSizeTop = Math.max(Math.round(12 * fontScale), 10);
  ctx.font = `600 ${fontSizeTop}px 'Brass Mono', 'Courier New', monospace`;
  ctx.textBaseline = 'middle';

  const topLeftText = '▲ THIS SIDE TOWARDS SCREEN';
  const processStock = `PROCESS E-6 · ${(config.filmSimulation || 'FUJICHROME').toUpperCase()}`;
  const moldInk = isDark ? '#9ca3af' : '#57534e';
  const moldEdge = isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(255, 255, 255, 0.9)';
  drawDebossedText(ctx, topLeftText, photoX, topTextY, Math.round(imgW * 0.45), 'left', moldInk, moldEdge);
  drawDebossedText(ctx, processStock, canvasW - photoX, topTextY, Math.round(imgW * 0.45), 'right', moldInk, moldEdge);

  // Bottom Information
  const bottomAreaY = photoY + imgH;
  const bottomContentH = canvasH - bottomAreaY - Math.round(padX * 0.3);
  const shiftY = contentVerticalShift(config.contentVerticalOffset || 0, Math.max(0, bottomContentH * 0.2));
  const lineY1 = bottomAreaY + Math.round(bottomContentH * 0.38) + shiftY;
  const lineY2 = bottomAreaY + Math.round(bottomContentH * 0.72) + shiftY;

  const mainFontSize = Math.max(Math.round(16 * fontScale), 12);
  const subFontSize = Math.max(Math.round(12.5 * fontScale), 10);
  const fontFam = config.fontFamily || 'Noto Sans SC';

  // Left: Camera & Optics
  if (modelMarkImg) {
    const modelLogoH = Math.round(mainFontSize * 1.2);
    const modelLogoW = Math.round((modelMarkImg.width / modelMarkImg.height) * modelLogoH);
    ctx.drawImage(modelMarkImg, photoX, lineY1 - modelLogoH / 2, modelLogoW, modelLogoH);
  } else if (modelText) {
    ctx.font = `700 ${mainFontSize}px '${fontFam}', sans-serif`;
    ctx.fillStyle = isDark ? '#f3f4f6' : '#292524';
    drawFittedText(ctx, modelText, photoX, lineY1, Math.round(imgW * 0.42), 'left');
  }

  const leftSubText = [lensText, paramsText].filter(Boolean).join('  ·  ');
  if (leftSubText) {
    ctx.font = `500 ${subFontSize}px 'Brass Mono', 'Courier New', monospace`;
    ctx.fillStyle = isDark ? '#9ca3af' : '#78716c';
    drawFittedText(ctx, leftSubText, photoX, lineY2, Math.round(imgW * 0.45), 'left');
  }

  // Center: Brand Logo
  const brandLogo = logoImg;
  if (brandLogo) {
    const logoScale = config.logoSizeScale ?? 1.0;
    const logoMaxH = Math.max(Math.round(mainFontSize * 1.5 * logoScale), 10);
    const logoW = Math.round((brandLogo.width / brandLogo.height) * logoMaxH);
    const logoX = Math.round(canvasW / 2 - logoW / 2);
    const logoY = Math.round((lineY1 + lineY2) / 2 - logoMaxH / 2);
    ctx.drawImage(brandLogo, logoX, logoY, logoW, logoMaxH);
  }

  // Right: Frame stamp (#24 VELVIA 50) & Origin / Note / Date
  const frameNo = config.filmFrameNo ? `#${config.filmFrameNo.trim()}` : '#24';
  const rightTag = `${frameNo} ${(config.filmSimulation || 'VELVIA 50').toUpperCase()}`;
  ctx.font = `700 ${mainFontSize}px 'Brass Mono', monospace`;
  ctx.fillStyle = '#dc2626'; // Red stamp
  drawFittedText(ctx, rightTag, canvasW - photoX, lineY1, Math.round(imgW * 0.40), 'right');

  const rightSubText = [dateText, noteText].filter(Boolean).join('  ·  ') || 'PROCESS E-6 ARCHIVAL';
  ctx.font = `500 ${subFontSize}px 'Brass Mono', monospace`;
  ctx.fillStyle = isDark ? '#9ca3af' : '#78716c';
  drawFittedText(ctx, rightSubText, canvasW - photoX, lineY2, Math.round(imgW * 0.40), 'right');
}

// -----------------------------------------------------------------------------
// 12. Template: Viewfinder (单反取景器 · 实拍对焦屏蚀刻线与液晶参数条风格)
// -----------------------------------------------------------------------------
function toNikonLcd(str: string): string {
  return str.replace(/0/g, 'o');
}

function formatViewfinderDate(rawDate?: string): string {
  if (!rawDate) return '';
  const m = rawDate.match(/^(\d{4})[:.\-](\d{1,2})[:.\-](\d{1,2})/);
  if (m) {
    return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }
  return rawDate.replace(/:/g, '-');
}

// Real OVF readout: bare shutter denominator (1/30 -> '3o'); literal seconds carry a " mark.
function formatViewfinderShutter(exif: ExifData): { text: string; seconds: boolean } | null {
  if (!exif.exposure_time) return null;
  const exp = exif.exposure_time.trim().replace(/s$/i, '').trim();
  const frac = exp.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (frac) return { text: toNikonLcd(frac[2]), seconds: false };
  const num = parseFloat(exp);
  if (!isNaN(num)) return { text: toNikonLcd(String(num)), seconds: true };
  return { text: toNikonLcd(exp), seconds: true };
}

// Real OVF readout: 'F3.5' style aperture; single-digit integers keep the '.o' LCD zero.
function formatViewfinderAperture(exif: ExifData): string | null {
  if (!exif.f_number) return null;
  // EXIF apertures arrive as 'ƒ/1.4', 'f/4', 'F5.6' … — pull the number first
  // (the 'ƒ' U+0192 prefix is not ASCII 'f').
  const raw = exif.f_number.trim();
  const numMatch = raw.match(/\d+(?:[.,]\d+)?/);
  if (numMatch) {
    const num = parseFloat(numMatch[0].replace(',', '.'));
    if (!isNaN(num)) {
      return `F${Number.isInteger(num) && num < 10 ? `${num}.o` : toNikonLcd(num.toString())}`;
    }
  }
  return `F${toNikonLcd(raw.replace(/^[fFƒ]\/?/, ''))}`;
}

// Segment color presets for the LCD strip: lit segments, their bloom, and the
// dimmer clean-text tone used by the watermark extras in the middle.
const VIEWFINDER_LCD_PALETTES: Record<
  NonNullable<FrameConfig['viewfinderColor']>,
  { lcd: string; glow: string; text: string }
> = {
  green: { lcd: '#9ef01a', glow: 'rgba(158, 240, 26, 0.45)', text: '#8fe47a' },
  orange: { lcd: '#ff9500', glow: 'rgba(255, 149, 0, 0.45)', text: '#ffaa33' },
  // White LED: a cool white with a bluish halo. The halo is softer than the
  // tinted presets so the thin seven-segment strokes stay crisp against the
  // gaps between them.
  white: { lcd: '#f2f5ff', glow: 'rgba(200, 216, 255, 0.34)', text: '#c5cad6' },
};

function renderViewfinderFrame(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  imgW: number,
  imgH: number,
  config: FrameConfig,
  exif: ExifData,
  modelText: string,
  lensText: string,
  dateText: string,
  noteText: string,
  logoImg: HTMLImageElement | null,
  _modelMarkImg?: HTMLImageElement | null
) {
  const canvasW = imgW;
  const refH = verticalReferenceHeight(imgW, imgH, 0.9);
  const barHeight = Math.max(
    Math.round(refH * (config.bottomBarHeightPercent / 100)),
    Math.round(imgW * 0.05),
    44
  );
  const canvasH = imgH + barHeight;

  prepareCanvas(canvas, ctx, canvasW, canvasH);

  const fontScale = (imgW / 1200) * config.fontSizeScale;

  // Solid deep optical viewfinder casing pitch black
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, canvasW, canvasH);

  // Photo: flush inside the viewfinder display
  ctx.drawImage(img, 0, 0, imgW, imgH);

  // 1. Dividing Groove / Light Seal Bezel at bottom of photo
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, imgH - 2, canvasW, 2);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, imgH);
  ctx.lineTo(canvasW, imgH);
  ctx.stroke();

  // Etched hairline helpers: shadow pass offset by +1px plus a light rim on the
  // nominal path, so marks read dark on bright scenes and light on dark ones,
  // like real focusing screen etching.
  const etchW = Math.max(1, 1.5 * fontScale);
  const drawDualLine = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    shadowCol: string,
    lightCol: string
  ) => {
    ctx.strokeStyle = shadowCol;
    ctx.lineWidth = etchW;
    ctx.beginPath();
    ctx.moveTo(x1 + 1, y1 + 1);
    ctx.lineTo(x2 + 1, y2 + 1);
    ctx.stroke();

    ctx.strokeStyle = lightCol;
    ctx.lineWidth = etchW;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };

  const drawDualStroke = (path: Path2D, shadowCol: string, lightCol: string) => {
    ctx.save();
    ctx.translate(1, 1);
    ctx.strokeStyle = shadowCol;
    ctx.lineWidth = etchW;
    ctx.stroke(path);
    ctx.restore();

    ctx.strokeStyle = lightCol;
    ctx.lineWidth = etchW;
    ctx.stroke(path);
  };

  const roundedRectPath = (x: number, y: number, w: number, h: number, r: number): Path2D => {
    const p = new Path2D();
    const rr = Math.min(r, w / 2, h / 2);
    p.moveTo(x + rr, y);
    p.lineTo(x + w - rr, y);
    p.arcTo(x + w, y, x + w, y + rr, rr);
    p.lineTo(x + w, y + h - rr);
    p.arcTo(x + w, y + h, x + w - rr, y + h, rr);
    p.lineTo(x + rr, y + h);
    p.arcTo(x, y + h, x, y + h - rr, rr);
    p.lineTo(x, y + rr);
    p.arcTo(x, y, x + rr, y, rr);
    p.closePath();
    return p;
  };

  // Rounded "[" (dir=1) or "]" (dir=-1) bracket; the open side faces the center.
  const bracketPath = (x: number, y: number, w: number, h: number, r: number, dir: 1 | -1): Path2D => {
    const p = new Path2D();
    const rr = Math.min(r, w / 2, h / 2);
    if (dir === 1) {
      p.moveTo(x + w, y);
      p.lineTo(x + rr, y);
      p.arcTo(x, y, x, y + rr, rr);
      p.lineTo(x, y + h - rr);
      p.arcTo(x, y + h, x + rr, y + h, rr);
      p.lineTo(x + w, y + h);
    } else {
      p.moveTo(x, y);
      p.lineTo(x + w - rr, y);
      p.arcTo(x + w, y, x + w, y + rr, rr);
      p.lineTo(x + w, y + h - rr);
      p.arcTo(x + w, y + h, x + w - rr, y + h, rr);
      p.lineTo(x, y + h);
    }
    return p;
  };

  // 2. Optical Focusing Screen Elements (on photo area)
  const cx = Math.round(imgW / 2);
  const cy = Math.round(imgH / 2);

  // Center AF frame: a small rounded etched square (geometry shared with the grid gap)
  const afSize = Math.max(Math.round(imgW * 0.042), 24);
  const afHalf = afSize / 2;
  const etchShadow = 'rgba(0, 0, 0, 0.25)';
  const etchLight = 'rgba(255, 255, 255, 0.28)';

  // (A) Focusing screen grid: hairlines at 1/6, 1/2, 5/6, as on the real screen
  if (config.showViewfinderGrid) {
    const gridShadow = 'rgba(0, 0, 0, 0.18)';
    const gridLight = 'rgba(255, 255, 255, 0.10)';
    const gx1 = Math.round(imgW / 6);
    const gx2 = Math.round(imgW / 2);
    const gx3 = Math.round((imgW * 5) / 6);
    const gy1 = Math.round(imgH / 6);
    const gy2 = Math.round(imgH / 2);
    const gy3 = Math.round((imgH * 5) / 6);

    drawDualLine(gx1, 0, gx1, imgH, gridShadow, gridLight);
    drawDualLine(gx3, 0, gx3, imgH, gridShadow, gridLight);
    drawDualLine(0, gy1, imgW, gy1, gridShadow, gridLight);
    drawDualLine(0, gy3, imgW, gy3, gridShadow, gridLight);

    // Center cross breaks around the AF frame, like the etched square interrupting it
    if (config.showAfBrackets) {
      const gap = afHalf + Math.max(2, 2 * fontScale);
      drawDualLine(gx2, 0, gx2, cy - gap, gridShadow, gridLight);
      drawDualLine(gx2, cy + gap, gx2, imgH, gridShadow, gridLight);
      drawDualLine(0, gy2, cx - gap, gy2, gridShadow, gridLight);
      drawDualLine(cx + gap, gy2, imgW, gy2, gridShadow, gridLight);
    } else {
      drawDualLine(gx2, 0, gx2, imgH, gridShadow, gridLight);
      drawDualLine(0, gy2, imgW, gy2, gridShadow, gridLight);
    }
  }

  // (B) Focusing screen AF marks (if enabled)
  if (config.showAfBrackets) {
    // Center AF frame: rounded etched square, never illuminated
    const afR = Math.max(2, afSize * 0.16);
    drawDualStroke(roundedRectPath(cx - afHalf, cy - afHalf, afSize, afSize, afR), etchShadow, etchLight);

    // Metering circle: only the top and bottom arcs are etched, as on the real
    // screen. Seen through an eyepiece the 12mm circle reads as a wide, shallow
    // dome, so the arc is an ellipse flatter than a true circle. The vertical
    // axis is capped so portrait frames don't grow a tall, circular-looking arc.
    const arcA = imgW * 0.34;
    const arcB = Math.min(imgH * 0.27, arcA * 0.85);
    const topArc = new Path2D();
    topArc.ellipse(cx, cy, arcA, arcB, 0, -Math.PI * 0.78, -Math.PI * 0.22);
    drawDualStroke(topArc, etchShadow, etchLight);
    const botArc = new Path2D();
    botArc.ellipse(cx, cy, arcA, arcB, 0, Math.PI * 0.22, Math.PI * 0.78);
    drawDualStroke(botArc, etchShadow, etchLight);

    // Left/right AF area brackets: on the real screen the verticals sit about a
    // quarter-frame in from the edges and the arms run outward until they leave
    // the frame, so the etched mark reads as a big rounded "[" / "]" pair.
    const brInner = imgW * 0.26;
    const brW = imgW * 0.30;
    const brH = imgH * 0.42;
    const brR = Math.max(4, imgW * 0.032);
    drawDualStroke(bracketPath(cx - brInner - brW, cy - brH / 2, brW, brH, brR, -1), etchShadow, etchLight);
    drawDualStroke(bracketPath(cx + brInner, cy - brH / 2, brW, brH, brR, 1), etchShadow, etchLight);
  }

  // 3. Bottom LCD Status Strip — real OVF readout layout:
  //    left = shutter + aperture, right = ISO value with its tag plus the
  //    flash-ready bolt on flash shots, middle = watermark extras (logo / model / lens / date / note).
  const fontSize = Math.max(Math.round(20 * fontScale), 13);
  const weight = config.fontWeight || 700;
  // Stored values that are not a preset key fall back to green
  const lcdPalette =
    VIEWFINDER_LCD_PALETTES[config.viewfinderColor ?? 'green'] ?? VIEWFINDER_LCD_PALETTES.green;
  const lcdColor = lcdPalette.lcd;
  const lcdShadowColor = lcdPalette.glow;
  const cleanTextColor = lcdPalette.text;

  // A font style swaps bundled faces into both the meta line and the tag
  // glyphs; 'classic' keeps the template-wide font picker and system UI stack.
  const fontStyle = resolveViewfinderFontStyle(config);
  const cleanFontFam = (config.fontFamily && config.fontFamily !== 'DSEG7 Classic')
    ? config.fontFamily
    : 'Noto Sans SC, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

  const freeSpace = Math.max(0, barHeight - fontSize);
  const vShift = contentVerticalShift(config.contentVerticalOffset, freeSpace * 0.4);
  const midY = imgH + barHeight / 2 + vShift;

  const lcdFont = `italic ${weight} ${fontSize}px 'DSEG7 Classic', 'Brass Mono', monospace`;
  const metaFam = fontStyle ? `${fontStyle.meta}, sans-serif` : `${cleanFontFam}, sans-serif`;
  const tagFam = fontStyle
    ? `${fontStyle.tag}, sans-serif`
    : '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif';
  const unitFont = `italic 700 ${Math.max(Math.round(fontSize * 0.60), 9)}px ${tagFam}`;
  const isoTagFont = `700 ${Math.max(Math.round(fontSize * 0.42), 8)}px ${tagFam}`;
  const metaFont = `700 ${Math.max(Math.round(fontSize * 0.76), 11)}px ${metaFam}`;

  ctx.fillStyle = lcdColor;
  ctx.shadowColor = lcdShadowColor;
  ctx.shadowBlur = Math.max(1, Math.round(2 * fontScale));
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const padLeft = Math.max(Math.round(imgW * 0.024), 16);
  const padRight = Math.max(Math.round(imgW * 0.024), 16);
  const groupGap = Math.max(Math.round(24 * fontScale), 12);
  const tightGap = Math.max(Math.round(6 * fontScale), 4);

  // Left cluster: shutter + aperture
  const shutter = config.showParams ? formatViewfinderShutter(exif) : null;
  const aperture = config.showParams ? formatViewfinderAperture(exif) : null;

  let leftEndX = padLeft;
  if (shutter) {
    ctx.font = lcdFont;
    ctx.fillStyle = lcdColor;
    ctx.shadowColor = lcdShadowColor;
    ctx.shadowBlur = Math.max(1, Math.round(2 * fontScale));
    ctx.fillText(shutter.text, leftEndX, midY);
    leftEndX += ctx.measureText(shutter.text).width;
    if (shutter.seconds) {
      ctx.font = unitFont;
      ctx.fillText('"', leftEndX, midY - Math.round(fontSize * 0.14));
      leftEndX += ctx.measureText('"').width;
    }
  }
  if (aperture) {
    if (shutter) leftEndX += groupGap;
    ctx.font = lcdFont;
    ctx.fillStyle = lcdColor;
    ctx.shadowColor = lcdShadowColor;
    ctx.shadowBlur = Math.max(1, Math.round(2 * fontScale));
    const apW = ctx.measureText(aperture).width;
    ctx.fillText(aperture, leftEndX, midY);
    leftEndX += apW;
  }

  // Right cluster: ISO value with its ISO tag. The flash-ready bolt sits to the
  // right only for flash shots: the real screen lights it while the flash is
  // charged, and the EXIF Flash tag records whether the flash fired.
  let rightBoundX = canvasW - padRight;
  if (config.showParams && exif.iso) {
    const isoVal = toNikonLcd(exif.iso.replace(/^ISO\s*/i, '').trim());

    let isoRight = rightBoundX;
    if (exif.flash_fired) {
      const boltH = Math.max(Math.round(fontSize * 0.6), 11);
      const boltW = Math.round(boltH * 0.58);
      const boltX = isoRight - boltW;
      const boltY = midY - boltH / 2;
      const bolt = new Path2D();
      bolt.moveTo(boltX + boltW * 0.55, boltY);
      bolt.lineTo(boltX + boltW * 0.05, boltY + boltH * 0.55);
      bolt.lineTo(boltX + boltW * 0.38, boltY + boltH * 0.55);
      bolt.lineTo(boltX + boltW * 0.25, boltY + boltH);
      bolt.lineTo(boltX + boltW * 0.85, boltY + boltH * 0.42);
      bolt.lineTo(boltX + boltW * 0.5, boltY + boltH * 0.42);
      bolt.closePath();
      ctx.fill(bolt);
      isoRight = boltX - groupGap;
    }

    ctx.font = lcdFont;
    const isoW = ctx.measureText(isoVal).width;
    const isoX = isoRight - isoW;
    ctx.fillText(isoVal, isoX, midY);

    ctx.font = isoTagFont;
    // On the real screen 'AUTO' lights up under 'ISO' only while Auto ISO is on.
    // EXIF carries no reliable flag for that (edited exports lose the MakerNote
    // that records it), so only 'ISO' is etched, in its top-row position, and the
    // row below stays dark exactly as it does at a fixed ISO.
    const tagW = ctx.measureText('ISO').width;
    const tagX = isoX - tightGap - tagW;
    ctx.fillText('ISO', tagX, midY - Math.round(fontSize * 0.21));

    rightBoundX = tagX;
  }

  // Middle cluster: watermark extras, centered between the two param clusters
  const metaParts: string[] = [];
  if (config.showParams) {
    const focalText = formatFocalLength(exif, config.focalLengthMode || 'physical');
    if (focalText) metaParts.push(focalText);
  }
  if (config.showModel && modelText) metaParts.push(modelText);
  if (config.showLens && lensText) metaParts.push(lensText);
  if (config.showDate && dateText) {
    const formattedDate = formatViewfinderDate(dateText);
    if (formattedDate) metaParts.push(formattedDate);
  }
  if (noteText) metaParts.push(noteText);
  const metaStr = metaParts.join('  ·  ');

  const spanL = leftEndX + (leftEndX > padLeft ? groupGap : 0);
  const spanR = rightBoundX - (rightBoundX < canvasW - padRight ? groupGap : 0);
  const midAvail = spanR - spanL;
  if (midAvail > 0 && (metaStr || (logoImg && config.showLogo))) {
    const logoScale = config.logoSizeScale ?? 1.0;
    const logoH = Math.round(barHeight * 0.35 * logoScale);
    const logoW = logoImg && config.showLogo ? Math.round((logoImg.width / logoImg.height) * logoH) : 0;
    const logoGap = logoW ? Math.max(Math.round(12 * fontScale), 8) : 0;
    const maxMetaW = Math.max(0, midAvail - logoW - logoGap);

    ctx.font = metaFont;
    const fittedW = metaStr ? Math.min(ctx.measureText(metaStr).width, maxMetaW) : 0;
    let midX = spanL + Math.max(0, Math.round((midAvail - logoW - logoGap - fittedW) / 2));

    if (logoImg && logoW) {
      ctx.drawImage(logoImg, midX, midY - logoH / 2, logoW, logoH);
      midX += logoW + logoGap;
    }
    if (metaStr) {
      ctx.font = metaFont;
      ctx.fillStyle = cleanTextColor;
      ctx.shadowColor = lcdShadowColor;
      ctx.shadowBlur = Math.max(1, Math.round(1.5 * fontScale));
      ctx.textAlign = 'left';
      drawFittedText(ctx, metaStr, midX, midY, maxMetaW, 'left');
    }
  }

  // Reset shadow for next render cycles
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
}
