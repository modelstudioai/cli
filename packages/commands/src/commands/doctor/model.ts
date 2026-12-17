/**
 * `doctor model <model>`: aggregated model-level diagnosis — availability,
 * error distribution, traffic/latency, quota pressure, entitlement, telemetry
 * availability and deprecation risk, with optional failure samples (--deep).
 */
import { defineCommand, type DoctorRequest } from "bailian-cli-core";
import { DOCTOR_TIME_FLAGS, emitDoctorReport, runDoctorAgent } from "./shared.ts";

export default defineCommand({
  description: {
    "en-US": "Diagnose a model: errors, latency, quota, entitlement and deprecation risk",
    "zh-CN": "诊断指定模型：错误、延迟、配额、权益与下线风险",
  },
  auth: "apiKey",
  optionalConsole: true,
  defaultOutput: "json",
  defaultInteractiveOutput: "text",
  usageArgs: "<model> [flags]",
  positionals: [{ name: "model", valueHint: "<model>", required: true }],
  flags: {
    deep: {
      type: "switch",
      description: {
        "en-US": "Also collect recent failure request samples",
        "zh-CN": "同时采集近期失败请求样本",
      },
    },
    ...DOCTOR_TIME_FLAGS,
  },
  exampleArgs: ["qwen-plus", "qwen-plus --deep --days 1", "qwen-plus --output json"],
  async run(ctx) {
    const flags = ctx.flags;
    const model = ctx.positionals?.model;
    const request: DoctorRequest = {
      command: "doctor.model",
      evidence: {},
      target: {
        ...(model ? { model } : {}),
        ...(flags.days !== undefined ? { days: flags.days } : {}),
      },
      deep: flags.deep === true,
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
