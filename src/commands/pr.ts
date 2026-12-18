// bb pr: pull request commands.

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { bool, CliError, formatTable, parseOptions, parsePositiveInt, requireId, str, utcDate } from "../lib/cli.ts";
import { apiJson, authHeaders, confirmOrYes, dryRun, escapeQuery, git, getUser, paginateAllRepo, repoSlug } from "../lib/bitbucket.ts";

const PR_USAGE = `Usage: bb pr <command>

Commands:
  list     [--state OPEN|MERGED|DECLINED|ALL] [--limit N] [--mine] [--reviewing] [--branch B] [--search TEXT] [--json] [--repo WS/REPO]
  view     <id> [--json] [--repo WS/REPO]
  diff     <id> [--stat] [--repo WS/REPO]
  checks   <id> [--json] [--repo WS/REPO]
  comments <id> [--json] [--repo WS/REPO]
  comment  <id> (-m TEXT | --message TEXT) [--dry-run] [--yes] [--repo WS/REPO]
  approve  <id> [--dry-run] [--yes] [--repo WS/REPO]
  unapprove <id> [--dry-run] [--yes] [--repo WS/REPO]
  decline  <id> [--dry-run] [--yes] [--repo WS/REPO]
  merge    <id> [--strategy merge_commit|squash|fast_forward] [--close-source] [--message TEXT] [--dry-run] [--yes]
  edit     <id> [--title TITLE] [--description TEXT | --body-file FILE] [--dest BRANCH] [--dry-run] [--yes] [--repo WS/REPO]
  checkout <id>
  open     <id> [--repo WS/REPO]
  create   --title TITLE [--dest BRANCH] [--source BRANCH] [--description TEXT | --body-file FILE] [--close-source] [--dry-run] [--yes]`;

const PR_FIELDS =
  "values.id,values.state,values.title,values.author.display_name,values.source.branch.name,values.destination.branch.name,values.updated_on,values.links.html.href";

export function buildQuery(filters: { state?: string; mine?: string; reviewing?: string; branch?: string; search?: string }): string {
  const parts: string[] = [];
  if (filters.state) parts.push(`state="${filters.state}"`);
  if (filters.mine) parts.push(`author.uuid="${filters.mine}"`);
  if (filters.reviewing) parts.push(`reviewers.uuid="${filters.reviewing}"`);
  if (filters.branch) parts.push(`source.branch.name="${escapeQuery(filters.branch)}"`);
  if (filters.search) parts.push(`title ~ "${escapeQuery(filters.search)}"`);
  return parts.join(" AND ");
}

function requireTitle(title: string | undefined): string {
  if (!title) throw new CliError("--title is required", 2);
  return title;
}

async function cmdPrList(argv: string[]): Promise<void> {
  const { opts } = parseOptions(argv, {
    "--state": { key: "state", takesValue: true },
    "--limit": { key: "limit", takesValue: true },
    "--mine": { key: "mine" },
    "--reviewing": { key: "reviewing" },
    "--branch": { key: "branch", takesValue: true },
    "--search": { key: "search", takesValue: true },
    "--json": { key: "json" },
    "--repo": { key: "repo", takesValue: true },
  });

  const state = (str(opts, "state") ?? "OPEN").toUpperCase();
  if (!["OPEN", "MERGED", "DECLINED", "ALL"].includes(state)) {
    throw new CliError("--state must be OPEN, MERGED, DECLINED or ALL", 2);
  }
  const limit = str(opts, "limit") ? parsePositiveInt(str(opts, "limit")!, "--limit") : 20;
  const mine = bool(opts, "mine");
  const reviewing = bool(opts, "reviewing");
  const branch = str(opts, "branch");
  const search = str(opts, "search");
  const repo = repoSlug(str(opts, "repo"));

  let uuid: string | undefined;
  if (mine || reviewing) uuid = (await getUser()).uuid;

  type Pr = {
    id: number;
    state: string;
    title: string;
    author: string;
    source: string;
    dest: string;
    updated: string;
    url: string;
  };

  // state in the URL param is ignored by Bitbucket when q is present, so put it in q too
  const fetchState = async (st: string) => {
    const q = buildQuery({ state: st, mine: mine ? uuid : undefined, reviewing: reviewing ? uuid : undefined, branch, search });
    const pageSize = Math.min(50, limit);
    const out: any[] = [];
    for (let page = 1; out.length < limit; page++) {
      const res = await apiJson(
        repo,
        `pullrequests?pagelen=${pageSize}&page=${page}&sort=-updated_on&fields=${PR_FIELDS}&q=${encodeURIComponent(q)}`,
      );
      const values = (res.values ?? []) as any[];
      out.push(...values);
      if (values.length < pageSize) break;
    }
    return out.slice(0, limit);
  };

  let raw: any[];
  if (state === "ALL") {
    raw = (await Promise.all(["OPEN", "MERGED", "DECLINED"].map(fetchState))).flat();
    raw.sort((a, b) => String(b.updated_on).localeCompare(String(a.updated_on)));
    raw = raw.slice(0, limit);
  } else {
    raw = await fetchState(state);
  }

  const items: Pr[] = raw.map((p) => ({
    id: p.id,
    state: p.state,
    title: p.title,
    author: p.author?.display_name ?? "",
    source: p.source?.branch?.name ?? "",
    dest: p.destination?.branch?.name ?? "",
    updated: utcDate(p.updated_on),
    url: p.links?.html?.href ?? "",
  }));

  if (bool(opts, "json")) {
    console.log(JSON.stringify(items, null, 2));
    return;
  }
  if (items.length === 0) {
    console.log(`no ${state === "ALL" ? "" : state.toLowerCase() + " "}pull requests in ${repo}`);
    return;
  }
  console.log(
    formatTable(
      ["ID", "STATE", "SOURCE", "DEST", "UPDATED", "AUTHOR", "TITLE"],
      items.map((p) => [String(p.id), p.state, p.source, p.dest, p.updated, p.author, p.title]),
    ),
  );
}

async function cmdPrView(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--json": { key: "json" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireId(args);
  const repo = repoSlug(str(opts, "repo"));
  const pr = await apiJson(repo, `pullrequests/${id}`);

  if (bool(opts, "json")) {
    console.log(JSON.stringify(pr, null, 2));
    return;
  }
  const reviewers = (pr.participants ?? [])
    .filter((p: any) => p.role === "REVIEWER")
    .map((p: any) => {
      let name = p.user?.display_name ?? "";
      if (p.approved) name += " (approved)";
      if (p.state === "changes_requested") name += " (changes requested)";
      return name;
    })
    .join(", ");

  console.log(`ID:          ${pr.id}`);
  console.log(`Title:       ${pr.title}`);
  console.log(`State:       ${pr.state}`);
  console.log(`Author:      ${pr.author?.display_name ?? ""}`);
  console.log(`Branches:    ${pr.source?.branch?.name} -> ${pr.destination?.branch?.name}`);
  console.log(`Reviewers:   ${reviewers}`);
  console.log(`Comments:    ${pr.comment_count ?? 0}`);
  console.log(`Updated:     ${utcDate(pr.updated_on)}`);
  console.log(`URL:         ${pr.links?.html?.href ?? ""}`);
  if (pr.description) console.log(`\n${pr.description}`);
}

async function cmdPrDiff(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--stat": { key: "stat" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireId(args);
  const repo = repoSlug(str(opts, "repo"));
  const pr = await apiJson(repo, `pullrequests/${id}`);
  const dest = pr.destination?.commit?.hash;
  const src = pr.source?.commit?.hash;
  if (!dest || !src) throw new CliError(`PR #${id} has no source/destination commit hash`);
  const spec = `${dest}..${src}`;

  if (bool(opts, "stat")) {
    const values = await paginateAllRepo(repo, `diffstat/${spec}`);
    const rows = values.map((f: any) => {
      const path = f.new?.path ?? f.old?.path ?? "";
      return [String(f.status ?? ""), path, `+${f.lines_added ?? 0}`, `-${f.lines_removed ?? 0}`];
    });
    const added = rows.reduce((n, r) => n + Number(r[2].slice(1)), 0);
    const removed = rows.reduce((n, r) => n + Number(r[3].slice(1)), 0);
    if (rows.length === 0) {
      console.log(`no changes in PR #${id}`);
      return;
    }
    console.log(formatTable(["STATUS", "PATH", "ADDED", "REMOVED"], rows));
    console.log(`\n${rows.length} files changed, +${added} -${removed}`);
    return;
  }

  const res = await fetch(`https://api.bitbucket.org/2.0/repositories/${repo}/diff/${spec}`, {
    headers: authHeaders("text/plain"),
  });
  if (!res.ok) throw new CliError(`API GET diff failed (${res.status})`);
  const text = await res.text();
  const hasDelta = process.stdout.isTTY && spawnSync("delta", ["--version"], { stdio: "ignore" }).status === 0;
  if (hasDelta) {
    const d = spawnSync("delta", ["--paging=never"], { input: text, encoding: "utf8" });
    if (d.status === 0 && d.stdout) {
      process.stdout.write(d.stdout);
      return;
    }
  }
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

async function cmdPrChecks(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--json": { key: "json" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireId(args);
  const repo = repoSlug(str(opts, "repo"));
  const values = await paginateAllRepo(repo, `pullrequests/${id}/statuses`);

  if (bool(opts, "json")) {
    console.log(JSON.stringify(values, null, 2));
    return;
  }
  if (values.length === 0) {
    console.log(`no statuses for PR #${id}`);
    return;
  }
  console.log(
    formatTable(
      ["KEY", "STATE", "NAME", "URL"],
      values.map((s) => [String(s.key ?? ""), String(s.state ?? ""), String(s.name ?? ""), String(s.url ?? "")]),
    ),
  );
}

async function cmdPrComments(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--json": { key: "json" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireId(args);
  const repo = repoSlug(str(opts, "repo"));
  const values = await paginateAllRepo(repo, `pullrequests/${id}/comments?sort=created_on`);

  if (bool(opts, "json")) {
    console.log(JSON.stringify(values, null, 2));
    return;
  }
  if (values.length === 0) {
    console.log(`no comments on PR #${id}`);
    return;
  }
  for (const c of values) {
    const author = c.user?.display_name ?? "unknown";
    console.log(`#${c.id}  ${author}  ${utcDate(c.created_on)}${c.deleted ? "  (deleted)" : ""}`);
    const body = String(c.content?.raw ?? "").replace(/\r\n/g, "\n");
    for (const line of body.split("\n")) console.log(`  ${line}`);
    console.log("");
  }
}

async function cmdPrComment(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--message": { key: "message", takesValue: true },
    "-m": { key: "message", takesValue: true },
    "--body": { key: "body", takesValue: true },
    "--dry-run": { key: "dry-run" },
    "--yes": { key: "yes" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireId(args);
  const message = str(opts, "message") ?? str(opts, "body");
  if (!message) throw new CliError("--message is required", 2);
  const repo = repoSlug(str(opts, "repo"));
  const body = { content: { raw: message } };
  const path = `pullrequests/${id}/comments`;

  if (bool(opts, "dry-run")) {
    dryRun("POST", repo, path, body);
    return;
  }
  await confirmOrYes(`Comment on PR #${id} in ${repo}?`, bool(opts, "yes"));
  const created = await apiJson(repo, path, { method: "POST", body });
  const url = created?.links?.html?.href;
  console.log(`Created comment #${created?.id}${url ? `: ${url}` : ""}`);
}

async function cmdPrApprove(argv: string[], approve: boolean): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--dry-run": { key: "dry-run" },
    "--yes": { key: "yes" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireId(args);
  const repo = repoSlug(str(opts, "repo"));
  const method = approve ? "POST" : "DELETE";
  const path = `pullrequests/${id}/approve`;

  if (bool(opts, "dry-run")) {
    dryRun(method, repo, path);
    return;
  }
  await confirmOrYes(`${approve ? "Approve" : "Remove approval from"} PR #${id} in ${repo}?`, bool(opts, "yes"));
  await apiJson(repo, path, { method });
  console.log(`${approve ? "Approved" : "Removed approval from"} PR #${id}`);
}

async function cmdPrDecline(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--dry-run": { key: "dry-run" },
    "--yes": { key: "yes" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireId(args);
  const repo = repoSlug(str(opts, "repo"));
  const path = `pullrequests/${id}/decline`;

  if (bool(opts, "dry-run")) {
    dryRun("POST", repo, path);
    return;
  }
  await confirmOrYes(`Decline PR #${id} in ${repo}?`, bool(opts, "yes"));
  await apiJson(repo, path, { method: "POST" });
  console.log(`Declined PR #${id}`);
}

async function cmdPrMerge(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--strategy": { key: "strategy", takesValue: true },
    "--close-source": { key: "close-source" },
    "--message": { key: "message", takesValue: true },
    "--dry-run": { key: "dry-run" },
    "--yes": { key: "yes" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireId(args);
  const strategy = str(opts, "strategy");
  if (strategy && !["merge_commit", "squash", "fast_forward"].includes(strategy)) {
    throw new CliError("--strategy must be merge_commit, squash or fast_forward", 2);
  }
  const repo = repoSlug(str(opts, "repo"));
  const body: Record<string, unknown> = {};
  const message = str(opts, "message");
  if (message) body.message = message;
  if (bool(opts, "close-source")) body.close_source_branch = true;
  if (strategy) body.merge_strategy = strategy;
  const path = `pullrequests/${id}/merge`;

  if (bool(opts, "dry-run")) {
    dryRun("POST", repo, path, Object.keys(body).length ? body : undefined);
    return;
  }
  await confirmOrYes(`Merge PR #${id} in ${repo}?`, bool(opts, "yes"));
  const res = await apiJson(repo, path, { method: "POST", body });
  const hash = res?.merge_commit?.hash ? ` (${String(res.merge_commit.hash).slice(0, 8)})` : "";
  console.log(`Merged PR #${id}${hash}`);
}

async function cmdPrCheckout(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireId(args);
  const cwdRepo = repoSlug();
  const override = str(opts, "repo");
  if (override && override !== cwdRepo) {
    throw new CliError(`checkout runs in the current repo (origin is ${cwdRepo}, --repo is ${override})`);
  }
  const pr = await apiJson(cwdRepo, `pullrequests/${id}`);
  const branch = pr.source?.branch?.name;
  if (!branch) throw new CliError(`PR #${id} has no source branch`);
  const sourceRepo = pr.source?.repository?.full_name ?? cwdRepo;
  const exists = git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], true).ok;

  if (sourceRepo !== cwdRepo) {
    if (exists) git(["switch", branch]);
    else {
      git(["fetch", `https://bitbucket.org/${sourceRepo}.git`, `${branch}:refs/heads/${branch}`]);
      git(["switch", branch]);
    }
  } else {
    git(["fetch", "origin", branch]);
    git(exists ? ["switch", branch] : ["switch", "-c", branch, "--track", `origin/${branch}`]);
  }
  console.log(`Switched to branch '${branch}'`);
}

async function cmdPrOpen(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireId(args);
  const repo = repoSlug(str(opts, "repo"));
  const url = `https://bitbucket.org/${repo}/pull-requests/${id}`;
  console.log(url);
  const opener =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : process.platform === "darwin" ? ["open", [url]]
    : ["xdg-open", [url]];
  const r = spawnSync(opener[0] as string, opener[1] as string[], { stdio: "ignore" });
  if (r.error) console.error(`bb: could not open browser: ${r.error.message}`);
}

async function cmdPrCreate(argv: string[]): Promise<void> {
  const { opts } = parseOptions(argv, {
    "--title": { key: "title", takesValue: true },
    "--dest": { key: "dest", takesValue: true },
    "--destination": { key: "dest", takesValue: true },
    "--base": { key: "dest", takesValue: true },
    "--source": { key: "source", takesValue: true },
    "--description": { key: "description", takesValue: true },
    "--body": { key: "description", takesValue: true },
    "--body-file": { key: "body-file", takesValue: true },
    "--close-source": { key: "close-source" },
    "--dry-run": { key: "dry-run" },
    "--yes": { key: "yes" },
    "--repo": { key: "repo", takesValue: true },
  });
  const title = requireTitle(str(opts, "title"));
  const repo = repoSlug(str(opts, "repo"));
  const inlineDescription = str(opts, "description");
  const bodyFile = str(opts, "body-file");
  if (inlineDescription !== undefined && bodyFile) {
    throw new CliError("use --description or --body-file, not both", 2);
  }
  let description = inlineDescription ?? "";
  if (bodyFile) {
    try {
      description = readFileSync(bodyFile, "utf8");
    } catch {
      throw new CliError(`could not read --body-file: ${bodyFile}`, 2);
    }
  }

  const destOpt = str(opts, "dest");
  const dest = destOpt ?? (await apiJson<{ mainbranch?: { name?: string } }>(repo, "?fields=mainbranch.name")).mainbranch?.name;
  if (!dest) throw new CliError("could not determine destination branch (use --dest BRANCH)");

  let source = str(opts, "source");
  if (!source) {
    const r = git(["branch", "--show-current"], true);
    if (!r.ok || !r.out) throw new CliError("could not determine current branch (use --source BRANCH)");
    source = r.out;
  }
  if (source === dest) throw new CliError(`source and destination branch are both '${source}'`);

  const body = {
    title,
    description,
    close_source_branch: bool(opts, "close-source"),
    source: { branch: { name: source } },
    destination: { branch: { name: dest } },
  };

  if (bool(opts, "dry-run")) {
    dryRun("POST", repo, "pullrequests", body);
    return;
  }
  console.log(
    `Creating PR in ${repo}: ${source} -> ${dest} '${title}'${destOpt ? "" : " (destination defaulted to repo main branch)"}`,
  );
  await confirmOrYes("Proceed?", bool(opts, "yes"));
  const pr = await apiJson(repo, "pullrequests", { method: "POST", body });
  console.log(`Created PR #${pr.id}: ${pr.links?.html?.href ?? ""}`);
}

async function cmdPrEdit(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--title": { key: "title", takesValue: true },
    "--description": { key: "description", takesValue: true },
    "--body": { key: "description", takesValue: true },
    "--body-file": { key: "body-file", takesValue: true },
    "--dest": { key: "dest", takesValue: true },
    "--destination": { key: "dest", takesValue: true },
    "--base": { key: "dest", takesValue: true },
    "--dry-run": { key: "dry-run" },
    "--yes": { key: "yes" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireId(args);
  const repo = repoSlug(str(opts, "repo"));
  const title = str(opts, "title");
  const inlineDescription = str(opts, "description");
  const bodyFile = str(opts, "body-file");
  const dest = str(opts, "dest");
  if (inlineDescription !== undefined && bodyFile) {
    throw new CliError("use --description or --body-file, not both", 2);
  }
  const body: Record<string, unknown> = {};
  if (title !== undefined) {
    if (!title.trim()) throw new CliError("--title must not be empty", 2);
    body.title = title;
  }
  if (inlineDescription !== undefined) body.description = inlineDescription;
  if (bodyFile) {
    try {
      body.description = readFileSync(bodyFile, "utf8");
    } catch {
      throw new CliError(`could not read --body-file: ${bodyFile}`, 2);
    }
  }
  if (dest !== undefined) body.destination = { branch: { name: dest } };
  if (Object.keys(body).length === 0) {
    throw new CliError("nothing to edit: pass --title, --description/--body-file or --dest", 2);
  }
  const path = `pullrequests/${id}`;
  if (bool(opts, "dry-run")) {
    dryRun("PUT", repo, path, body);
    return;
  }
  await confirmOrYes(`Update PR #${id} in ${repo}?`, bool(opts, "yes"));
  const pr = await apiJson(repo, path, { method: "PUT", body });
  console.log(`Updated PR #${pr?.id ?? id}: ${pr?.links?.html?.href ?? ""}`);
}

export async function runPr(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  if (!sub) {
    console.error(PR_USAGE);
    return 2;
  }
  if (sub === "-h" || sub === "--help" || sub === "help") {
    console.log(PR_USAGE);
    return 0;
  }
  switch (sub) {
    case "list": await cmdPrList(args); return 0;
    case "view": await cmdPrView(args); return 0;
    case "diff": await cmdPrDiff(args); return 0;
    case "checks": await cmdPrChecks(args); return 0;
    case "comments": await cmdPrComments(args); return 0;
    case "comment": await cmdPrComment(args); return 0;
    case "approve": await cmdPrApprove(args, true); return 0;
    case "unapprove": await cmdPrApprove(args, false); return 0;
    case "decline": await cmdPrDecline(args); return 0;
    case "merge": await cmdPrMerge(args); return 0;
    case "edit": await cmdPrEdit(args); return 0;
    case "checkout": await cmdPrCheckout(args); return 0;
    case "open": await cmdPrOpen(args); return 0;
    case "create": await cmdPrCreate(args); return 0;
    default:
      throw new CliError(
        `unknown pr subcommand '${sub}' (use list, view, diff, checks, comments, comment, approve, unapprove, decline, merge, edit, checkout, open, create)`,
        2,
      );
  }
}
