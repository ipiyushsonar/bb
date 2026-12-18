// Bitbucket Cloud REST client, auth and repo helpers.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { CliError } from "./cli.ts";

export const API = "https://api.bitbucket.org/2.0";

export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/.exec(raw);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

function credentials(): { email: string; token: string } {
  let email = process.env.BITBUCKET_EMAIL ?? "";
  let token = process.env.BITBUCKET_TOKEN ?? "";
  if (!email || !token) {
    const file = join(homedir(), ".agents", "atlassian.env");
    if (existsSync(file)) {
      const env = parseEnvFile(readFileSync(file, "utf8"));
      if (!email) email = env.BITBUCKET_EMAIL ?? "";
      if (!token) token = env.BITBUCKET_TOKEN ?? "";
    }
  }
  if (!email || !token) {
    throw new CliError("missing BITBUCKET_EMAIL/BITBUCKET_TOKEN (set env vars or ~/.agents/atlassian.env)");
  }
  return { email, token };
}

export function authHeaders(accept = "application/json"): Record<string, string> {
  const { email, token } = credentials();
  return {
    Authorization: "Basic " + Buffer.from(`${email}:${token}`).toString("base64"),
    Accept: accept,
  };
}

/** Turn a relative API path (or full URL) into an absolute API URL. */
export function apiUrl(path: string): string {
  const p = path.trim();
  if (/^https?:\/\//i.test(p)) return p;
  return `${API}/${p.replace(/^\/+/, "").replace(/^2\.0\//, "")}`;
}

export async function requestAbs(
  url: string,
  opts: { method?: string; body?: unknown; accept?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  const { method = "GET", body, accept = "application/json", headers: extra } = opts;
  const headers: Record<string, string> = { ...authHeaders(accept), ...(extra ?? {}) };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let detail = text.trim();
    try {
      const j = JSON.parse(text);
      detail = j.error?.message ?? detail;
    } catch {}
    throw new CliError(`API ${method} ${url} failed (${res.status})${detail ? `: ${detail}` : ""}`);
  }
  return res;
}

export async function jsonFrom<T = any>(res: Response): Promise<T> {
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export async function request(
  repo: string,
  path: string,
  opts: { method?: string; body?: unknown; accept?: string } = {},
): Promise<Response> {
  const url = `${API}/repositories/${repo}${path.startsWith("?") ? "" : "/"}${path}`;
  return requestAbs(url, opts);
}

export async function apiJson<T = any>(
  repo: string,
  path: string,
  opts: { method?: string; body?: unknown } = {},
): Promise<T> {
  return jsonFrom<T>(await request(repo, path, opts));
}

export async function apiJsonAt<T = any>(
  pathOrUrl: string,
  opts: { method?: string; body?: unknown; accept?: string } = {},
): Promise<T> {
  return jsonFrom<T>(await requestAbs(apiUrl(pathOrUrl), opts));
}

export async function paginatedRepo(repo: string, pathWithQuery: string, limit: number): Promise<any[]> {
  const pageSize = Math.min(50, limit);
  const out: any[] = [];
  for (let page = 1; out.length < limit; page++) {
    const sep = pathWithQuery.includes("?") ? "&" : "?";
    const res = await apiJson(repo, `${pathWithQuery}${sep}pagelen=${pageSize}&page=${page}`);
    const values = (res.values ?? []) as any[];
    out.push(...values);
    if (values.length < pageSize) break;
  }
  return out.slice(0, limit);
}

export async function paginatedUrl(pathWithQuery: string, limit: number): Promise<any[]> {
  const pageSize = Math.min(50, limit);
  const base = apiUrl(pathWithQuery);
  const out: any[] = [];
  for (let page = 1; out.length < limit; page++) {
    const sep = base.includes("?") ? "&" : "?";
    const res = await apiJsonAt<any>(`${base}${sep}pagelen=${pageSize}&page=${page}`);
    const values = (res.values ?? []) as any[];
    out.push(...values);
    if (values.length < pageSize) break;
  }
  return out.slice(0, limit);
}

export async function paginateAllRepo(repo: string, pathWithQuery: string, pageSize = 50): Promise<any[]> {
  const out: any[] = [];
  for (let page = 1; ; page++) {
    const sep = pathWithQuery.includes("?") ? "&" : "?";
    const res = await apiJson(repo, `${pathWithQuery}${sep}pagelen=${pageSize}&page=${page}`);
    const values = (res.values ?? []) as any[];
    out.push(...values);
    if (values.length < pageSize) break;
  }
  return out;
}

export function repoFromRemote(url: string): string | null {
  const m = /bitbucket\.org[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

export function escapeQuery(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function git(args: string[], allowFail = false): { ok: boolean; out: string; err: string } {
  const r = spawnSync("git", args, { encoding: "utf8" });
  const out = (r.stdout ?? "").trim();
  const err = (r.stderr ?? "").trim();
  if (r.status !== 0 && !allowFail) throw new CliError(err || `git ${args.join(" ")} failed`);
  return { ok: r.status === 0, out, err };
}

export function repoSlug(override?: string): string {
  if (override) {
    if (!/^[^/\s]+\/[^/\s]+$/.test(override)) {
      throw new CliError(`--repo must be WORKSPACE/REPO (got '${override}')`, 2);
    }
    return override;
  }
  const r = git(["remote", "get-url", "origin"], true);
  if (!r.ok || !r.out) throw new CliError("no git origin remote found (use --repo WORKSPACE/REPO)");
  const slug = repoFromRemote(r.out);
  if (!slug) throw new CliError(`origin is not a Bitbucket remote: ${r.out}`);
  return slug;
}

export function repoSlugOrOrigin(arg?: string): string {
  if (!arg) return repoSlug();
  if (!/^[^/\s]+\/[^/\s]+$/.test(arg)) throw new CliError(`expected WORKSPACE/REPO (got '${arg}')`, 2);
  return arg;
}

export async function getUser(): Promise<{ uuid: string; display_name?: string; username?: string }> {
  return apiJsonAt("user");
}

export async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) throw new CliError("refusing to run non-interactively without --yes", 2);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^(y|yes)$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

export async function confirmOrYes(question: string, yes: boolean): Promise<void> {
  if (yes) return;
  if (!(await confirm(question))) throw new CliError("aborted");
}

export function dryRun(method: string, repo: string, path: string, body?: unknown): void {
  const payload: Record<string, unknown> = {
    method,
    url: `${API}/repositories/${repo}/${path.replace(/^\/+/, "")}`,
  };
  if (body !== undefined) payload.body = body;
  console.log(JSON.stringify(payload, null, 2));
}
