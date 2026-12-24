import { readFileSync } from "node:fs";
import {
  BailianError,
  ExitCode,
  callWorkorderApi,
  planWorkorderRequest,
  type FlagsDef,
  type AcsQueryParams,
  type LocalizedText,
  type WorkorderCall,
  type WorkorderCategory,
  type WorkorderListResponse,
  type WorkorderProduct,
  type WorkorderProductDirectory,
  type WorkorderResponse,
} from "bailian-cli-core";
import type { CommandContext, ParsedFlags } from "bailian-cli-core";

type TicketContext = Pick<CommandContext<FlagsDef>, "output" | "client" | "settings">;

export const TICKET_LANG_FLAG = {
  lang: {
    type: "string",
    valueHint: "<zh|en|jp>",
    description: {
      "en-US": "Response language for names and labels (default: follows the CLI language)",
      "zh-CN": "名称与标签的返回语言（默认跟随 CLI 语言）",
    },
  },
} satisfies FlagsDef;

export const TICKET_UID_FLAG = {
  uid: {
    type: "string",
    valueHint: "<uid>",
    description: {
      "en-US": "Alibaba Cloud UID that owns the tickets (default: the caller's account)",
      "zh-CN": "工单所属的阿里云 UID（默认为调用方账号）",
    },
  },
} satisfies FlagsDef;

export const TICKET_ID_POSITIONAL = {
  name: "ticketId",
  valueHint: "<ticket-id>",
} as const;

export const TICKET_CONTENT_FLAGS = {
  content: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "Plain text content",
      "zh-CN": "纯文本内容",
    },
  },
  contentFile: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Read the content from a UTF-8 text file (takes precedence over --content)",
      "zh-CN": "从 UTF-8 文本文件读取内容（优先于 --content）",
    },
  },
} satisfies FlagsDef;

type TicketLangFlags = ParsedFlags<typeof TICKET_LANG_FLAG>;
type TicketUidFlags = ParsedFlags<typeof TICKET_UID_FLAG>;

export const TICKET_OPENAPI_AUTH_NOTES: LocalizedText[] = [
  {
    "en-US":
      "Tickets are an Alibaba Cloud resource, so this command needs OpenAPI credentials. Interactive use: prefer `auth login --oauth`; the OAuth session's STS credential is accepted, so you do not need a permanent AccessKey. See `auth login --help`.",
    "zh-CN":
      "工单属于阿里云资源，本命令需要 OpenAPI 凭证。交互使用优先 `auth login --oauth`，OAuth 会话换来的 STS 凭证即可使用，不必专门申请长期 AccessKey。详见 `auth login --help`。",
  },
  {
    "en-US":
      "The endpoint follows the configured site (`--console-site`): the China site uses workorder.aliyuncs.com and the international site uses workorder.ap-southeast-1.aliyuncs.com. Tickets are not shared between sites.",
    "zh-CN":
      "接入点跟随已配置的站点（`--console-site`）：国内站为 workorder.aliyuncs.com，国际站为 workorder.ap-southeast-1.aliyuncs.com，两边工单不互通。",
  },
];

export interface TicketStatusDef {
  value: string;
  label: LocalizedText;
}

const TICKET_STATUSES: readonly TicketStatusDef[] = [
  { value: "assigned", label: { "en-US": "To be responded", "zh-CN": "待响应" } },
  { value: "dealing", label: { "en-US": "In progress", "zh-CN": "处理中" } },
  { value: "wait_feedback", label: { "en-US": "Waiting for your feedback", "zh-CN": "待反馈" } },
  { value: "feedback", label: { "en-US": "Fed back", "zh-CN": "已反馈" } },
  { value: "wait_confirm", label: { "en-US": "Waiting for confirmation", "zh-CN": "待确认" } },
  { value: "confirmed", label: { "en-US": "Completed", "zh-CN": "已完成" } },
];

export function ticketStatusLabel(localize: (text: LocalizedText) => string): string {
  return TICKET_STATUSES.map((status) => `${status.value}(${localize(status.label)})`).join(", ");
}

/** Accepts the enum value (any case, `-` or `_`), its ordinal (1-6) or its label. */
export function resolveTicketStatus(input: string): string {
  const normalized = input.trim().toLowerCase().replaceAll("-", "_");
  const byValue = TICKET_STATUSES.find((status) => status.value === normalized);
  if (byValue) return byValue.value;
  const ordinal = Number(normalized);
  const byOrdinal =
    ordinal >= 1 && ordinal <= TICKET_STATUSES.length ? TICKET_STATUSES[ordinal - 1] : undefined;
  if (byOrdinal) return byOrdinal.value;
  const byLabel = TICKET_STATUSES.find((status) =>
    Object.values(status.label).some((label) => label.toLowerCase() === input.trim().toLowerCase()),
  );
  if (byLabel) return byLabel.value;
  return normalized;
}

export function isKnownTicketStatus(value: string): boolean {
  return TICKET_STATUSES.some((status) => status.value === value);
}

export function resolveSeverity(input: string | undefined): number {
  const normalized = input?.trim().toLowerCase();
  if (normalized === "urgent" || normalized === "2") return 2;
  if (
    normalized === undefined ||
    normalized === "" ||
    normalized === "normal" ||
    normalized === "1"
  )
    return 1;
  throw new BailianError(
    "--severity must be normal or urgent. / --severity 只能是 normal 或 urgent。",
    ExitCode.USAGE,
  );
}

export function severityLabel(
  value: string | undefined,
  localize: (text: LocalizedText) => string,
): string {
  return value === "2"
    ? localize({ "en-US": "Urgent", "zh-CN": "紧急" })
    : localize({ "en-US": "Normal", "zh-CN": "一般" });
}

export function resolveLanguage(
  localize: (text: LocalizedText) => string,
  flags: TicketLangFlags,
): string {
  return flags.lang ?? localize({ "zh-CN": "zh", "en-US": "en" });
}

export function requireTicketId(positionals: Record<string, string> | undefined): string {
  const ticketId = positionals?.ticketId?.trim();
  if (!ticketId) {
    throw new BailianError("Missing <ticket-id>. / 缺少 <ticket-id>。", ExitCode.USAGE);
  }
  return ticketId;
}

export function appendUid(body: AcsQueryParams, flags: TicketUidFlags): void {
  if (flags.uid) body.Uid = flags.uid;
}

export function readTicketContent(flags: { content?: string; contentFile?: string }): string {
  const fromFile = flags.contentFile?.trim();
  if (fromFile) {
    let raw: string;
    try {
      raw = readFileSync(fromFile, "utf8");
    } catch (error) {
      throw new BailianError(
        `Cannot read --content-file "${fromFile}": ${(error as Error).message}`,
        ExitCode.GENERAL,
      );
    }
    const content = raw.trim();
    if (!content)
      throw new BailianError("--content-file is empty. / --content-file 为空。", ExitCode.USAGE);
    return content;
  }
  const content = flags.content?.trim();
  if (!content) {
    throw new BailianError(
      "Missing --content or --content-file. / 缺少 --content 或 --content-file。",
      ExitCode.USAGE,
    );
  }
  return content;
}

/** Print the request plan instead of sending it; dry-run never needs credentials or --yes. */
export function emitDryRun(ctx: TicketContext, call: WorkorderCall): void {
  const { settings } = ctx;
  const plan = planWorkorderRequest(ctx.client, settings, call);
  const { body, ...rest } = plan;
  const preview = { ...rest, ...(body ? { body } : {}) };
  ctx.output.result(
    preview,
    settings.output === "text" ? { text: JSON.stringify(preview, null, 2) } : undefined,
  );
}

export async function callTicketApi<T extends WorkorderResponse>(
  ctx: TicketContext,
  call: WorkorderCall,
): Promise<T> {
  return callWorkorderApi<T>(ctx.client, ctx.settings, call);
}

export interface ProductRef {
  productId: string;
  productName?: string;
}

async function listProducts(
  ctx: TicketContext,
  language: string,
  name: string,
): Promise<WorkorderProduct[]> {
  const response = await callTicketApi<WorkorderListResponse<WorkorderProductDirectory>>(ctx, {
    action: "ListProducts",
    queryParams: { Language: language, Name: name },
  });
  return (response.Data ?? []).flatMap((directory) => directory.ProductList ?? []);
}

/** Resolve a product given as a numeric ProductId or a (unique, case-insensitive) product name. */
export async function resolveProduct(
  ctx: TicketContext,
  language: string,
  input: string,
): Promise<ProductRef> {
  const trimmed = input.trim();
  if (/^\d+$/.test(trimmed)) return { productId: trimmed };
  const matches = (await listProducts(ctx, language, trimmed)).filter(
    (product) => product.ProductName?.toLowerCase() === trimmed.toLowerCase(),
  );
  const candidates = matches.length > 0 ? matches : await listProducts(ctx, language, trimmed);
  if (candidates.length !== 1) {
    const names = candidates
      .map((product) => `${product.ProductId}:${product.ProductName}`)
      .join(", ");
    throw new BailianError(
      candidates.length === 0
        ? `No product matches "${trimmed}". Run \`ticket product --name ${trimmed}\` to list candidates. / 没有匹配 "${trimmed}" 的产品，请执行 \`ticket product --name ${trimmed}\` 查看候选。`
        : `Product name "${trimmed}" is ambiguous: ${names}. Pass the numeric product ID. / 产品名 "${trimmed}" 不唯一：${names}，请改用数字产品 ID。`,
      ExitCode.USAGE,
    );
  }
  const product = candidates[0]!;
  return { productId: String(product.ProductId), productName: product.ProductName };
}

/** Resolve a category given as a numeric CategoryId or a (unique, case-insensitive) category name. */
export async function resolveCategory(
  ctx: TicketContext,
  language: string,
  productId: string,
  input: string,
): Promise<string> {
  const trimmed = input.trim();
  if (/^\d+$/.test(trimmed)) return trimmed;
  const response = await callTicketApi<WorkorderListResponse<WorkorderCategory>>(ctx, {
    action: "ListCategories",
    queryParams: { Language: language },
    body: { ProductId: productId, Name: trimmed },
  });
  const exact = (response.Data ?? []).filter(
    (category) => category.CategoryName?.toLowerCase() === trimmed.toLowerCase(),
  );
  const candidates = exact.length > 0 ? exact : (response.Data ?? []);
  if (candidates.length !== 1) {
    const names = candidates
      .map((category) => `${category.CategoryId}:${category.CategoryName}`)
      .join(", ");
    throw new BailianError(
      candidates.length === 0
        ? `No category matches "${trimmed}" for this product. Run \`ticket category --product ${productId}\` to list categories. / 该产品下没有匹配 "${trimmed}" 的问题分类，请执行 \`ticket category --product ${productId}\` 查看。`
        : `Category name "${trimmed}" is ambiguous: ${names}. Pass the numeric category ID. / 分类名 "${trimmed}" 不唯一：${names}，请改用数字分类 ID。`,
      ExitCode.USAGE,
    );
  }
  return String(candidates[0]!.CategoryId);
}

export function formatTime(milliseconds: number | undefined): string {
  if (!milliseconds) return "-";
  const date = new Date(milliseconds);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function parseYesNo(value: string | undefined, flag: string): boolean | undefined {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "true" || normalized === "false") return normalized === "true";
  if (normalized === undefined || normalized === "") return undefined;
  throw new BailianError(
    `${flag} must be 'true' or 'false'. / ${flag} 只能是 true 或 false。`,
    ExitCode.USAGE,
  );
}

export function requireYesNo(value: string | undefined, flag: string): boolean {
  const parsed = parseYesNo(value, flag);
  if (parsed === undefined)
    throw new BailianError(`Missing ${flag}. / 缺少 ${flag}。`, ExitCode.USAGE);
  return parsed;
}
