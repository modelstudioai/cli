import { defineCommand, effectiveConsoleGatewayConfig, MODEL_LIST_API } from "bailian-cli-core";
import { ansi, renderBoxTable } from "bailian-cli-runtime";
import { METRICS_API } from "../shared/telemetry.ts";
import { calculateRPM, calculateTPM, fetchAllModelsWithQpm, fetchMonitorData } from "./shared.ts";

interface CheckRow {
  model: string;
  rpmUsage: number;
  rpmLimit: number;
  tpmUsage: number;
  tpmLimit: number;
  rpmQuotaLeft: number | null;
  tpmQuotaLeft: number | null;
  rpmQuotaLabel: string | null;
  tpmQuotaLabel: string | null;
}

function renderTable(rows: CheckRow[]): string {
  const color = ansi(process.stdout);
  const headers = ["Model", "RPM Used/Limit", "TPM Used/Limit", "Status", "RPM Left", "TPM Left"];

  const rpmPercents = rows.map((r) => r.rpmQuotaLeft);
  const rpmLabels = rows.map((r) => r.rpmQuotaLabel);
  const tpmPercents = rows.map((r) => r.tpmQuotaLeft);
  const tpmLabels = rows.map((r) => r.tpmQuotaLabel);

  const tableRows = rows.map((r) => {
    const rpmStr = r.rpmUsage < 0 ? "-" : `${r.rpmUsage}/${r.rpmLimit}`;
    const tpmStr = r.tpmUsage < 0 ? "-" : `${r.tpmUsage}/${r.tpmLimit}`;
    const maxPct = Math.max(
      r.rpmLimit > 0 ? (r.rpmUsage / r.rpmLimit) * 100 : 0,
      r.tpmLimit > 0 ? (r.tpmUsage / r.tpmLimit) * 100 : 0,
    );
    const status =
      r.rpmUsage < 0
        ? "-"
        : maxPct >= 100
          ? "Rate Limited"
          : maxPct >= 80
            ? "Near limit"
            : "Normal";
    return [r.model, rpmStr, tpmStr, status, "", ""];
  });

  const lines = renderBoxTable({
    headers,
    rows: tableRows,
    align: ["left", "right", "right", "left", "left", "left"],
    barColumns: [
      { index: 4, percents: rpmPercents, labels: rpmLabels, width: 15 },
      { index: 5, percents: tpmPercents, labels: tpmLabels, width: 15 },
    ],
    cellColor: (rowIndex, colIndex, value) => {
      if (colIndex === 3) {
        // Status 列着色
        if (value === "Rate Limited") return color.red(value);
        if (value === "Near limit") return color.yellow(value);
        if (value === "Normal") return color.green(value);
      }
      return undefined;
    },
  });

  return lines.join("\n");
}

export default defineCommand({
  description: {
    "en-US": "Check current usage against rate limits",
    "zh-CN": "根据限流额度检查当前用量",
  },
  auth: "console",
  usageArgs: "[--model <model>] [flags]",
  flags: {
    model: {
      type: "string",
      valueHint: "<model>",
      description: {
        "en-US": "Model name(s), comma-separated",
        "zh-CN": "模型名称，多个名称以逗号分隔",
      },
    },
    period: {
      type: "string",
      valueHint: "<minutes>",
      description: {
        "en-US": "Query usage for the last N minutes (default: 2)",
        "zh-CN": "查询最近 N 分钟的用量（默认：2）",
      },
    },
  },
  exampleArgs: [
    "",
    "--model qwen3.6-plus",
    "--period 5",
    "--model qwen3.6-plus,qwen-turbo",
    "--output json",
  ],
  validate: (f) =>
    (Number(f.period) || 2) < 1 ? "--period must be at least 1 minute." : undefined,
  async run(ctx) {
    const { settings, flags } = ctx;
    const modelFlag = flags.model || undefined;
    const windowMinutes = Number(flags.period) || 2;
    const format = settings.output;

    if (settings.dryRun) {
      ctx.output.result({
        apis: [MODEL_LIST_API, METRICS_API],
        ...effectiveConsoleGatewayConfig(settings),
      });
      return;
    }

    let models = await fetchAllModelsWithQpm(ctx.client);

    if (modelFlag) {
      const names = new Set(
        modelFlag
          .split(",")
          .map((n) => n.trim())
          .filter(Boolean),
      );
      models = models.filter((m) => names.has(m.model));
    }

    models = models.filter((m) => m.qpmInfo);

    if (models.length === 0) {
      ctx.output.result([], {
        text: ctx.localize({ "en-US": "No models found.", "zh-CN": "未找到模型。" }),
      });
      return;
    }

    const monitorResults = await Promise.all(
      models.map((m) => fetchMonitorData(ctx.client, m.model, windowMinutes)),
    );

    const checkRows: CheckRow[] = models.map((m, idx) => {
      const qpm = m.qpmInfo!;
      const modelDefault = qpm["model-default"];
      const userSpec = qpm["user-spec"];

      const rpmLimit =
        calculateRPM(userSpec, modelDefault?.count_limit_period) || calculateRPM(modelDefault);
      const tpmLimit =
        calculateTPM(userSpec, modelDefault?.usage_limit_period) || calculateTPM(modelDefault);

      const rpmUsage = monitorResults[idx].rpm;
      const tpmUsage = monitorResults[idx].tpm;

      // RPM Quota Left = 1 - (rpmUsage / rpmLimit) in percentage
      let rpmQuotaPercent: number | null = null;
      let rpmQuotaLabel: string | null = null;
      if (rpmUsage >= 0 && rpmLimit > 0) {
        rpmQuotaPercent = Math.max(0, 100 - (rpmUsage / rpmLimit) * 100);
        rpmQuotaLabel = rpmQuotaPercent.toFixed(1) + "%";
      }

      // TPM Quota Left = 1 - (tpmUsage / tpmLimit) in percentage
      let tpmQuotaPercent: number | null = null;
      let tpmQuotaLabel: string | null = null;
      if (tpmUsage >= 0 && tpmLimit > 0) {
        tpmQuotaPercent = Math.max(0, 100 - (tpmUsage / tpmLimit) * 100);
        tpmQuotaLabel = tpmQuotaPercent.toFixed(1) + "%";
      }

      return {
        model: m.model,
        rpmUsage,
        rpmLimit,
        tpmUsage,
        tpmLimit,
        rpmQuotaLeft: rpmQuotaPercent,
        tpmQuotaLeft: tpmQuotaPercent,
        rpmQuotaLabel,
        tpmQuotaLabel,
      };
    });

    ctx.output.result(checkRows, format === "text" ? { text: renderTable(checkRows) } : undefined);
  },
});
