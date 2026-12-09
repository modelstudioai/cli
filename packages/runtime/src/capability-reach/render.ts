import { REACH_PUSH_LIMIT, readCaller } from "bailian-cli-core";
import type {
  CommandOutput,
  Language,
  LocalizedText,
  ReachClaim,
  ReachItemView,
  Settings,
} from "bailian-cli-core";

/** Both surfaces render from the same data; only the channel differs. */
export const CAPABILITY_REACH_MARKER = "CAPABILITY_REACH";

const ENTRY_INDENT = "   ";

/** Visual rule above a reach block so it does not blend into the prior stdout result. */
const BLOCK_RULE = "-".repeat(40);

/**
 * The terminal fallback cannot judge workflow adjacency — there is no adjacency table by
 * design — so it lays fewer items than the host suggestion cap and labels them honestly as
 * "not tried yet" instead of claiming they are the next step.
 */
const TERMINAL_T2_LIMIT = 2;

function headerFor(language: Language, claim: Extract<ReachClaim, { status: "granted" }>): string {
  if (claim.trigger === "t1") {
    return language === "zh-CN"
      ? "百炼 CLI 还能帮你做这些："
      : "Here is what Bailian CLI can also do for you:";
  }
  if (claim.trigger === "t2") {
    return language === "zh-CN"
      ? "这些能力你可能还没试过："
      : "Capabilities you have not tried yet:";
  }
  const delta = claim.delta;
  return language === "zh-CN"
    ? `本次升级 ${delta?.fromVersion ?? ""} → ${delta?.toVersion ?? ""} 新增或变化的能力：`
    : `New or changed capabilities after upgrading ${delta?.fromVersion ?? ""} → ${delta?.toVersion ?? ""}:`;
}

function noteFor(
  language: Language,
  claim: Extract<ReachClaim, { status: "granted" }>,
  view: ReachItemView,
): string {
  const item = claim.delta?.items.find((candidate) => candidate.id === view.id);
  if (!item) return "";
  return typeof item.note === "string" ? item.note : item.note[language];
}

/**
 * Numbered ladder: one line of "capability name — one-sentence purpose" per item, the
 * executable entry on the next line, and the full-list read entry at the end.
 *
 * The 5-item red line is applied **here**, at the proactive lay-out boundary: a pull
 * returns the whole delta, while a pushed terminal block stops at the cap and tells the
 * user how much more exists, so nothing beyond the cap is silently consumed.
 */
/**
 * How many items a block may show.
 *
 * Proactive push obeys the caps; an explicit pull passes `Number.POSITIVE_INFINITY`, because the
 * read entry is exactly where the user goes to see everything. Pointing a truncated pull at the
 * full *catalog* would not recover the omitted change details.
 */
function proactiveItems(
  claim: Extract<ReachClaim, { status: "granted" }>,
  cap: number,
): readonly ReachItemView[] {
  if (!Number.isFinite(cap)) return claim.items;
  if (claim.trigger === "t2") return claim.items.slice(0, Math.min(cap, TERMINAL_T2_LIMIT));
  return claim.items.slice(0, Math.min(cap, REACH_PUSH_LIMIT));
}

export function reachBlockText(
  language: Language,
  claim: Extract<ReachClaim, { status: "granted" }>,
  readCommand: string,
  options: { cap?: number } = {},
): string {
  const cap = options.cap ?? REACH_PUSH_LIMIT;
  const shown = proactiveItems(claim, cap);
  const lines: string[] = [BLOCK_RULE, headerFor(language, claim)];
  shown.forEach((view, position) => {
    const name = typeof view.name === "string" ? view.name : view.name[language];
    const summary = typeof view.summary === "string" ? view.summary : view.summary[language];
    const note = noteFor(language, claim, view);
    // Each language gets its own brackets; an English line must not contain full-width ones.
    const described = note
      ? language === "zh-CN"
        ? `${summary}（${note}）`
        : `${summary} (${note})`
      : summary;
    lines.push(`${position + 1}. ${name} — ${described}`);
    lines.push(`${ENTRY_INDENT}${view.entry}`);
  });
  const hidden = claim.items.length - shown.length;
  if (hidden > 0) {
    lines.push(
      language === "zh-CN" ? `另有 ${hidden} 条未列出` : `${hidden} more change(s) not listed here`,
    );
  }
  lines.push(language === "zh-CN" ? `完整清单：${readCommand}` : `Full list: ${readCommand}`);
  return lines.join("\n");
}

/** Built in both locales at once: the terminal surface and a command's text rendering share the same content. */
export function reachBlockLocalized(
  claim: Extract<ReachClaim, { status: "granted" }>,
  readCommand: string,
  options: { cap?: number } = {},
): LocalizedText {
  const cap = options.cap ?? REACH_PUSH_LIMIT;
  return {
    "en-US": reachBlockText("en-US", claim, readCommand, { cap }),
    "zh-CN": reachBlockText("zh-CN", claim, readCommand, { cap }),
  };
}

function markerMessageFor(
  claim: Extract<ReachClaim, { status: "granted" }>,
  readCommand: string,
): LocalizedText {
  const count = claim.items.length;
  return {
    "en-US": `Capability reach (${claim.trigger}): ${count} item(s). Read ${readCommand} for the full list.`,
    "zh-CN": `能力触达（${claim.trigger}）：${count} 条，用 ${readCommand} 查看完整清单。`,
  };
}

function markerDetails(
  claim: Extract<ReachClaim, { status: "granted" }>,
  readCommand: string,
): Record<string, unknown> {
  const details: Record<string, unknown> = {
    trigger: claim.trigger,
    item_count: claim.items.length,
    read_command: readCommand,
  };
  // T1 and T3 content is fixed by product sign-off or by the delta diff, so naming the items is fine.
  // T2 items are only the terminal fallback's list-order pick; the host judges adjacency itself, so the
  // marker carries just the focus id and the read entry rather than leaking the fallback as "the answer".
  if (claim.trigger !== "t2") details.capability_ids = claim.items.map((view) => view.id);
  if (claim.focusId) details.focus_capability_id = claim.focusId;
  if (claim.delta) {
    details.from_version = claim.delta.fromVersion;
    details.to_version = claim.delta.toVersion;
    details.changes = claim.delta.items.map((item) => ({ id: item.id, kind: item.kind }));
  }
  return details;
}

/**
 * Surface decision: scripts, hosts and non-interactive runs always take the machine
 * channel (a single-line JSON marker on stderr); only a human at a terminal gets the
 * readable block. Business results always stay on stdout, and reach never pollutes it.
 */
export function isMachineSurface(settings: Pick<Settings, "output" | "quiet">): boolean {
  if (settings.output === "json") return true;
  if (settings.quiet) return true;
  return !process.stderr.isTTY;
}

/** Which surface, if any, may deliver a reach opportunity. */
export type ReachSurface = "terminal" | "marker" | "silent";

/**
 * The same decision for every caller, install launch included: the machine channel is only
 * useful to a host that follows the skill contract, so the marker goes out for declared agents.
 * A plain script or an unattributed run has nobody to read it, so the opportunity stays
 * **unclaimed** — an unobserved suggestion must not burn the one chance a later host session or
 * interactive terminal still has.
 */
export function decideReachSurfaceFor(
  settings: Pick<Settings, "output" | "quiet">,
  env: NodeJS.ProcessEnv = process.env,
): ReachSurface {
  if (!isMachineSurface(settings)) return "terminal";
  return readCaller(env).callerType === "agent" ? "marker" : "silent";
}

export function presentReachClaim(
  output: CommandOutput,
  settings: Pick<Settings, "output" | "quiet">,
  claim: ReachClaim,
  readCommand: string,
): boolean {
  if (claim.status !== "granted") return false;
  if (claim.items.length === 0) return false;

  if (isMachineSurface(settings)) {
    output.warning({
      code: CAPABILITY_REACH_MARKER,
      message: markerMessageFor(claim, readCommand),
      details: markerDetails(claim, readCommand),
    });
    return true;
  }

  output.info(reachBlockLocalized(claim, readCommand));
  return true;
}
