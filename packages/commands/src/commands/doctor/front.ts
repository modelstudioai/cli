/**
 * `doctor ["question"]`: the diagnostic front door. Without a question it runs
 * the account-wide health menu (credentials, configuration, errors, traffic,
 * quota, entitlement, telemetry availability); a question is carried into the
 * plan/synthesis context.
 */
import { defineCommand, type DoctorRequest } from "bailian-cli-core";
import { DOCTOR_TIME_FLAGS, emitDoctorReport, runDoctorAgent } from "./shared.ts";

export default defineCommand({
  description: {
    "en-US": "Run a Bailian health diagnosis (optionally guided by a question)",
    "zh-CN": "执行百炼健康诊断（可附带问题描述）",
  },
  auth: "apiKey",
  optionalConsole: true,
  defaultOutput: "json",
  defaultInteractiveOutput: "text",
  usageArgs: "[<question>] [flags]",
  positionals: [{ name: "question", valueHint: "<question>", required: false }],
  flags: {
    ...DOCTOR_TIME_FLAGS,
  },
  exampleArgs: [
    "",
    {
      "en-US": '"Why are my calls failing with 429?"',
      "zh-CN": '"为什么我的调用一直报 429？"',
    },
    "--days 1 --output json",
  ],
  async run(ctx) {
    const flags = ctx.flags;
    const question = ctx.positionals?.question;
    const request: DoctorRequest = {
      command: "doctor",
      evidence: {},
      target: flags.days !== undefined ? { days: flags.days } : {},
      ...(question ? { question } : {}),
      deep: false,
      dryRun: ctx.settings.dryRun,
    };
    const report = await runDoctorAgent(ctx, request, {
      days: flags.days,
      startTime: flags.startTime,
      endTime: flags.endTime,
    });
    emitDoctorReport(ctx, report);
  },
});
