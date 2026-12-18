// bb issue: Bitbucket Cloud issue tracker (when enabled on the repository).

import { apiJson, confirmOrYes, dryRun, escapeQuery, paginatedRepo, repoSlug } from "../lib/bitbucket.ts";
import {
  bool,
  CliError,
  formatTable,
  parseOptions,
  parsePositiveInt,
  requireNumericId,
  str,
  utcDate,
} from "../lib/cli.ts";

const ISSUE_USAGE = `Usage: bb issue <command>

Commands:
  list    [--state S] [--limit N] [--json] [--repo WS/REPO]
  view    <id> [--json] [--repo WS/REPO]
  create  --title T [--content C] [--kind KIND] [--dry-run] [--yes] [--repo WS/REPO]
  comment <id> (-m TEXT | --message TEXT) [--dry-run] [--yes] [--repo WS/REPO]
  close   <id> [--dry-run] [--yes] [--repo WS/REPO]

Kinds: bug, enhancement, proposal, task, question.`;

export const ISSUE_KINDS = ["bug", "enhancement", "proposal", "task", "question"];

export function issueQuery(state?: string): string {
  return state ? `state="${escapeQuery(state)}"` : "";
}

async function cmdIssueList(argv: string[]): Promise<void> {
  const { opts } = parseOptions(argv, {
    "--state": { key: "state", takesValue: true },
    "--limit": { key: "limit", takesValue: true },
    "--json": { key: "json" },
    "--repo": { key: "repo", takesValue: true },
  });
  const limit = str(opts, "limit") ? parsePositiveInt(str(opts, "limit")!, "--limit") : 20;
  const repo = repoSlug(str(opts, "repo"));
  const q = issueQuery(str(opts, "state"));
  const path = q ? `issues?q=${encodeURIComponent(q)}` : "issues";
  const items = await paginatedRepo(repo, path, limit);
  const rows = items.map((i) => ({
    id: i.id,
    title: i.title ?? "",
    state: i.state ?? "",
    kind: i.kind ?? "",
    priority: i.priority ?? "",
    reporter: i.reporter?.display_name ?? "",
    updated: utcDate(i.updated_on),
    url: i.links?.html?.href ?? "",
  }));

  if (bool(opts, "json")) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (rows.length === 0) {
    console.log(`no issues in ${repo}`);
    return;
  }
  console.log(
    formatTable(
      ["ID", "STATE", "KIND", "PRIORITY", "UPDATED", "REPORTER", "TITLE"],
      rows.map((r) => [String(r.id), r.state, r.kind, r.priority, r.updated, r.reporter, r.title]),
    ),
  );
}

async function cmdIssueView(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--json": { key: "json" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireNumericId(args, "issue");
  const repo = repoSlug(str(opts, "repo"));
  const issue = await apiJson(repo, `issues/${id}`);

  if (bool(opts, "json")) {
    console.log(JSON.stringify(issue, null, 2));
    return;
  }
  console.log(`ID:         ${issue.id}`);
  console.log(`Title:      ${issue.title ?? ""}`);
  console.log(`State:      ${issue.state ?? ""}`);
  console.log(`Kind:       ${issue.kind ?? ""}`);
  console.log(`Priority:   ${issue.priority ?? ""}`);
  console.log(`Reporter:   ${issue.reporter?.display_name ?? ""}`);
  console.log(`Assignee:   ${issue.assignee?.display_name ?? ""}`);
  console.log(`Created:    ${utcDate(issue.created_on)}`);
  console.log(`Updated:    ${utcDate(issue.updated_on)}`);
  console.log(`URL:        ${issue.links?.html?.href ?? ""}`);
  if (issue.content?.raw) console.log(`\n${issue.content.raw}`);
}

async function cmdIssueCreate(argv: string[]): Promise<void> {
  const { opts } = parseOptions(argv, {
    "--title": { key: "title", takesValue: true },
    "--content": { key: "content", takesValue: true },
    "--body": { key: "content", takesValue: true },
    "--kind": { key: "kind", takesValue: true },
    "--dry-run": { key: "dry-run" },
    "--yes": { key: "yes" },
    "--repo": { key: "repo", takesValue: true },
  });
  const title = str(opts, "title");
  if (!title) throw new CliError("--title is required", 2);
  const kind = (str(opts, "kind") ?? "bug").toLowerCase();
  if (!ISSUE_KINDS.includes(kind)) {
    throw new CliError(`--kind must be one of: ${ISSUE_KINDS.join(", ")}`, 2);
  }
  const repo = repoSlug(str(opts, "repo"));
  const body = { title, content: { raw: str(opts, "content") ?? "" }, kind };

  if (bool(opts, "dry-run")) {
    dryRun("POST", repo, "issues", body);
    return;
  }
  await confirmOrYes(`Create issue '${title}' in ${repo}?`, bool(opts, "yes"));
  const created = await apiJson(repo, "issues", { method: "POST", body });
  console.log(`Created issue #${created?.id}: ${created?.links?.html?.href ?? ""}`);
}

async function cmdIssueComment(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--message": { key: "message", takesValue: true },
    "-m": { key: "message", takesValue: true },
    "--body": { key: "body", takesValue: true },
    "--dry-run": { key: "dry-run" },
    "--yes": { key: "yes" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireNumericId(args, "issue");
  const message = str(opts, "message") ?? str(opts, "body");
  if (!message) throw new CliError("--message is required", 2);
  const repo = repoSlug(str(opts, "repo"));
  const body = { content: { raw: message } };
  const path = `issues/${id}/comments`;

  if (bool(opts, "dry-run")) {
    dryRun("POST", repo, path, body);
    return;
  }
  await confirmOrYes(`Comment on issue #${id} in ${repo}?`, bool(opts, "yes"));
  const created = await apiJson(repo, path, { method: "POST", body });
  console.log(`Created comment #${created?.id}`);
}

async function cmdIssueClose(argv: string[]): Promise<void> {
  const { opts, args } = parseOptions(argv, {
    "--dry-run": { key: "dry-run" },
    "--yes": { key: "yes" },
    "--repo": { key: "repo", takesValue: true },
  });
  const id = requireNumericId(args, "issue");
  const repo = repoSlug(str(opts, "repo"));
  const body = { state: "closed" };
  const path = `issues/${id}`;

  if (bool(opts, "dry-run")) {
    dryRun("PUT", repo, path, body);
    return;
  }
  await confirmOrYes(`Close issue #${id} in ${repo}?`, bool(opts, "yes"));
  await apiJson(repo, path, { method: "PUT", body });
  console.log(`Closed issue #${id}`);
}

export async function runIssue(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  if (!sub) {
    console.error(ISSUE_USAGE);
    return 2;
  }
  if (sub === "-h" || sub === "--help" || sub === "help") {
    console.log(ISSUE_USAGE);
    return 0;
  }
  switch (sub) {
    case "list": await cmdIssueList(args); return 0;
    case "view": await cmdIssueView(args); return 0;
    case "create": await cmdIssueCreate(args); return 0;
    case "comment": await cmdIssueComment(args); return 0;
    case "close": await cmdIssueClose(args); return 0;
    default:
      throw new CliError(`unknown issue subcommand '${sub}' (use list, view, create, comment, close)`, 2);
  }
}
