import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  BailianError,
  consoleCallerFromLoginInfo,
  unwrapConsoleResponse,
  type CommandContext,
} from "bailian-cli-core";
import { label, risk, secretPreview, sensitiveRead, usage } from "../execution.ts";
import { children, paths, read, root } from "./api.ts";

type ResetContext = Pick<CommandContext, "client" | "settings" | "localize" | "confirmed"> & {
  flags: {
    secretFile?: string;
    parentKeyId?: string;
    childKeyId?: string;
    confirmTarget?: string;
  };
};

async function resetTarget({ client, flags, settings, localize }: ResetContext) {
  const { secretFile, parentKeyId, childKeyId } = flags;
  if (!secretFile) usage("Missing --secret-file / 需要指定 --secret-file");
  secretPreview(secretFile);
  const destination = join(realpathSync(dirname(secretFile)), basename(secretFile));
  // Personal keys use the Console session. An OpenAPI profile can belong to a different account.
  const { site, region, switchAgent } = await sensitiveRead(() =>
    client.prepareConsoleCredential(),
  );
  const caller = await sensitiveRead(async () => {
    const response = await client.console("zeldaEasy.cornerstone-portal.cs-console.loginInfo", {});
    unwrapConsoleResponse(response);
    return consoleCallerFromLoginInfo(response);
  });
  if (!caller || !region || (site !== "domestic" && site !== "international"))
    throw new BailianError(
      localize(
        label(
          "Cannot verify the Console account or site.",
          "无法核验控制台账号或站点，已停止重置。",
        ),
      ),
    );
  const main = await read(client, root + paths.get);
  if (main.id === null || (parentKeyId && parentKeyId !== String(main.id)))
    usage(
      localize(
        label(
          "Main key missing or mismatched. Reset stopped.",
          "主密钥不存在或 ID 不符，已停止重置。",
        ),
      ),
    );
  if (parentKeyId) {
    const rows = await children(client, parentKeyId);
    if (rows.filter((row) => String(row.id) === childKeyId).length !== 1)
      usage(
        localize(
          label(
            "Cannot verify the child key under this main key.",
            "无法核验子密钥与主密钥的归属关系，已停止重置。",
          ),
        ),
      );
  }

  // Only these non-secret fields can appear in the plan or its confirmation code.
  const target = {
    accountId: caller.accountId,
    userId: caller.userId,
    site,
    region,
    switchAgent,
    environment: settings.preControlPlane ? "pre" : "online",
    keyType: parentKeyId ? "child" : "main",
    parentKeyId,
    keyId: childKeyId ?? String(main.id),
    secretFile: destination,
  };
  const confirmTarget = createHash("sha256")
    .update(JSON.stringify(target))
    .digest("hex")
    .slice(0, 16);
  return { ...target, confirmTarget };
}

type ResetTarget = Awaited<ReturnType<typeof resetTarget>>;

function changed(ctx: ResetContext): never {
  usage(
    ctx.localize(
      label(
        "Reset target changed. Remove --confirm-target and --yes to review it again.",
        "重置目标与确认信息不符，已停止重置。请移除 --confirm-target 和 --yes 后重新核对。",
      ),
    ),
  );
}

export async function prepareReset(ctx: ResetContext) {
  const target = await resetTarget(ctx);
  const { accountId, userId, site, region, switchAgent, parentKeyId, keyId, confirmTarget } =
    target;
  if (ctx.flags.confirmTarget !== undefined && ctx.flags.confirmTarget !== confirmTarget)
    changed(ctx);
  const translate = (english: string, chinese: string) => ctx.localize(label(english, chinese));
  const warning = translate(
    "The old key stops working immediately. Affected applications are unknown. Update every tool using this key.",
    "重置后旧密钥立即失效。无法自动确定影响范围，请更新所有使用它的应用。",
  );
  const summary = [
    translate("Review the personal API key reset", "请核对个人版 API Key 重置目标"),
    translate("Account", "账号") + "    " + accountId,
    ...(userId !== accountId ? [translate("User", "登录用户") + "    " + userId] : []),
    ...(switchAgent != null ? [translate("Delegated UID", "代理 UID") + "    " + switchAgent] : []),
    translate("Site", "站点") +
      "    " +
      (site === "domestic"
        ? translate("Domestic", "国内站")
        : translate("International", "国际站")) +
      " · " +
      region +
      (target.environment === "pre" ? translate(" (pre-release)", "（预发）") : ""),
    ...(parentKeyId ? [translate("Parent ID", "主密钥 ID") + "    " + parentKeyId] : []),
    (parentKeyId ? translate("Child ID", "子密钥 ID") : translate("Main key ID", "主密钥 ID")) +
      "    " +
      keyId,
    translate("Save to", "保存位置") + "    " + target.secretFile,
    warning,
  ].join("\n");
  const text = ctx.settings.output === "text";
  const requiredFlags = [
    !ctx.flags.confirmTarget && `--confirm-target ${confirmTarget}`,
    !ctx.confirmed && "--yes",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    data: target,
    preview: text
      ? undefined
      : {
          ...target,
          invalidatesOldKeyOnExecution: true,
          affectedApplications: "unknown",
        },
    risk: risk(text ? summary : warning),
    confirmation: {
      matched: ctx.flags.confirmTarget === confirmTarget,
      hint: label(
        `After confirming this target, add ${requiredFlags} to the same command.`,
        `确认目标和影响后，在原命令中添加 ${requiredFlags}。`,
      ),
    },
    notices: [],
  };
}

export async function verifyReset(ctx: ResetContext, prepared?: ResetTarget) {
  if (!ctx.confirmed || !prepared || ctx.flags.confirmTarget !== prepared.confirmTarget)
    changed(ctx);
  // resetByUid accepts no expected ID. Check the active identity and key again before submission.
  const current = await resetTarget(ctx);
  if (current.confirmTarget !== prepared.confirmTarget) changed(ctx);
  return current;
}
