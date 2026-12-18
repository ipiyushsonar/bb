// bb completion: print shell completion scripts.

import { CliError } from "../lib/cli.ts";

const POWERSHELL = `Register-ArgumentCompleter -Native -CommandName bb -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $words = @($commandAst.CommandElements | ForEach-Object { $_.Extent.Text })
    $commands = @('auth', 'api', 'repo', 'pr', 'pipeline', 'issue', 'completion', '--help', '--version')
    $subs = @{
        auth       = @('status', 'whoami', '--json', '--help')
        repo       = @('view', 'list', 'clone', '--json', '--limit', '--workspace', '--https', '--dry-run', '--help')
        pr         = @('list', 'view', 'diff', 'checks', 'comments', 'comment', 'approve', 'unapprove', 'decline', 'merge', 'edit', 'checkout', 'open', 'create', '--state', '--limit', '--mine', '--reviewing', '--branch', '--search', '--json', '--repo', '--stat', '--message', '--dry-run', '--yes', '--strategy', '--close-source', '--source', '--dest', '--description', '--body-file', '--title', '--help')
        pipeline   = @('list', 'view', 'steps', 'logs', 'run', 'rerun', 'stop', '--limit', '--branch', '--status', '--json', '--repo', '--step', '--tail', '--head', '--pattern', '--var', '--dry-run', '--yes', '--help')
        api        = @('-X', '--method', '-f', '--field', '-F', '-H', '--header', '-p', '--paginate', '-i', '--include', '--help')
        issue      = @('list', 'view', 'create', 'comment', 'close', '--state', '--limit', '--json', '--repo', '--title', '--content', '--kind', '--message', '--dry-run', '--yes', '--help')
        completion = @('powershell', 'bash')
    }
    $pos = @($words | Select-Object -Skip 1 | Where-Object { $_ -notlike '-*' })
    $candidates = if ($pos.Count -eq 0) { $commands } elseif ($pos.Count -eq 1) { @($commands) + $subs[$pos[0]] } else { $subs[$pos[0]] }
    $candidates | Where-Object { $_ -like "$wordToComplete*" } | Sort-Object -Unique | ForEach-Object {
        [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
    }
}`;

const BASH = `_bb_completions() {
    local cur="\${COMP_WORDS[COMP_CWORD]}"
    local commands="auth api repo pr pipeline issue completion --help --version"
    local subs=""
    if [[ \${COMP_CWORD} -eq 1 ]]; then
        COMPREPLY=( $(compgen -W "\${commands}" -- "\${cur}") )
        return 0
    fi
    case "\${COMP_WORDS[1]}" in
        auth)      subs="status whoami --json --help" ;;
        repo)      subs="view list clone --json --limit --workspace --https --dry-run --help" ;;
        pr)        subs="list view diff checks comments comment approve unapprove decline merge edit checkout open create --state --limit --mine --reviewing --branch --search --json --repo --stat --message --dry-run --yes --strategy --close-source --source --dest --description --body-file --title --help" ;;
        pipeline)  subs="list view steps logs run rerun stop --limit --branch --status --json --repo --step --tail --head --pattern --var --dry-run --yes --help" ;;
        api)       subs="-X --method -f --field -F -H --header -p --paginate -i --include --help" ;;
        issue)     subs="list view create comment close --state --limit --json --repo --title --content --kind --message --dry-run --yes --help" ;;
        completion) subs="powershell bash" ;;
        *)         subs="\${commands}" ;;
    esac
    COMPREPLY=( $(compgen -W "\${subs}" -- "\${cur}") )
}
complete -F _bb_completions bb`;

export function completionScript(shell: string): string | null {
  if (shell === "powershell" || shell === "pwsh") return POWERSHELL;
  if (shell === "bash" || shell === "sh") return BASH;
  return null;
}

export async function runCompletion(argv: string[]): Promise<number> {
  const [shell, ...rest] = argv;
  if (!shell || shell === "-h" || shell === "--help" || shell === "help") {
    console.log("Usage: bb completion <powershell|bash>");
    return shell ? 0 : 2;
  }
  if (rest.length) throw new CliError(`unexpected argument '${rest[0]}'`, 2);
  const script = completionScript(shell);
  if (!script) throw new CliError(`unknown shell '${shell}' (use powershell or bash)`, 2);
  console.log(script);
  return 0;
}
