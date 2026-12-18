// bb api: raw authenticated access to the Bitbucket Cloud REST API.

import { readFileSync } from "node:fs";
import { apiUrl, requestAbs } from "../lib/bitbucket.ts";
import { CliError, parseJsonOrString, requireValue, setPath } from "../lib/cli.ts";

const API_USAGE = `Usage: bb api <path> [--method METHOD] [-f key=value ...] [-F key=json ...] [-H 'Name: value' ...] [--paginate] [--include]

<path> is relative to https://api.bitbucket.org/2.0/ or a full URL.
  -X, --method METHOD   HTTP method (default GET)
  -f, --field key=value string field in the JSON body (repeatable)
  -F key=json           JSON-parsed field in the JSON body (repeatable); -F key=@file reads a file as a string
  -H, --header name:val extra request header (repeatable)
  -p, --paginate        follow .next links and print the merged values array
  -i, --include         print the HTTP status line before the body

Dots nest fields: -f content.raw=hello -F parent.id=123 -> {"content":{"raw":"hello"},"parent":{"id":123}}`;

function headerArg(token: string, raw: string): [string, string] {
  const idx = raw.indexOf(":");
  if (idx <= 0) throw new CliError(`expected 'Name: value' for ${token} (got '${raw}')`, 2);
  return [raw.slice(0, idx).trim(), raw.slice(idx + 1).trim()];
}

function apiField(token: string, raw: string, json: boolean): [string, unknown] {
  const idx = raw.indexOf("=");
  if (idx <= 0) throw new CliError(`expected key=value (got '${raw}')`, 2);
  const key = raw.slice(0, idx);
  const value = raw.slice(idx + 1);
  if (json && value.startsWith("@")) {
    const file = value.slice(1);
    try {
      return [key, readFileSync(file, "utf8")];
    } catch {
      throw new CliError(`could not read file for ${token}: ${file}`, 2);
    }
  }
  return [key, json ? parseJsonOrString(value) : value];
}

export async function runApi(argv: string[]): Promise<number> {
  let method = "GET";
  let include = false;
  let paginate = false;
  const fields: [string, unknown][] = [];
  const headers: Record<string, string> = {};
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "-h" || token === "--help") {
      console.log(API_USAGE);
      return 0;
    }
    if (token === "-X" || token === "--method") {
      method = requireValue(token, argv[++i]).toUpperCase();
    } else if (token === "-f" || token === "--field") {
      fields.push(apiField(token, requireValue(token, argv[++i]), false));
    } else if (token === "-F") {
      fields.push(apiField(token, requireValue(token, argv[++i]), true));
    } else if (token === "-H" || token === "--header") {
      const [name, value] = headerArg(token, requireValue(token, argv[++i]));
      headers[name] = value;
    } else if (token === "-p" || token === "--paginate") {
      paginate = true;
    } else if (token === "-i" || token === "--include") {
      include = true;
    } else if (token.startsWith("-") && token !== "-") {
      throw new CliError(`unknown option '${token}' (see 'bb --help')`, 2);
    } else {
      positionals.push(token);
    }
  }

  if (positionals.length !== 1) {
    throw new CliError("usage: bb api <path> [--method METHOD] [-f key=value ...] [-F key=json ...] [-H 'Name: value' ...] [--paginate]", 2);
  }
  let body: Record<string, unknown> | undefined;
  if (fields.length) {
    body = {};
    for (const [key, value] of fields) setPath(body, key, value);
  }
  const res = await requestAbs(apiUrl(positionals[0]), { method, body, headers });
  if (include) console.log(`HTTP ${res.status} ${res.statusText}`);
  const text = await res.text();
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("json") && text) {
    const parsed = JSON.parse(text);
    if (paginate && parsed && Array.isArray(parsed.values)) {
      const all: unknown[] = [...parsed.values];
      let next: string | null | undefined = parsed.next;
      for (let page = 0; next && page < 1000; page++) {
        const r = await requestAbs(apiUrl(next), { headers });
        const j = JSON.parse(await r.text());
        all.push(...(Array.isArray(j.values) ? j.values : []));
        next = j.next;
      }
      console.log(JSON.stringify(all, null, 2));
    } else {
      console.log(JSON.stringify(parsed, null, 2));
    }
  } else {
    process.stdout.write(text && !text.endsWith("\n") ? `${text}\n` : text);
  }
  return 0;
}
