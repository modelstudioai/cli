import type { Facts } from "./facts.ts";
import { amount, formatted, type Chart } from "./guided-data.ts";

export const escapeHtml = (value: unknown) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
export function chartHtml(chart: Chart, resolve: (name: string) => string, zh: boolean) {
  const { rows, type } = chart;
  const name = (value: unknown) => escapeHtml(resolve(String(value)));
  const title = escapeHtml(chart.title.replace(/\bM\d+\b/g, resolve));
  const figure = (content: string, extra = "") =>
    `<figure><figcaption>${title}${extra ? `<small>${escapeHtml(extra)}</small>` : ""}</figcaption>${content}</figure>`;
  const value = (row: Chart["rows"][number], field: string) =>
    escapeHtml(formatted(row, field, zh) ?? "—");
  const first = rows[0]!;
  if (type === "budget") {
    const spent = Number(first.budgetUsedPercent);
    return figure(
      `<div class="meter"><i style="width:${Math.max(0, Math.min(spent, 100))}%"></i></div><div class="ends"><span>${value(first, "current")} / ${value(first, "budget")}</span><b>${value(first, "budgetUsedPercent")}</b></div>`,
    );
  }
  if (type === "drivers" || type === "compare") {
    const drivers = type === "drivers";
    const header = zh
      ? ["指标", "上期", "本期", drivers ? "本期 / 上期" : "增减"]
      : ["Metric", "Previous", "Current", drivers ? "Multiple" : "Change"];
    return figure(
      `<table><thead><tr>${header.map((label) => `<th>${label}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr><td>${name(row.name)}</td><td>${value(row, "previous")}</td><td>${value(row, "current")}</td><td>${value(row, drivers ? "factor" : "delta")}</td></tr>`).join("")}</tbody></table>`,
    );
  }
  if (type === "series") {
    const max = Math.max(...rows.map((row) => Number(row.current)));
    return figure(
      `<div class="series">${rows
        .map((row, index) => {
          const current = Number(row.current);
          const label = String(row.date).slice(5);
          const show =
            (rows.length <= 8 && amount(current, zh, !!row.currency).length <= 9) ||
            (current === max && index === rows.findIndex((entry) => entry.current === max));
          return `<div class="day${current === max ? " peak" : ""}${index === 0 ? " first" : index === rows.length - 1 ? " last" : ""}" title="${escapeHtml(label + " · " + formatted(row, "current", zh))}"><div class="col" style="height:${max ? (current * 100) / max : 0}%"><b>${show ? amount(current, zh, !!row.currency) : ""}</b></div><small>${rows.length <= 8 || index % Math.ceil(rows.length / 7) === 0 ? escapeHtml(label) : ""}</small></div>`;
        })
        .join("")}</div>`,
      (zh ? "峰值 " : "Peak ") +
        formatted(
          rows.find((row) => row.current === max)!,
          "current",
          zh,
        ),
    );
  }
  const signed = type === "changes";
  const field = signed ? "delta" : "current";
  const max = Math.max(...rows.map((row) => Math.abs(Number(row[field]))));
  const split = signed || rows.some((row) => Number(row[field]) < 0);
  const useShare =
    !split &&
    rows.every(
      (row) =>
        typeof row.sharePercent === "number" && row.sharePercent >= 0 && row.sharePercent <= 100,
    );
  const bars = rows
    .map((row) => {
      const current = Number(row[field]);
      const width = useShare
        ? Number(row.sharePercent)
        : max
          ? (Math.abs(current) * (split ? 50 : 100)) / max
          : 0;
      const start = split ? (current < 0 ? 50 - width : 50) : 0;
      const share = !signed && row.sharePercent !== undefined ? value(row, "sharePercent") : "";
      return `<div class="bar"><span>${name(row.name)}</span><div class="track${split ? " split" : ""}"><i class="${current < 0 ? "negative" : "positive"}" style="left:${start}%;width:${width}%"></i></div><b>${value(row, field)}${share ? `<small>${share}</small>` : ""}</b></div>`;
    })
    .join("");
  return figure(bars, signed ? (zh ? "仅比较两期都有数据的项" : "Matched rows only") : "");
}
const css = `
*{box-sizing:border-box}html{color-scheme:light}body{margin:0;background:#f1f3fa;color:#17243f;font:15px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
main{max-width:900px;margin:28px auto;background:white;box-shadow:0 10px 42px #2826600c;padding:30px 42px 34px;border-top:5px solid #5b48e4}
.meta,figcaption,.ends{display:flex;align-items:center;justify-content:space-between;gap:6px 16px;flex-wrap:wrap}
.notice{margin-top:10px;padding:6px 10px;background:#fff7df;color:#744805;font-size:13px;border-left:3px solid #d39c32}
.scope{font-size:12px;line-height:1.5;color:#526179;margin-top:6px;overflow-wrap:anywhere}.meta{font-size:13px;color:#596988}.meta b{letter-spacing:.08em;color:#503ccc}.icon{vertical-align:-2px;display:inline-block;width:16px;height:14px;margin-right:8px;background:linear-gradient(125deg,transparent 24%,#6853ee 25% 45%,transparent 46% 54%,#6853ee 55% 75%,transparent 76%)}
h1,h2,p{margin:0;white-space:pre-wrap}h1{font-size:28px;line-height:1.35;letter-spacing:-.025em;margin:20px 0 9px}header p{font-size:16px}
p{color:#34445f}aside{display:flex;flex-wrap:wrap;padding:18px 8px;background:#f2f1ff;border-radius:9px;margin-top:20px;gap:16px 0}
.kpi{flex:1 1 150px;padding:0 18px;color:#51567d;font-size:13px}.kpi+.kpi{border-left:1px solid #d8d7f3}.kpi strong{display:block;color:#4937c0;font-size:clamp(21px,3vw,28px);line-height:1.35;letter-spacing:-.035em;margin-top:3px}
section{padding:20px 0;break-inside:avoid}section+section{border-top:1px solid #dee3f0}h2{font-size:19px;line-height:1.45}section>*+*{margin-top:8px}
figure{margin:12px 0 6px;padding:12px 16px;border:1px solid #dce2f0;border-radius:8px;break-inside:avoid}figcaption{font-size:14px;font-weight:600;color:#34445f;margin-bottom:8px}small{color:#5f708d;font-size:12px;font-weight:400}
.bar{display:grid;align-items:center;grid-template-columns:27% 1fr 29%;gap:8px;font-size:13px;padding:3px 0}.bar b{text-align:right}.bar b small{margin-left:8px}
.track,.meter{border-radius:4px;background:#eef1f8;position:relative;height:10px}.track i,.meter i{position:absolute;height:100%;border-radius:3px;background:#6352da}.track i.negative{background:#098875}.split:after{position:absolute;content:"";left:50%;height:16px;top:-3px;border-left:1px solid #7f8da6}
.meter{height:14px;margin:12px 0 6px}.ends{font-size:14px}
table{border-collapse:collapse;width:100%;text-align:right;font-size:14px}th,td{padding:5px 8px}th{font-size:12px;color:#586880;background:#f4f6fb;font-weight:500}th:first-child,td:first-child{text-align:left}td{border-top:1px solid #eef1f8}td:last-child{font-weight:600;color:#4532b8}
.series{display:flex;gap:4px;margin:32px 0 28px;height:84px;border-bottom:1px solid #dce1f0}.day{flex:1;display:flex;align-items:end;justify-content:center;position:relative}.col{width:62%;max-width:54px;background:#aea6f2;min-height:1px;border-radius:4px 4px 0 0}.day b,.day small{position:absolute;text-align:center;left:50%;transform:translateX(-50%);white-space:nowrap}.day b{font-size:12px;margin-top:-22px;color:#475579}.day small{bottom:-24px}.peak .col{background:#5b48e4}.peak b{color:#4532b8}
footer{break-inside:avoid;background:#ebf7f4;color:#105b57;border-left:4px solid #0e897e;padding:12px 16px;border-radius:0 6px 6px 0}footer b{font-size:13px;display:block;margin-bottom:2px}footer p{color:#164745}
@media screen and (max-width:700px){main{margin:0;padding:19px}h1{font-size:24px}.kpi{padding:0 10px;font-size:12px;flex-basis:125px}.kpi strong{font-size:21px}figure{padding:10px}th,td{padding:5px 3px;font-size:12px}.bar{grid-template-columns:1fr 1fr;gap:4px}.track{grid-column:1/-1;grid-row:2}.day:not(.peak) b{display:none}.day small{font-size:10px}.day:nth-child(even) small{display:none}.series{gap:1px}}
@page{size:A4;margin:12mm 13mm}
@media print{*{print-color-adjust:exact;-webkit-print-color-adjust:exact}body{background:white;font-size:14px}main{padding:14px 0 0;margin:0;box-shadow:none}header p{font-size:15px}h1{font-size:26px;margin-top:14px}aside{padding:14px 4px;margin-top:15px}.kpi strong{font-size:24px}section{padding:14px 0}figure{padding:9px 14px;margin:9px 0 4px}h2{font-size:17px}figcaption{margin-bottom:5px}.series{height:68px}.bar{padding:2px 0}th,td{padding:4px 6px}}
.day.first b{left:0;transform:none}.day.last b{left:auto;right:0;transform:none}h1,h2{text-wrap:balance}p{text-wrap:pretty}.kpi strong{font-size:clamp(20px,2.6vw,26px)}.kpi .long{font-size:20px}
@media print{
  .kpi strong{font-size:23px}.kpi .long{font-size:19px;line-height:1.63}
  main.compact{padding-top:10px;line-height:1.45}
  .compact h1{font-size:24px;line-height:1.25;margin:12px 0 5px}
  .compact header p{font-size:14px}
  .compact aside{margin-top:12px;padding:10px 0}
  .compact section{padding:11px 0}.compact section p{margin-top:5px}
  .compact figure{padding:6px 14px;margin:7px 0 3px}.compact figcaption{font-size:13px;margin-bottom:4px}
  .compact .bar{padding:1px 0}
  .compact .series{height:58px;margin:24px 0}
  .compact th,.compact td{padding:3px 6px;font-size:13px}
  .compact footer{padding:8px 13px}
}

`;
export function reportPage({
  facts,
  zh,
  title,
  scope,
  summary,
  cards,
  sections,
  next,
  partial,
}: {
  facts: Facts;
  zh: boolean;
  title: string;
  scope?: string;
  summary: string;
  cards: { name: string; label: string; value: string }[];
  sections: string;
  next: string;
  partial: boolean;
}) {
  const compact =
    (sections.match(/<figure>/g)?.length ?? 0) >= 3 ||
    (sections.match(/<section>/g)?.length ?? 0) >= 3;
  const dates = (period: Facts["period"]) => period.start + " – " + period.end;
  const label =
    facts.kind === "billing"
      ? zh
        ? "账单分析"
        : "Billing analysis"
      : zh
        ? "用量分析"
        : "Usage analysis";
  return `<!DOCTYPE html><html lang="${zh ? "zh-CN" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title || label}</title><style>${css}</style></head>
<body><main class="${compact ? "compact" : "regular"}"><div class="meta"><b><i class="icon"></i>BAILIAN　/　${label}</b><span>${dates(facts.period)}${facts.previousPeriod ? (zh ? "　对比　" : " vs ") + dates(facts.previousPeriod) : ""}</span></div>
${scope ? `<div class="scope">${escapeHtml(scope)}</div>` : ""}
${partial ? '<div class="notice">' + (zh ? "部分解读未通过核验，已省略。请以报告中的数据和图表为准。" : "Partial report. Unverified statements were omitted. Refer to the figures and charts.") + "</div>" : ""}
<header><h1>${title || label}</h1>${summary ? "<p>" + summary + "</p>" : ""}</header>
<aside>${cards.map((card) => `<div class="kpi">${escapeHtml(card.name ? card.name + " · " : "")}${escapeHtml(card.label)}<strong class="${card.value.length > 13 ? "long" : ""}">${escapeHtml(card.value)}</strong></div>`).join("")}</aside>
${sections}${next ? "<footer><b>" + (zh ? "下一步核查" : "Next check") + "</b><p>" + next + "</p></footer>" : ""}</main></body></html>`;
}
