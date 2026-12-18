// Shared CLI helpers: errors, option parsing, output formatting.

export class CliError extends Error {
  constructor(
    message: string,
    public code = 1,
  ) {
    super(message);
  }
}

export type OptionDef = { key: string; takesValue?: boolean };

export function requireValue(token: string, value: string | undefined): string {
  if (value === undefined || (value.startsWith("-") && value !== "-")) {
    throw new CliError(`missing value for ${token}`, 2);
  }
  return value;
}

export function parseOptions(
  argv: string[],
  spec: Record<string, OptionDef>,
): { opts: Record<string, string | boolean>; args: string[] } {
  const opts: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    let token = argv[i];
    let inline: string | undefined;
    const eq = token.indexOf("=");
    if (eq > 0) {
      const key = token.slice(0, eq);
      if (spec[key]?.takesValue) {
        inline = token.slice(eq + 1);
        token = key;
      }
    }
    const def = spec[token];
    if (!def) {
      if (token.startsWith("-") && token !== "-") throw new CliError(`unknown option '${token}' (see 'bb --help')`, 2);
      positionals.push(token);
      continue;
    }
    if (def.takesValue) {
      opts[def.key] = inline ?? requireValue(token, argv[++i]);
    } else {
      opts[def.key] = true;
    }
  }
  return { opts, args: positionals };
}

export function str(opts: Record<string, string | boolean>, key: string): string | undefined {
  const v = opts[key];
  return typeof v === "string" ? v : undefined;
}

export function bool(opts: Record<string, string | boolean>, key: string): boolean {
  return opts[key] === true;
}

export function parsePositiveInt(value: string, label: string): number {
  if (!/^\d+$/.test(value)) throw new CliError(`${label} must be a positive integer`, 2);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new CliError(`${label} must be a positive integer`, 2);
  return n;
}

export function requireNumericId(args: string[], label: string): number {
  if (args.length !== 1) throw new CliError(`expected exactly one ${label} id`, 2);
  return parsePositiveInt(args[0], `${label} id`);
}

export function requireId(args: string[]): number {
  return requireNumericId(args, "PR");
}

export function parseJsonOrString(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function parseFieldArg(value: string, json = false): [string, unknown] {
  const idx = value.indexOf("=");
  if (idx <= 0) throw new CliError(`expected key=value (got '${value}')`, 2);
  const raw = value.slice(idx + 1);
  return [value.slice(0, idx), json ? parseJsonOrString(raw) : raw];
}

/** Set a dotted path (`content.raw`, `parent.id`) in a plain object. */
export function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split(".").filter(Boolean);
  if (keys.length === 0) throw new CliError("field name must not be empty", 2);
  let cur = target;
  for (let i = 0; i < keys.length - 1; i++) {
    const next = cur[keys[i]];
    if (next && typeof next === "object" && !Array.isArray(next)) {
      cur = next as Record<string, unknown>;
    } else {
      const obj: Record<string, unknown> = {};
      cur[keys[i]] = obj;
      cur = obj;
    }
  }
  cur[keys[keys.length - 1]] = value;
}

export function formatTable(columns: string[], rows: string[][]): string {
  const widths = columns.map((c, i) => Math.max(c.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (vals: string[]) =>
    vals
      .map((v, i) => (v ?? "").padEnd(widths[i]))
      .join("  ")
      .trimEnd();
  return [line(columns), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)].join("\n");
}

export function utcDate(value?: string): string {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toISOString().slice(0, 16).replace("T", " ");
}

export function formatDuration(seconds?: number): string {
  if (seconds === undefined || seconds === null) return "";
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes < 60) return rest ? `${minutes}m${rest}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes ? `${hours}h${restMinutes}m` : `${hours}h`;
}
