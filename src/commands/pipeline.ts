// bb pipeline: Bitbucket Pipelines runs and logs.

import { apiJson, confirmOrYes, dryRun, escapeQuery, paginateAllRepo, paginatedRepo, repoSlug, request } from "../lib/bitbucket.ts";
import {
  bool,
  CliError,
  formatDuration,
  formatTable,
  parseOptions,
  parsePositiveInt,
  requireValue,
  str,
  utcDate,
} from "../lib/cli.ts";

const PIPELINE_USAGE = `Usage: bb pipeline <command>

Commands:
  list   [--limit N] [--branch B] [--status S] [--json] [--repo WS/REPO]
  view   <uuid|build> [--json] [--repo WS/REPO]
  steps  <uuid|build> [--json] [--repo WS/REPO]
  logs   <uuid|build> [--step N|uuid] [--tail N | --head N] [--repo WS/REPO]
  run    --branch B [--pattern P] [--var KEY=VALUE ...] [--dry-run] [--yes] [--repo WS/REPO]
  rerun  <uuid|build> [--dry-run] [--yes] [--repo WS/REPO]
  stop   <uuid|build> [--dry-run] [--yes] [--repo WS/REPO]`;

const LIST_FIELDS =
  "values.uuid,values.build_number,values.state.name,values.state.result.name,values.target.ref_name,values.created_on,values.duration_in_seconds,values.links.html.href";

export function pipelineQuery(branch?: string, status?: string): string {
  const parts: string[] = [];
  if (branch) parts.push(`target.ref_name="${escapeQuery(branch)}"`);
  if (status) parts.push(`status=${status.toUpperCase()}`);
  return parts.join(" AND ");
}

export function pipelineState(p: any): string {
  const name = p?.state?.name ?? "";
  const result = p?.state?.result?.name;
  return result ? `${name}/${result}` : name;
}

function requireArg(args: string[], command: string): string {
  if (args.length !== 1) throw new CliError(`usage: bb pipeline ${command} <uuid|build>`, 2);
  return args[0];
}

async function resolvePipeline(repo: string, idOrUuid: string): Promise<any> {
  if (/^\d+$/.test(idOrUuid)) {
    const q = encodeURIComponent(`build_number=${idOrUuid}`);
    const res = await apiJson(repo, `pipelines?pagelen=1&sort=-created_on&q=${q}`);
    const uuid = res.values?.[0]?.uuid;
    if (!uuid) throw new CliError(`pipeline build #${idOrUuid} not found in ${repo}`);
    return apiJson(repo, `pipelines/${encodeURIComponent(uuid)}`);
  }
  return apiJson(repo, `pipelines/${encodeURIComponent(idOrUuid)}`);
}

async function listSteps(repo: string, uuid: string): Promise<any[]> {
  return paginateAllRepo(repo, `pipelines/${encodeURIComponent(uuid)}/steps`);
}

async function cmdPipelineList(argv: string[]): Promise<void> {
  const { opts } = parseOptions(argv, {
    "--limit": { key: "limit", takesValue: true },
    "--branch": { key: "branch", takesValue: true },
    "--status": { key: "status", takesValue: true },
    "--json": { key: "json" },
    "--repo": { key: "repo", takesValue: true },
  });
  const limit = str(opts, "limit") ? parsePositiveInt(str(opts, "limit")!, "--limit") : 10;
  const repo = repoSlug(str(opts, "repo"));
  const q = pipelineQuery(str(opts, "branch"), str(opts, "status"));
  const qs = q ? `&q=${encodeURIComponent(q)}` : "";
  const items = await paginatedRepo(repo, `pipelines?sort=-created_on&fields=${LIST_FIELDS}${qs}`, limit);
  const rows = items.map((p) => ({
    build: p.build_number,
    uuid: p.uuid ?? "",
    state: p.state?.name ?? "",
    result: p.state?.result?.name ?? "",
    branch: p.target?.ref_name ?? "",
    created: utcDate(p.created_on),
    duration_seconds: p.duration_in_seconds ?? null,
    url: p.links?.html?.href || `https://bitbucket.org/${repo}/pipelines/results/${p.build_number}`,
  }));

  if (bool(opts, "json")) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (rows.length === 0) {
    console.log(`no pipelines in ${repo}`);
    return;
  }
  console.log(
    formatTable(
      ["BUILD", "STATE", "BRANCH", "CREATED", "DURATION"],
      rows.map((r) => [
        `#${r.build}`,
        [r.state, r.result].filter(Boolean).join("/"),
        r.branch,
        r.created,
        formatDuration(r.duration_seconds ?? undefined),
      ]),
    ),
  );
}

async function cmdPipelineView(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--json": { key: "json" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireArg(args, "view");
  const repo = repoSlug(str(opts, "repo"));
  const p = await resolvePipeline(repo, id);

  if (bool(opts, "json")) {
    console.log(JSON.stringify(p, null, 2));
    return;
  }
  console.log(`Build:     #${p.build_number}`);
  console.log(`UUID:      ${p.uuid ?? ""}`);
  console.log(`State:     ${pipelineState(p)}`);
  console.log(`Target:    ${p.target?.ref_type ?? ""} ${p.target?.ref_name ?? ""}`.trimEnd());
  console.log(`Created:   ${utcDate(p.created_on)}`);
  console.log(`Duration:  ${formatDuration(p.duration_in_seconds ?? undefined)}`);
  const url = p.links?.html?.href || `https://bitbucket.org/${repo}/pipelines/results/${p.build_number}`;
  console.log(`URL:       ${url}`);
}

async function cmdPipelineSteps(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--json": { key: "json" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireArg(args, "steps");
  const repo = repoSlug(str(opts, "repo"));
  const p = await resolvePipeline(repo, id);
  const steps = await listSteps(repo, p.uuid);
  const rows = steps.map((s, i) => ({
    step: i + 1,
    uuid: s.uuid ?? "",
    name: s.name ?? "",
    state: s.state?.name ?? "",
    result: s.state?.result?.name ?? "",
    duration_seconds: s.duration_in_seconds ?? null,
  }));

  if (bool(opts, "json")) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (rows.length === 0) {
    console.log(`no steps for pipeline #${p.build_number}`);
    return;
  }
  console.log(
    formatTable(
      ["STEP", "RESULT", "NAME", "DURATION", "UUID"],
      rows.map((r) => [
        String(r.step),
        [r.state, r.result].filter(Boolean).join("/"),
        r.name,
        formatDuration(r.duration_seconds ?? undefined),
        r.uuid,
      ]),
    ),
  );
}

async function cmdPipelineLogs(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--step": { key: "step", takesValue: true },
    "--tail": { key: "tail", takesValue: true },
    "--head": { key: "head", takesValue: true },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireArg(args, "logs");
  const repo = repoSlug(str(opts, "repo"));
  const tailRaw = str(opts, "tail");
  const headRaw = str(opts, "head");
  if (tailRaw && headRaw) throw new CliError("use --tail or --head, not both", 2);
  const tail = tailRaw ? parsePositiveInt(tailRaw, "--tail") : undefined;
  const head = headRaw ? parsePositiveInt(headRaw, "--head") : undefined;
  const p = await resolvePipeline(repo, id);
  const steps = await listSteps(repo, p.uuid);
  if (steps.length === 0) {
    console.log(`no steps for pipeline #${p.build_number}`);
    return;
  }

  let chosen = steps.map((step, index) => ({ step, index }));
  const selector = str(opts, "step");
  if (selector) {
    if (/^\d+$/.test(selector)) {
      const n = Number(selector);
      if (n < 1 || n > steps.length) throw new CliError(`--step ${n} out of range (1-${steps.length})`, 2);
      chosen = [{ step: steps[n - 1], index: n - 1 }];
    } else {
      const index = steps.findIndex((s) => s.uuid === selector);
      if (index < 0) throw new CliError(`step '${selector}' not found`, 2);
      chosen = [{ step: steps[index], index }];
    }
  }

  for (const { step, index } of chosen) {
    if (chosen.length > 1) console.log(`=== Step ${index + 1}: ${step.name ?? ""} (${pipelineState(step)}) ===`);
    const res = await request(repo, `pipelines/${encodeURIComponent(p.uuid)}/steps/${encodeURIComponent(step.uuid)}/log`, {
      accept: "*/*",
    });
    let text = await res.text();
    if (head !== undefined || tail !== undefined) {
      const lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
      const picked = head !== undefined ? lines.slice(0, head) : lines.slice(-(tail as number));
      text = picked.join("\n") + "\n";
    }
    process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
  }
}

async function cmdPipelineRun(argv: string[]): Promise<void> {
  let branch: string | undefined;
  let pattern: string | undefined;
  let repoOpt: string | undefined;
  let dry = false;
  let yes = false;
  const variables: { key: string; value: string; secured: boolean }[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "-h" || token === "--help") {
      console.log("Usage: bb pipeline run --branch B [--pattern P] [--var KEY=VALUE ...] [--dry-run] [--yes] [--repo WS/REPO]");
      return;
    }
    if (token === "--branch") branch = requireValue(token, argv[++i]);
    else if (token === "--pattern") pattern = requireValue(token, argv[++i]);
    else if (token === "--repo") repoOpt = requireValue(token, argv[++i]);
    else if (token === "--var") {
      const pair = requireValue(token, argv[++i]);
      const idx = pair.indexOf("=");
      if (idx <= 0) throw new CliError(`--var expects KEY=VALUE (got '${pair}')`, 2);
      variables.push({ key: pair.slice(0, idx), value: pair.slice(idx + 1), secured: false });
    } else if (token === "--dry-run") dry = true;
    else if (token === "--yes") yes = true;
    else throw new CliError(`unknown option '${token}' (see 'bb --help')`, 2);
  }

  if (!branch) throw new CliError("--branch is required", 2);
  const repo = repoSlug(repoOpt);
  const target: Record<string, unknown> = { type: "pipeline_ref_target", ref_type: "branch", ref_name: branch };
  if (pattern) target.selector = { type: "custom", pattern };
  const body: Record<string, unknown> = { target };
  if (variables.length) body.variables = variables;

  if (dry) {
    dryRun("POST", repo, "pipelines", body);
    return;
  }
  await confirmOrYes(`Trigger pipeline on branch '${branch}' in ${repo}?`, yes);
  const p = await apiJson(repo, "pipelines", { method: "POST", body });
  console.log(`Started pipeline #${p.build_number}: ${p.links?.html?.href ?? ""}`);
}

async function cmdPipelineRerun(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--dry-run": { key: "dry-run" },
    "--yes": { key: "yes" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireArg(args, "rerun");
  const repo = repoSlug(str(opts, "repo"));
  const p = await resolvePipeline(repo, id);
  const target: Record<string, unknown> = {
    type: p.target?.type ?? "pipeline_ref_target",
    ref_type: p.target?.ref_type ?? "branch",
    ref_name: p.target?.ref_name,
  };
  if (p.target?.selector) target.selector = p.target.selector;
  const body = { target };

  if (bool(opts, "dry-run")) {
    dryRun("POST", repo, "pipelines", body);
    return;
  }
  await confirmOrYes(`Rerun pipeline #${p.build_number} (${p.target?.ref_name ?? ""}) in ${repo}?`, bool(opts, "yes"));
  const created = await apiJson(repo, "pipelines", { method: "POST", body });
  const url = created?.links?.html?.href || `https://bitbucket.org/${repo}/pipelines/results/${created?.build_number}`;
  console.log(`Started rerun as pipeline #${created?.build_number}: ${url}`);
}

async function cmdPipelineStop(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--dry-run": { key: "dry-run" },
    "--yes": { key: "yes" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireArg(args, "stop");
  const repo = repoSlug(str(opts, "repo"));
  const p = await resolvePipeline(repo, id);
  const path = `pipelines/${encodeURIComponent(p.uuid)}/stopPipeline`;

  if (bool(opts, "dry-run")) {
    dryRun("POST", repo, path);
    return;
  }
  await confirmOrYes(`Stop pipeline #${p.build_number} in ${repo}?`, bool(opts, "yes"));
  await apiJson(repo, path, { method: "POST" });
  console.log(`Stopped pipeline #${p.build_number}`);
}

export async function runPipeline(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  if (!sub) {
    console.error(PIPELINE_USAGE);
    return 2;
  }
  if (sub === "-h" || sub === "--help" || sub === "help") {
    console.log(PIPELINE_USAGE);
    return 0;
  }
  switch (sub) {
    case "list": await cmdPipelineList(args); return 0;
    case "view": await cmdPipelineView(args); return 0;
    case "steps": await cmdPipelineSteps(args); return 0;
    case "logs": await cmdPipelineLogs(args); return 0;
    case "run": await cmdPipelineRun(args); return 0;
    case "rerun": await cmdPipelineRerun(args); return 0;
    case "stop": await cmdPipelineStop(args); return 0;
    default:
      throw new CliError(`unknown pipeline subcommand '${sub}' (use list, view, steps, logs, run, rerun, stop)`, 2);
  }
}
