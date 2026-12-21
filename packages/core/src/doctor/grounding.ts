/**
 * Deterministic grounding gate over synthesized findings.
 *
 * Every pass/warn/fail conclusion must rest on existing, usable evidence;
 * citations must resolve; unavailable sources may never back a definite
 * status; server error messages must appear verbatim. Any violation demotes
 * the offending finding to `unknown / unverified` instead of trusting it.
 */
import type { Citation, Evidence, Finding, GroundingResult, GroundingViolation } from "./types.ts";

export interface GroundingOutcome {
  findings: Finding[];
  result: GroundingResult;
}

/** Server message stored on error evidence (orchestrator keeps it verbatim). */
function serverMessageOf(evidence: Evidence): string | undefined {
  const raw = evidence.raw;
  if (raw === null || typeof raw !== "object") return undefined;
  const error = (raw as Record<string, unknown>).error;
  if (error === null || typeof error !== "object") return undefined;
  const message = (error as Record<string, unknown>).message;
  return typeof message === "string" && message.trim() ? message : undefined;
}

export function groundFindings(
  findings: readonly Finding[],
  evidence: readonly Evidence[],
  citations: readonly Citation[],
): GroundingOutcome {
  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  const citationIds = new Set(citations.map((item) => item.id));
  const citationById = new Map(citations.map((item) => [item.id, item]));
  const violations: GroundingViolation[] = [];
  const grounded: Finding[] = [];

  for (const finding of findings) {
    const local: GroundingViolation[] = [];
    const referenced = finding.evidenceRefs
      .map((ref) => evidenceById.get(ref))
      .filter((item): item is Evidence => item !== undefined);
    // Documentation answers are grounded by the stored wiki citations they
    // quote, not by telemetry evidence ids — a resolvable citation is proof.
    const groundedByDocs =
      (finding.label === "documentation" || finding.label === "error-route") &&
      finding.citationRefs.length > 0 &&
      finding.citationRefs.every((ref) => citationIds.has(ref));
    // A web lead is non-authoritative: on its own it can never back a definite
    // status, even though its citation resolves.
    const webOnlyDocs =
      finding.label === "documentation" &&
      finding.citationRefs.length > 0 &&
      finding.citationRefs.every((ref) => citationById.get(ref)?.kind === "web") &&
      referenced.every((item) => item.tool === "knowledge.web-search");

    if (finding.status !== "unknown") {
      if (referenced.length === 0 && !groundedByDocs) {
        local.push({
          kind: "missing-evidence",
          findingLabel: finding.label,
          detail: `status ${finding.status} without resolvable evidenceRefs`,
        });
      }
      if (webOnlyDocs) {
        local.push({
          kind: "missing-evidence",
          findingLabel: finding.label,
          detail: "a non-authoritative web lead alone cannot back a definite status",
        });
      }
      if (referenced.some((item) => item.coverage.missing.length > 0)) {
        local.push({
          kind: "unknown-as-zero",
          findingLabel: finding.label,
          detail: "definite status backed by evidence with missing coverage",
        });
      }
      for (const item of referenced) {
        const message = serverMessageOf(item);
        if (
          message &&
          !finding.conclusion["en-US"].includes(message) &&
          !finding.conclusion["zh-CN"].includes(message)
        ) {
          local.push({
            kind: "server-message-rewritten",
            findingLabel: finding.label,
            detail: `conclusion does not quote the server message from ${item.id} verbatim`,
          });
        }
      }
    }

    for (const ref of finding.citationRefs) {
      if (!citationIds.has(ref)) {
        local.push({
          kind: "missing-citation",
          findingLabel: finding.label,
          detail: `citation ${ref} does not exist`,
        });
      }
    }

    if (local.length > 0) {
      violations.push(...local);
      grounded.push({ ...finding, status: "unknown", reasonCode: "unverified" });
    } else {
      grounded.push(finding);
    }
  }

  return { findings: grounded, result: { ok: violations.length === 0, violations } };
}
