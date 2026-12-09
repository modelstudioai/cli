import {
  DEFAULT_UPDATE_MODE,
  defineCommand,
  type ReachClaim,
  type ReachDeltaItem,
} from "bailian-cli-core";
import { reachBlockLocalized } from "bailian-cli-runtime";

type GrantedClaim = Extract<ReachClaim, { status: "granted" }>;

function changesById(claim: GrantedClaim): Map<string, ReachDeltaItem> {
  return new Map((claim.delta?.items ?? []).map((item) => [item.id, item]));
}

/**
 * Local read entry for the upgrade delta (pulling it claims it).
 *
 * Returning content also marks that target version as delivered, so of the two surfaces
 * (host session and plain terminal) only one can obtain the delta. An empty delta, or a
 * suppressed tier, returns an empty result and stays silent.
 */
export default defineCommand({
  description: {
    "en-US": "Read capability changes since the last acknowledged version",
    "zh-CN": "读取自上次已触达版本以来的能力变化",
  },
  auth: "none",
  usageArgs: "[flags]",
  exampleArgs: ["", "--output json"],
  notes: [
    {
      "en-US":
        "Claiming a delta marks that target version as reached, so a second read returns empty. Incompatible changes belong to the auto-update notice; this only reports new capabilities and changed purposes.",
      "zh-CN":
        "读到增量即把该目标版本记为已触达，再读一次即为空。不兼容变化由自动更新提醒负责，这里只写新增能力与用途变化。",
    },
  ],
  async run(ctx) {
    const service = ctx.capabilityReach;
    if (!service) {
      ctx.output.warning({
        code: "CAPABILITY_REACH_UNAVAILABLE",
        message: {
          "en-US": "This product entry does not ship a capability catalog.",
          "zh-CN": "当前产品入口没有附带能力清单。",
        },
      });
      ctx.output.result({ status: "unavailable", changes: [] }, { text: "" });
      return;
    }

    const claim = service.claimUpdates(ctx.settings.updateMode ?? DEFAULT_UPDATE_MODE);
    if (claim.status !== "granted") {
      ctx.output.result({ status: "none", reason: claim.reason, changes: [] }, { text: "" });
      return;
    }

    const lookup = changesById(claim);
    const changes = claim.items.map((item) => {
      const deltaItem = lookup.get(item.id);
      return {
        id: item.id,
        kind: deltaItem?.kind ?? "added",
        name: ctx.localize(item.name),
        summary: ctx.localize(item.summary),
        note: deltaItem ? ctx.localize(deltaItem.note) : "",
        entry: item.entry,
      };
    });

    ctx.output.result(
      {
        status: "delta",
        trigger: claim.trigger,
        from_version: claim.delta?.fromVersion,
        to_version: claim.delta?.toVersion,
        read_command: service.readCommand,
        count: changes.length,
        changes,
      },
      // This is the pull path: show every change. The 5-item red line governs proactive push only.
      {
        text: ctx.localize(
          reachBlockLocalized(claim, service.readCommand, { cap: Number.POSITIVE_INFINITY }),
        ),
      },
    );
  },
});
