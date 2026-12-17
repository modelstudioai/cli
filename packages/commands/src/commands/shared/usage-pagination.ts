import { BailianError, ExitCode, type LocalizedText } from "bailian-cli-core";

type Localize = (text: LocalizedText) => string;
type PageOptions = { page?: number | string; pageSize?: number | string };
type PageRequest = { page: number; pageSize: number };
type Pagination = PageRequest & { total: number; totalPages: number; hasMore: boolean };

export function pageFlags(maxSize?: number) {
  return {
    page: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": "Page number, starting at 1 (default: 1)",
        "zh-CN": "页码，从 1 开始（默认：1）",
      },
    },
    pageSize: {
      type: "number",
      valueHint: "<n>",
      description: maxSize
        ? {
            "en-US": `Rows per page (default: 20, max: ${maxSize})`,
            "zh-CN": `每页条数（默认：20，最大：${maxSize}）`,
          }
        : {
            "en-US": "Rows per page (default: 20)",
            "zh-CN": "每页条数（默认：20）",
          },
    },
  } as const;
}

export function validatePage(flags: PageOptions, maxSize?: number) {
  const { page, pageSize } = pageRequest(flags);
  if (!Number.isSafeInteger(page) || page < 1)
    return {
      "en-US": "--page must be a positive integer.",
      "zh-CN": "--page 必须是正整数。",
    };
  if (
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    (maxSize !== undefined && pageSize > maxSize)
  )
    return maxSize
      ? {
          "en-US": `--page-size must be an integer from 1 to ${maxSize}.`,
          "zh-CN": `--page-size 必须是 1 到 ${maxSize} 之间的整数。`,
        }
      : {
          "en-US": "--page-size must be a positive integer.",
          "zh-CN": "--page-size 必须是正整数。",
        };
}

export function pageRequest({ page = 1, pageSize = 20 }: PageOptions): PageRequest {
  return { page: Number(page), pageSize: Number(pageSize) };
}

function describePage({ page, pageSize }: PageRequest, total: number): Pagination {
  const totalPages = Math.ceil(total / pageSize);
  return { page, pageSize, total, totalPages, hasMore: page < totalPages };
}

export function localPage<Row>(rows: Row[], options: PageOptions & { all?: boolean }) {
  const request = options.all ? { page: 1, pageSize: rows.length || 20 } : pageRequest(options);
  const pagination = describePage(request, rows.length);
  const start = (request.page - 1) * request.pageSize;
  return { items: rows.slice(start, start + request.pageSize), pagination };
}

export interface CursorPage<Row> {
  list?: Row[];
  totalCount?: number;
  nextToken?: string;
  nextTokens?: string[];
}

// Only this adapter needs to know how ModelStudio locates a page. Each cursor
// belongs to the same query (including order and page size) for this invocation.
export async function loadUsagePage<Row>(
  request: PageRequest,
  fetchPage: (nextToken?: string) => Promise<CursorPage<Row>>,
  localize: Localize,
) {
  const readPage = async (token?: string) => {
    const data = await fetchPage(token);
    if (
      !Array.isArray(data?.list) ||
      (data.totalCount !== undefined &&
        (!Number.isSafeInteger(data.totalCount) || data.totalCount < data.list.length)) ||
      (data.nextTokens != null && !Array.isArray(data.nextTokens)) ||
      (data.totalCount === undefined && (data.nextToken || data.nextTokens?.length))
    ) {
      throw new BailianError(
        localize({
          "en-US": "The service returned an invalid list or invalid pagination metadata.",
          "zh-CN": "接口返回的列表或分页信息缺失或格式异常。",
        }),
        ExitCode.GENERAL,
      );
    }
    return { ...data, list: data.list };
  };
  let data = await readPage();
  const total = data.totalCount ?? data.list.length;
  const pagination = describePage(request, total);
  if (request.page > pagination.totalPages) return { items: [], pagination };

  let current = 1;
  const visited = new Set<string>();
  while (current < request.page) {
    // nextTokens[0] and nextToken both refer to the immediately following page.
    const window = data.nextTokens ?? [];
    let step = Math.min(request.page - current, window.length);
    while (step > 0 && !window[step - 1]) step--;
    const token = step ? window[step - 1] : data.nextToken;
    if (typeof token !== "string" || !token.trim() || visited.has(token)) {
      throw new BailianError(
        localize({
          "en-US": `Cannot reach page ${request.page}. The service returned a missing or repeated page cursor.`,
          "zh-CN": `无法到达第 ${request.page} 页，服务返回的分页游标缺失或重复。`,
        }),
        ExitCode.GENERAL,
      );
    }
    visited.add(token);
    data = await readPage(token);
    current += step || 1;
  }
  return { items: data.list, pagination };
}

export function pageSummary(info: Pagination, localize: Localize): string {
  const { page, pageSize, total, totalPages, hasMore } = info;
  if (total === 0) return localize({ "en-US": "Total: 0", "zh-CN": "共 0 条" });
  const label = localize({
    "en-US": `Page ${page} of ${totalPages} · Total: ${total}`,
    "zh-CN": `第 ${page} 页，共 ${totalPages} 页，共 ${total} 条`,
  });
  if (page > totalPages)
    return localize({
      "en-US": `Page ${page} is out of range. ${totalPages} pages · Total: ${total}`,
      "zh-CN": `第 ${page} 页超出范围，共 ${totalPages} 页，共 ${total} 条`,
    });
  if (!hasMore) return label;
  const next = `--page ${page + 1} --page-size ${pageSize}`;
  return (
    label +
    "\n" +
    localize({
      "en-US": `Next page: ${next}`,
      "zh-CN": `下一页使用 ${next}`,
    })
  );
}
