/**
 * `photomark render` — the headless batch pipeline:
 * EXIF -> oriented decode -> shared GUI renderer -> encode -> metadata
 * preservation -> unique output naming. Per-photo failures never abort
 * the batch (same contract as the GUI's batch export).
 */
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { renderPhotoFrame } from '../../src/renderer/canvasRenderer';
import { BRAND_LOGOS } from '../../src/renderer/logoManager';
import type { FrameConfig } from '../../src/types';
import { flagBool, flagList, flagValue, type ParsedArgs, UsageError } from './args';
import {
  ConfigError,
  parseSetArg,
  resolveFrameConfig,
  validateExportSettings,
  type ExportSettings,
} from './config';
import { installDomShims, setCliLang } from './dom';
import { readExifFromFile } from './exif';
import { registerBundledFonts } from './fonts';
import { encodeCanvas, loadOrientedPhoto, saveRenderedPhoto, type OutputFormat } from './imageIO';
import { expandInputs } from './inputs';
import { buildOutputName, resolveUniqueOutputPath } from './naming';

export interface RenderResult {
  input: string;
  output: string | null;
  width?: number;
  height?: number;
  bytes?: number;
  error?: string;
}

export interface RenderSummary {
  ok: boolean;
  dryRun: boolean;
  total: number;
  succeeded: number;
  failed: number;
  outputDir: string | null;
  results: RenderResult[];
}

function readConfigFile(spec: string): Record<string, unknown> {
  let text: string;
  if (spec === '-') {
    text = readFileSync(0, 'utf8');
  } else {
    try {
      text = readFileSync(spec, 'utf8');
    } catch (err) {
      throw new ConfigError(`Cannot read config file ${spec}: ${(err as Error).message}`);
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(`Config file ${spec} is not valid JSON: ${(err as Error).message}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ConfigError(`Config file ${spec} must contain a JSON object of FrameConfig fields`);
  }
  return parsed as Record<string, unknown>;
}

function mimeForExtension(ext: string): string {
  switch (ext) {
    case 'svg':
      return 'image/svg+xml';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    default:
      return 'image/jpeg';
  }
}

/** Collect convenience flags into FrameConfig overrides. */
function flagOverrides(args: ParsedArgs): Partial<FrameConfig> {
  const flags: Partial<FrameConfig> = {};
  const template = flagValue(args, 'template');
  if (template !== undefined) flags.template = template as FrameConfig['template'];
  const background = flagValue(args, 'background');
  if (background !== undefined) flags.backgroundType = background as FrameConfig['backgroundType'];
  const backgroundColor = flagValue(args, 'background-color');
  if (backgroundColor !== undefined) {
    flags.customBackgroundColor = backgroundColor;
    flags.backgroundType = 'custom';
  }
  const fontFamily = flagValue(args, 'font-family');
  if (fontFamily !== undefined) flags.fontFamily = fontFamily;
  const note = flagValue(args, 'note');
  if (note !== undefined) flags.customNote = note;
  const focalMode = flagValue(args, 'focal-mode');
  if (focalMode !== undefined) flags.focalLengthMode = focalMode as FrameConfig['focalLengthMode'];
  const filmSimulation = flagValue(args, 'film-simulation');
  if (filmSimulation !== undefined) flags.filmSimulation = filmSimulation;
  if (flagBool(args, 'no-logo')) flags.showLogo = false;
  const logo = flagValue(args, 'logo');
  if (logo !== undefined) {
    if (logo === 'none') {
      flags.showLogo = false;
    } else if (logo === 'auto' || logo === 'custom' || BRAND_LOGOS.some((b) => b.id === logo)) {
      flags.showLogo = true;
      flags.selectedLogo = logo;
    } else {
      throw new ConfigError(
        `Invalid --logo "${logo}". Valid: auto, none, custom, ${BRAND_LOGOS.map((b) => b.id).join(', ')}`
      );
    }
  }
  const logoFile = flagValue(args, 'logo-file');
  if (logoFile !== undefined) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(logoFile);
    } catch (err) {
      throw new ConfigError(`Cannot read --logo-file ${logoFile}: ${(err as Error).message}`);
    }
    const ext = path.extname(logoFile).slice(1).toLowerCase();
    flags.showLogo = true;
    flags.selectedLogo = 'custom';
    flags.customLogoDataUrl = `data:${mimeForExtension(ext)};base64,${bytes.toString('base64')}`;
  }
  return flags;
}

export interface RenderPlan {
  files: string[];
  config: FrameConfig;
  exportSettings: ExportSettings;
  outputFile: string | null;
  outputDir: string;
  overwrite: boolean;
  dryRun: boolean;
  json: boolean;
  quiet: boolean;
}

export function planRender(args: ParsedArgs): RenderPlan {
  const files = expandInputs(args.positionals, flagBool(args, 'recursive'));
  const configSpec = flagValue(args, 'config');
  const sets = flagList(args, 'set').map(parseSetArg);
  const config = resolveFrameConfig({
    filePartial: configSpec !== undefined ? readConfigFile(configSpec) : undefined,
    fileSource: configSpec,
    sets,
    flags: flagOverrides(args),
  });
  const qualityRaw = flagValue(args, 'quality');
  const exportSettings = validateExportSettings({
    format: (flagValue(args, 'format') ?? 'jpeg') as OutputFormat,
    quality: qualityRaw !== undefined ? Number(qualityRaw) : undefined,
    filenameTemplate: flagValue(args, 'filename-template'),
  });
  const lang = flagValue(args, 'lang');
  if (lang !== undefined && lang !== 'zh' && lang !== 'en') {
    throw new UsageError(`Invalid --lang "${lang}". Valid: zh, en`);
  }
  setCliLang(lang === 'en' ? 'en' : 'zh');

  const output = flagValue(args, 'output');
  const overwrite = flagBool(args, 'overwrite');
  const outExt = output ? path.extname(output).slice(1).toLowerCase() : '';
  // An existing path decides by its type; a fresh path by its extension.
  const outIsFile = output !== undefined && existsSync(output) && statSync(output).isFile();
  const looksLikeFile =
    output !== undefined && (outIsFile || (!existsSync(output) && ['jpg', 'jpeg', 'png', 'webp'].includes(outExt)));
  let outputFile: string | null = null;
  let outputDir: string;
  if (output === undefined) {
    outputDir = path.resolve('photomark-out');
  } else if (looksLikeFile) {
    if (files.length !== 1) {
      throw new UsageError('--output pointing at a file requires exactly one input photo');
    }
    outputFile = path.resolve(output);
    outputDir = path.dirname(outputFile);
    if (existsSync(outputFile) && !overwrite) {
      throw new UsageError(`Output file exists: ${outputFile} (use --overwrite to replace it)`);
    }
  } else {
    outputDir = path.resolve(output);
  }
  return {
    files,
    config,
    exportSettings,
    outputFile,
    outputDir,
    overwrite,
    dryRun: flagBool(args, 'dry-run'),
    json: flagBool(args, 'json'),
    quiet: flagBool(args, 'quiet'),
  };
}

export async function runRender(args: ParsedArgs): Promise<number> {
  const plan = planRender(args);
  installDomShims();
  registerBundledFonts();

  if (flagBool(args, 'print-config')) {
    process.stderr.write(JSON.stringify({ frame: plan.config, export: plan.exportSettings }, null, 2) + '\n');
  }

  const log = (msg: string) => {
    if (!plan.quiet) process.stderr.write(msg + '\n');
  };

  if (!plan.dryRun) mkdirSync(plan.outputDir, { recursive: true });

  const canvas = createCanvas(1, 1) as Canvas;
  const results: RenderResult[] = [];
  const plannedNames = new Set<string>();
  let succeeded = 0;

  for (let i = 0; i < plan.files.length; i++) {
    const file = plan.files[i];
    const filename = path.basename(file);
    const prefix = `[${i + 1}/${plan.files.length}] ${filename}`;
    try {
      const exif = await readExifFromFile(file);
      const outName = buildOutputName({ filename, exif }, i, plan.exportSettings.filenameTemplate, plan.exportSettings.format);
      let outPath: string;
      if (plan.outputFile) {
        outPath = plan.outputFile;
      } else if (plan.dryRun) {
        // Simulate the unique-name suffixes without touching the disk.
        let candidate = path.join(plan.outputDir, outName);
        const ext = path.extname(outName);
        const stem = outName.slice(0, outName.length - ext.length);
        for (let n = 1; plannedNames.has(candidate) || existsSync(candidate); n++) {
          candidate = path.join(plan.outputDir, `${stem}(${n})${ext}`);
        }
        plannedNames.add(candidate);
        outPath = candidate;
      } else if (plan.overwrite) {
        outPath = path.join(plan.outputDir, outName);
      } else {
        outPath = resolveUniqueOutputPath(plan.outputDir, outName);
      }

      if (plan.dryRun) {
        results.push({ input: file, output: outPath });
        succeeded++;
        log(`${prefix} -> ${outPath} (dry run)`);
        continue;
      }

      const { image, width, height } = await loadOrientedPhoto(file, exif.orientation);
      if (exif.width === undefined && width > 0) exif.width = width;
      if (exif.height === undefined && height > 0) exif.height = height;

      await renderPhotoFrame(
        image as unknown as HTMLImageElement,
        exif,
        plan.config,
        canvas as unknown as HTMLCanvasElement
      );
      const encoded = await encodeCanvas(canvas, plan.exportSettings.format, plan.exportSettings.quality);
      await saveRenderedPhoto(outPath, encoded, plan.exportSettings.format, file);
      results.push({ input: file, output: outPath, width: canvas.width, height: canvas.height, bytes: encoded.length });
      succeeded++;
      log(`${prefix} -> ${outPath} (${canvas.width}x${canvas.height})`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      results.push({ input: file, output: null, error: message });
      log(`${prefix} FAILED: ${message}`);
    }
  }

  const summary: RenderSummary = {
    ok: succeeded === plan.files.length,
    dryRun: plan.dryRun,
    total: plan.files.length,
    succeeded,
    failed: plan.files.length - succeeded,
    outputDir: plan.outputFile ? null : plan.outputDir,
    results,
  };
  if (plan.json) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  } else {
    const verb = plan.dryRun ? 'Planned' : 'Exported';
    process.stdout.write(`${verb} ${succeeded}/${plan.files.length} photos` + (plan.outputFile ? ` -> ${plan.outputFile}` : ` -> ${plan.outputDir}`) + '\n');
    for (const r of results) {
      if (r.error) process.stdout.write(`  FAILED ${r.input}: ${r.error}\n`);
    }
  }
  return summary.ok ? 0 : 1;
}