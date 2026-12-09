import { defineCommand } from "bailian-cli-core";

/**
 * Local read entry for the capability list (a pull).
 *
 * The source of truth is the snapshot shipped with the installed version: readable
 * offline, no network, no credentials. Reading it consumes no reach opportunity, so a
 * host may read it repeatedly and a user may ask for the full list any time.
 */
export default defineCommand({
  description: {
    "en-US": "Read the capability catalog bundled with the installed CLI",
    "zh-CN": "读取随已装 CLI 附带的能力清单",
  },
  auth: "none",
  usageArgs: "[flags]",
  exampleArgs: ["", "--output json"],
  notes: [
    {
      "en-US":
        "Offline and read-only for reach purposes: listing never consumes a reach opportunity, never checks for updates and never sends telemetry. On the first read it may create the local diff baseline used by later upgrade deltas.",
      "zh-CN":
        "对触达而言是只读的：查看清单不消费任何一次触达机会，不检查更新，也不发遥测。首次读取会建立本地比对基线，供之后升级时算出增量。",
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
      ctx.output.result({ status: "unavailable", count: 0, capabilities: [] }, { text: "" });
      return;
    }

    const view = service.list();
    const capabilities = view.items.map((item) => ({
      id: item.id,
      name: ctx.localize(item.name),
      summary: ctx.localize(item.summary),
      entry: item.entry,
      ...(item.t1Rank === undefined ? {} : { first_run_rank: item.t1Rank }),
    }));

    const lines = capabilities.map(
      (item, position) => `${position + 1}. ${item.name} — ${item.summary}\n   ${item.entry}`,
    );

    ctx.output.result(
      {
        status: "ok",
        version: view.version,
        read_command: view.readCommand,
        count: capabilities.length,
        capabilities,
      },
      { text: lines.join("\n") },
    );
  },
});
