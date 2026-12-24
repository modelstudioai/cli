/**
 * Grounding gate contracts: a non-authoritative web lead alone can never back
 * a definite documentation status, while resolvable local-doc citations can.
 */
import { describe, expect, test } from "vite-plus/test";
import { groundFindings } from "../src/doctor/grounding.ts";
import type { Citation, Evidence, Finding } from "../src/doctor/types.ts";

function evidence(id: string, tool: string, raw: unknown = null): Evidence {
  return {
    id,
    tool,
    query: { entry: tool, params: {} },
    raw,
    coverage: { missing: [] },
    collectedAt: "2026-01-01T00:00:00.000Z",
  };
}

function docFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    label: "documentation",
    status: "pass",
    reasonCode: null,
    conclusion: { "en-US": "answer", "zh-CN": "答案" },
    evidenceRefs: [],
    citationRefs: [],
    nextSteps: [],
    ...overrides,
  };
}

describe("groundFindings web-source guard", () => {
  const webCitation: Citation = { id: "cite-web-1", sourcePointer: "web:q", kind: "web" };
  const wikiCitation: Citation = { id: "cite-1", sourcePointer: "wiki:guide.md#L1", kind: "wiki" };

  test("a definite documentation finding resting only on a web lead is demoted", () => {
    const finding = docFinding({
      status: "pass",
      evidenceRefs: ["ev-web"],
      citationRefs: ["cite-web-1"],
    });
    const outcome = groundFindings(
      [finding],
      [evidence("ev-web", "knowledge.web-search", { answer: "lead", authoritative: false })],
      [webCitation],
    );
    expect(outcome.findings[0]).toMatchObject({ status: "unknown", reasonCode: "unverified" });
    expect(outcome.result.ok).toBe(false);
    expect(outcome.result.violations[0]!.detail).toContain("non-authoritative web lead");
  });

  test("a web lead with no evidenceRefs is still demoted when cited alone", () => {
    const finding = docFinding({ status: "pass", citationRefs: ["cite-web-1"] });
    const outcome = groundFindings([finding], [], [webCitation]);
    expect(outcome.findings[0]!.status).toBe("unknown");
  });

  test("a local-doc citation grounds a definite documentation finding", () => {
    const finding = docFinding({ status: "pass", citationRefs: ["cite-1"] });
    const outcome = groundFindings(
      [finding],
      [evidence("ev-1", "knowledge.wiki-search", { hits: [{}] })],
      [wikiCitation],
    );
    expect(outcome.findings[0]!.status).toBe("pass");
    expect(outcome.result.ok).toBe(true);
  });

  test("an unknown web-backed finding is left untouched", () => {
    const finding = docFinding({
      status: "unknown",
      reasonCode: "unverified",
      citationRefs: ["cite-web-1"],
    });
    const outcome = groundFindings([finding], [], [webCitation]);
    expect(outcome.findings[0]!.status).toBe("unknown");
    expect(outcome.result.ok).toBe(true);
  });
});
