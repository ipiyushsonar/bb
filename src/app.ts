// bb - Bitbucket Cloud command line interface: dispatch and help.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CliError } from "./lib/cli.ts";
import { runApi } from "./commands/api.ts";
import { runAuth } from "./commands/auth.ts";
import { runCompletion } from "./commands/completion.ts";
import { runIssue } from "./commands/issue.ts";
import { runPipeline } from "./commands/pipeline.ts";
import { runPr } from "./commands/pr.ts";
import { runRepo } from "./commands/repo.ts";

const pkg = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"),
) as { version?: string };

export const VERSION = pkg.version ?? "0.0.0";

export function usage(): string {
  return `bb - Bitbucket Cloud CLI

Usage:
  bb auth status [--json]
  bb api <path> [--method METHOD] [-f key=value ...] [-F key=json ...] [-H 'Name: value' ...] [--paginate] [--include]

  bb repo [view [WORKSPACE/REPO]] [--json]
  bb repo list [--workspace WS] [--limit N] [--json]
  bb repo clone WORKSPACE/REPO [DIR] [--https] [--dry-run]

  bb pr list | view | diff | checks | comments | comment | approve | unapprove |
        decline | merge | checkout | open | create   (see 'bb pr --help')

  bb pipeline list [--limit N] [--branch B] [--status S] [--json]
  bb pipeline view | steps | logs <uuid|build> [--step N|uuid] [--tail N | --head N]
  bb pipeline run --branch B [--pattern P] [--var KEY=VALUE ...] [--dry-run] [--yes]
  bb pipeline rerun <uuid|build> [--dry-run] [--yes]
  bb pipeline stop <uuid|build> [--dry-run] [--yes]

  bb issue list [--state S] [--limit N] [--json]
  bb issue view <id> [--json]
  bb issue create --title T [--content C] [--kind KIND] [--dry-run] [--yes]
  bb issue comment <id> -m TEXT [--dry-run] [--yes]
  bb issue close <id> [--dry-run] [--yes]

  bb completion powershell|bash
  bb --help | --version

Run 'bb <group> --help' for the commands in a group.

Credentials come from BITBUCKET_EMAIL / BITBUCKET_TOKEN, falling back to
~/.agents/atlassian.env. Repositories default to the Bitbucket origin remote.
Write actions confirm first and refuse non-interactive runs without --yes;
--dry-run prints the request without sending it.`;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    console.log(usage());
    return 0;
  }
  if (cmd === "-v" || cmd === "--version") {
    console.log(`bb ${VERSION}`);
    return 0;
  }
  switch (cmd) {
    case "pr": return await runPr(rest);
    case "repo": return await runRepo(rest);
    case "pipeline": return await runPipeline(rest);
    case "issue": return await runIssue(rest);
    case "auth": return await runAuth(rest);
    case "api": return await runApi(rest);
    case "completion": return await runCompletion(rest);
    default:
      throw new CliError(`unknown command '${cmd}' (see 'bb --help')`, 2);
  }
}
