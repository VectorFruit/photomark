/**
 * PhotoMark CLI (experimental) — headless batch framing for scripts and
 * agents. Reuses the desktop app's canvas renderer and EXIF semantics.
 */
import { DEFAULT_FRAME_CONFIG } from '../../src/types';
import { flagBool, parseArgs, UsageError } from './args';
import { ConfigError, LEGACY_TEMPLATE_ALIASES, TEMPLATES } from './config';
import { runInfo } from './info';
import { runRender } from './render';

const VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';

const HELP = `PhotoMark CLI ${VERSION} (EXPERIMENTAL)
Headless photo EXIF watermark & frame rendering — same engine as the desktop app.

Usage:
  photomark render <input...> [options]   Render frames onto photos (batch)
  photomark info <input...>               Print EXIF + dimensions as JSON
  photomark templates [--json]            List frame template ids
  photomark config                        Print the default FrameConfig JSON
  photomark help | --help                 Show this help
  photomark --version                     Show version

Inputs:
  Files (JPG/JPEG/PNG/WebP) and/or directories. Directories are scanned
  non-recursively unless --recursive is given. TIFF is desktop-only.

Render options:
  -o, --output <path>          Output directory (default: ./photomark-out),
                               or a single .jpg/.png/.webp file path when
                               exactly one input is given
  -t, --template <id>          Frame template (see: photomark templates)
  -c, --config <file|->        Partial FrameConfig JSON file ('-' = stdin)
      --set <key=value>        Override one config field (repeatable);
                               values parse as JSON, else as text
  -f, --format <fmt>           jpeg | png | webp (default: jpeg)
  -q, --quality <0-100>        Encoder quality (default: 100)
      --filename-template <t>  e.g. '{filename}_{model}_{date}' (default:
                               '{filename}_framed'); vars: {filename} {model}
                               {make} {lens} {date} {index} {width} {height}
      --lang <zh|en>           Watermark language (default: zh)
      --background <type>      white | dark | frosted_blur | custom
      --background-color <hex> Custom background color (implies custom)
      --font-family <name>     Bundled or system font family
      --note <text>            Custom signature / note
      --logo <id>              auto | none | custom | brand id (sony, canon,
                               nikon, leica, fujifilm, hasselblad, panasonic,
                               olympus, dji, ricoh, pentax, sigma, zeiss)
      --logo-file <path>       Custom logo image (implies --logo custom)
      --no-logo                Hide the brand logo
      --focal-mode <mode>      physical | equiv35mm | both
      --film-simulation <text> Film simulation label (recipe templates)
  -r, --recursive              Recurse into input directories
      --overwrite              Replace existing outputs (default: append
                               '(1)', '(2)', ... like the GUI batch export)
      --dry-run                Plan outputs + read EXIF, render nothing
      --json                   Machine-readable summary on stdout
      --print-config           Dump the resolved config to stderr
      --quiet                  No progress output on stderr

Exit codes: 0 success · 1 some photos failed · 2 usage/config error

Examples:
  photomark render ./photos -o ./out -t viewfinder --json
  photomark render a.jpg -o a_framed.jpg -t polaroid --set paddingPercent=8
  photomark render ./photos -c preset.json --set customNote='© Me' -f webp
  photomark info ./photos --recursive

Experimental: flags and output may change between releases. JPEG exports
preserve the source EXIF/XMP/ICC metadata (Orientation normalized to 1).
`;

function printTemplates(json: boolean): void {
  if (json) {
    process.stdout.write(
      JSON.stringify({ templates: TEMPLATES, legacyAliases: LEGACY_TEMPLATE_ALIASES }, null, 2) + '\n'
    );
    return;
  }
  process.stdout.write('Frame templates (experimental CLI):\n');
  for (const t of TEMPLATES) {
    process.stdout.write(`  ${t.id.padEnd(16)} ${t.nameZh} · ${t.nameEn}\n`);
  }
  process.stdout.write('\nLegacy aliases (normalized automatically): ' + Object.keys(LEGACY_TEMPLATE_ALIASES).join(', ') + '\n');
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    process.stdout.write(HELP + '\n');
    return 0;
  }
  const args = parseArgs(argv);
  if (flagBool(args, 'help') || args.command === 'help') {
    process.stdout.write(HELP + '\n');
    return 0;
  }
  if (flagBool(args, 'version') || args.command === 'version') {
    process.stdout.write(`photomark-cli ${VERSION} (experimental)\n`);
    return 0;
  }
  switch (args.command) {
    case 'render':
      if (args.positionals.length === 0) throw new UsageError('render requires at least one input file or directory');
      return await runRender(args);
    case 'info':
      if (args.positionals.length === 0) throw new UsageError('info requires at least one input file or directory');
      return await runInfo(args);
    case 'templates':
      printTemplates(flagBool(args, 'json'));
      return 0;
    case 'config':
      process.stdout.write(JSON.stringify(DEFAULT_FRAME_CONFIG, null, 2) + '\n');
      return 0;
    case null:
      throw new UsageError('Missing command (render | info | templates | config | help)');
    default:
      throw new UsageError(`Unknown command "${args.command}". Run: photomark help`);
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    if (err instanceof UsageError || err instanceof ConfigError) {
      process.stderr.write(`error: ${err.message}\n`);
      process.exitCode = 2;
    } else {
      process.stderr.write(`error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
      process.exitCode = 1;
    }
  });