// bb auth: who am I and what can this token do.

import { API, jsonFrom, requestAbs } from "../lib/bitbucket.ts";
import { bool, CliError, parseOptions } from "../lib/cli.ts";

const AUTH_USAGE = `Usage: bb auth status [--json]

Shows the authenticated Bitbucket user and the token's scopes.`;

export async function runAuth(argv: string[]): Promise<number> {
  let rest = argv;
  if (rest[0] === "status" || rest[0] === "whoami") rest = rest.slice(1);
  else if (rest[0] && !rest[0].startsWith("-")) {
    throw new CliError(`unknown auth subcommand '${rest[0]}' (use status)`, 2);
  }
  if (rest.includes("-h") || rest.includes("--help")) {
    console.log(AUTH_USAGE);
    return 0;
  }

  const { opts } = parseOptions(rest, { "--json": { key: "json" } });
  const res = await requestAbs(`${API}/user`);
  const scopes = (res.headers.get("x-oauth-scopes") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const user = await jsonFrom<{ display_name?: string; username?: string; uuid?: string; account_id?: string }>(res);

  if (bool(opts, "json")) {
    console.log(JSON.stringify({ user, scopes }, null, 2));
    return 0;
  }
  console.log(`User:     ${user.display_name ?? ""}${user.username ? ` (@${user.username})` : ""}`);
  console.log(`UUID:     ${user.uuid ?? ""}`);
  if (user.account_id) console.log(`Account:  ${user.account_id}`);
  console.log(`Scopes:   ${scopes.length ? scopes.join(", ") : "(none reported)"}`);
  return 0;
}
