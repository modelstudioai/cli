/**
 * The diagnosis plan board: a numbered checklist whose items are ticked
 * inline as steps complete — no separate per-step narration lines.
 *
 * TTY: the checklist is redrawn in place (pending / ▸ running / ✓ done /
 * ✗ abnormal) and erased entirely once synthesis concludes, so the console
 * ends with only the final conclusion and next steps.
 *
 * Non-TTY (pipes/redirects): the checklist is printed once and each completed
 * step appends one log line; nothing is erased.
 */
import { isDoctorLabel, labelName, type DoctorLocale } from "bailian-cli-core";
import { eraseLines, truncateToWidth } from "./terminal-lines.ts";

export interface PlanBoardStep {
  index: number;
  label?: string;
  command: string;
}

export interface PlanBoardOptions {
  locale: DoctorLocale;
  /** Mirror the progress gate: only text output, not quiet. */
  enabled: boolean;
  isTTY: boolean;
  columns: number;
  write: (chunk: string) => void;
}

export interface PlanBoard {
  show(steps: PlanBoardStep[]): void;
  start(index: number): void;
  done(index: number, status: string): void;
  /** Synthesis concluded: erase the board (TTY) so only the result remains. */
  finish(): void;
}

/** Short bilingual suffix for a step that finished abnormally. */
const STATUS_NOTE: Record<string, { "en-US": string; "zh-CN": string }> = {
  error: { "en-US": "failed", "zh-CN": "失败" },
  not_run: { "en-US": "not run", "zh-CN": "未执行" },
  no_permission: { "en-US": "no permission", "zh-CN": "无权限" },
  timeout: { "en-US": "timed out", "zh-CN": "超时" },
};

type StepState = "pending" | "running" | "done";

/**
 * Per-action step names keyed by the step's command string. Finding labels
 * are categories shared by several steps (e.g. "credentials" covers both
 * `auth status` and `config show`), which renders as duplicate opaque lines;
 * the checklist instead says what each step actually does.
 */
const STEP_ACTIONS: Record<string, { "en-US": string; "zh-CN": string }> = {
  "docs wiki search": { "en-US": "Consult official docs", "zh-CN": "查阅官方文档" },
  "error-code wiki": { "en-US": "Look up the error-code table", "zh-CN": "查错误码对照表" },
  "web search": { "en-US": "Search the web", "zh-CN": "联网搜索" },
  "search web": { "en-US": "Search the web", "zh-CN": "联网搜索" },
  "auth status": {
    "en-US": "Check API key and console credentials",
    "zh-CN": "检查 API Key 与控制台凭证",
  },
  "config show": { "en-US": "Show effective configuration", "zh-CN": "查看当前生效配置" },
  "monitor overview": { "en-US": "Account call overview", "zh-CN": "查看账号调用总览" },
  "monitor errors": {
    "en-US": "Count errors in the time window",
    "zh-CN": "统计时间窗内的错误分布",
  },
  "monitor metrics": { "en-US": "Query call volume and latency", "zh-CN": "查询调用量与延迟指标" },
  "monitor models": { "en-US": "Per-model call usage", "zh-CN": "查看各模型调用情况" },
  "monitor delivery status": {
    "en-US": "Check telemetry delivery authorization",
    "zh-CN": "检查观测数据投递授权",
  },
  "monitor quota list": {
    "en-US": "Show rate limits (RPM/TPM)",
    "zh-CN": "查看限流配置（RPM/TPM）",
  },
  "monitor quota check": { "en-US": "Check recent quota usage", "zh-CN": "检查近期配额用量" },
  "usage free": { "en-US": "Check free quota remaining", "zh-CN": "查询免费额度余量" },
  "usage token-plan": { "en-US": "Check token plan entitlement", "zh-CN": "查询 Token 套餐权益" },
  "usage coding-plan": {
    "en-US": "Check coding plan entitlement",
    "zh-CN": "查询 Coding 套餐权益",
  },
  "monitor log status": { "en-US": "Check inference log switches", "zh-CN": "检查推理日志开关" },
  "monitor log inference list": { "en-US": "Sample recent requests", "zh-CN": "抽取近期请求样本" },
  "monitor log inference get": {
    "en-US": "Fetch the specific request record",
    "zh-CN": "查询指定请求记录",
  },
  "model list": { "en-US": "Check model lifecycle info", "zh-CN": "查询模型生命周期信息" },
  "model search": { "en-US": "Verify the model exists", "zh-CN": "确认模型是否存在" },
  "deploy list": { "en-US": "List deployments", "zh-CN": "查看部署列表" },
  "deploy get": { "en-US": "Map endpoint to its model", "zh-CN": "解析接入点对应的模型" },
  "deploy instances": { "en-US": "List deployment instances", "zh-CN": "查看部署实例列表" },
  "deploy capacity get": {
    "en-US": "Check provisioned capacity detail",
    "zh-CN": "查询预留容量详情",
  },
  "deploy capacity list": {
    "en-US": "List provisioned capacity instances",
    "zh-CN": "查看预留容量实例",
  },
  "skill list": { "en-US": "List installed skills", "zh-CN": "查看已安装技能" },
};

interface BoardStep extends PlanBoardStep {
  state: StepState;
  note?: { "en-US": string; "zh-CN": string };
}

function stepName(step: PlanBoardStep, locale: DoctorLocale): string {
  const action = STEP_ACTIONS[step.command];
  if (action) return action[locale];
  if (step.label && isDoctorLabel(step.label)) return labelName(step.label, locale);
  return step.command;
}

export function createPlanBoard(options: PlanBoardOptions): PlanBoard {
  const { locale, enabled, isTTY, columns, write } = options;
  const zh = locale === "zh-CN";
  const lineWidth = Math.max(8, columns - 1);
  let steps: BoardStep[] = [];
  let rendered = 0;

  const header = (): string =>
    zh ? `诊断计划（${steps.length} 步）：` : `Diagnosis plan (${steps.length} steps):`;

  const stepLine = (step: BoardStep): string => {
    const name = stepName(step, locale);
    const suffix = step.note ? (zh ? `（${step.note[locale]}）` : ` (${step.note[locale]})`) : "";
    if (step.state === "done") return `${step.note ? "✗" : "✓"} ${step.index}. ${name}${suffix}`;
    if (step.state === "running") return `▸ ${step.index}. ${name} …`;
    return `  ${step.index}. ${name}`;
  };

  const redraw = (): void => {
    const content = [header(), ...steps.map(stepLine)].map((line) =>
      truncateToWidth(line, lineWidth),
    );
    if (rendered > 0) write(eraseLines(rendered));
    write(`${content.join("\n")}\n`);
    rendered = content.length;
  };

  const find = (index: number): BoardStep | undefined => steps.find((step) => step.index === index);

  return {
    show(planSteps) {
      if (!enabled) return;
      steps = planSteps.map((step) => ({ ...step, state: "pending" }));
      if (isTTY) {
        redraw();
      } else {
        const checklist = steps.map((step) => `  ${step.index}. ${stepName(step, locale)}`);
        write(`${header()}\n${checklist.join("\n")}\n`);
      }
    },
    start(index) {
      if (!enabled || !isTTY) return;
      const step = find(index);
      if (!step || step.state !== "pending") return;
      step.state = "running";
      redraw();
    },
    done(index, status) {
      if (!enabled) return;
      const step = find(index);
      if (!step) return;
      step.state = "done";
      step.note = STATUS_NOTE[status];
      if (isTTY) {
        redraw();
      } else {
        const mark = step.note ? "✗" : "✓";
        const suffix = step.note
          ? zh
            ? `（${step.note[locale]}）`
            : ` (${step.note[locale]})`
          : "";
        write(`${mark} [${index}/${steps.length}] ${stepName(step, locale)}${suffix}\n`);
      }
    },
    finish() {
      if (!enabled) return;
      if (isTTY) {
        if (rendered > 0) write(eraseLines(rendered));
        rendered = 0;
        steps = [];
      } else {
        write(zh ? "✓ 结论合成完成\n" : "✓ Synthesis complete\n");
      }
    },
  };
}
