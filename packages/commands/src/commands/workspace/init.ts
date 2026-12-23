import {
  defineCommand,
  BailianError,
  ExitCode,
  effectiveConsoleGatewayConfig,
  preOpenApiHostsForSite,
  requirePreConsoleGateway,
  prepareBailianControl,
  createBailianControlUser,
  listBailianControlWorkspaces,
  resetBailianControlPolicies4Agent,
  type CommandContext,
} from "bailian-cli-core";

const API = {
  loginInfo: "zeldaEasy.cornerstone-portal.cs-console.loginInfo",
  initSpace: "zeldaEasy.bailian-dash-workspace.space.initSpace",
  queryBuyResult: "zeldaEasy.bailian-commerce.bill.queryBuyPostpaidResult",
  commodityOrderInfo: "zeldaEasy.bailian-commerce.bill.postpaidCommodityOrderInfo",
  buyCommodity: "zeldaEasy.bailian-commerce.bill.buyPostpaidCommodity",
} as const;

const POLL_INTERVAL_MS = 1000;
const MAX_POLL_ATTEMPTS = 20;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractData(resp: any): any {
  return resp?.data?.DataV2?.data?.data;
}

/**
 * Resolve the agent id from a ListWorkspaces response. Workspaces live under
 * `data.data`; the agent id is the workspace's `tenantId`. Prefer the default
 * workspace (`defaultAgent`), else fall back to the first one.
 */
function extractAgentId(resp: any): number | undefined {
  const workspaces = resp?.data?.data;
  if (!Array.isArray(workspaces) || workspaces.length === 0) return undefined;
  const chosen = workspaces.find((workspace) => workspace?.defaultAgent === true) ?? workspaces[0];
  const tenantId = chosen?.tenantId;
  const agentId = typeof tenantId === "string" ? Number(tenantId) : tenantId;
  return typeof agentId === "number" && Number.isFinite(agentId) ? agentId : undefined;
}

interface CommodityItem {
  commodityCode?: string;
  status?: number;
}

export default defineCommand({
  description: {
    "en-US": "Initialize Bailian workspace and activate postpaid services",
    "zh-CN": "初始化百炼 Workspace 并开通后付费服务",
  },
  auth: "openapi",
  risk: {
    level: "high",
    reason: "billing",
    message: {
      "en-US":
        "This initializes the workspace, configures user permissions, and may activate postpaid services.",
      "zh-CN": "此操作将初始化工作空间、配置用户权限，并可能开通后付费服务。",
    },
  },
  usageArgs: "[flags]",
  exampleArgs: ["--dry-run", "--yes", "--access-key-id <id> --access-key-secret <secret> --yes"],
  notes: [
    {
      "en-US":
        "Use --dry-run to preview or --yes to execute. Uses the selected OpenAPI credentials (AK/SK or Aliyun OAuth) unless you pass an explicit key pair.",
      "zh-CN":
        "使用 --dry-run 预览，执行时需加 --yes。默认使用当前的 OpenAPI 凭证（AK/SK 或阿里云 OAuth），也可显式传入 AK/SK。",
    },
    {
      "en-US":
        "For production OAuth, configure --bailiancontrol-host at login. If signed out of Console, exchanging stored OpenAPI credentials signs you back in.",
      "zh-CN":
        "使用线上 OAuth 时，登录时需配置 --bailiancontrol-host。若尚未登录控制台，使用已保存的 OpenAPI 凭证换取 Token 后会自动登录控制台。",
    },
  ],
  async run(ctx) {
    const { settings, client } = ctx;
    const pre = settings.preControlPlane;
    const gateway = effectiveConsoleGatewayConfig(settings);
    const consoleTarget = { region: gateway.consoleRegion, site: gateway.consoleSite };

    if (settings.dryRun) {
      const preGateway = pre?.consoleGateway
        ? requirePreConsoleGateway(pre, consoleTarget)
        : undefined;
      const preHosts = preOpenApiHostsForSite(consoleTarget.site);
      ctx.output.result({
        ...(pre
          ? {
              environment: "pre",
              endpoints: {
                ...(preHosts.modelstudioHost ? { modelstudio_host: preHosts.modelstudioHost } : {}),
                ...(preHosts.bailiancontrolHost
                  ? { bailiancontrol_host: preHosts.bailiancontrolHost }
                  : {}),
                ...(preGateway ? { console_gateway: preGateway } : {}),
              },
              missing: preGateway ? [] : ["BAILIAN_PRE_CONSOLE_GATEWAY"],
            }
          : {}),
        apis: [
          {
            step: 0,
            api: "GenerateCLIAccessToken",
            description: ctx.localize({
              "en-US": "Obtain a Console token using the selected OpenAPI credentials if needed",
              "zh-CN": "按需使用所选 OpenAPI 凭证获取控制台令牌",
            }),
          },
          {
            step: 1,
            api: API.loginInfo,
            description: "Check login & workspace status",
          },
          {
            step: 2,
            api: API.initSpace,
            description: "Initialize workspace (if needed)",
          },
          {
            step: 3,
            api: "CreateUser",
            description: "Create console user via BailianControl OpenAPI (CreateUser)",
          },
          {
            step: 4,
            api: "ListWorkspaces",
            description: "List workspaces to resolve agentId",
          },
          {
            step: 5,
            api: "ResetPolicies4Agent",
            description: "Authorize user permissions",
          },
          {
            step: 6,
            api: API.queryBuyResult,
            description: "Query postpaid order status",
          },
          {
            step: 7,
            api: API.commodityOrderInfo,
            description: "Query commodity activation status",
          },
          {
            step: 8,
            api: API.buyCommodity,
            description: "Activate postpaid commodities (if needed)",
          },
        ],
      });
      return;
    }

    const bailianControlAuth = prepareBailianControl(client, gateway.consoleRegion);
    const callApi = (api: string) => client.console(api, {});

    // Step 1: Check login info
    ctx.output.info({
      "en-US": "Checking workspace status...",
      "zh-CN": "正在检查工作空间状态...",
    });
    const loginResp = await callApi(API.loginInfo);
    const loginData = extractData(loginResp);
    const spaceInited = loginData?.spaceInited === true;

    // Step 2: Init space if needed
    if (!spaceInited) {
      ctx.output.info({ "en-US": "Initializing workspace...", "zh-CN": "正在初始化工作空间..." });
      await callApi(API.initSpace);
      ctx.output.info({ "en-US": "Workspace initialized.", "zh-CN": "工作空间已初始化。" });
    } else {
      ctx.output.info({ "en-US": "Workspace already initialized.", "zh-CN": "工作空间已初始化。" });
    }

    // Step 3: Create console user via BailianControl OpenAPI
    const uid = loginData?.aliyun?.uid;
    if (typeof uid !== "string" || uid.length === 0) {
      throw new BailianError("Console login info did not include aliyun.uid.", ExitCode.GENERAL);
    }

    try {
      await createBailianControlUser({
        ...bailianControlAuth,
        reqDTO: {
          outerKey: uid,
          nickName: uid,
          userName: uid,
        },
      });
    } catch (error) {
      // Re-running workspace init is idempotent: an already-existing user is
      // not fatal, so swallow it and continue with the remaining steps.
      if (!(error instanceof BailianError) || !/already exists/i.test(error.message)) {
        throw error;
      }
      ctx.output.info({
        "en-US": "Console user already exists, continuing.",
        "zh-CN": "控制台用户已存在，继续执行。",
      });
    }

    // Step 4-5: Resolve the workspace agent id, then authorize user permissions.
    ctx.output.info({
      "en-US": "Resolving workspace agent...",
      "zh-CN": "正在解析工作空间身份...",
    });
    const workspacesResp = await listBailianControlWorkspaces(bailianControlAuth);
    const agentId = extractAgentId(workspacesResp);
    if (agentId == null) {
      throw new BailianError(
        "Could not resolve agentId from ListWorkspaces response.",
        ExitCode.GENERAL,
        ctx.localize({
          "en-US":
            "Check that the workspace is accessible and has a tenantId. Use --verbose for request diagnostics.",
          "zh-CN": "请检查工作空间访问权限及其 tenantId，使用 --verbose 查看请求诊断。",
        }),
      );
    }

    ctx.output.info({ "en-US": "Authorizing user permissions...", "zh-CN": "正在配置用户权限..." });
    await resetBailianControlPolicies4Agent({
      ...bailianControlAuth,
      outerKey: uid,
      agentId,
      policyIndexList: [1],
    });

    // Step 6-8: Order & commodity flow
    ctx.output.result(await ensureCommoditiesActive(callApi, ctx));
  },
});

type ApiCall = (api: string) => Promise<unknown>;
type OutputContext = Pick<CommandContext, "output" | "localize" | "settings">;
interface ReadyResult {
  status: "ready";
  activeServices: (string | undefined)[];
}

async function ensureCommoditiesActive(
  call: ApiCall,
  context: OutputContext,
): Promise<ReadyResult> {
  context.output.info({
    "en-US": "Checking service activation status...",
    "zh-CN": "正在检查服务开通状态...",
  });
  let buyResult: string | undefined;
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    const resp = await call(API.queryBuyResult);
    const data = extractData(resp);
    buyResult = typeof data === "string" ? data : data?.result;
    if (buyResult !== "buying") break;
    if (attempt === 0)
      context.output.info({
        "en-US": "Service activation in progress, polling...",
        "zh-CN": "服务正在开通，继续轮询...",
      });
    await sleep(POLL_INTERVAL_MS);
  }
  if (buyResult === "fail")
    throw new BailianError(
      context.localize({ "en-US": "Service activation failed.", "zh-CN": "服务开通失败。" }),
      ExitCode.GENERAL,
    );
  if (buyResult === "success") return pollCommoditiesUntilActive(call, context);
  return checkAndActivateCommodities(call, context);
}

function extractCommodities(resp: any): CommodityItem[] {
  const data = extractData(resp);
  return Array.isArray(data) ? data : [];
}

function warnOverdue(items: CommodityItem[], context: OutputContext): void {
  const services = items
    .filter((commodity) => commodity.status === 11)
    .map((commodity) => commodity.commodityCode);
  if (services.length === 0) return;
  const label = context.localize({
    "en-US": "Some services are overdue:",
    "zh-CN": "部分服务已欠费：",
  });
  context.output.warning({
    code: "WORKSPACE_SERVICES_OVERDUE",
    message:
      context.settings.output === "json"
        ? label
        : [label, ...services.map((commodity) => `  - ${commodity}`)].join("\n"),
    ...(context.settings.output === "json" ? { details: { services } } : {}),
  });
}

async function checkAndActivateCommodities(
  call: ApiCall,
  context: OutputContext,
): Promise<ReadyResult> {
  const resp = await call(API.commodityOrderInfo);
  const items = extractCommodities(resp);
  warnOverdue(items, context);
  const notActivated = items.filter((commodity) => commodity.status === 1);
  if (notActivated.length > 0) {
    context.output.info({
      "en-US": `Activating ${notActivated.length} postpaid services...`,
      "zh-CN": `正在开通 ${notActivated.length} 个后付费服务...`,
    });
    await call(API.buyCommodity);
    return pollCommoditiesUntilActive(call, context);
  }
  const active = items.filter((commodity) => commodity.status === 10);
  return { status: "ready", activeServices: active.map((commodity) => commodity.commodityCode) };
}

async function pollCommoditiesUntilActive(
  call: ApiCall,
  context: OutputContext,
): Promise<ReadyResult> {
  context.output.info({
    "en-US": "Waiting for services to activate...",
    "zh-CN": "正在等待服务开通...",
  });
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    const resp = await call(API.commodityOrderInfo);
    const items = extractCommodities(resp);
    const pending = items.filter((commodity) => commodity.status !== 10 && commodity.status !== 11);
    if (pending.length === 0) {
      warnOverdue(items, context);
      const active = items.filter((commodity) => commodity.status === 10);
      return {
        status: "ready",
        activeServices: active.map((commodity) => commodity.commodityCode),
      };
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new BailianError(
    context.localize({
      "en-US": "Timed out waiting for services to activate.",
      "zh-CN": "等待服务开通超时。",
    }),
    ExitCode.TIMEOUT,
  );
}
