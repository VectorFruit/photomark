/** Tiny dependency-free argv parser: --flag value, --flag=value, bools, repeats. */

export interface ParsedArgs {
  command: string | null;
  positionals: string[];
  flags: Map<string, string[]>;
}

export class UsageError extends Error {}

const BOOLEAN_FLAGS = new Set([
  'json', 'dry-run', 'overwrite', 'quiet', 'recursive', 'print-config', 'help', 'version', 'no-logo',
]);

const ALIASES: Record<string, string> = {
  o: 'output',
  t: 'template',
  c: 'config',
  f: 'format',
  q: 'quality',
  r: 'recursive',
  h: 'help',
  V: 'version',
};

export function parseArgs(argv: string[]): ParsedArgs {
  const flags = new Map<string, string[]>();
  const positionals: string[] = [];
  let command: string | null = null;
  let noMoreFlags = false;

  const push = (name: string, value: string) => {
    const list = flags.get(name) ?? [];
    list.push(value);
    flags.set(name, list);
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (noMoreFlags) {
      positionals.push(arg);
      continue;
    }
    if (arg === '--') {
      noMoreFlags = true;
      continue;
    }
    if (arg.startsWith('--') || (arg.startsWith('-') && arg.length > 1 && !/^-[0-9]/.test(arg))) {
      let body = arg.replace(/^-+/, '');
      let inlineValue: string | null = null;
      const eq = body.indexOf('=');
      if (eq >= 0) {
        inlineValue = body.slice(eq + 1);
        body = body.slice(0, eq);
      }
      const name = ALIASES[body] ?? body;
      if (BOOLEAN_FLAGS.has(name)) {
        if (inlineValue !== null) {
          throw new UsageError(`Flag --${name} is boolean and takes no value`);
        }
        push(name, 'true');
        continue;
      }
      if (inlineValue !== null) {
        push(name, inlineValue);
        continue;
      }
      const next = argv[i + 1];
      if (next === undefined || (next.startsWith('-') && next.length > 1 && !/^-[0-9]/.test(next))) {
        throw new UsageError(`Flag --${name} expects a value`);
      }
      push(name, next);
      i++;
      continue;
    }
    if (command === null) command = arg;
    else positionals.push(arg);
  }
  return { command, positionals, flags };
}

export function flagValue(args: ParsedArgs, name: string): string | undefined {
  const list = args.flags.get(name);
  return list ? list[list.length - 1] : undefined;
}

export function flagBool(args: ParsedArgs, name: string): boolean {
  return args.flags.has(name);
}

export function flagList(args: ParsedArgs, name: string): string[] {
  return args.flags.get(name) ?? [];
}