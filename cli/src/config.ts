/**
 * FrameConfig resolution for the CLI: defaults <- config file <- --set
 * overrides <- convenience flags, with strict validation so scripts and
 * agents get actionable errors instead of silent misrenders.
 */
import { DEFAULT_FRAME_CONFIG, type FrameConfig } from '../../src/types';
import type { OutputFormat } from './imageIO';

export interface TemplateInfo {
  id: string;
  nameZh: string;
  nameEn: string;
}

/** The 12 shipping templates (see README / canvasRenderer switch). */
export const TEMPLATES: TemplateInfo[] = [
  { id: 'bottom_bar', nameZh: '经典底栏', nameEn: 'Classic bottom bar' },
  { id: 'border', nameZh: '画廊相框', nameEn: 'Gallery border' },
  { id: 'polaroid', nameZh: '拍立得', nameEn: 'Polaroid' },
  { id: 'minimal_badge', nameZh: '极简微章', nameEn: 'Minimal badge' },
  { id: 'center_brand', nameZh: '居中大标', nameEn: 'Centered brand mark' },
  { id: 'cinematic', nameZh: '电影宽银幕', nameEn: 'Cinematic widescreen' },
  { id: 'film_roll', nameZh: '复古胶卷', nameEn: 'Retro film roll' },
  { id: 'medium_format', nameZh: '中画幅胶片', nameEn: 'Medium format film' },
  { id: 'museum_matte', nameZh: '画廊典藏展签', nameEn: 'Museum matte & label' },
  { id: 'street_split', nameZh: '现代街拍配方卡', nameEn: 'Street recipe card' },
  { id: 'slide_mount', nameZh: '反转片幻灯夹', nameEn: 'Slide mount' },
  { id: 'viewfinder', nameZh: '单反取景器', nameEn: 'DSLR viewfinder' },
];

/** Legacy aliases the renderer still normalizes at runtime. */
export const LEGACY_TEMPLATE_ALIASES: Record<string, string> = {
  contact_sheet: 'film_roll',
  floating_frame: 'museum_matte',
  recipe_card: 'street_split',
  split_footer: 'bottom_bar',
  center_footer: 'bottom_bar',
  spec_strip: 'bottom_bar',
  card: 'bottom_bar',
};

const TEMPLATE_IDS = new Set([...TEMPLATES.map((t) => t.id), ...Object.keys(LEGACY_TEMPLATE_ALIASES)]);

const ENUMS: Partial<Record<keyof FrameConfig, readonly string[]>> = {
  backgroundType: ['white', 'dark', 'frosted_blur', 'custom'],
  focalLengthMode: ['physical', 'equiv35mm', 'both'],
  viewfinderColor: ['green', 'orange', 'white'],
  viewfinderFontStyle: ['engraving_lite', 'engraving', 'digital', 'readout', 'brand', 'classic'],
};

/** Numeric slider ranges, matching the GUI controls in index.html. */
const RANGES: Partial<Record<keyof FrameConfig, [number, number]>> = {
  fontSizeScale: [0.8, 1.5],
  fontWeight: [300, 800],
  secondaryFontWeight: [300, 800],
  paddingPercent: [2, 15],
  bottomBarHeightPercent: [8, 25],
  contentVerticalOffset: [-100, 100],
  shadowRadius: [0, 50],
  shadowOpacity: [0, 1],
  borderRadius: [0, 30],
  blurIntensity: [0, 100],
  logoSizeScale: [0.5, 2],
};

export const CONFIG_KEYS = Object.keys(DEFAULT_FRAME_CONFIG) as (keyof FrameConfig)[];

export class ConfigError extends Error {}

function validateValue<K extends keyof FrameConfig>(key: K, value: unknown): FrameConfig[K] {
  const def = DEFAULT_FRAME_CONFIG[key];
  if (key === 'template') {
    if (typeof value !== 'string' || !TEMPLATE_IDS.has(value)) {
      throw new ConfigError(
        `Invalid template "${String(value)}". Valid: ${TEMPLATES.map((t) => t.id).join(', ')}`
      );
    }
    return value as FrameConfig[K];
  }
  const enums = ENUMS[key];
  if (enums) {
    if (typeof value !== 'string' || !enums.includes(value)) {
      throw new ConfigError(`Invalid ${key} "${String(value)}". Valid: ${enums.join(', ')}`);
    }
    return value as FrameConfig[K];
  }
  if (typeof def === 'number') {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    if (!Number.isFinite(n)) {
      throw new ConfigError(`${key} expects a number, got ${JSON.stringify(value)}`);
    }
    const range = RANGES[key];
    if (range && (n < range[0] || n > range[1])) {
      throw new ConfigError(`${key}=${n} out of range [${range[0]}, ${range[1]}]`);
    }
    return n as FrameConfig[K];
  }
  if (typeof def === 'boolean') {
    if (typeof value === 'boolean') return value as FrameConfig[K];
    if (value === 'true') return true as FrameConfig[K];
    if (value === 'false') return false as FrameConfig[K];
    throw new ConfigError(`${key} expects a boolean, got ${JSON.stringify(value)}`);
  }
  if (typeof def === 'string') {
    if (typeof value !== 'string') {
      throw new ConfigError(`${key} expects a string, got ${JSON.stringify(value)}`);
    }
    return value as FrameConfig[K];
  }
  return value as FrameConfig[K];
}

/** Validate + coerce a partial config object (from file or --set). */
export function validatePartial(partial: Record<string, unknown>, source: string): Partial<FrameConfig> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(partial)) {
    if (!(CONFIG_KEYS as string[]).includes(key)) {
      throw new ConfigError(
        `Unknown config key "${key}" in ${source}. Valid keys: ${CONFIG_KEYS.join(', ')}`
      );
    }
    out[key] = validateValue(key as keyof FrameConfig, value);
  }
  return out as Partial<FrameConfig>;
}

/** Parse one --set key=value argument (JSON values, else raw string). */
export function parseSetArg(arg: string): [string, unknown] {
  const eq = arg.indexOf('=');
  if (eq <= 0) throw new ConfigError(`--set expects key=value, got "${arg}"`);
  const key = arg.slice(0, eq);
  const rawValue = arg.slice(eq + 1);
  let value: unknown = rawValue;
  try {
    value = JSON.parse(rawValue);
  } catch {
    // plain string (e.g. customNote=Hello World)
  }
  return [key, value];
}

export interface ExportSettings {
  format: OutputFormat;
  quality: number;
  filenameTemplate: string;
}

export const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
  format: 'jpeg',
  quality: 100,
  filenameTemplate: '{filename}_framed',
};

export function validateExportSettings(s: Partial<ExportSettings>): ExportSettings {
  // Drop explicit undefined entries so they don't mask the defaults.
  const defined = Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined));
  const merged = { ...DEFAULT_EXPORT_SETTINGS, ...defined };
  if (!['jpeg', 'png', 'webp'].includes(merged.format)) {
    throw new ConfigError(`Invalid format "${merged.format}". Valid: jpeg, png, webp`);
  }
  if (!Number.isFinite(merged.quality) || merged.quality < 0 || merged.quality > 100) {
    throw new ConfigError(`quality must be within [0, 100], got ${merged.quality}`);
  }
  if (typeof merged.filenameTemplate !== 'string') {
    throw new ConfigError('filenameTemplate must be a string');
  }
  return merged;
}

export interface ResolveConfigInput {
  filePartial?: Record<string, unknown>;
  fileSource?: string;
  sets?: [string, unknown][];
  flags?: Partial<FrameConfig>;
}

/** defaults <- file <- --set <- flags (later wins). */
export function resolveFrameConfig(input: ResolveConfigInput): FrameConfig {
  let config: FrameConfig = { ...DEFAULT_FRAME_CONFIG };
  if (input.filePartial) {
    config = { ...config, ...validatePartial(input.filePartial, input.fileSource ?? 'config file') };
  }
  for (const [key, value] of input.sets ?? []) {
    config = { ...config, ...validatePartial({ [key]: value }, '--set') };
  }
  if (input.flags) {
    config = { ...config, ...validatePartial(input.flags as Record<string, unknown>, 'flags') };
  }
  return config;
}