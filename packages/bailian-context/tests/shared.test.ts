import { describe, expect, it } from "vitest";
import {
  ConfigSchema,
  createDefaultConfig,
  estimateTokens,
  extractWikilinks,
  isBiTemporalValid,
  LlmDistillDreamOutputSchema,
  LlmSummarizeBatchOutputSchema,
  parseMarkdownWithFrontmatter,
  resolveAllowedScopes,
  serializeMarkdownWithFrontmatter,
} from "../src/shared/index.ts";

describe("shared schemas & frontmatter", () => {
  it("creates valid default config with dingtalk-dws disabled by default", () => {
    const cfg = createDefaultConfig();
    expect(cfg.version).toBe(1);
    expect(cfg.daemon.port).toBe(4321);
    expect(cfg.plugins["dingtalk-dws"]?.enabled).toBe(false);
    expect(cfg.plugins["dingtalk-dws"]?.source).toBe("builtin:dingtalk-dws");
    expect(ConfigSchema.parse(cfg)).toEqual(cfg);
  });

  it("round-trips frontmatter with bi-temporal fields and extracts wikilinks", () => {
    const md = serializeMarkdownWithFrontmatter(
      {
        id: "mem_01",
        scope: "dev",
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
    expect(parsed.frontmatter.scope).toBe("dev");
    expect(parsed.frontmatter.valid_until).toBeNull();
    expect(parsed.wikilinks).toContain("digest/wiki/bailian-cli");
    expect(parsed.wikilinks).toContain("digest/procedure/release-check");
    expect(extractWikilinks("Link [[a/b.md]] and [[c/d|Label]]")).toEqual(["a/b", "c/d"]);
  });

  it("enforces host profile scope boundaries", () => {
    const cfg = createDefaultConfig();
    expect(resolveAllowedScopes(cfg, "external")).toEqual(["work"]);
    expect(resolveAllowedScopes(cfg, "claude-code", "dev")).toEqual(["dev"]);
    expect(() => resolveAllowedScopes(cfg, "external", "private")).toThrow(/not permitted/);
    expect(() => resolveAllowedScopes(cfg, "claude-code", "private")).toThrow(/not permitted/);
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
          scope: "dev",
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
          scope: "work",
          source: "daily/2026-12-08.md",
        },
      ],
      interests: ["bailian-context", "memory"],
    });
    expect(dream.operations).toHaveLength(1);
    expect(estimateTokens("Hello 世界")).toBeGreaterThan(0);
  });
});
