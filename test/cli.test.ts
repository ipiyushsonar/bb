import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { main } from "../src/app.ts";
import { completionScript } from "../src/commands/completion.ts";
import { CliError } from "../src/lib/cli.ts";

type Handler = { method?: string; url: string | RegExp; respond: (url: string, init: RequestInit) => Response };
type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

const calls: Call[] = [];
let handlers: Handler[] = [];
const realFetch = globalThis.fetch;
const savedEnv = { email: process.env.BITBUCKET_EMAIL, token: process.env.BITBUCKET_TOKEN };
let logs: string[] = [];
let logSpy: any;
let errSpy: any;

const json = (data: unknown, init: { status?: number; headers?: Record<string, string> } = {}) =>
  new Response(JSON.stringify(data), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });

const exact = (url: string) => new RegExp("^" + url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$");
const output = () => logs.join("\n");
const jsonOutput = () => JSON.parse(output());

beforeEach(() => {
  calls.length = 0;
  handlers = [];
  logs = [];
  process.env.BITBUCKET_EMAIL = "user@example.com";
  process.env.BITBUCKET_TOKEN = "token";
  logSpy = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
  errSpy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init.method ?? "GET").toUpperCase();
    calls.push({
      url,
      method,
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof init.body === "string" ? init.body : undefined,
    });
    const hit = handlers.find(
      (h) => (!h.method || h.method === method) && (typeof h.url === "string" ? h.url === url : h.url.test(url)),
    );
    if (!hit) throw new Error(`unexpected fetch ${method} ${url}`);
    return hit.respond(url, init);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  logSpy?.mockRestore();
  errSpy?.mockRestore();
  if (savedEnv.email === undefined) delete process.env.BITBUCKET_EMAIL;
  else process.env.BITBUCKET_EMAIL = savedEnv.email;
  if (savedEnv.token === undefined) delete process.env.BITBUCKET_TOKEN;
  else process.env.BITBUCKET_TOKEN = savedEnv.token;
});

describe("auth", () => {
  test("status reports user and scopes with basic auth", async () => {
    handlers.push({
      url: "https://api.bitbucket.org/2.0/user",
      respond: () =>
        json(
          { display_name: "Test User", username: "tester", uuid: "u1", account_id: "a1" },
          { headers: { "x-oauth-scopes": "read:pullrequest:bitbucket, write:pullrequest:bitbucket" } },
        ),
    });
    expect(await main(["auth", "status", "--json"])).toBe(0);
    const parsed = jsonOutput();
    expect(parsed.user.username).toBe("tester");
    expect(parsed.scopes).toEqual(["read:pullrequest:bitbucket", "write:pullrequest:bitbucket"]);
    expect(calls[0].headers.Authorization).toBe(
      "Basic " + Buffer.from("user@example.com:token").toString("base64"),
    );
  });
});

describe("api", () => {
  test("sends nested dotted fields and prints JSON", async () => {
    handlers.push({
      method: "POST",
      url: "https://api.bitbucket.org/2.0/repositories/acme/widget/pullrequests/1/comments",
      respond: () => json({ id: 9 }),
    });
    expect(
      await main([
        "api",
        "-X",
        "POST",
        "-f",
        "content.raw=hello",
        "-F",
        "parent.id=123",
        "repositories/acme/widget/pullrequests/1/comments",
      ]),
    ).toBe(0);
    expect(JSON.parse(calls[0].body!)).toEqual({ content: { raw: "hello" }, parent: { id: 123 } });
    expect(jsonOutput()).toEqual({ id: 9 });
  });

  test("--paginate merges values across next links", async () => {
    const base = "https://api.bitbucket.org/2.0/repositories/acme/widget/pullrequests";
    handlers.push({ url: base, respond: () => json({ values: [{ id: 1 }], next: `${base}?page=2` }) });
    handlers.push({ url: `${base}?page=2`, respond: () => json({ values: [{ id: 2 }] }) });
    expect(await main(["api", "-p", "repositories/acme/widget/pullrequests"])).toBe(0);
    expect(jsonOutput()).toEqual([{ id: 1 }, { id: 2 }]);
    expect(calls).toHaveLength(2);
  });
});

describe("pr", () => {
  test("list puts state and branch into the q filter", async () => {
    handlers.push({
      method: "GET",
      url: /^https:\/\/api\.bitbucket\.org\/2\.0\/repositories\/acme\/widget\/pullrequests\?/,
      respond: () =>
        json({
          values: [
            {
              id: 7,
              state: "OPEN",
              title: "Fix it",
              author: { display_name: "A" },
              source: { branch: { name: "feat/x" } },
              destination: { branch: { name: "main" } },
              updated_on: "2026-12-18T00:00:00+00:00",
              links: { html: { href: "https://bitbucket.org/acme/widget/pull-requests/7" } },
            },
          ],
        }),
    });
    expect(await main(["pr", "list", "--branch", "feat/x", "--limit", "2", "--repo", "acme/widget"])).toBe(0);
    const decoded = decodeURIComponent(calls[0].url);
    expect(decoded).toContain('q=state="OPEN" AND source.branch.name="feat/x"');
    expect(decoded).toContain("pagelen=2&page=1");
    expect(output()).toContain("Fix it");
  });

  test("checks reads every page", async () => {
    const base = "https://api.bitbucket.org/2.0/repositories/acme/widget/pullrequests/5/statuses";
    const page1 = Array.from({ length: 50 }, (_, i) => ({ key: `k${i}`, state: "SUCCESSFUL", name: `n${i}`, url: `u${i}` }));
    handlers.push({ url: exact(`${base}?pagelen=50&page=1`), respond: () => json({ values: page1 }) });
    handlers.push({
      url: exact(`${base}?pagelen=50&page=2`),
      respond: () => json({ values: [{ key: "last", state: "FAILED", name: "last", url: "u" }] }),
    });
    expect(await main(["pr", "checks", "5", "--repo", "acme/widget", "--json"])).toBe(0);
    expect(jsonOutput()).toHaveLength(51);
    expect(calls).toHaveLength(2);
  });

  test("create --dry-run prints the request without fetching", async () => {
    expect(
      await main([
        "pr",
        "create",
        "--title",
        "Fix bug",
        "--source",
        "feat/x",
        "--dest",
        "main",
        "--description",
        "Body",
        "--repo",
        "acme/widget",
        "--dry-run",
      ]),
    ).toBe(0);
    expect(calls).toHaveLength(0);
    const payload = jsonOutput();
    expect(payload.method).toBe("POST");
    expect(payload.body).toMatchObject({
      title: "Fix bug",
      description: "Body",
      source: { branch: { name: "feat/x" } },
      destination: { branch: { name: "main" } },
    });
  });

  test("comment --dry-run prints the body without fetching", async () => {
    expect(await main(["pr", "comment", "3", "--repo", "acme/widget", "-m", "hello", "--dry-run"])).toBe(0);
    expect(jsonOutput().body).toEqual({ content: { raw: "hello" } });
    expect(calls).toHaveLength(0);
  });

  test("writes refuse non-interactive runs without --yes", async () => {
    await expect(main(["pr", "approve", "1", "--repo", "acme/widget"])).rejects.toThrow(
      "refusing to run non-interactively without --yes",
    );
    await expect(main(["pipeline", "run", "--branch", "main", "--repo", "acme/widget"])).rejects.toThrow(
      "refusing to run non-interactively without --yes",
    );
    expect(calls).toHaveLength(0);
  });
});

describe("repo and completion", () => {
  test("repo view prints repository details", async () => {
    handlers.push({
      url: "https://api.bitbucket.org/2.0/repositories/acme/widget",
      respond: () =>
        json({
          name: "widget",
          full_name: "acme/widget",
          is_private: true,
          mainbranch: { name: "main" },
          updated_on: "2026-12-18T00:00:00+00:00",
          links: { html: { href: "https://bitbucket.org/acme/widget" } },
        }),
    });
    expect(await main(["repo", "view", "acme/widget"])).toBe(0);
    expect(output()).toContain("Full name:    acme/widget");
    expect(output()).toContain("Main branch:  main");
  });

  test("completion prints powershell and bash scripts", async () => {
    expect(completionScript("powershell")).toContain("Register-ArgumentCompleter -Native -CommandName bb");
    expect(completionScript("bash")).toContain("complete -F _bb_completions bb");
    expect(await main(["completion", "powershell"])).toBe(0);
    expect(output()).toContain("Register-ArgumentCompleter");
  });

  test("unknown commands are usage errors", async () => {
    try {
      await main(["nope"]);
      throw new Error("expected CliError");
    } catch (err) {
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).code).toBe(2);
    }
  });
});
