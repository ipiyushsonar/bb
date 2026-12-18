import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, VERSION } from "../src/app.ts";
import { completionScript } from "../src/commands/completion.ts";
import { CliError } from "../src/lib/cli.ts";

type Handler = { method?: string; url: string | RegExp; respond: (url: string, init: RequestInit) => Response };
type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

const calls: Call[] = [];
let handlers: Handler[] = [];
const realFetch = globalThis.fetch;
const savedEnv = { email: process.env.BITBUCKET_EMAIL, token: process.env.BITBUCKET_TOKEN };
let logs: string[] = [];
let writes: string[] = [];
let logSpy: any;
let errSpy: any;
let writeSpy: any;

const json = (data: unknown, init: { status?: number; headers?: Record<string, string> } = {}) =>
  new Response(JSON.stringify(data), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });

const exact = (url: string) => new RegExp("^" + url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$");
const output = () => logs.join("\n");
const written = () => writes.join("");
const jsonOutput = () => JSON.parse(output());

beforeEach(() => {
  calls.length = 0;
  handlers = [];
  logs = [];
  writes = [];
  process.env.BITBUCKET_EMAIL = "user@example.com";
  process.env.BITBUCKET_TOKEN = "token";
  logSpy = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
  errSpy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
  writeSpy = spyOn(process.stdout, "write").mockImplementation((chunk: any) => {
    writes.push(String(chunk));
    return true;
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
  writeSpy?.mockRestore();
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

describe("pr edit, api headers/file and pagination", () => {
  test("pr edit --dry-run prints the update body", async () => {
    expect(
      await main(["pr", "edit", "4", "--repo", "acme/widget", "--title", "New title", "--dest", "develop", "--dry-run"]),
    ).toBe(0);
    const payload = jsonOutput();
    expect(payload.method).toBe("PUT");
    expect(payload.url).toContain("/repositories/acme/widget/pullrequests/4");
    expect(payload.body).toEqual({ title: "New title", destination: { branch: { name: "develop" } } });
    expect(calls).toHaveLength(0);
  });

  test("api sends custom headers with -H", async () => {
    handlers.push({ url: "https://api.bitbucket.org/2.0/user", respond: () => json({ username: "x" }) });
    expect(await main(["api", "-H", "Accept: application/vnd.example+json", "--header", "X-Test: 1", "user"])).toBe(0);
    expect(calls[0].headers.Accept).toBe("application/vnd.example+json");
    expect(calls[0].headers["X-Test"]).toBe("1");
  });

  test("api -F key=@file reads a file as a string", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bb-test-"));
    const file = join(dir, "body.md");
    writeFileSync(file, "## Body\nfrom file");
    handlers.push({
      method: "POST",
      url: "https://api.bitbucket.org/2.0/repositories/acme/widget/pullrequests/2/comments",
      respond: () => json({ id: 1 }),
    });
    try {
      expect(
        await main(["api", "-X", "POST", "-F", `content.raw=@${file}`, "repositories/acme/widget/pullrequests/2/comments"]),
      ).toBe(0);
      expect(JSON.parse(calls[0].body!)).toEqual({ content: { raw: "## Body\nfrom file" } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("repo list paginates beyond one page", async () => {
    const page1 = Array.from({ length: 50 }, (_, i) => ({
      full_name: `acme/r${i}`,
      is_private: false,
      updated_on: "2026-12-18T00:00:00+00:00",
      links: { html: { href: `u${i}` } },
    }));
    handlers.push({
      url: /^https:\/\/api\.bitbucket\.org\/2\.0\/repositories\/acme\?.*page=1$/,
      respond: () => json({ values: page1 }),
    });
    handlers.push({
      url: /^https:\/\/api\.bitbucket\.org\/2\.0\/repositories\/acme\?.*page=2$/,
      respond: () =>
        json({
          values: [
            { full_name: "acme/last", is_private: true, updated_on: "2026-12-18T00:00:00+00:00", links: { html: { href: "ulast" } } },
          ],
        }),
    });
    expect(await main(["repo", "list", "--workspace", "acme", "--limit", "51", "--json"])).toBe(0);
    expect(jsonOutput()).toHaveLength(51);
    expect(calls).toHaveLength(2);
  });
});

describe("pipeline extras and issue dry-runs", () => {
  test("pipeline run dry-run prints the trigger body", async () => {
    expect(
      await main(["pipeline", "run", "--branch", "develop", "--var", "A=1", "--var", "B=two", "--dry-run", "--repo", "acme/widget"]),
    ).toBe(0);
    const payload = jsonOutput();
    expect(payload.body.target).toEqual({ type: "pipeline_ref_target", ref_type: "branch", ref_name: "develop" });
    expect(payload.body.variables).toEqual([
      { key: "A", value: "1", secured: false },
      { key: "B", value: "two", secured: false },
    ]);
    expect(calls).toHaveLength(0);
  });

  test("pipeline stop dry-run resolves the pipeline and refuses without --yes", async () => {
    handlers.push({
      url: "https://api.bitbucket.org/2.0/repositories/acme/widget/pipelines/%7Bu1%7D",
      respond: () => json({ uuid: "{u1}", build_number: 9, target: { ref_name: "main" } }),
    });
    expect(await main(["pipeline", "stop", "{u1}", "--dry-run", "--repo", "acme/widget"])).toBe(0);
    const payload = jsonOutput();
    expect(payload.method).toBe("POST");
    expect(payload.url).toContain("/pipelines/%7Bu1%7D/stopPipeline");
    logs = [];
    await expect(main(["pipeline", "stop", "{u1}", "--repo", "acme/widget"])).rejects.toThrow(
      "refusing to run non-interactively without --yes",
    );
    expect(calls).toHaveLength(2);
  });

  test("pipeline rerun dry-run reuses the target and selector", async () => {
    handlers.push({
      url: "https://api.bitbucket.org/2.0/repositories/acme/widget/pipelines/%7Bu1%7D",
      respond: () =>
        json({
          uuid: "{u1}",
          build_number: 12,
          target: { type: "pipeline_ref_target", ref_type: "branch", ref_name: "develop", selector: { type: "custom", pattern: "nightly" } },
        }),
    });
    expect(await main(["pipeline", "rerun", "{u1}", "--dry-run", "--repo", "acme/widget"])).toBe(0);
    const payload = jsonOutput();
    expect(payload.method).toBe("POST");
    expect(payload.url).toBe("https://api.bitbucket.org/2.0/repositories/acme/widget/pipelines");
    expect(payload.body.target).toEqual({
      type: "pipeline_ref_target",
      ref_type: "branch",
      ref_name: "develop",
      selector: { type: "custom", pattern: "nightly" },
    });
    expect(calls).toHaveLength(1);
  });

  test("pipeline logs --tail and --head limit the output", async () => {
    handlers.push({
      url: "https://api.bitbucket.org/2.0/repositories/acme/widget/pipelines/%7Bu1%7D",
      respond: () => json({ uuid: "{u1}", build_number: 3, target: { ref_name: "main" } }),
    });
    handlers.push({
      url: /^https:\/\/api\.bitbucket\.org\/2\.0\/repositories\/acme\/widget\/pipelines\/%7Bu1%7D\/steps\?pagelen=50&page=1$/,
      respond: () => json({ values: [{ uuid: "{s1}", name: "build", state: { name: "COMPLETED", result: { name: "SUCCESSFUL" } } }] }),
    });
    handlers.push({
      url: "https://api.bitbucket.org/2.0/repositories/acme/widget/pipelines/%7Bu1%7D/steps/%7Bs1%7D/log",
      respond: () => new Response("line1\nline2\nline3\n", { headers: { "content-type": "text/plain" } }),
    });
    expect(await main(["pipeline", "logs", "{u1}", "--tail", "2", "--repo", "acme/widget"])).toBe(0);
    expect(written()).toBe("line2\nline3\n");
    writes = [];
    expect(await main(["pipeline", "logs", "{u1}", "--head", "1", "--repo", "acme/widget"])).toBe(0);
    expect(written()).toBe("line1\n");
  });

  test("issue create and close --dry-run print requests", async () => {
    expect(
      await main(["issue", "create", "--title", "Bug", "--kind", "bug", "--content", "details", "--dry-run", "--repo", "acme/widget"]),
    ).toBe(0);
    let payload = jsonOutput();
    expect(payload.method).toBe("POST");
    expect(payload.url).toBe("https://api.bitbucket.org/2.0/repositories/acme/widget/issues");
    expect(payload.body).toEqual({ title: "Bug", content: { raw: "details" }, kind: "bug" });
    logs = [];
    expect(await main(["issue", "close", "7", "--dry-run", "--repo", "acme/widget"])).toBe(0);
    payload = jsonOutput();
    expect(payload.method).toBe("PUT");
    expect(payload.url).toContain("/repositories/acme/widget/issues/7");
    expect(payload.body).toEqual({ state: "closed" });
    expect(calls).toHaveLength(0);
  });

  test("VERSION matches package.json", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});
