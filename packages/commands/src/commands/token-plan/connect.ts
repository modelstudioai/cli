import { comparePersonalKey } from "./key.ts";
import { defineCommand, BailianError } from "bailian-cli-core";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { parse as parseToml } from "smol-toml";
import yaml from "yaml";
import { AGENTS, VALID_AGENT_NAMES } from "../config/agent/writers.ts";
import {
  backup,
  resolveRegionBaseUrl,
  resolveClaudeCodeBaseUrl,
  stageAgentFiles,
  stripJsonc,
  writeTextAtomic,
} from "../config/agent/writers/utils.ts";
import { editionFlag, previewFlag, usage, label, risk, report, plan } from "./execution.ts";
import { loadAccount } from "./account/get.ts";
import { loadPersonalStatus, statusRequests } from "./personal-status.ts";
import { loadTeamStatus } from "./team-status.ts";
import { billingTarget } from "./bss-summary.ts";
import { loadEdition } from "./catalog.ts";
import { accountCatalog } from "./catalog-account.ts";

function contents(path: string) {
  if (!existsSync(path)) return null;
  if (!lstatSync(path).isFile()) usage("Expected regular configuration file / 配置必须为常规文件");
  return readFileSync(path, "utf8");
}
function parse(path: string, value: string) {
  try {
    const data: unknown = path.endsWith(".toml")
      ? parseToml(value)
      : path.endsWith(".yaml")
        ? yaml.parse(value)
        : JSON.parse(stripJsonc(value));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    return data as Record<string, unknown>;
  } catch {
    throw new BailianError(
      "Invalid local configuration, no overwrite / 本地配置解析失败，拒绝覆盖 " + path,
    );
  }
}
function readKeyFile(keyFile: string) {
  const info = lstatSync(keyFile);
  if (!info.isFile() || (info.mode & 0o077) !== 0 || info.size > 4096)
    usage("Use a private key file (0600) / 请使用私有密钥文件（0600）");
  const apiKey = readFileSync(keyFile, "utf8").trim();
  if (!/^sk-sp-[a-zA-Z0-9._-]+$/.test(apiKey))
    usage("Use a Token Plan key starting with sk-sp- / 请使用 sk-sp- 开头的 Token Plan 专属密钥");
  return apiKey;
}
export function stageConnection(agent: string, model: string, region: string, keyFile?: string) {
  const baseUrl = resolveRegionBaseUrl(region);
  const apiKey = keyFile ? readKeyFile(keyFile) : "preview-only";
  const { files, summary } = stageAgentFiles(AGENTS[agent]!, { baseUrl, apiKey, model });
  const targets = [...files].map(([path, value]) => {
    const before = contents(path);
    const original = before === null ? {} : parse(path, before);
    const next = parse(path, value);
    const changed = Object.keys(next).filter(
      (field) => JSON.stringify(next[field]) !== JSON.stringify(original[field]),
    );
    return {
      path,
      before,
      value,
      change: before === null ? "create" : changed.length ? "update" : "unchanged",
      changed,
    };
  });
  const changes = targets.map(({ path, change, changed }) => ({ path, change, changed }));
  const apply = () => {
    const saved: { path: string; backup?: string; verified: boolean }[] = [];
    try {
      if (!keyFile || readKeyFile(keyFile) !== apiKey) throw new Error();
      if (targets.some((target) => contents(target.path) !== target.before)) throw new Error();
      for (const target of targets) {
        if (contents(target.path) !== target.before) throw new Error();
        if (target.change === "unchanged") continue;
        const step = { path: target.path, backup: backup(target.path), verified: false };
        saved.push(step);
        writeTextAtomic(target.path, target.value);
        if (contents(target.path) !== target.value) throw new Error();
        step.verified = true;
      }
      return { saved, success: true };
    } catch {
      return { saved, success: false };
    }
  };
  return {
    changes,
    apply,
    compare: (client: Parameters<typeof comparePersonalKey>[0]) =>
      comparePersonalKey(client, apiKey),
    warningCount: summary.warnings?.length ?? 0,
    endpoint: agent === "claude-code" ? resolveClaudeCodeBaseUrl(baseUrl).url : baseUrl,
  };
}
const impact = risk(
  label(
    "Update local agent configuration and credentials. No model calls.",
    "修改本地 Agent 配置和凭证，不发起模型调用。",
  ),
);
export default defineCommand({
  auth: "console",
  risk: impact,
  useOpenApiWhen: (flags) => flags.edition === "team",
  description: label("Verify a subscription and configure one agent", "核验订阅并配置指定 Agent"),
  flags: {
    ...editionFlag,
    ...previewFlag,
    agent: {
      type: "string",
      choices: VALID_AGENT_NAMES,
      required: true,
      valueHint: "<name>",
      description: label("Host agent", "宿主 Agent"),
    },
    model: {
      type: "string",
      required: true,
      valueHint: "<model>",
      description: label("Model in this edition", "套餐内模型"),
    },
    keyFile: {
      type: "string",
      valueHint: "<path>",
      description: label(
        "Private Token Plan key file (sk-sp-) required for writes",
        "写入时需提供私有套餐密钥文件（sk-sp-）",
      ),
    },
    withTools: {
      type: "array",
      valueHint: "<code>",
      description: label(
        "Tool plan code for setup guidance (repeatable)",
        "指定工具权益码，获取接入指引（可重复）",
      ),
    },
  },
  usageArgs: "--edition <edition> --agent <name> --model <model> [--preview] [--key-file <path>]",
  exampleArgs: ["--edition personal --agent codex --model <model-id> --preview"],
  notes: [
    label(
      "Choose a model ID from catalog --include-models. No key creation, bulk installation or inference. A local check cannot prove a key works. Tools are guidance only.",
      "请从 catalog --include-models 选择模型 ID。不创建密钥、不批量安装、不发推理请求。本地检查无法证明密钥可用。工具仅提供接入指引。",
    ),
  ],
  async prepare(ctx) {
    const { client, flags } = ctx;
    const { agent, model, edition } = flags;
    const team = edition === "team";
    const international = team
      ? billingTarget(client).international
      : (await client.prepareConsoleCredential()).site === "international";
    const region = international ? "ap-southeast-1" : "cn-beijing";
    if (
      !/^[\w./:-]+$/.test(model) ||
      model.startsWith("sk-") ||
      flags.withTools?.some((code) => !/^[-\w.]+$/.test(code) || code.startsWith("sk-"))
    )
      usage("Invalid model or tool code / 模型或工具码无效");
    if (ctx.settings.preControlPlane)
      usage("Use a production profile for local setup / 本地接入请使用正式环境配置");
    const call = client.console.bind(client);
    const personal = team ? null : await loadPersonalStatus(call, statusRequests(international));
    const teamStatus = team ? await loadTeamStatus(client, undefined, loadAccount(client)) : null;
    const now = Date.now();
    const active = team
      ? teamStatus?.seats.some(
          (row) =>
            row.mine &&
            row.status === "NORMAL" &&
            row.assignedStatus === "ASSIGNED" &&
            row.endTime &&
            row.endTime > now &&
            (row.startTime ?? 0) <= now,
        )
      : personal?.subscription?.status === "VALID" &&
        (personal.subscription.endTime ?? 0) > now &&
        (personal.subscription.startTime ?? 0) <= now;
    const catalog = await loadEdition(call, edition, true, ctx.localize);
    const included = catalog.models?.some((item) => item.modelId === model);
    const tools = [...new Set(flags.withTools ?? [])];
    const info =
      team || !tools.length
        ? null
        : (await accountCatalog(client, true, [], international, ctx.localize, tools)).account;
    const selected = tools.map((code) => {
      const tool = info?.benefits?.find((item) => item.planCodes.includes(code));
      return {
        code,
        status: team ? "not_applicable" : tool ? "guidance_only" : "unknown",
        documentation: tool?.documentation ?? null,
        quota: personal?.harness.items.find((row) => row.planCode === code) ?? null,
      };
    });
    if (!flags.preview && !ctx.settings.dryRun && !flags.keyFile)
      usage("Specify --key-file or --preview / 请指定密钥文件或预览");
    const local = stageConnection(agent, model, region, flags.keyFile);
    const credential = !flags.keyFile
      ? "not_checked"
      : team
        ? "format_only"
        : await local.compare(client);
    const quota = team
      ? teamStatus?.seats
          .filter((row) => row.mine)
          .map(({ tier, remainingCredits, cycleEndTime }) => ({
            tier,
            remainingCredits,
            cycleEndTime,
          }))
      : personal?.usage;
    const preview = {
      edition,
      agent,
      model,
      region,
      quota,
      endpoint: local.endpoint,
      changes: local.changes,
      warningCount: local.warningCount,
      subscription: active ? "verified" : "unverified",
      included,
      credential,
      invocation: "not_run",
      verificationGuide:
        "https://help.aliyun.com/zh/model-studio/use-chat-client-or-development-tool/",
      harness: personal?.harness.status ?? "not_applicable",
      billing: personal?.onExhaustion.harness ?? "not_applicable",
      tools: selected,
      guide: info?.access?.documentation ?? [],
    };
    if (!flags.preview && !ctx.settings.dryRun && !team && credential !== "mask_consistent")
      usage(
        "Check the current personal key via key get before applying / 请先用 key get 核对当前个人密钥，标识不匹配或无法核对",
      );
    if (!flags.preview && !ctx.settings.dryRun && (!active || !included || local.warningCount))
      usage(
        "Check subscription, model and configuration conflicts via --preview / 请通过 --preview 核对订阅、模型和配置冲突",
      );
    return plan(
      { preview, apply: local.apply, compare: local.compare },
      preview,
      flags.preview ? null : impact,
    );
  },
  async run(ctx) {
    const { preview, apply, compare } = ctx.prepared!;
    if (ctx.flags.preview || ctx.settings.dryRun)
      return report(ctx, preview.edition, "connect", preview, "preview");
    if (preview.edition === "personal" && (await compare(ctx.client)) !== "mask_consistent")
      usage("Personal key changed after preview / 预览后个人密钥状态已变化");
    const { saved, success } = apply();
    const recovery = ctx.localize(
      label(
        "Restore changed files from the listed backups. Inspect new files before removing them.",
        "按列出的备份恢复已改文件，检查新文件后再决定是否移除。",
      ),
    );
    report(
      ctx,
      preview.edition,
      "connect",
      {
        ...preview,
        saved,
        local: success ? "verified" : "partial",
        applied: saved.filter((item) => item.verified).map((item) => item.path),
        outstanding: preview.changes
          .filter(
            (change) =>
              change.change !== "unchanged" &&
              !saved.some((item) => item.path === change.path && item.verified),
          )
          .map((change) => change.path),
      },
      success ? "ok" : "pending",
      recovery,
      true,
    );
  },
});
