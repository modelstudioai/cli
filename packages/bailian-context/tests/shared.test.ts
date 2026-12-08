import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertPathWithinDir,
  ConfigSchema,
  createDefaultConfig,
  estimateTokens,
  extractWikilinks,
  isBiTemporalValid,
  LlmDistillDreamOutputSchema,
  LlmSummarizeBatchOutputSchema,
  maskSecret,
  parseMarkdownWithFrontmatter,
  resolveAllowedScopes,
  ScopeSchema,
  serializeMarkdownWithFrontmatter,
  toWholeSecondIso,
} from "../src/shared/index.ts";

describe("shared schemas & frontmatter", () => {
  it("creates valid default config with dingtalk-dws disabled by default", () => {
    const cfg = createDefaultConfig();
    expect(cfg.version).toBe(1);
    expect(cfg.daemon.port).toBe(4321);
    expect(cfg.scopes.default).toBe("default");
    expect(cfg.plugins["dingtalk-dws"]?.enabled).toBe(false);
    expect(cfg.plugins["dingtalk-dws"]?.source).toBe("builtin:dingtalk-dws");
    expect(ConfigSchema.parse(cfg)).toEqual(cfg);
  });

  it("normalizes legacy dev/work scopes to default while preserving private", () => {
    expect(ScopeSchema.parse("default")).toBe("default");
    expect(ScopeSchema.parse("private")).toBe("private");
    expect(ScopeSchema.parse("dev")).toBe("default");
    expect(ScopeSchema.parse("work")).toBe("default");
  });

  it("round-trips frontmatter with bi-temporal fields and extracts wikilinks", () => {
    const md = serializeMarkdownWithFrontmatter(
      {
        id: "mem_01",
        scope: "default",
        summary: "Whitelist guard on delete",
        valid_from: "2026-12-01T10:00:00Z",
        valid_until: null,
        source: "dingtalk://minutes/min_1",
        tags: ["memory", "security"],
        links: ["[[digest/wiki/bailian-cli]]"],
      },
      "# Decision\n\nSee [[digest/procedure/release-check|Release Check]] for details.",
    );

    const parsed = parseMarkdownWithFrontmatter(md);
    expect(parsed.frontmatter.id).toBe("mem_01");
    expect(parsed.frontmatter.scope).toBe("default");
    expect(parsed.frontmatter.valid_until).toBeNull();
    expect(parsed.wikilinks).toContain("digest/wiki/bailian-cli");
    expect(parsed.wikilinks).toContain("digest/procedure/release-check");
    expect(extractWikilinks("Link [[a/b.md]] and [[c/d|Label]]")).toEqual(["a/b", "c/d"]);
  });

  it("enforces host profile scope boundaries and path/timestamp helpers", () => {
    const cfg = createDefaultConfig();
    expect(resolveAllowedScopes(cfg, "external")).toEqual(["default"]);
    expect(resolveAllowedScopes(cfg, "claude-code", "default")).toEqual(["default"]);
    expect(resolveAllowedScopes(cfg, "desktop")).toEqual(["default", "private"]);
    expect(() => resolveAllowedScopes(cfg, "external", "private")).toThrow(/not permitted/);
    expect(() => resolveAllowedScopes(cfg, "claude-code", "private")).toThrow(/not permitted/);

    expect(toWholeSecondIso("2026-12-08T10:20:30.456Z")).toBe("2026-12-08T10:20:30Z");
    expect(maskSecret("sk-1234567890abcdef")).toBe("sk-12***cdef");

    const dir = mkdtempSync(join(tmpdir(), "pctx-path-guard-"));
    try {
      expect(assertPathWithinDir(dir, "digest/wiki/note.md")).toBe(
        join(dir, "digest/wiki/note.md"),
      );
      expect(() => assertPathWithinDir(dir, "../escape.md")).toThrow(/escapes base directory/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("evaluates bi-temporal validity for active and historical asOf queries", () => {
    const superseded = {
      valid_from: "2026-12-01T00:00:00Z",
      valid_until: "2026-12-05T00:00:00Z",
    };
    expect(isBiTemporalValid(superseded)).toBe(false);
    expect(isBiTemporalValid(superseded, "2026-12-03T12:00:00Z")).toBe(true);
    expect(isBiTemporalValid(superseded, "2026-12-06T00:00:00Z")).toBe(false);
    expect(isBiTemporalValid(superseded, "2026-11-30T00:00:00Z")).toBe(false);
  });

  it("validates structured LLM output schemas", () => {
    const batch = LlmSummarizeBatchOutputSchema.parse({
      summary: "Confirmed V2 release date moved to Wednesday.",
      actionItems: ["Update changelog"],
      decisions: ["Release V2 on Wednesday"],
      attachments: [
        {
          name: "api-v2.pdf",
          disposition: "kb_candidate",
          scope: "default",
          reason: "Finalized V2 API spec",
        },
      ],
    });
    expect(batch.attachments[0]?.disposition).toBe("kb_candidate");

    const dream = LlmDistillDreamOutputSchema.parse({
      operations: [
        {
          type: "updates",
          targetKind: "wiki",
          targetId: "release-date",
          title: "V2 Release Schedule",
          summary: "Moved to Wednesday",
          content: "V2 release moved from Friday to Wednesday.",
          scope: "default",
          source: "daily/2026-12-08.md",
        },
      ],
      interests: ["bailian-context", "memory"],
    });
    expect(dream.operations).toHaveLength(1);
    expect(estimateTokens("Hello 世界")).toBeGreaterThan(0);
  });
});
