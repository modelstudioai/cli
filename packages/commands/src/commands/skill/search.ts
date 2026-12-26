import {
  fetchSkillsIndex,
  getSkillRegistryBaseUrl,
  readCatalogInstalls,
  skillsPath,
} from "bailian-cli-core";
import { WORKSPACE_FLAG } from "../shared/workspace.ts";
import {
  describeRegistrySkill,
  describeSkill,
  invalidCatalogResponse,
  requestCatalog,
  type CatalogSkill,
} from "./catalog.ts";
import { needsCloud, skillSource, sourceFlag, validName } from "./targets.ts";
import { defineSkillCommand, observeRegistry } from "./update-check.ts";

interface CatalogPage {
  items: CatalogSkill[];
  total: number;
  page_no: number;
  page_size: number;
}

const defaultPageSize = 30;
const maxWindow = 10_000;

export default defineSkillCommand({
  localDryRun: true,
  description: {
    "en-US": "Search the workspace or public OSS registry and show local skill installations",
    "zh-CN": "在工作空间或公开 OSS Registry 中搜索 Skill 并查看本地安装情况",
  },
  auth: "apiKey",
  requiresApiKey: needsCloud,
  defaultOutput: "json",
  usageArgs:
    "[--source oss|store] [--keyword <text>] [--type official|private] [--page <n>] [--page-size <n>] [--limit <n>]",
  flags: {
    ...WORKSPACE_FLAG,
    source: sourceFlag,
    keyword: {
      type: "string",
      valueHint: "<text>",
      description: {
        "en-US": "Search skill names and descriptions",
        "zh-CN": "检索 Skill 名称和描述",
      },
    },
    type: {
      type: "string",
      valueHint: "<official|private>",
      description: {
        "en-US":
          "Filter by skill type (case-insensitive). Private skills are available only from store.",
        "zh-CN": "按 Skill 类型筛选（不区分大小写）。仅 store 目录提供私有 Skill。",
      },
    },
    page: {
      type: "number",
      valueHint: "<n>",
      description: { "en-US": "Starting page (default 1)", "zh-CN": "起始页码（默认 1）" },
    },
    pageSize: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": "Results per request (1–100, default 30)",
        "zh-CN": "每次请求的条数（1～100，默认 30）",
      },
    },
    limit: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": "Maximum results across pages (default one page)",
        "zh-CN": "跨页累计返回的最大条数（默认一页）",
      },
    },
  },
  notes: [
    {
      "en-US":
        "Searching with --source store uses a workspace endpoint and a Bailian API key. International sites default to the public OSS registry. For OSS results, use skill_name with --name to get or install a skill.",
      "zh-CN":
        "使用 --source store 搜索时需要工作空间 Endpoint 和百炼 API Key。国际站默认搜索公开 OSS Registry。查看或安装 OSS 搜索结果时，将 skill_name 传给 --name。",
    },
    {
      "en-US":
        "page_start and page_end identify the requested pages within the 10000-record window. installations lists managed, missing and untracked locations.",
      "zh-CN":
        "page_start 和 page_end 表示在一万条窗口内查询的起止页。installations 列出托管、缺失和未托管的安装位置。",
    },
  ],
  exampleArgs: [
    "--keyword pdf --type official",
    "--source oss --keyword bailian",
    "--page 2 --page-size 10 --limit 25",
  ],
  validate({ type, source, page = 1, pageSize = defaultPageSize, limit = pageSize }) {
    if (source === "oss" && type?.toLowerCase() === "private")
      return {
        "en-US": "The public OSS registry has no private skills. Omit --type private.",
        "zh-CN": "公开 OSS Registry 不提供私有 Skill，请省略 --type private。",
      };
    if (type !== undefined && !["official", "private"].includes(type.toLowerCase()))
      return {
        "en-US": "--type must be official or private.",
        "zh-CN": "--type 须为 official 或 private。",
      };
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100 ||
      page * pageSize > maxWindow
    )
      return {
        "en-US":
          "--page must be a positive integer, --page-size an integer from 1 to 100, and their product at most 10000.",
        "zh-CN": "--page 须为正整数，--page-size 须为 1～100 的整数，两者乘积不能超过 10000。",
      };
    if (!Number.isSafeInteger(limit) || limit < 1)
      return { "en-US": "--limit must be a positive integer.", "zh-CN": "--limit 须为正整数。" };
  },
  async run(ctx) {
    const { page = 1, pageSize = defaultPageSize, limit = pageSize } = ctx.flags;
    const keyword = ctx.flags.keyword?.trim();
    const type = ctx.flags.type?.toLowerCase();
    if (skillSource(ctx.flags) === "oss") {
      const registry = getSkillRegistryBaseUrl();
      if (ctx.settings.dryRun) {
        ctx.output.result({ method: "GET", url: `${registry}/index.json`, limit });
        return;
      }
      const index = observeRegistry(ctx, await fetchSkillsIndex());
      const term = keyword?.toLowerCase();
      const matches = Object.entries(index.skills).filter(
        ([name, entry]) =>
          validName(name) &&
          (!term ||
            name.toLowerCase().includes(term) ||
            entry.description?.toLowerCase().includes(term)),
      );
      const local = readCatalogInstalls(registry, "oss");
      const start = (page - 1) * pageSize;
      const end = Math.min(start + limit, Math.floor(maxWindow / pageSize) * pageSize);
      const skills = matches.slice(start, end).map(([name, entry]) => ({
        ...describeRegistrySkill(name, entry, local),
        type: "official",
      }));
      ctx.output.result({
        source: "oss",
        skills,
        total: matches.length,
        page_start: page,
        page_end: Math.max(page, Math.ceil((start + skills.length) / pageSize)),
        page_size: pageSize,
      });
      return;
    }

    const query = new URLSearchParams({ pageNo: String(page), pageSize: String(pageSize) });
    if (keyword) query.set("keywords", keyword);
    if (type) query.set("type", type === "official" ? "OFFICIAL" : "CUSTOMER");
    const path = skillsPath();
    if (ctx.settings.dryRun) {
      ctx.output.result({ method: "GET", path: `${path}?${query.toString()}`, limit });
      return;
    }

    const local = readCatalogInstalls(ctx.client.baseUrl, "openapi");
    const skills = [];
    let pageEnd = page;
    let total: number;
    for (;;) {
      query.set("pageNo", String(pageEnd));
      const { data, request_id } = await requestCatalog<CatalogPage>(
        ctx,
        `${path}?${query.toString()}`,
      );
      if (
        data.page_no !== pageEnd ||
        data.page_size !== pageSize ||
        !Number.isSafeInteger(data.total) ||
        data.total < 0 ||
        !Array.isArray(data.items) ||
        data.items.length > pageSize
      )
        invalidCatalogResponse(ctx, request_id);
      total = data.total;
      for (const item of data.items.slice(0, limit - skills.length)) {
        const skill = describeSkill(ctx, item, request_id);
        skills.push({ ...skill, ...local.inspect(skill.skill_code, skill.latest_version) });
      }
      if (
        ctx.flags.limit === undefined ||
        skills.length >= limit ||
        data.items.length === 0 ||
        pageEnd * pageSize >= total ||
        (pageEnd + 1) * pageSize > maxWindow
      )
        break;
      pageEnd++;
    }
    ctx.output.result({ skills, total, page_start: page, page_end: pageEnd, page_size: pageSize });
  },
});
