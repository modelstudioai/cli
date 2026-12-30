import { safeMessage } from "./privacy.ts";
import {
  BailianError,
  ExitCode,
  type CommandRisk,
  type LocalizedText,
  type CommandContext,
} from "bailian-cli-core";
import { dirname } from "node:path";
import { check, contract } from "./diagnostics.ts";
import { billingTarget } from "./bss-summary.ts";
import {
  openSync,
  closeSync,
  writeFileSync,
  fsyncSync,
  unlinkSync,
  lstatSync,
  fstatSync,
  readFileSync,
  accessSync,
  constants,
} from "node:fs";

export const label = (english: string, chinese: string) => ({ "en-US": english, "zh-CN": chinese });
export const previewFlag = {
  preview: {
    type: "switch",
    description: label("Inspect live state without writing", "读取现状并预览，不写入"),
  },
} as const;
export const secretFlag = {
  secretFile: {
    type: "string",
    valueHint: "<path>",
    description: label(
      "New private file for the secret (0600, never overwrite)",
      "接收秘密的新文件（0600，禁止覆盖）",
    ),
  },
} as const;
export const editionFlag = {
  edition: {
    type: "string",
    required: true,
    choices: ["personal", "team"],
    valueHint: "<edition>",
    description: label("Target subscription", "目标订阅版本"),
  },
} as const;
export function risk(
  message: LocalizedText,
  reason: CommandRisk["reason"] = "destructive",
): CommandRisk {
  return { level: "high", message, reason };
}
export function plan<Data>(
  data: Data,
  preview: unknown,
  impact: CommandRisk | null,
  ctx?: Context,
  render?: () => string,
) {
  const notices: never[] = [];
  const renderDryRun =
    ctx?.settings.output === "text" && render
      ? () => ctx.output.result({ plan: preview, risk: impact, notices }, { text: render() })
      : undefined;
  return { data, preview, risk: impact, notices, renderDryRun };
}
export function usage(message: string): never {
  throw new BailianError(message, ExitCode.USAGE);
}
export function validId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9._:@-]+$/.test(value);
}
type Context = Pick<CommandContext, "client" | "output" | "localize" | "settings"> & {
  reportText?: string;
};

export function present(ctx: Context, text: string): Context {
  return { ...ctx, reportText: text };
}

export function regionFor(ctx: Context, edition: "personal" | "team") {
  const international =
    edition === "personal" && ctx.settings.consoleSite
      ? ctx.settings.consoleSite === "international"
      : billingTarget(ctx.client).international;
  return international ? "ap-southeast-1" : "cn-beijing";
}
export function report(
  ctx: Context,
  edition: "personal" | "team",
  source: string,
  data: object,
  state: "ok" | "preview" | "unchanged" | "pending" = "ok",
  recovery = "",
  written = false,
  cause?: unknown,
) {
  const pending = state === "pending";
  const scope = source === "connect" ? "self" : edition === "team" ? "organization" : "self";
  const meta = contract(edition, scope, regionFor(ctx, edition), [
    check(
      source,
      pending ? "unknown" : state,
      pending ? "UNVERIFIED" : state.toUpperCase(),
      {},
      recovery,
    ),
  ]);
  const steps = written ? [{ operation: source, status: state }] : [];
  const result = {
    ...meta,
    ...data,
    state,
    ...(written
      ? {
          steps,
          completed: pending ? [] : [source],
          pending: pending ? [source] : [],
          recovery: recovery || null,
        }
      : {}),
  };
  const names = {
    ok: label("Verified", "已核验"),
    preview: label("Preview only", "仅预览"),
    unchanged: label("Unchanged", "未变化"),
    pending: label("Unverified", "待核验"),
  };
  ctx.output.result(result, {
    text: ctx.reportText
      ? [ctx.reportText, recovery].filter(Boolean).join("\n")
      : [
          source + " · " + edition + " · " + ctx.localize(names[state]),
          ...Object.entries(data).map(
            ([key, value]) =>
              key +
              "  " +
              (value === null
                ? "—"
                : typeof value === "object"
                  ? JSON.stringify(value)
                  : String(value)),
          ),
          recovery,
        ]
          .filter(Boolean)
          .join("\n"),
  });
  if (pending && cause instanceof Error) throw cause;
  if (pending) throw new BailianError(recovery || ctx.localize(names.pending));
}
// A failed response is not evidence that a write did not happen.
export async function submitOnce<Result>(
  ctx: Context,
  edition: "personal" | "team",
  action: string,
  checkWith: string,
  submit: () => Promise<Result>,
  evidence: object = {},
) {
  try {
    return await submit();
  } catch (error) {
    report(
      ctx,
      edition,
      action,
      { ...evidence, automaticRetry: false },
      "pending",
      ctx.localize(
        label(
          "Do not repeat the write. Verify the remote state and any private file first. Check " +
            checkWith,
          "请勿重复提交，先核实远端状态及私有文件。回查 " + checkWith,
        ),
      ),
      true,
      error,
    );
    throw error;
  }
}

export function secretPreview(path?: string) {
  if (!path) usage("Missing --secret-file / 需要指定 --secret-file");
  if (process.platform === "win32")
    usage("Private POSIX file required. Use WSL. / 请使用 WSL 私有文件。");
  if (lstatSync(path, { throwIfNoEntry: false }))
    usage("EEXIST: Choose a new private file / 请指定不存在的私有文件");
  accessSync(dirname(path), constants.W_OK | constants.X_OK);
  return { file: "parent_accessible", remote: "not_checked", reserved: false };
}

// Reserve before the irreversible request. Never truncate an existing path or follow a final symlink.
export async function deliver<Result>(
  path: string | undefined,
  request: () => Promise<{ secret: string; result: Result }>,
) {
  if (!path) usage("Missing --secret-file / 需要指定 --secret-file");
  if (process.platform === "win32")
    usage("Private POSIX file required. Use WSL. / 请使用 WSL 私有文件。");
  const descriptor = openSync(path, "wx+", 0o600);
  const unchangedFile = () => {
    const current = lstatSync(path, { throwIfNoEntry: false });
    const opened = fstatSync(descriptor);
    return (
      !!current &&
      current.dev === opened.dev &&
      current.ino === opened.ino &&
      opened.nlink === 1 &&
      (opened.mode & 0o077) === 0
    );
  };
  let started = false;
  try {
    fsyncSync(descriptor);
    if (!unchangedFile()) usage("Check private file / 请核对私有文件");
    const { secret, result } = await request();
    if (typeof secret !== "string" || !secret || /[\r\n\0]/.test(secret))
      throw new BailianError(
        "Secret unavailable. Check state before retry. / 未收到秘密，请先回查再重试。",
      );
    started = true;
    try {
      if (!unchangedFile()) throw new Error();
      writeFileSync(descriptor, secret + "\n");
      fsyncSync(descriptor);
      if (!unchangedFile() || readFileSync(path, "utf8") !== secret + "\n") throw new Error();
    } catch {
      throw new BailianError(
        "The remote change may have succeeded. Check the file and remote state before retrying. / 远端可能已变更，请先核对私有文件与远端状态，勿重复操作。",
      );
    }
    return result;
  } finally {
    try {
      if (!started && unchangedFile()) unlinkSync(path);
    } finally {
      closeSync(descriptor);
    }
  }
}
// Keep provider messages unless they echo a credential or a signed link. Do not
// forward raw response bodies from secret-bearing endpoints into verbose diagnostics.
export async function sensitiveRead<Result>(request: () => Promise<Result>, known?: string) {
  try {
    return await request();
  } catch (error) {
    if (!(error instanceof Error))
      throw new BailianError("Invalid private response / 私密接口返回异常");
    const redact = (value: string) => safeMessage(value, known);
    const message = redact(error.message);
    if (error instanceof BailianError) {
      const api = error.api
        ? {
            ...error.api,
            requestId: error.api.requestId && redact(error.api.requestId),
            apiCode: error.api.apiCode && redact(error.api.apiCode),
          }
        : undefined;
      throw new BailianError(message, error.exitCode, error.hint && redact(error.hint), { api });
    }
    throw new BailianError(message);
  }
}
