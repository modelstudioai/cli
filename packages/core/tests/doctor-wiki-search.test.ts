/**
 * General docs-wiki search contracts: question tokenization, section/model
 * scoring, verbatim excerpts with source pointers, and the skills-root
 * sandbox (missing skill / symlink escape).
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { searchWikiDocs, tokenizeQuery } from "../src/doctor/wiki-search.ts";

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PRIME_DOC = `# model high speed inference

intro text without keywords

## Prime 模式

Prime 模式提升输出速度，qwen4-max 支持 Prime 模式。

## 吞吐预留

TPM reservation content.
`;

const MODEL_CATALOG = [
  JSON.stringify({ model: "qwen4-max", name: "Qwen4-Max", family: "Qwen4" }),
  JSON.stringify({ model: "glm-5.3-prime", name: "GLM-5.3-Prime", family: "GLM" }),
  JSON.stringify({ model: "unrelated-model", name: "Unrelated", family: "Other" }),
].join("\n");

function installWikiFixture(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-wiki-search-")));
  tempRoots.push(root);
  const docPath = join(root, "bailian-docs-llm-wiki", "wiki", "guides", "prime.md");
  mkdirSync(dirname(docPath), { recursive: true });
  writeFileSync(docPath, PRIME_DOC);
  const catalogPath = join(root, "bailian-docs-llm-wiki", "models", "models.jsonl");
  mkdirSync(dirname(catalogPath), { recursive: true });
  writeFileSync(catalogPath, MODEL_CATALOG);
  return root;
}

describe("doctor wiki search", () => {
  test("tokenize keeps model ids and intent words, drops filler", () => {
    const tokens = tokenizeQuery("qwen4-max支持prime模式吗？");
    expect(tokens).toContain("qwen4-max");
    expect(tokens).toContain("prime");
    expect(tokens).toContain("模式");
    expect(tokens).not.toContain("吗");
  });

  test("matches wiki sections and model records with verbatim excerpts", () => {
    const outcome = searchWikiDocs("qwen4-max支持prime模式吗？", installWikiFixture());
    expect(outcome.status).toBe("ok");
    if (outcome.status !== "ok") return;
    const section = outcome.hits.find((hit) => hit.title === "Prime 模式");
    expect(section).toBeDefined();
    expect(section!.relativePath).toBe("bailian-docs-llm-wiki/wiki/guides/prime.md");
    expect(section!.line).toBe(5);
    expect(section!.excerpt).toContain("qwen4-max 支持 Prime 模式");
    const record = outcome.hits.find((hit) => hit.title === "qwen4-max");
    expect(record).toBeDefined();
    expect(record!.relativePath).toBe("bailian-docs-llm-wiki/models/models.jsonl");
    expect(record!.excerpt).toContain('"model":"qwen4-max"');
    // Prime variants surface from the catalog so the LLM can compare lists.
    expect(outcome.hits.some((hit) => hit.title === "glm-5.3-prime")).toBe(true);
    // The section hits more distinct tokens than the catalog identity line.
    expect(outcome.hits[0]!.title).toBe("Prime 模式");
    expect(outcome.hits.some((hit) => hit.title === "unrelated-model")).toBe(false);
  });

  test("an unrelated question returns no hits, not an error", () => {
    const outcome = searchWikiDocs("完全无关的问题xyz", installWikiFixture());
    expect(outcome).toMatchObject({ status: "ok", hits: [] });
  });

  test("generic-word-only matches are filtered as noise", () => {
    const root = installWikiFixture();
    const noisePath = join(root, "bailian-docs-llm-wiki", "wiki", "api", "noise.md");
    mkdirSync(dirname(noisePath), { recursive: true });
    writeFileSync(noisePath, "# 接口说明\n\n支持多种模式与参数配置。\n");
    const outcome = searchWikiDocs("qwen4-max支持prime模式吗？", root);
    expect(outcome.status).toBe("ok");
    if (outcome.status !== "ok") return;
    expect(outcome.hits.some((hit) => hit.relativePath.endsWith("noise.md"))).toBe(false);
    expect(outcome.hits.length).toBeGreaterThan(0);
  });

  test("catalog records keep reserved slots even when sections outscore them", () => {
    const root = installWikiFixture();
    const docPath = join(root, "bailian-docs-llm-wiki", "wiki", "guides", "many-sections.md");
    const sections = Array.from(
      { length: 6 },
      (_unused, index) => `## Prime 模式 ${index + 1}\n\nqwen4-max 支持 Prime 模式。\n`,
    ).join("\n");
    writeFileSync(docPath, sections);
    const outcome = searchWikiDocs("qwen4-max支持prime模式吗？", root);
    expect(outcome.status).toBe("ok");
    if (outcome.status !== "ok") return;
    expect(outcome.hits.length).toBeLessThanOrEqual(6);
    expect(
      outcome.hits.filter((hit) => hit.relativePath.endsWith("models.jsonl")).length,
    ).toBeGreaterThanOrEqual(2);
  });

  test("a missing wiki skill reports missing instead of throwing", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-wiki-empty-")));
    tempRoots.push(root);
    const outcome = searchWikiDocs("prime", root);
    expect(outcome.status).toBe("missing");
  });

  test("a symlinked skill dir escaping the skills root is refused", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-wiki-sandbox-")));
    tempRoots.push(root);
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-wiki-outside-")));
    tempRoots.push(outside);
    mkdirSync(join(outside, "wiki"), { recursive: true });
    writeFileSync(join(outside, "wiki", "prime.md"), PRIME_DOC);
    symlinkSync(outside, join(root, "bailian-docs-llm-wiki"), "dir");
    const outcome = searchWikiDocs("prime", root);
    expect(outcome.status).toBe("outside-root");
  });
});
