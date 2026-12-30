import {
  defineCommand,
  type Client,
  type CommandContext,
  type FlagsDef,
  type ParsedFlags,
} from "bailian-cli-core";
import { children, derived, paths, positiveId, read, root } from "./key/api.ts";
import { prepareReset, verifyReset } from "./key/confirmation.ts";
import { plainTokenPlanKey, safeMessage } from "./privacy.ts";
import { keyInput } from "./key-input.ts";
import { resolveClaudeCodeBaseUrl, resolveRegionBaseUrl } from "../config/agent/writers/utils.ts";
import { fields, lines, translator } from "./presentation.ts";
import {
  usage,
  submitOnce,
  secretPreview,
  deliver,
  label,
  present,
  regionFor,
  report,
  risk,
  secretFlag,
} from "./execution.ts";

function keyEndpoints(ctx: Parameters<typeof regionFor>[0]) {
  const translate = translator(ctx);
  const region = regionFor(ctx, "personal");
  const openAI = resolveRegionBaseUrl(region);
  return lines(
    "",
    translate("Base URLs", "接入地址") + " · " + region,
    fields([
      ["OpenAI", openAI],
      ["Anthropic", resolveClaudeCodeBaseUrl(openAI).url],
    ]),
  );
}

// A mismatch rules the key out. A matching prefix/suffix cannot prove ownership.
export async function comparePersonalKey(client: Client, key: string) {
  const current = await read(client, root + paths.get).catch(() => null);
  if (!current) return "unverified";
  if (current.id === null) return "missing";
  function matches(mask?: string) {
    const match = typeof mask === "string" && /^(sk-[\w.-]*)\*+(?:-\*+)*([\w.-]{4,})$/.exec(mask);
    return match ? key.startsWith(match[1]) && key.endsWith(match[2]) : undefined;
  }
  const main = matches(current.mask);
  if (main) return "mask_consistent";
  const rows = await children(client, current.id).catch(() => null);
  if (!rows) return "unverified";
  const results = rows.map((row) => matches(row.mask));
  if (results.includes(true)) return "mask_consistent";
  return main === undefined || results.includes(undefined) ? "unverified" : "mismatch";
}
const parentFlag = {
  type: "string",
  valueHint: "<id>",
  description: label("Main key ID for a child key", "操作子密钥时指定主密钥 ID"),
} as const;
export function personalKey(operation: keyof typeof paths) {
  const write = operation !== "get";
  const description =
    operation === "get"
      ? label("Read personal key IDs only", "仅查看个人密钥 ID")
      : operation === "create"
        ? label("Create a personal key in a new private file", "创建个人密钥并保存到新私有文件")
        : label(
            "Reset personal key. The old key stops working immediately.",
            "重置个人密钥，旧密钥立即失效，无法撤销。",
          );
  const options = {
    ...(write
      ? { secretFile: { ...secretFlag.secretFile, required: true }, parentKeyId: parentFlag }
      : {}),
    ...(!write
      ? {
          includeDerived: {
            type: "switch",
            description: label("Include child IDs", "同时列出子密钥 ID"),
          },
        }
      : {}),
    ...(operation === "create"
      ? {
          name: {
            type: "string",
            valueHint: "<name>",
            description: label("Key name (1–128, default CLI)", "密钥名称（1–128 字符，默认 CLI）"),
          },
          description: {
            type: "string",
            valueHint: "<text>",
            description: label("Description (up to 200 characters)", "密钥描述（最多 200 字符）"),
          },
        }
      : {}),
    ...(operation === "reset"
      ? {
          confirmTarget: {
            type: "string",
            valueHint: "<code>",
            description: label(
              "Target code shown after remote verification. Required with --yes to reset.",
              "远端核验后显示的目标确认码，重置时需与 --yes 一起使用。",
            ),
          },
          childKeyId: {
            type: "string",
            valueHint: "<id>",
            description: label(
              "Child to reset with --parent-key-id",
              "与 --parent-key-id 一起指定要重置的子密钥",
            ),
          },
        }
      : {}),
  } satisfies FlagsDef;
  function request(flags: ParsedFlags<typeof options>) {
    const { secretFile: destination, parentKeyId: parent, childKeyId: child } = flags;
    const api = parent
      ? derived(parent) + (child ? "/" + child + "/reset" : "")
      : root + paths[operation];
    const params = operation === "create" ? keyInput(flags) : undefined;
    return { destination, parent, child, api, params };
  }
  function renderLocalDryRun(
    ctx: Pick<CommandContext<typeof options>, "flags" | "output" | "localize">,
  ) {
    const { destination, parent, child, api, params } = request(ctx.flags);
    const translate = translator(ctx);
    if (!write) {
      const preview = {
        api,
        ...(ctx.flags.includeDerived ? { list: derived("<keyId>") + "/list" } : {}),
      };
      ctx.output.debug({
        message: label("Planned key queries", "计划查询的密钥接口"),
        details: preview,
      });
      ctx.output.result(preview, {
        text: lines(
          translate("Personal API Key · Query preview", "个人版 API Key · 查询预览"),
          ctx.flags.includeDerived
            ? translate(
                "Check the main key and list child key IDs.",
                "查询主密钥状态及主、子密钥 ID。",
              )
            : translate("Check the main key and its ID.", "查询主密钥状态及 ID。"),
          translate("Preview only. No remote query was made.", "仅预览，尚未查询远端密钥。"),
        ),
      });
      return;
    }
    const preflight = secretPreview(destination);
    const reset = operation === "reset";
    const title = reset
      ? translate("Personal API Key · Reset preview", "个人版 API Key · 重置预览")
      : translate("Personal API Key · Create preview", "个人版 API Key · 创建预览");
    const target = parent ? translate("Child key", "子密钥") : translate("Main key", "主密钥");
    const previewLines = [
      title,
      "",
      translate("Target      ", "操作对象    ") + target,
      ...(parent ? [translate("Parent ID   ", "主密钥 ID   ") + parent] : []),
      ...(child ? [translate("Child ID    ", "子密钥 ID   ") + child] : []),
      ...(params ? [translate("Name        ", "密钥名称    ") + safeMessage(params.name)] : []),
      translate("Save to     ", "保存位置    ") + destination,
      translate(
        "File check  New path, directory writable",
        "文件检查    通过，文件不存在且目录可写",
      ),
      translate("Remote      Not checked", "远端检查    未执行"),
      reset
        ? translate(
            "Status      Preview only. No key was reset.",
            "执行状态    仅预览，尚未重置密钥",
          )
        : translate(
            "Status      Preview only. No key was created.",
            "执行状态    仅预览，尚未创建密钥",
          ),
      "",
      ...(reset
        ? [
            translate(
              "Warning: Resetting immediately invalidates the old key. Update all applications using it.",
              "警告：正式重置后旧密钥立即失效，请及时更新所有使用它的应用。",
            ),
          ]
        : []),
      reset
        ? translate(
            "Only the local file was checked. The remote key has not been verified. Confirm the account, site, target key and impact before resetting.",
            "仅完成本地文件检查，尚未核验远端密钥。请确认账号、站点、目标密钥及影响范围后再执行。",
          )
        : translate(
            "Only the local file was checked. Confirm the current account and save location before creating the key.",
            "仅完成本地文件检查，请确认当前账号及密钥保存位置后再执行。",
          ),
    ];
    ctx.output.debug({
      message: label("Planned write and verification", "计划写入和回查的接口"),
      details: { api, readback: parent ? derived(parent) + "/list" : root + paths.get },
    });
    ctx.output.result(
      {
        operation,
        dryRun: true,
        executed: false,
        keyType: parent ? "child" : "main",
        parentKeyId: parent,
        childKeyId: child,
        secretFile: destination,
        params,
        preflight,
        invalidatesOldKeyOnExecution: reset,
        readback: parent ? "listChildKeys" : "getMainKey",
      },
      { text: previewLines.join("\n") },
    );
  }
  return defineCommand({
    description,
    auth: "console",
    risk: write ? risk(description) : undefined,
    prepare: operation === "reset" ? prepareReset : undefined,
    flags: options,
    renderLocalDryRun: operation === "reset" ? renderLocalDryRun : undefined,
    usageArgs:
      operation === "reset"
        ? "--secret-file <path> [flags] [--confirm-target <code> --yes]"
        : write
          ? "--secret-file <path> [flags] [--yes]"
          : "[--include-derived]",
    notes:
      operation === "reset"
        ? [
            label(
              "--dry-run checks the local file only. Run without --dry-run or --yes to review the account, site and key IDs. After explicit approval, repeat with the displayed --confirm-target code and --yes.",
              "--dry-run 只检查本地文件。不带 --dry-run 和 --yes 时只读核对账号、站点和密钥 ID。明确确认后，在原命令中添加所示的 --confirm-target 确认码和 --yes。",
            ),
          ]
        : undefined,
    exampleArgs: !write
      ? ["--include-derived --output json"]
      : [
          "--secret-file ./personal.key --dry-run",
          (operation === "create" ? "--name Dev --description Testing" : "--child-key-id 43") +
            " --parent-key-id 42 --secret-file ./child.key --dry-run",
          ...(operation === "reset"
            ? [
                "--secret-file ./personal.key",
                "--secret-file ./personal.key --confirm-target <code> --yes",
              ]
            : []),
        ],
    validate(flags) {
      if (operation === "create") keyInput(flags);
      if (flags.confirmTarget !== undefined && !/^[a-f0-9]{16}$/.test(flags.confirmTarget))
        return label(
          "Use the --confirm-target code shown by the reset check.",
          "请使用重置核验时显示的 --confirm-target 确认码。",
        );
      if (flags.parentKeyId !== undefined && !positiveId(flags.parentKeyId))
        usage("Invalid --parent-key-id / 主密钥 ID 无效");
      if (
        operation === "reset" &&
        (flags.parentKeyId !== undefined || flags.childKeyId !== undefined) &&
        (!positiveId(flags.parentKeyId) || !positiveId(flags.childKeyId))
      )
        usage(
          "Specify both --parent-key-id and --child-key-id / 重置子密钥需同时指定主、子密钥 ID",
        );
      return undefined;
    },
    async run(ctx) {
      if (ctx.settings.dryRun) return renderLocalDryRun(ctx);
      const { destination, parent, api, params } = request(ctx.flags);
      const translate = translator(ctx);
      const checkWith = parent ? "key get --include-derived" : "key get";
      if (!write) {
        const { id } = await read(ctx.client, api);
        const childKeyIds =
          ctx.flags.includeDerived && id !== null
            ? (await children(ctx.client, id)).map((row) => row.id)
            : [];
        const details: [string, string | number][] = [];
        if (id !== null) {
          details.push([translate("Main key ID", "主密钥 ID"), id]);
          if (ctx.flags.includeDerived) {
            details.push([translate("Child keys", "子密钥数量"), childKeyIds.length]);
            if (childKeyIds.length) {
              details.push([translate("Child key IDs", "子密钥 ID"), childKeyIds.join(", ")]);
            }
          }
        }
        const summary = lines(
          translate("Personal API Key", "个人版 API Key"),
          id === null
            ? translate("No main key has been created.", "尚未创建主密钥。")
            : fields(details),
          id !== null && keyEndpoints(ctx),
        );
        return report(present(ctx, summary), "personal", paths.get, {
          keyId: id,
          exists: id !== null,
          ...(ctx.flags.includeDerived ? { childKeyIds } : {}),
        });
      }
      const reset = operation === "reset" ? await verifyReset(ctx, ctx.prepared) : undefined;
      if (!reset) secretPreview(destination);
      const action = parent ? "derived-keys/" + operation : paths[operation];
      const saveTo = reset?.secretFile ?? destination;
      const pending = reset
        ? translate("Personal API Key · Reset unverified", "个人版 API Key · 重置待核验")
        : translate("Personal API Key · Creation unverified", "个人版 API Key · 创建待核验");
      const id = await submitOnce(present(ctx, pending), "personal", action, checkWith, () =>
        deliver(saveTo, async () => {
          const value = await read(ctx.client, api, params ?? {}, parent);
          return { secret: plainTokenPlanKey(value.secret), result: value.id };
        }),
      );
      const verified =
        id !== null &&
        (!reset || reset.keyId === String(id)) &&
        (parent
          ? await children(ctx.client, parent).then(
              (rows) => rows.some((row) => String(row.id) === String(id)),
              () => false,
            )
          : await read(ctx.client, root + paths.get).then(
              (row) => String(row.id) === String(id),
              () => false,
            ));
      const title = reset
        ? translate("✓ Personal API Key reset", "✓ 个人版 API Key 重置成功")
        : translate("✓ Personal API Key created", "✓ 个人版 API Key 创建成功");
      const details: [string, string | number | null | undefined][] = [];
      if (params) details.push([translate("Name", "密钥名称"), safeMessage(params.name)]);
      if (parent) details.push([translate("Parent ID", "主密钥 ID"), parent]);
      details.push(
        [
          parent ? translate("Child key ID", "子密钥 ID") : translate("Main key ID", "主密钥 ID"),
          id,
        ],
        [translate("Saved to", "保存位置"), saveTo],
      );
      const summary = lines(
        verified ? title : pending,
        fields(details),
        reset &&
          (verified
            ? translate(
                "The old key is invalid. Update every application using it.",
                "旧密钥已失效，请及时更新所有使用它的应用。",
              )
            : translate("The old key may already be invalid.", "旧密钥可能已失效。")),
        keyEndpoints(ctx),
        "",
        verified
          ? translate("✓ Saved and verified the key ID.", "✓ 密钥已保存，回查 ID 一致。")
          : translate(
              "Saved the key, but could not verify its ID.",
              "密钥已保存，未能核实密钥 ID。",
            ),
        translate("No model call was made.", "尚未验证模型调用。"),
      );
      report(
        present(ctx, summary),
        "personal",
        action,
        { keyId: id, delivered: true, idMatched: verified, invocation: "not_run" },
        verified ? "ok" : "pending",
        verified
          ? ""
          : translate(
              `Keep the private file and run ${checkWith}. Do not repeat the write.`,
              `保留私有文件，运行 ${checkWith} 核对，勿重复写入。`,
            ),
        true,
      );
    },
  });
}
