/**
 * `doctor endpoint <id>`: map a dedicated endpoint to its model/workspace and
 * cross-check instances, provisioned capacity and credential domains.
 */
import { defineCommand, type DoctorRequest } from "bailian-cli-core";
import { emitDoctorReport, runDoctorAgent } from "./shared.ts";

export default defineCommand({
  description: {
    "en-US": "Diagnose a dedicated endpoint: model mapping, instances and capacity",
    "zh-CN": "诊断专属接入点：模型映射、实例与预留容量",
  },
  auth: "apiKey",
  optionalConsole: true,
  defaultOutput: "json",
  defaultInteractiveOutput: "text",
  usageArgs: "<endpoint-id> [flags]",
  positionals: [{ name: "endpointId", valueHint: "<endpoint-id>", required: true }],
  exampleArgs: ["<endpoint-id>", "<endpoint-id> --output json"],
  async run(ctx) {
    const endpointId = ctx.positionals?.endpointId;
    const request: DoctorRequest = {
      command: "doctor.endpoint",
      evidence: {},
      target: endpointId ? { endpointId } : {},
      deep: false,
      dryRun: ctx.settings.dryRun,
    };
    const report = await runDoctorAgent(ctx, request);
    emitDoctorReport(ctx, report);
  },
});
