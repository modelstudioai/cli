import {
  AutomationSchema,
  ContextError,
  createDefaultConfig,
  type PctxConfig,
  type Automation,
} from "../shared/index.ts";
import { binding } from "./memory-rules.ts";
import { keyOf } from "./store.ts";

export function automation(cfg: PctxConfig): Automation {
  if (!cfg.bailian.enabled || cfg.v3?.mode !== "shadow" || cfg.v3.cloud !== "manual")
    return "local";
  return cfg.v3.automation ?? "manual";
}

export function targetOf(cfg: PctxConfig) {
  const { workspaceId, memory, knowledge } = cfg.bailian;
  // Keep existing version and receipt keys stable across policy changes.
  const identity = cfg.v3 ? { ...cfg.v3, automation: undefined } : undefined;
  return keyOf(
    "manual-v1",
    identity,
    workspaceId,
    memory.userId,
    memory.libraryId,
    // Verified rule upgrades in the same library must not fork evidence, receipts
    // or the Dream cutoff. NativeMemory checks the current project at send time.
    (binding(cfg, "fact") && memory.rules?.previous.fact?.[0]) ?? memory.obsProjectId,
    (binding(cfg, "skill") && memory.rules?.previous.skill?.[0]) ?? memory.skillProjectId,
    knowledge.indexId,
    knowledge.agentId,
    knowledge.categoryId,
  );
}
export function parseMode(value: unknown): Automation {
  const result = AutomationSchema.safeParse(value);
  if (!result.success)
    throw new ContextError("INVALID_INPUT", "请选择 local、search、manual 或 auto", 400);
  return result.data;
}
export function resources(cfg: PctxConfig) {
  const { knowledge: k, memory: m } = cfg.bailian;
  return {
    knowledge: !!(k.categoryId && k.agentId && k.indexId),
    memory: !!(m.userId && m.libraryId && m.obsProjectId),
  };
}
export function configureMode(cfg: PctxConfig, mode: Automation) {
  parseMode(mode);
  if (
    cfg.v3 &&
    (cfg.v3.tenant !== "local" || cfg.v3.principal !== "local" || cfg.v3.mode !== "shadow")
  )
    throw new ContextError("SCOPE_DENIED", "仅支持本机可写身份", 403);
  const defaults = createDefaultConfig();
  cfg.v3 = { ...(cfg.v3 ?? defaults.v3!), cloud: "manual", automation: mode };
  cfg.models ??= defaults.models;
  cfg.split ??= defaults.split;
  cfg.route ??= defaults.route;
  cfg.bailian.enabled = mode !== "local";
  if (mode === "auto") {
    bindDream(cfg);
  } else {
    delete cfg.dream.autoKnowledge;
  }
}
export function bindDream(cfg: PctxConfig) {
  if (
    automation(cfg) !== "auto" ||
    cfg.dream.synthesisEnabled === false ||
    !cfg.dream.enabled ||
    !cfg.bailian.workspaceId ||
    !resources(cfg).knowledge
  )
    return;
  const target = targetOf(cfg);
  if (cfg.dream.autoKnowledge?.target !== target)
    cfg.dream.autoKnowledge = { target, since: Date.now() };
  cfg.dream.synthesisEnabled = true;
}
export function dwsAuto(cfg: PctxConfig) {
  const p = cfg.plugins["dingtalk-dws"];
  return !!(
    p?.enabled &&
    cfg.scopes.default === "default" &&
    p.source === "builtin:dingtalk-dws" &&
    p.scope === "default" &&
    cfg.v3?.principal === "local" &&
    cfg.v3.tenant === "local" &&
    automation(cfg) === "auto" &&
    cfg.dingtalkArchive?.mode === "auto" &&
    cfg.split?.enabled &&
    cfg.route?.enabled &&
    cfg.models
  );
}
// A missing channel preserves pre-upgrade permissions. Explicit denials
// always override local consent, including when an item is already queued.
export function dwsChannel(
  cfg: PctxConfig,
  chat: "group" | "private" | "unknown",
  sent: number,
  kind: "message" | "document" | "minutes" | "attachment",
  legacyPermission = false,
) {
  const policy = cfg.dingtalkArchive;
  if (
    !policy ||
    !dwsAuto(cfg) ||
    chat === "unknown" ||
    !Number.isFinite(sent) ||
    sent < policy.since ||
    sent > Date.now()
  )
    return false;
  const channel = chat === "group" ? policy.groups : policy.direct;
  if (!channel && (chat !== "group" || !legacyPermission)) return false;
  if (channel && (channel.mode !== "auto" || sent < channel.since)) return false;
  if (kind === "attachment")
    return documentAuto(cfg, "attachments") && sent >= cfg.documents!.since;
  if (kind === "message") return true;
  const grant = kind === "document" ? policy.documents : policy.minutes;
  return grant ? grant.mode === "auto" && sent >= grant.since : legacyPermission;
}
export function documentAuto(cfg: PctxConfig, kind: "agent" | "attachments") {
  return (
    cfg.documents?.[kind] === "auto" &&
    cfg.v3?.tenant === "local" &&
    cfg.v3.principal === "local" &&
    automation(cfg) === "auto" &&
    resources(cfg).knowledge &&
    !!cfg.bailian.workspaceId &&
    cfg.scopes.default === "default" &&
    (kind === "agent" || dwsAuto(cfg))
  );
}
export function permissionView(cfg: PctxConfig, credential: boolean) {
  const mode = automation(cfg);
  const ready = !!(credential && cfg.bailian.workspaceId);
  const available = resources(cfg);
  const cloud = mode !== "local" && ready;
  const plugin = cfg.plugins["dingtalk-dws"];
  return {
    v3: !!cfg.v3,
    controls: {
      wiki: cfg.controls?.wiki ?? "auto",
      daily: cfg.controls?.daily ?? "auto",
      facts: cfg.controls?.facts ?? "auto",
      skillReview: cfg.controls?.skillReview ?? "manual",
      backfill: cfg.controls?.backfill ?? "off",
      sensitiveTermsCount: cfg.controls?.sensitiveTerms?.length ?? 0,
      cloudLimitFen: cfg.controls?.cloudLimitFen ?? null,
      reserveFen: cfg.controls?.reserveFen ?? 1,
    },
    mode: cfg.v3 ? mode : "legacy",
    bailian: cfg.bailian.enabled,
    credentialsConfigured: credential,
    memoryConfigured: available.memory,
    knowledgeConfigured: available.knowledge,
    retrieval:
      cloud &&
      !!(
        (cfg.bailian.memory.libraryId && cfg.bailian.memory.userId) ||
        (cfg.bailian.knowledge.indexId && cfg.bailian.knowledge.agentId)
      ),
    profileRule: !!binding(cfg, "profile"),
    skillRule: !!binding(cfg, "skill"),
    factRule: !!binding(cfg, "fact"),
    routing:
      cloud &&
      (mode === "auto" || mode === "manual") &&
      !!(cfg.models && cfg.split?.enabled && cfg.route?.enabled),
    privateEgress: cfg.v3 ? false : cfg.bailian.syncPrivate,
    agentPreference: cfg.documents?.agent ?? "local",
    attachmentPreference: cfg.documents?.attachments ?? "local",
    agentDocuments: ready && documentAuto(cfg, "agent"),
    groupAttachments:
      ready && documentAuto(cfg, "attachments") && cfg.dingtalkArchive?.groups?.mode !== "local",
    directAttachments:
      ready && documentAuto(cfg, "attachments") && cfg.dingtalkArchive?.direct?.mode === "auto",
    dingtalkChannels: {
      groups: cfg.dingtalkArchive?.groups?.mode ?? "legacy",
      direct: cfg.dingtalkArchive?.direct?.mode ?? "local",
      documents: cfg.dingtalkArchive?.documents?.mode ?? "legacy",
      minutes: cfg.dingtalkArchive?.minutes?.mode ?? "legacy",
    },
    dingtalkPreference: cfg.dingtalkArchive?.mode ?? "local",
    dingtalk: !plugin?.enabled
      ? "disabled"
      : !cfg.v3
        ? "legacy"
        : dwsAuto(cfg) && cloud && (available.knowledge || available.memory)
          ? "auto"
          : "local",
    dream: !cfg.dream.enabled
      ? "disabled"
      : cloud &&
          cfg.scopes.default === "default" &&
          mode !== "search" &&
          cfg.dream.synthesisEnabled &&
          cfg.dream.autoKnowledge?.target === targetOf(cfg)
        ? "knowledge"
        : "local",
    defaultScope: cfg.scopes.default,
  };
}
export function permissionText(v: ReturnType<typeof permissionView>) {
  const flag = (b: boolean) => (b ? "已配置" : "未配置");
  return [
    "归档引擎 " +
      (v.v3 ? "V3" : "旧版") +
      " · 模式 " +
      v.mode +
      " · 百炼 " +
      (v.bailian ? "已启用" : "已关闭"),
    "凭据与空间 " +
      flag(v.credentialsConfigured) +
      " · Memory " +
      flag(v.memoryConfigured) +
      " · 知识库 " +
      flag(v.knowledgeConfigured),
    "云检索 " +
      (v.retrieval ? "就绪" : "未就绪") +
      " · 双模型 " +
      (v.routing ? "就绪" : "未就绪") +
      " · Dream " +
      v.dream,
    "云端规则 / Cloud rules · 事实 " +
      flag(v.factRule) +
      " · 画像 " +
      flag(v.profileRule) +
      " · 原生技能 " +
      flag(v.skillRule),
    "Agent 文档 / Documents " +
      (v.agentDocuments ? "自动归档" : "未开启") +
      " · 群附件 / Attachments " +
      (v.groupAttachments ? "自动归档" : "未开启"),
    "钉钉分项偏好 · 群聊 " +
      v.dingtalkChannels.groups +
      " · 私聊 " +
      v.dingtalkChannels.direct +
      " · 文档 " +
      v.dingtalkChannels.documents +
      " · 纪要 " +
      v.dingtalkChannels.minutes +
      " · 附件 " +
      v.attachmentPreference,
    "钉钉 " +
      v.dingtalk +
      " · 默认范围 " +
      v.defaultScope +
      " · 私密内容 " +
      (v.v3
        ? "请查 pctx privacy show / Check privacy show"
        : v.privateEgress
          ? "旧版允许同步"
          : "仅本地"),
    "归档偏好 · Wiki " +
      v.controls.wiki +
      " · 日记即时分流 " +
      v.controls.daily +
      " · 事实抽取 " +
      v.controls.facts +
      " · 技能送审 " +
      v.controls.skillReview +
      " · 历史补归档 " +
      v.controls.backfill,
    "凭据保护始终启用 / Credential protection active · 附加词 " +
      v.controls.sensitiveTermsCount +
      " 个 · 云端月度预留上限 " +
      (v.controls.cloudLimitFen === null ? "未设置" : v.controls.cloudLimitFen + " 分") +
      " · 单次最低预留 " +
      v.controls.reserveFen +
      " 分",
    ...(v.mode === "auto"
      ? [
          "获准自动处理的内容" +
            (v.dingtalk === "auto" ? "及授权会话的新消息和关联文档、纪要" : "") +
            "可发送给百炼模型并按去向写库，可能产生费用。私聊遵循分项偏好，明确禁止外发时不会上传。",
        ]
      : []),
    "配置状态不代表远端授权验证。切换模式用 pctx permissions --mode local|search|manual|auto",
  ].join("\n");
}
