import {
  buildDoctorReport,
  defineCommand,
  formatCommand,
  type DoctorCheckResult,
} from "bailian-cli-core";
import { emitDoctorReport } from "./emit.ts";
import { buildDoctorLocalContext, doctorCredentialState } from "./local-context.ts";
import { doctorRuntimeSources } from "./runtime-sources.ts";
import {
  checkAgent,
  checkAgentMcp,
  checkCompat,
  checkConfig,
  checkIdentity,
  checkPath,
  checkVersion,
} from "./checks.ts";

/**
 * `bl doctor` — offline local checkup. Fixed-ID checks, resolved from the
 * same pure core functions the business commands use. No network, no writes,
 * no credential refresh: safe under a read-only HOME. `identity.server_side_verify`
 * and `agent` deep checks are intentionally `not_run` and delegated to explicit
 * subcommands, so completion reflects only the checks this mode can judge.
 */
export default defineCommand({
  description: {
    "en-US": "Run an offline local checkup of the Bailian CLI",
    "zh-CN": "对百炼 CLI 做离线本机体检",
  },
  auth: "none",
  offline: true,
  usageArgs: "[flags]",
  exampleArgs: ["", "--output json"],
  notes: [
    {
      "en-US":
        "Offline by design: reports local state only. Managed MCP registrations are read from disk; credential validity, network reachability, and MCP connectivity are not probed here.",
      "zh-CN":
        "默认离线：仅报告本机状态。托管 MCP 注册会只读核对；凭证有效性、网络可达与 MCP 连通不在此探测。",
    },
  ],
  async run(ctx) {
    const { identity, settings, localize } = ctx;
    const context = buildDoctorLocalContext(identity, settings, doctorRuntimeSources(ctx));
    const checks: DoctorCheckResult[] = [
      await checkPath(identity, context, localize),
      checkVersion(identity, context, localize),
      checkCompat(identity, context, localize),
      checkConfig(identity, context, localize),
      checkIdentity(identity, context, localize),
      checkAgent(identity, localize),
      checkAgentMcp(identity, localize),
    ];

    const report = buildDoctorReport({
      command: "doctor",
      mode: "offline",
      checks,
      target: { profile: context.profileName, install: context.installMethod },
      credentials: doctorCredentialState(context),
    });
    // Point the reader at the entries that can close what this offline run
    // deliberately left unjudged, so "not verified" never reads as "fine".
    const unjudged = checks.filter(
      (check) =>
        check.status === "unknown" ||
        (check.subchecks ?? []).some((sub) => sub.status === "unknown"),
    );
    const extraHints = unjudged.length
      ? [
          localize({
            "en-US": `Close the gaps: ${formatCommand(identity, "doctor auth")} · ${formatCommand(identity, "doctor account")}`,
            "zh-CN": `继续核验：${formatCommand(identity, "doctor auth")} · ${formatCommand(identity, "doctor account")}`,
          }),
        ]
      : [];
    emitDoctorReport(ctx, report, "doctor", extraHints);
  },
});
