// bb repo: view, list and clone repositories.

import { spawnSync } from "node:child_process";
import { apiJsonAt, paginatedUrl, repoSlug, repoSlugOrOrigin } from "../lib/bitbucket.ts";
import { bool, CliError, formatTable, parseOptions, parsePositiveInt, str, utcDate } from "../lib/cli.ts";

const REPO_USAGE = `Usage: bb repo <command>

Commands:
  view  [WORKSPACE/REPO] [--json]         repository details (default: origin)
  list  [--workspace WS] [--limit N] [--json]
  clone WORKSPACE/REPO [DIR] [--https] [--dry-run]`;

async function cmdRepoView(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, { "--json": { key: "json" } });
  if (args.length > 1) throw new CliError("usage: bb repo view [WORKSPACE/REPO]", 2);
  const slug = repoSlugOrOrigin(args[0]);
  const repo = await apiJsonAt<any>(`repositories/${slug}`);

  if (bool(opts, "json")) {
    console.log(JSON.stringify(repo, null, 2));
    return;
  }
  console.log(`Name:         ${repo.name ?? ""}`);
  console.log(`Full name:    ${repo.full_name ?? slug}`);
  console.log(`Private:      ${repo.is_private ? "yes" : "no"}`);
  console.log(`Main branch:  ${repo.mainbranch?.name ?? ""}`);
  if (repo.language) console.log(`Language:     ${repo.language}`);
  console.log(`Updated:      ${utcDate(repo.updated_on)}`);
  console.log(`URL:          ${repo.links?.html?.href ?? ""}`);
  if (repo.description) console.log(`Description:  ${repo.description}`);
}

async function cmdRepoList(argv: string[]): Promise<void> {
  const { opts } = parseOptions(argv, {
    "--workspace": { key: "workspace", takesValue: true },
    "--limit": { key: "limit", takesValue: true },
    "--json": { key: "json" },
  });
  const limit = str(opts, "limit") ? parsePositiveInt(str(opts, "limit")!, "--limit") : 20;

  let workspace = str(opts, "workspace");
  if (!workspace) {
    try {
      workspace = repoSlug().split("/")[0];
    } catch {
      throw new CliError("--workspace is required outside a Bitbucket repo", 2);
    }
  }

  const fields = "values.full_name,values.name,values.updated_on,values.is_private,values.links.html.href";
  const items = await paginatedUrl(
    `repositories/${encodeURIComponent(workspace)}?sort=-updated_on&fields=${fields}`,
    limit,
  );
  const rows = items.map((r) => ({
    full_name: r.full_name ?? "",
    private: r.is_private ? "yes" : "no",
    updated: utcDate(r.updated_on),
    url: r.links?.html?.href ?? "",
  }));

  if (bool(opts, "json")) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (rows.length === 0) {
    console.log(`no repositories in workspace ${workspace}`);
    return;
  }
  console.log(formatTable(["REPO", "PRIVATE", "UPDATED", "URL"], rows.map((r) => [r.full_name, r.private, r.updated, r.url])));
}

function cmdRepoClone(argv: string[]): void {
  const { opts, args } = parseOptions(argv, {
    "--https": { key: "https" },
    "--dry-run": { key: "dry-run" },
  });
  if (args.length < 1 || args.length > 2) {
    throw new CliError("usage: bb repo clone WORKSPACE/REPO [DIR] [--https] [--dry-run]", 2);
  }
  const slug = repoSlugOrOrigin(args[0]);
  const url = bool(opts, "https") ? `https://bitbucket.org/${slug}.git` : `git@bitbucket.org:${slug}.git`;
  const gitArgs = ["clone", url, ...(args[1] ? [args[1]] : [])];
  if (bool(opts, "dry-run")) {
    console.log(`git ${gitArgs.join(" ")}`);
    return;
  }
  const r = spawnSync("git", gitArgs, { stdio: "inherit" });
  if (r.status !== 0) throw new CliError(`git clone failed (exit ${r.status ?? 1})`);
}

export async function runRepo(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  if (!sub) {
    await cmdRepoView([]);
    return 0;
  }
  if (sub === "-h" || sub === "--help" || sub === "help") {
    console.log(REPO_USAGE);
    return 0;
  }
  if (sub.startsWith("-")) {
    await cmdRepoView(argv);
    return 0;
  }
  switch (sub) {
    case "view": await cmdRepoView(args); return 0;
    case "list": await cmdRepoList(args); return 0;
    case "clone": cmdRepoClone(args); return 0;
    default:
      throw new CliError(`unknown repo subcommand '${sub}' (use view, list, clone)`, 2);
  }
}
