# bb

Bitbucket Cloud CLI in Bun/TypeScript: auth, repositories, pull requests, pipelines, issues and raw API access.

## Install

```powershell
# from GitHub Packages (add //npm.pkg.github.com/:_authToken=<token> with read:packages to ~/.npmrc)
npm install -g @ipiyushsonar/bb --registry=https://npm.pkg.github.com
```

For local development:

```powershell
bun install
bun run build        # bundles src/bb.ts to dist/bb.js (Node-compatible, used by the npm bin)
bun test             # unit tests
bun run typecheck    # tsc --noEmit
```

`package.json` exposes the `bb` command from `dist/bb.js`, which runs on Node 18 or newer. You can also run the TypeScript entry point directly with `bun src/bb.ts` without building.

## Auth

Credentials come from `BITBUCKET_EMAIL` / `BITBUCKET_TOKEN` in the environment, falling back to `~/.agents/atlassian.env`. The repository defaults to the `origin` remote (`ssh` or `https` Bitbucket URL); pass `--repo WORKSPACE/REPO` to override.

```powershell
bb auth status [--json]        # user, uuid, token scopes
```

## Repositories

```powershell
bb repo [view [WORKSPACE/REPO]] [--json]
bb repo list [--workspace WS] [--limit N] [--json]
bb repo clone WORKSPACE/REPO [DIR] [--https] [--dry-run]
```

## Pull requests

```powershell
bb pr list [--state OPEN|MERGED|DECLINED|ALL] [--limit N] [--mine] [--reviewing] [--branch B] [--search TEXT] [--json]
bb pr view <id> [--json]
bb pr diff <id> [--stat]
bb pr checks <id> [--json]
bb pr comments <id> [--json]
bb pr comment <id> -m TEXT [--dry-run] [--yes]
bb pr approve <id> | bb pr unapprove <id> | bb pr decline <id> [--dry-run] [--yes]
bb pr merge <id> [--strategy merge_commit|squash|fast_forward] [--close-source] [--message TEXT] [--dry-run] [--yes]
bb pr edit <id> [--title TITLE] [--description TEXT | --body-file FILE] [--dest BRANCH] [--dry-run] [--yes]
bb pr checkout <id>
bb pr open <id>
bb pr create --title TITLE [--dest BRANCH] [--source BRANCH] [--description TEXT | --body-file FILE] [--close-source] [--dry-run] [--yes]
```

`--dest` defaults to the repository's main branch, and `create` prints `source -> dest` before sending anything. `--branch` filters by source branch (use it to find an open PR for the current branch), and `--body-file` reads the PR description from a file. `diff` renders through `delta` when available on a TTY. List, comments, checks, diffstat and pipeline steps all read every page.

## Pipelines

```powershell
bb pipeline list [--limit N] [--branch B] [--status S] [--json]
bb pipeline view <uuid|build> [--json]
bb pipeline steps <uuid|build> [--json]
bb pipeline logs <uuid|build> [--step N|uuid] [--tail N | --head N]
bb pipeline run --branch B [--pattern P] [--var KEY=VALUE ...] [--dry-run] [--yes]
bb pipeline rerun <uuid|build> [--dry-run] [--yes]
bb pipeline stop <uuid|build> [--dry-run] [--yes]
```

`<uuid|build>` accepts a pipeline UUID (`{...}`) or the numeric build number from `list`. `logs` prints all step logs unless `--step` selects one (1-based index or step UUID), and `--tail`/`--head` limit it to the last or first N lines. `run` triggers the default pipeline for the branch; `--pattern` selects a custom pipeline, and `--var` is repeatable. `rerun` triggers the same target again (Bitbucket Cloud has no dedicated rerun endpoint).

## Issues

```powershell
bb issue list [--state S] [--limit N] [--json]
bb issue view <id> [--json]
bb issue create --title T [--content C] [--kind bug|enhancement|proposal|task|question] [--dry-run] [--yes]
bb issue comment <id> -m TEXT [--dry-run] [--yes]
bb issue close <id> [--dry-run] [--yes]
```

Issues must be enabled on the repository; Bitbucket has deprecated the Cloud issues API (`CHANGE-3071`, HTTP 410), so these commands return that API error on current workspaces.

## Raw API

```powershell
bb api <path> [--method METHOD] [-f key=value ...] [-F key=json ...] [-H 'Name: value' ...] [--paginate] [--include]
```

`<path>` is relative to `https://api.bitbucket.org/2.0/` (or a full URL). `-f` sends string fields, `-F` parses the value as JSON (`-F key=@file` reads a file as a string), `-H` adds a request header (repeatable), dots create nested objects (`-f content.raw=hello -F parent.id=123`), `--paginate` follows `.next` links and prints the merged `values` array, and `--include` prints the HTTP status first.

```powershell
bb api user
bb api "repositories/acme/widget?fields=name,mainbranch.name"
bb api --paginate "repositories/acme/widget/pullrequests?state=OPEN"
```

## Shell completions

```powershell
bb completion powershell | Out-String | Invoke-Expression   # or save it and dot-source from $PROFILE
bb completion bash > ~/.local/share/bash-completion/completions/bb
```

## Write safety

Every write action (`create`, `comment`, `approve`, `unapprove`, `decline`, `merge`, `pipeline run`, `pipeline stop`, `issue create`, `issue comment`, `issue close`) prints or prompts for confirmation, refuses to run non-interactively without `--yes`, and supports `--dry-run` to print the method, URL and JSON body without sending it.
