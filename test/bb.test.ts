import { describe, expect, test } from "bun:test";
import {
  CliError,
  formatDuration,
  formatTable,
  parseFieldArg,
  parseJsonOrString,
  parseOptions,
  parsePositiveInt,
  requireId,
  requireNumericId,
  requireValue,
  setPath,
  utcDate,
} from "../src/lib/cli.ts";
import { apiUrl, parseEnvFile, repoFromRemote } from "../src/lib/bitbucket.ts";
import { buildQuery } from "../src/commands/pr.ts";
import { ISSUE_KINDS, issueQuery } from "../src/commands/issue.ts";
import { pipelineQuery, pipelineState } from "../src/commands/pipeline.ts";

describe("repoFromRemote", () => {
  test("SSH Bitbucket Cloud remote", () => {
    expect(repoFromRemote("git@ssh.bitbucket.org:acme/widget.git")).toBe("acme/widget");
  });
  test("HTTPS remote with and without .git", () => {
    expect(repoFromRemote("https://bitbucket.org/acme/widget.git")).toBe("acme/widget");
    expect(repoFromRemote("https://bitbucket.org/acme/widget")).toBe("acme/widget");
  });
  test("rejects non-Bitbucket remotes", () => {
    expect(repoFromRemote("https://github.com/acme/widget.git")).toBeNull();
  });
});

describe("parseEnvFile", () => {
  test("reads plain and quoted values, ignores comments", () => {
    const env = parseEnvFile(
      [
        "# comment",
        "BITBUCKET_EMAIL=user@example.com",
        'BITBUCKET_TOKEN="abc=123"',
        "export OTHER='x'",
        "not a pair",
      ].join("\n"),
    );
    expect(env.BITBUCKET_EMAIL).toBe("user@example.com");
    expect(env.BITBUCKET_TOKEN).toBe("abc=123");
    expect(env.OTHER).toBe("x");
    expect(Object.keys(env).length).toBe(3);
  });
});

describe("apiUrl", () => {
  test("resolves relative paths against the 2.0 API base", () => {
    expect(apiUrl("user")).toBe("https://api.bitbucket.org/2.0/user");
    expect(apiUrl("/repositories/ws/repo?fields=name")).toBe(
      "https://api.bitbucket.org/2.0/repositories/ws/repo?fields=name",
    );
    expect(apiUrl("2.0/workspaces/ws")).toBe("https://api.bitbucket.org/2.0/workspaces/ws");
  });
  test("passes full URLs through", () => {
    expect(apiUrl("https://api.bitbucket.org/2.0/user")).toBe("https://api.bitbucket.org/2.0/user");
  });
});

describe("buildQuery", () => {
  test("empty when no filters", () => {
    expect(buildQuery({})).toBe("");
  });
  test("puts state in the query (the URL state param is ignored with q)", () => {
    expect(buildQuery({ state: "OPEN" })).toBe('state="OPEN"');
  });
  test("combines filters with AND", () => {
    const q = buildQuery({ state: "OPEN", mine: "u1", reviewing: "u2", branch: "feat/x", search: "ABC-123" });
    expect(q).toBe(
      'state="OPEN" AND author.uuid="u1" AND reviewers.uuid="u2" AND source.branch.name="feat/x" AND title ~ "ABC-123"',
    );
  });
  test("escapes branch names in the branch filter", () => {
    expect(buildQuery({ branch: 'a"b' })).toBe('source.branch.name="a\\"b"');
  });
  test("escapes quotes and backslashes in search text", () => {
    expect(buildQuery({ search: 'a"b' })).toBe('title ~ "a\\"b"');
    expect(buildQuery({ search: "a\\b" })).toBe('title ~ "a\\\\b"');
  });
});

describe("formatTable", () => {
  test("aligns columns and trims trailing spaces", () => {
    const out = formatTable(["ID", "TITLE"], [["1", "one"], ["12345", "longer"]]).split("\n");
    expect(out[0]).toBe("ID     TITLE");
    expect(out[1]).toBe("-----  ------");
    expect(out[2]).toBe("1      one");
    expect(out[3]).toBe("12345  longer");
  });
});

describe("utcDate", () => {
  test("formats ISO timestamps as UTC minute", () => {
    expect(utcDate("2026-12-18T06:26:00+00:00")).toBe("2026-12-18 06:26");
  });
  test("passes through unparseable values and empty input", () => {
    expect(utcDate("nope")).toBe("nope");
    expect(utcDate(undefined)).toBe("");
  });
});

describe("formatDuration", () => {
  test("formats seconds, minutes and hours", () => {
    expect(formatDuration(undefined)).toBe("");
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(60)).toBe("1m");
    expect(formatDuration(93)).toBe("1m33s");
    expect(formatDuration(3600)).toBe("1h");
    expect(formatDuration(3660)).toBe("1h1m");
  });
});

describe("parseJsonOrString / parseFieldArg", () => {
  test("parses JSON literals and falls back to strings", () => {
    expect(parseJsonOrString('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonOrString("true")).toBe(true);
    expect(parseJsonOrString("plain")).toBe("plain");
  });
  test("splits key=value with string or JSON values", () => {
    expect(parseFieldArg("k=v", false)).toEqual(["k", "v"]);
    expect(parseFieldArg("n=5", true)).toEqual(["n", 5]);
    expect(parseFieldArg("a=b=c", false)).toEqual(["a", "b=c"]);
    expect(() => parseFieldArg("noequals", false)).toThrow("expected key=value");
  });
});

describe("parseOptions", () => {
  const spec = {
    "--limit": { key: "limit", takesValue: true },
    "--mine": { key: "mine" },
    "--json": { key: "json" },
  };
  test("parses values, flags and positionals", () => {
    const { opts, args } = parseOptions(["12", "--limit", "5", "--mine", "--json"], spec);
    expect(opts).toEqual({ limit: "5", mine: true, json: true });
    expect(args).toEqual(["12"]);
  });
  test("unknown option is a usage error", () => {
    try {
      parseOptions(["--bogus"], spec);
      throw new Error("expected CliError");
    } catch (err) {
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).code).toBe(2);
    }
  });
  test("missing value is a usage error, including a following flag", () => {
    expect(() => parseOptions(["--limit"], spec)).toThrow("missing value for --limit");
    expect(() => parseOptions(["--limit", "--mine"], spec)).toThrow("missing value for --limit");
  });
  test("supports --key=value for value options", () => {
    expect(parseOptions(["--limit=7"], spec).opts).toEqual({ limit: "7" });
    expect(parseOptions(["--limit=-3"], spec).opts).toEqual({ limit: "-3" });
  });
});

describe("requireValue", () => {
  test("accepts normal values and rejects missing or flag-like values", () => {
    expect(requireValue("--x", "value")).toBe("value");
    expect(requireValue("--x", "-")).toBe("-");
    expect(() => requireValue("--x", undefined)).toThrow("missing value for --x");
    expect(() => requireValue("--x", "--flag")).toThrow("missing value for --x");
  });
});

describe("ids and numbers", () => {
  test("parsePositiveInt rejects zero, NaN and non-decimal forms", () => {
    expect(parsePositiveInt("3", "--limit")).toBe(3);
    expect(() => parsePositiveInt("0", "--limit")).toThrow();
    expect(() => parsePositiveInt("abc", "--limit")).toThrow();
    expect(() => parsePositiveInt("1e1", "PR id")).toThrow();
    expect(() => parsePositiveInt("0x10", "PR id")).toThrow();
  });
  test("requireId needs one positive integer", () => {
    expect(requireId(["42"])).toBe(42);
    expect(() => requireId([])).toThrow("expected exactly one PR id");
    expect(() => requireId(["x"])).toThrow("PR id must be a positive integer");
  });
  test("requireNumericId names the entity", () => {
    expect(requireNumericId(["7"], "issue")).toBe(7);
    expect(() => requireNumericId(["a", "b"], "issue")).toThrow("expected exactly one issue id");
  });
});

describe("setPath", () => {
  test("creates nested objects for dotted keys", () => {
    const body: Record<string, unknown> = {};
    setPath(body, "content.raw", "hello");
    setPath(body, "parent.id", 123);
    setPath(body, "title", "x");
    expect(body).toEqual({ content: { raw: "hello" }, parent: { id: 123 }, title: "x" });
  });
  test("merges into an existing nested object", () => {
    const body: Record<string, unknown> = { content: { raw: "a" } };
    setPath(body, "content.markup", "markdown");
    expect(body).toEqual({ content: { raw: "a", markup: "markdown" } });
  });
});

describe("pipeline helpers", () => {
  test("pipelineQuery filters by branch and status", () => {
    expect(pipelineQuery()).toBe("");
    expect(pipelineQuery("REL_14.2.9")).toBe('target.ref_name="REL_14.2.9"');
    expect(pipelineQuery(undefined, "successful")).toBe("status=SUCCESSFUL");
    expect(pipelineQuery('a"b', "failed")).toBe('target.ref_name="a\\"b" AND status=FAILED');
  });
  test("pipelineState joins state name and result", () => {
    expect(pipelineState({ state: { name: "COMPLETED", result: { name: "SUCCESSFUL" } } })).toBe(
      "COMPLETED/SUCCESSFUL",
    );
    expect(pipelineState({ state: { name: "IN_PROGRESS" } })).toBe("IN_PROGRESS");
    expect(pipelineState({})).toBe("");
  });
});

describe("issue helpers", () => {
  test("issueQuery builds a state filter", () => {
    expect(issueQuery()).toBe("");
    expect(issueQuery("open")).toBe('state="open"');
    expect(issueQuery('a"b')).toBe('state="a\\"b"');
  });
  test("ISSUE_KINDS matches the Bitbucket kinds", () => {
    expect(ISSUE_KINDS).toEqual(["bug", "enhancement", "proposal", "task", "question"]);
  });
});
