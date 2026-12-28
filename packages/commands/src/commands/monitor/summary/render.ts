/** Human-readable rendering of the monitor summary report (`--output text`). */
import { ansi, displayWidth, padEnd, renderBoxTable } from "bailian-cli-runtime";
import type { LocalizedText, MonitorSummaryReport } from "bailian-cli-core";
import { formatNumber } from "../../shared/format.ts";

function percent(value: number | null | undefined): string {
  return value == null ? "-" : `${(value * 100).toFixed(2)}%`;
}

function switchText(value: boolean | null, localize: (text: LocalizedText) => string): string {
  if (value === null) return localize({ "en-US": "Never configured", "zh-CN": "未配置" });
  return value ? "On" : "Off";
}

export function renderSummaryText(
  report: MonitorSummaryReport,
  localize: (text: LocalizedText) => string,
): string {
  const color = ansi(process.stdout);
  const chunks: string[] = [];

  chunks.push(
    color.bold(localize({ "en-US": "Stability Summary", "zh-CN": "稳定性研判摘要" })) +
      color.dim(
        ` · ${report.period.start} ~ ${report.period.end} (${report.period.timezone})` +
          ` · ${localize({ "en-US": "workspace", "zh-CN": "空间" })} ${report.scope.workspaceId ?? localize({ "en-US": "default", "zh-CN": "默认" })}` +
          ` · ${localize({ "en-US": "depth", "zh-CN": "深度" })} ${report.analysis.depth}\n\n`,
      ),
  );
  chunks.push(`${report.headline}\n`);
  chunks.push(`${color.dim(report.summary)}\n\n`);

  // --- totals ---------------------------------------------------------------
  const totals = report.totals;
  const totalRows: Array<[string, string]> = [
    [
      localize({ "en-US": "Models Called", "zh-CN": "调用模型数" }),
      formatNumber(totals.resourceCount ?? 0),
    ],
    [
      localize({ "en-US": "Total Calls", "zh-CN": "总调用" }),
      totals.callCount == null ? "-" : formatNumber(totals.callCount),
    ],
    [
      localize({ "en-US": "Failed Calls", "zh-CN": "失败调用" }),
      totals.callFailedCount == null ? "-" : formatNumber(totals.callFailedCount),
    ],
    [localize({ "en-US": "Failure Rate", "zh-CN": "失败率" }), percent(totals.failureRate)],
    ["4xx", totals.call4xxErrorCount == null ? "-" : formatNumber(totals.call4xxErrorCount)],
    ["5xx", totals.call5xxErrorCount == null ? "-" : formatNumber(totals.call5xxErrorCount)],
  ];
  if (totals.status !== "ok") {
    totalRows.push([
      localize({ "en-US": "Totals Status", "zh-CN": "总量状态" }),
      `${totals.status}${totals.reasonCode ? ` (${totals.reasonCode})` : ""}`,
    ]);
  }
  const labelWidth = Math.max(...totalRows.map(([label]) => displayWidth(label)));
  for (const [label, value] of totalRows) {
    chunks.push(`${color.bold(padEnd(label, labelWidth + 2))}${value}\n`);
  }
  chunks.push("\n");

  // --- failing models ---------------------------------------------------------
  if (report.models.length === 0) {
    chunks.push(
      color.green(
        localize({ "en-US": "No failing models in this range.", "zh-CN": "窗口内没有失败模型。" }),
      ) + "\n\n",
    );
  } else {
    chunks.push(color.bold(localize({ "en-US": "Failing Models", "zh-CN": "失败模型" })) + "\n");
    const lines = renderBoxTable({
      headers: [
        localize({ "en-US": "Model", "zh-CN": "模型" }),
        localize({ "en-US": "Calls", "zh-CN": "调用" }),
        localize({ "en-US": "Failed", "zh-CN": "失败" }),
        localize({ "en-US": "Fail%", "zh-CN": "失败率" }),
        localize({ "en-US": "Level", "zh-CN": "等级" }),
        localize({ "en-US": "Cause", "zh-CN": "定性" }),
      ],
      rows: report.models.map((finding) => [
        finding.model,
        finding.callCount == null ? "-" : formatNumber(finding.callCount),
        finding.callFailedCount == null ? "-" : formatNumber(finding.callFailedCount),
        percent(finding.callFailedPercent),
        finding.level,
        finding.cause.label,
      ]),
      align: ["left", "right", "right", "right", "left", "left"],
      cellColor: (_rowIndex, columnIndex, value) => {
        if (columnIndex !== 4) return undefined;
        if (value === "alert") return color.red(value);
        if (value === "warning") return color.yellow(value);
        return color.green(value);
      },
    });
    for (const line of lines) chunks.push(line + "\n");
    chunks.push("\n");
  }

  // --- recommendations --------------------------------------------------------
  for (const recommendation of report.recommendations) {
    chunks.push(color.bold(recommendation.title) + "\n");
    for (const line of recommendation.evidence) {
      chunks.push(`  ${color.dim(line)}\n`);
    }
    recommendation.actionSteps.forEach((step, index) => {
      chunks.push(`  ${index + 1}. ${step}\n`);
    });
    const unavailable = recommendation.diagnostics.filter((row) => !row.contentAvailable).length;
    if (recommendation.diagnostics.length > 0) {
      chunks.push(
        color.dim(
          `  ${localize({
            "en-US": `Samples: ${recommendation.diagnostics.length} (${unavailable} without request/response content)`,
            "zh-CN": `失败采样：${recommendation.diagnostics.length} 条（${unavailable} 条无请求/响应正文）`,
          })}\n`,
        ),
      );
    }
    chunks.push("\n");
  }

  // --- todos ------------------------------------------------------------------
  if (report.todos.length > 0) {
    chunks.push(color.bold(localize({ "en-US": "Todos", "zh-CN": "待办清单" })) + "\n");
    for (const todo of report.todos) {
      chunks.push(`  [${todo.priority}] ${todo.title} · ${todo.ownerLabel}\n`);
      chunks.push(`    ${todo.action}\n`);
    }
    chunks.push("\n");
  }

  // --- coverage -----------------------------------------------------------------
  const coverage = report.coverage;
  chunks.push(color.bold(localize({ "en-US": "Coverage", "zh-CN": "覆盖与口径" })) + "\n");
  const coverageRows: Array<[string, string]> = [
    [
      localize({ "en-US": "Alert Rules", "zh-CN": "告警规则" }),
      coverage.alertRules.count == null
        ? localize({ "en-US": "unknown", "zh-CN": "未知" })
        : `${coverage.alertRules.count} (${localize({ "en-US": "uncovered failing models", "zh-CN": "未覆盖失败模型" })}: ${coverage.alertRules.uncoveredFailedModels.length})`,
    ],
    [
      localize({ "en-US": "Audit Log Switch", "zh-CN": "审计日志开关" }),
      switchText(coverage.logSwitches.audit, localize),
    ],
    [
      localize({ "en-US": "Inference Log Switch", "zh-CN": "推理日志开关" }),
      switchText(coverage.logSwitches.inference, localize),
    ],
    [
      localize({ "en-US": "Metric Delivery", "zh-CN": "监控投递" }),
      switchText(coverage.deliverySwitch, localize),
    ],
    [
      localize({ "en-US": "Sampling", "zh-CN": "采样口径" }),
      localize({
        "en-US": `${coverage.sampling.rowsPerModel} rows/model, audit retention ${coverage.auditRetentionHours}h, not a full scan`,
        "zh-CN": `每模型 ${coverage.sampling.rowsPerModel} 行，审计保留 ${coverage.auditRetentionHours} 小时，非全量`,
      }),
    ],
    [localize({ "en-US": "Workspace", "zh-CN": "空间口径" }), coverage.workspaceResolution],
  ];
  const coverageWidth = Math.max(...coverageRows.map(([label]) => displayWidth(label)));
  for (const [label, value] of coverageRows) {
    chunks.push(`${color.bold(padEnd(label, coverageWidth + 2))}${value}\n`);
  }
  for (const row of coverage.quotaPressure) {
    chunks.push(
      color.dim(
        `  ${row.model}: RPM ${row.rpmUsage ?? "-"}/${row.rpmLimit ?? "-"}, TPM ${row.tpmUsage ?? "-"}/${row.tpmLimit ?? "-"} (${localize({ "en-US": "instantaneous", "zh-CN": "瞬时值" })})\n`,
      ),
    );
  }
  chunks.push("\n");

  // --- evidence gaps ------------------------------------------------------------
  if (report.analysis.deepDiveMissing.length > 0 || report.analysis.fetchErrors.length > 0) {
    chunks.push(color.bold(localize({ "en-US": "Evidence Gaps", "zh-CN": "证据缺口" })) + "\n");
    for (const gap of report.analysis.deepDiveMissing) chunks.push(`  - ${gap}\n`);
    for (const failure of report.analysis.fetchErrors) {
      chunks.push(`  - ${failure.source}: ${failure.message}\n`);
    }
    chunks.push("\n");
  }

  if (report.handoff.drilldown.length > 0) {
    chunks.push(
      color.dim(localize({ "en-US": "Next:", "zh-CN": "下一步：" })) +
        "\n" +
        report.handoff.drilldown.map((command) => color.dim(`  ${command}`)).join("\n") +
        "\n",
    );
  }

  return chunks.join("").replace(/\n$/, "");
}
