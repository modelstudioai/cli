import { BailianError, ExitCode } from "bailian-cli-core";
import type { Facts } from "./facts.ts";
import type { Evidence } from "./prompt.ts";

type Section = { heading: string; body: string; chart: string };
type Narrative = { title: string; summary: string; sections: Section[]; next: string };
const escape = (value: unknown) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
function invalid(): never {
  throw new BailianError(
    "The model returned an incomplete report or invalid chart choice. No file saved. / 模型返回的报告不完整或图表选择无效，未保存文件。",
    ExitCode.GENERAL,
  );
}
function readNarrative(content: string): Narrative {
  let data: Narrative;
  try {
    data = JSON.parse(content);
  } catch {
    invalid();
  }
  const prose = (value: unknown) =>
    typeof value === "string" && value.trim().length > 0 && !value.includes("\0");
  if (
    !data ||
    Object.keys(data).length !== 4 ||
    ![data.title, data.summary, data.next].every(prose) ||
    !Array.isArray(data.sections) ||
    !data.sections.length ||
    !data.sections.every(
      (section) =>
        section &&
        Object.keys(section).length === 3 &&
        prose(section.heading) &&
        prose(section.body) &&
        typeof section.chart === "string",
    )
  )
    invalid();
  return data;
}

const names: Record<string, [string, string]> = {
  MODEL_USAGE_CALL_COUNT: ["调用次数", "Calls"],
  TOKEN: ["Token", "Tokens"],
  MEDIA_DURATION: ["媒体时长", "Media duration"],
  IMAGE_COUNT: ["图片数", "Images"],
  PDF_PAGE_COUNT: ["PDF 页数", "PDF pages"],
  SPEECH_SYNTHESIS_CHARACTER: ["语音合成字符", "Speech characters"],
  VOICE_REPLICA_COUNT: ["音色复刻", "Voice replicas"],
  TOOL_CALL_COUNT: ["工具调用", "Tool calls"],
};
function formatValue(value: number, zh: boolean) {
  return value.toLocaleString(zh ? "zh-CN" : "en-US", {
    maximumFractionDigits: value !== 0 && Math.abs(value) < 0.01 ? 12 : 2,
  });
}
function unitLabel(row: Evidence[string], zh: boolean) {
  const unit = String(row.currency ?? row.unit ?? "");
  const localized: Record<string, string> = {
    times: "次",
    seconds: "秒",
    images: "张",
    characters: "字符",
    pages: "页",
    count: "次",
  };
  return zh ? (localized[unit] ?? unit) : unit;
}
function caption(row: Evidence[string], zh: boolean) {
  const label = row.currency
    ? zh
      ? "费用"
      : "Amount"
    : (names[String(row.code)]?.[zh ? 0 : 1] ?? String(row.code));
  const unit = unitLabel(row, zh);
  return escape(label + (!unit || /^tokens?$/i.test(unit) ? "" : " · " + unit));
}
function chartFor(id: string, evidence: Evidence, zh: boolean) {
  if (!id) return "";
  const item = evidence[id];
  if (
    !item ||
    !["bill", "usage", "bill-group", "model-usage", "bill-peak", "usage-peak"].includes(
      String(item.kind),
    )
  )
    invalid();
  const all = Object.values(evidence);
  const billing = String(item.kind).startsWith("bill");
  const total = all.find((row) =>
    billing ? row.kind === "bill" : row.kind === "usage" && row.code === item.code,
  );
  const peak = item.kind === "bill-peak" || item.kind === "usage-peak";
  const metric = billing
    ? zh
      ? "费用"
      : "Amount"
    : (names[String(item.code)]?.[zh ? 0 : 1] ?? String(item.code));
  const format = (value: number) => formatValue(value, zh);
  const point = peak ? (item.amount ?? item.value) : item.current;
  if (typeof point !== "number") invalid();
  const groups = all
    .filter((row) =>
      item.kind === "bill"
        ? row.kind === "bill-group"
        : item.kind === "usage" && row.kind === "model-usage" && row.code === item.code,
    )
    .sort((left, right) => Number(right.current) - Number(left.current))
    .slice(0, 4);
  const rows = groups.length
    ? groups
    : [
        {
          name: item.name ?? (peak ? item.date : metric),
          current: point,
          previous: peak ? total?.current : item.previous,
        },
      ];
  const share =
    typeof item.sharePercent === "number" &&
    item.sharePercent >= 0 &&
    item.sharePercent <= 100 &&
    (peak || item.previous === undefined) &&
    typeof total?.current === "number" &&
    total.current > 0;
  if (share) {
    const percentage = format(Number(item.sharePercent)) + "%";
    return `<figure><figcaption><b>${caption(item, zh)}</b><span>${zh ? "占本期" : "Of period"} <strong>${percentage}</strong></span></figcaption>
    <div class="row"><b>${escape(item.name ?? item.date)}</b><div class="track"><i style="width:${Number(item.sharePercent)}%"></i></div><div class="value">${format(point)}<small> / ${format(Number(total?.current))}</small></div></div></figure>`;
  }
  const largest = Math.max(
    ...rows.flatMap((row) => [Math.abs(Number(row.current)), Math.abs(Number(row.previous ?? 0))]),
  );
  function bar(value: number, previous = false) {
    const width = largest ? (100 * Math.abs(value)) / largest : 0;
    return `<div class="track${previous ? " prior" : ""}"><i style="width:${width}%;${value < 0 ? "background:#b64b38" : ""}"></i></div>`;
  }
  const compared = rows.some((row) => typeof row.previous === "number");
  const labels = peak
    ? zh
      ? ["峰值日", "全期"]
      : ["Peak", "Period"]
    : zh
      ? ["本期", "上期"]
      : ["Current", "Previous"];
  return `<figure><figcaption><b>${caption(item, zh)}</b><span>${labels[0]}${compared ? " / " + labels[1] : ""}</span></figcaption>${rows
    .map((row) => {
      const now = Number(row.current);
      const before = row.previous;
      return `<div class="row"><b>${escape(row.name)}</b><div>${bar(now)}${typeof before === "number" ? bar(before, true) : ""}</div><div class="value">${format(now)}${compared ? "<small> / " + (typeof before === "number" ? format(before) : "—") + "</small>" : ""}</div></div>`;
    })
    .join("")}</figure>`;
}
const styles = `
*{box-sizing:border-box}body{margin:0;color:#152d40;background:#eef3f6;font:15px/1.6 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
main{max-width:900px;margin:28px auto;background:white;box-shadow:0 10px 45px #1c344b10}
header{background:#102e44;color:white;padding:30px 38px;border-top:5px solid #00ac99}
.top,figcaption,.row,.metrics{display:flex;justify-content:space-between;align-items:center;gap:16px}
.top{color:#b5d4df;font-size:13px;flex-wrap:wrap;gap:4px}.top b{color:#66e2cf;letter-spacing:.09em}
h1,h2,p{margin:0;white-space:pre-wrap}h1{font-size:30px;line-height:1.32;margin:17px 0 10px}header p{color:#e0f0f6;font-size:16px}
article{padding:0 38px 28px}.metrics{align-items:stretch;padding:21px 0;flex-wrap:wrap}.metric{flex:1;min-width:140px;font-size:13px;color:#486478}
.metric strong{display:block;font-size:26px;color:#006f68;line-height:1.4;letter-spacing:-.02em}
section{border-top:1px solid #cfdee4;padding:18px 0;break-inside:avoid}h2{font-size:19px;line-height:1.45;margin:0 0 6px}
section p{color:#384f60}figure{background:#f3f7f8;margin:12px 0 0;padding:12px 17px;border-radius:8px}
figcaption{color:#365260;font-size:13px;margin-bottom:5px}figcaption span,.value small{color:#586f81}
.row{font-size:14px;display:grid;grid-template-columns:minmax(60px,16%) 1fr minmax(180px,34%);padding:3px 0;gap:12px}
.value{text-align:right;font-weight:600}.value small{font-size:13px;font-weight:400}
.track{height:8px;background:#e5edef;border-radius:2px}.track i{display:block;background:#00877d;border-radius:2px;height:100%}
.prior{height:5px;margin-top:3px}.prior i{background:#889fb3}
footer{border-left:4px solid #00877d;background:#e6f6f1;padding:13px 18px;color:#154740;break-inside:avoid}
.legend{display:flex;flex-wrap:wrap;gap:3px 18px;color:#445d70;font-size:12px;margin-top:15px;break-inside:avoid}.legend b{color:#006960}
figcaption strong{color:#006960;font-size:16px}
footer b{color:#006960;display:block;margin-bottom:3px}
@media screen and (max-width:620px){main{margin:0}header,article{padding:20px}article{padding-top:0}h1{font-size:24px}.metric strong{font-size:21px}.row{grid-template-columns:auto 1fr;gap:4px}.row>div:first-of-type{grid-column:1/-1;grid-row:2}.metrics{gap:8px}}
@page{size:A4;margin:12mm}
@media print{*{print-color-adjust:exact;-webkit-print-color-adjust:exact}body{background:white;font-size:13px}main{margin:0;box-shadow:none}header{padding:18px 24px}article{padding:0 24px}h1{font-size:25px;margin:12px 0 5px}header p{font-size:14px}.metrics{padding:14px 0}.metric strong{font-size:21px}section{padding:13px 0}h2{font-size:17px}figure{margin-top:8px;padding:9px 14px}.row{padding:2px 0;font-size:13px}footer{padding:10px 14px}}
`;

export function renderReport(
  content: string,
  facts: Facts,
  evidence: Evidence,
  zh: boolean,
  aliases: Record<string, string>,
) {
  const narrative = readNarrative(content);
  const date = (period: Facts["period"]) => period.start + " – " + period.end;
  const title =
    facts.kind === "billing"
      ? zh
        ? "账单分析"
        : "Billing analysis"
      : zh
        ? "用量分析"
        : "Usage analysis";
  const totals = Object.values(evidence)
    .filter((row) => row.kind === "bill" || row.kind === "usage")
    .slice(0, 3);
  const cards = totals
    .map((row) => {
      return `<div class="metric">${caption(row, zh)}<strong>${formatValue(Number(row.current), zh)}</strong>${typeof row.previous === "number" ? (zh ? "上期 " : "Previous ") + formatValue(row.previous, zh) : ""}</div>`;
    })
    .join("");
  const sections = narrative.sections
    .map(
      (section) =>
        `<section><h2>${escape(section.heading)}</h2><p>${escape(section.body)}</p>${chartFor(section.chart, evidence, zh)}</section>`,
    )
    .join("");
  const mentioned = new Set(
    (narrative.title + " " + narrative.summary + " " + sections + " " + narrative.next).match(
      /\bM\d+\b/g,
    ) ?? [],
  );
  const legend = Object.entries(aliases)
    .filter(([key]) => mentioned.has(key))
    .map(([key, value]) => `<span><b>${key}</b> ${escape(value)}</span>`)
    .join("");
  return `<!DOCTYPE html><html lang="${zh ? "zh-CN" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(narrative.title)}</title><style>${styles}</style></head>
<body><main><header><div class="top"><b>BAILIAN · ${title}</b><span>${date(facts.period)}${facts.previousPeriod ? "　/　" + (zh ? "对比 " : "vs ") + date(facts.previousPeriod) : ""}</span></div>
<h1>${escape(narrative.title)}</h1><p>${escape(narrative.summary)}</p></header><article>
<div class="metrics">${cards}</div>
${sections}
<footer><b>${zh ? "下一步核查" : "Next check"}</b><p>${escape(narrative.next)}</p></footer>
${legend ? `<aside class="legend">${legend}</aside>` : ""}</article></main></body></html>`;
}
