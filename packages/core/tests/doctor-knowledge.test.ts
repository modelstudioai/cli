/**
 * Offline error-code routing: heading-structure parsing, route priority,
 * verbatim extraction, skills-root sandbox and the pinned wiki snapshot.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vite-plus/test";
import {
  ERROR_HTTP_FALLBACK,
  WIKI_ERROR_DOC_RELATIVE,
  extractAuthoritativeSections,
  extractErrorCode,
  extractHttpStatus,
  extractRequestId,
  hasErrorRouteStructure,
  loadWikiErrorDoc,
  normalizeHeading,
  parseErrorRouteDoc,
  readWikiAnchor,
  routeError,
  routeFull,
  routeHttp,
  routePrefix,
} from "../src/doctor/knowledge.ts";
import type { ErrorRouteEntry } from "../src/doctor/types.ts";

const sampleDocPath = fileURLToPath(
  new URL("./fixtures/doctor-error-code-sample.md", import.meta.url),
);
const snapshotPath = fileURLToPath(
  new URL("./fixtures/doctor-error-route-structure.json", import.meta.url),
);
const sampleMarkdown = readFileSync(sampleDocPath, "utf-8");

const tempRoots: string[] = [];

function makeTempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-wiki-")));
  tempRoots.push(root);
  return root;
}

/** Install the synthetic wiki doc under a fresh skills root. */
function installSampleWiki(): string {
  const root = makeTempRoot();
  const docPath = join(root, WIKI_ERROR_DOC_RELATIVE);
  mkdirSync(dirname(docPath), { recursive: true });
  writeFileSync(docPath, sampleMarkdown);
  return root;
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("doctor knowledge: heading parsing", () => {
  test("normalizeHeading undoes escaped underscores and trims", () => {
    expect(normalizeHeading(" invalid\\_api\\_key ")).toBe("invalid_api_key");
  });

  test("only ### headings under ## <http> become entries; table rows never compete", () => {
    const entries = parseErrorRouteDoc(sampleMarkdown);
    expect(entries.map((entry) => entry.code)).toEqual([
      "InvalidParameter",
      "MissingParameter",
      "InvalidApiKey",
      "AccessDenied",
      "Throttling",
      "Throttling.RateQuota",
      "Throttling.AllocationQuota",
      "LimitRequests",
      "InternalError",
      "NotAnHttpStatus",
    ]);
    expect(entries.map((entry) => entry.http)).toEqual([
      400,
      400,
      401,
      403,
      429,
      429,
      429,
      429,
      500,
      null,
    ]);
    const throttling = entries.find((entry) => entry.code === "Throttling.RateQuota");
    expect(throttling?.aliases).toEqual(["Throttling.RateQuota"]);
    const apiKey = entries.find((entry) => entry.code === "InvalidApiKey");
    expect(apiKey?.aliases).toEqual(["InvalidApiKey", "invalid_api_key"]);
    expect(hasErrorRouteStructure(entries)).toBe(true);
    expect(hasErrorRouteStructure([])).toBe(false);
  });
});

describe("doctor knowledge: routing priority", () => {
  const entries = parseErrorRouteDoc(sampleMarkdown);

  test("full alias match is case-insensitive and covers every alias", () => {
    expect(routeFull(entries, "invalid_api_key").map((entry) => entry.code)).toEqual([
      "InvalidApiKey",
    ]);
    expect(routeFull(entries, "INVALIDAPIKEY").map((entry) => entry.code)).toEqual([
      "InvalidApiKey",
    ]);
    expect(routeFull(entries, "AccessDenied.Unpurchased").map((entry) => entry.code)).toEqual([
      "AccessDenied",
    ]);
  });

  test("prefix family enumerates heading entries only, with a dot boundary", () => {
    expect(routePrefix(entries, "Throttling").map((entry) => entry.code)).toEqual([
      "Throttling",
      "Throttling.RateQuota",
      "Throttling.AllocationQuota",
    ]);
    // "Invalid" is not a family: children need a dot boundary, not mere startswith.
    expect(routePrefix(entries, "Invalid")).toEqual([]);
    expect(routePrefix(entries, "Throttl")).toEqual([]);
  });

  test("http bucket returns document order; unknown status is empty", () => {
    expect(routeHttp(entries, 429).map((entry) => entry.code)).toEqual([
      "Throttling",
      "Throttling.RateQuota",
      "Throttling.AllocationQuota",
      "LimitRequests",
    ]);
    expect(routeHttp(entries, 418)).toEqual([]);
  });

  test("code wins over http; unknown code falls back to the http bucket", () => {
    const codeWins = routeError(entries, { code: "InvalidApiKey", http: 429 });
    expect(codeWins.mode).toBe("full");
    expect(codeWins.entries.every((entry) => entry.http === 401)).toBe(true);

    // A heading code full-matches even when http disagrees.
    const headingWins = routeError(entries, { code: "Throttling", http: 500 });
    expect(headingWins.mode).toBe("full");
    expect(headingWins.entries.map((entry) => entry.code)).toEqual(["Throttling"]);

    // Without the parent heading the same query falls to the prefix family.
    const childrenOnly = entries.filter((entry) => entry.code !== "Throttling");
    const prefixFallback = routeError(childrenOnly, { code: "Throttling", http: 500 });
    expect(prefixFallback.mode).toBe("prefix");
    expect(prefixFallback.entries).toHaveLength(2);

    const httpFallback = routeError(entries, { code: "NoSuchCode", http: 429 });
    expect(httpFallback.mode).toBe("http");
    expect(httpFallback.entries).toHaveLength(4);

    const unknown = routeError(entries, { code: "NoSuchCode" });
    expect(unknown.mode).toBe("unknown");
    expect(unknown.entries).toEqual([]);
    expect(unknown.authoritativeExcerpt).toBeUndefined();
  });

  test("authoritative excerpt is the verbatim heading section, stopping at the next heading", () => {
    const result = routeError(entries, { code: "Throttling.RateQuota" }, sampleMarkdown);
    expect(result.authoritativeExcerpt).toBe("### Throttling.RateQuota\n\nRate quota exceeded.");
    const familyExcerpt = extractAuthoritativeSections(
      sampleMarkdown,
      routePrefix(entries, "Throttling"),
    );
    expect(familyExcerpt).toContain("### Throttling.AllocationQuota");
    expect(familyExcerpt).not.toContain("### LimitRequests");
    expect(extractAuthoritativeSections(sampleMarkdown, [])).toBe("");
  });
});

describe("doctor knowledge: HTTP status extraction", () => {
  test("a status embedded in a Chinese question is extracted", () => {
    expect(extractHttpStatus("调用模型出现429怎么办")).toBe(429);
    expect(extractHttpStatus("HTTP 503 Service Unavailable")).toBe(503);
  });

  test("model ids and plain text never masquerade as a status", () => {
    expect(extractHttpStatus("qwen3-405b-instruct 报错")).toBeUndefined();
    expect(extractHttpStatus("没有状态码的问题")).toBeUndefined();
    expect(extractHttpStatus("")).toBeUndefined();
  });
});

describe("doctor knowledge: error code and request id extraction", () => {
  test("a whole message that is a single code token is the code", () => {
    expect(extractErrorCode("InvalidApiKey")).toBe("InvalidApiKey");
    expect(extractErrorCode("  Throttling.RateQuota  ")).toBe("Throttling.RateQuota");
  });

  test("a leading code prefix and embedded dotted codes are extracted", () => {
    expect(extractErrorCode("InvalidApiKey: Invalid API-key provided.")).toBe("InvalidApiKey");
    expect(extractErrorCode("报错 Throttling.RateQuota 怎么处理")).toBe("Throttling.RateQuota");
  });

  test("questions, model ids and statuses are not error codes", () => {
    expect(extractErrorCode("调用模型出现429怎么办")).toBeUndefined();
    expect(extractErrorCode("qwen-plus 最近调用失败")).toBeUndefined();
    expect(extractErrorCode("百炼WAN3.0 控制台生成的视频是否有水印")).toBeUndefined();
    expect(extractErrorCode("qwen2.5 部署失败")).toBeUndefined();
    expect(extractErrorCode("429")).toBeUndefined();
    expect(extractErrorCode("")).toBeUndefined();
  });

  test("a UUID request id is extracted from free text", () => {
    expect(extractRequestId("请求 123e4567-e89b-12d3-a456-426614174000 失败")).toBe(
      "123e4567-e89b-12d3-a456-426614174000",
    );
    expect(extractRequestId("没有请求 ID")).toBeUndefined();
  });
});

describe("doctor knowledge: skills-root sandbox", () => {
  test("loads the doc in full when present", () => {
    const root = installSampleWiki();
    const load = loadWikiErrorDoc(root);
    expect(load.status).toBe("ok");
    if (load.status === "ok") expect(load.markdown).toBe(sampleMarkdown);
  });

  test("missing doc is reported, never thrown", () => {
    const load = loadWikiErrorDoc(makeTempRoot());
    expect(load.status).toBe("missing");
  });

  test("a symlink escaping the skills root is refused", () => {
    const root = makeTempRoot();
    const outside = makeTempRoot();
    const outsideFile = join(outside, "error-code.md");
    writeFileSync(outsideFile, sampleMarkdown);
    const docPath = join(root, WIKI_ERROR_DOC_RELATIVE);
    mkdirSync(dirname(docPath), { recursive: true });
    symlinkSync(outsideFile, docPath);
    expect(loadWikiErrorDoc(root).status).toBe("outside-root");
  });

  test("wiki anchor is pinned from skill-lock.json and tolerant of absence", () => {
    const root = installSampleWiki();
    expect(readWikiAnchor(root)).toEqual({});
    writeFileSync(
      join(root, "skill-lock.json"),
      JSON.stringify({
        skills: {
          "bailian-docs-llm-wiki": { contentHash: "sha256:abc", publishedAt: "2026-12-15" },
        },
      }),
    );
    expect(readWikiAnchor(root)).toEqual({ contentHash: "sha256:abc", publishedAt: "2026-12-15" });
  });
});

describe("doctor knowledge: built-in HTTP fallback", () => {
  test("every fallback entry is strictly bilingual", () => {
    for (const text of Object.values(ERROR_HTTP_FALLBACK)) {
      expect(text["en-US"].trim().length).toBeGreaterThan(0);
      expect(text["zh-CN"].trim().length).toBeGreaterThan(0);
    }
    expect(ERROR_HTTP_FALLBACK[429]?.["en-US"]).toMatch(/Throttled/);
    expect(ERROR_HTTP_FALLBACK[418]).toBeUndefined();
  });
});

describe("doctor knowledge: pinned wiki structure snapshot", () => {
  // Fixture produced by `python3 tools/doctor-error-route.py --emit-fixture`;
  // drift against the installed wiki is checked with `--check` in the PR.
  const snapshot = JSON.parse(readFileSync(snapshotPath, "utf-8")) as {
    anchor: { contentHash?: string; publishedAt?: string };
    structure: { aliases: string[]; http: number | null; line: number }[];
  };
  const entries: ErrorRouteEntry[] = snapshot.structure.map((entry) => ({
    code: entry.aliases[0]!,
    http: entry.http,
    line: entry.line,
    aliases: entry.aliases,
  }));

  test("anchor pins the wiki skill revision", () => {
    expect(snapshot.anchor.contentHash).toBe(
      "sha256:96bd482b07cb00b28e0138ce7a0c4020d5be99f1a59eaed61b681b48489e8f84",
    );
    expect(snapshot.anchor.publishedAt).toBe("2026-12-15T11:50:53+08:00");
    expect(entries).toHaveLength(195);
  });

  test("known codes route to their authoritative buckets", () => {
    const rateQuota = routeFull(entries, "Throttling.RateQuota");
    expect(rateQuota).toHaveLength(1);
    expect(rateQuota[0]!.http).toBe(429);
    expect(rateQuota[0]!.aliases).toContain("LimitRequests");

    // The same alias legitimately appears under two HTTP buckets.
    const allocation = routeFull(entries, "Throttling.AllocationQuota");
    expect(
      allocation.map((entry) => entry.http).sort((first, second) => (first ?? 0) - (second ?? 0)),
    ).toEqual([400, 429]);

    expect(routeFull(entries, "invalid_api_key")[0]!.http).toBe(401);
  });

  test("prefix family and http bucket stay stable against the snapshot", () => {
    const family = routePrefix(entries, "Throttling");
    expect(family).toHaveLength(9);
    for (const entry of family) {
      expect(entry.aliases.some((alias) => alias.toLowerCase().startsWith("throttling"))).toBe(
        true,
      );
    }
    expect(routeHttp(entries, 429)).toHaveLength(15);
  });
});
