/**
 * Official model-domain hosts and workspace regions.
 * Shared by API-key login candidate generation and telemetry site classification.
 */

import {
  ONLINE_BATCH_DASHSCOPE_HOST,
  PRE_BATCH_DASHSCOPE_HOST,
  PRE_DASHSCOPE_HOST,
} from "./control-plane.ts";

export const ORDINARY_WORKSPACE_REGIONS = [
  "cn-beijing",
  "ap-southeast-1",
  "cn-hongkong",
  "ap-northeast-1",
  "eu-central-1",
  "us-east-1",
] as const;

export type OrdinaryWorkspaceRegion = (typeof ORDINARY_WORKSPACE_REGIONS)[number];

/** Mainland China regions treated as domestic for telemetry and routing. */
export const DOMESTIC_WORKSPACE_REGIONS = ["cn-beijing"] as const;

export type DomesticWorkspaceRegion = (typeof DOMESTIC_WORKSPACE_REGIONS)[number];

export const INTERNATIONAL_WORKSPACE_REGIONS = ORDINARY_WORKSPACE_REGIONS.filter(
  (region) => !(DOMESTIC_WORKSPACE_REGIONS as readonly string[]).includes(region),
);

export type ApiKeyEndpointKind = "ordinary" | "token-plan";

export const KNOWN_MODEL_BASE_URLS: Readonly<Record<ApiKeyEndpointKind, readonly string[]>> = {
  ordinary: [
    "https://dashscope.aliyuncs.com",
    "https://dashscope-intl.aliyuncs.com",
    "https://dashscope-us.aliyuncs.com",
    "https://cn-hongkong.dashscope.aliyuncs.com",
  ],
  "token-plan": [
    "https://token-plan.cn-beijing.maas.aliyuncs.com",
    "https://token-plan.ap-southeast-1.maas.aliyuncs.com",
  ],
};

const DOMESTIC_REGION_SET = new Set<string>(DOMESTIC_WORKSPACE_REGIONS);
const INTERNATIONAL_REGION_SET = new Set<string>(INTERNATIONAL_WORKSPACE_REGIONS);

const DOMESTIC_HOSTS = new Set(["dashscope.aliyuncs.com"]);
const INTERNATIONAL_HOSTS = new Set([
  "dashscope-intl.aliyuncs.com",
  "dashscope-us.aliyuncs.com",
  "cn-hongkong.dashscope.aliyuncs.com",
]);

/** Extract a hostname from a URL or bare host string. */
export function hostnameOf(input: string | undefined): string | undefined {
  if (input === undefined) return undefined;
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      return new URL(trimmed).hostname.toLowerCase();
    }
    const hostPart = trimmed.split("/")[0]?.split("?")[0];
    if (!hostPart) return undefined;
    return hostPart.toLowerCase();
  } catch {
    return undefined;
  }
}

export type ModelHostClass = "domestic" | "international" | "unknown";

// Accept the same workspace labels as workspaceMaaSBaseUrl.
const workspaceHost = /^([a-z0-9_-]+)\.([a-z0-9-]+)\.(?:pre-)?maas\.aliyuncs\.com$/i;

/**
 * Classify a model-domain host: mainland whitelist → domestic;
 * known official international (incl. Hong Kong) → international;
 * everything else → unknown (callers typically fall back to domestic).
 */
export function classifyModelHost(hostOrUrl: string | undefined): ModelHostClass {
  const hostname = hostnameOf(hostOrUrl);
  if (!hostname) return "unknown";

  if (DOMESTIC_HOSTS.has(hostname) || hostname === PRE_DASHSCOPE_HOST) return "domestic";
  if (INTERNATIONAL_HOSTS.has(hostname)) return "international";
  if (hostname === ONLINE_BATCH_DASHSCOPE_HOST || hostname === PRE_BATCH_DASHSCOPE_HOST) {
    return "domestic";
  }

  const workspaceMaasMatch = hostname.match(workspaceHost);
  if (workspaceMaasMatch) {
    return classifyWorkspaceRegion(workspaceMaasMatch[2]!);
  }

  const regionalDashscopeMatch = hostname.match(/^([a-z0-9-]+)\.dashscope\.aliyuncs\.com$/i);
  if (regionalDashscopeMatch) {
    return classifyWorkspaceRegion(regionalDashscopeMatch[1]!);
  }

  return "unknown";
}

export function classifyWorkspaceRegion(region: string): ModelHostClass {
  if (DOMESTIC_REGION_SET.has(region)) return "domestic";
  if (INTERNATIONAL_REGION_SET.has(region)) return "international";
  return "unknown";
}

/** True for known official international / non-Beijing model endpoints. */
export function isNonBeijingDashScopeEndpoint(endpointUrl: string): boolean {
  return classifyModelHost(endpointUrl) === "international";
}

/** A public model gateway, trial host or Token Plan host cannot identify a workspace. */
export function isBeijingWorkspaceEndpoint(baseUrl: string): boolean {
  const match = hostnameOf(baseUrl)?.match(workspaceHost);
  return match?.[2] === "cn-beijing" && match[1] !== "trial" && match[1] !== "token-plan";
}

/**
 * True for Singapore (ap-southeast-1) model hosts: the public intl DashScope
 * domain and ap-southeast-1 workspace / regional POP hosts. Used to align
 * public catalog queries with a Singapore model connection without guessing a
 * region for other international endpoints (US / HK / EU / JP), where model
 * training is not offered.
 */
export function isSingaporeModelEndpoint(hostOrUrl: string | undefined): boolean {
  const hostname = hostnameOf(hostOrUrl);
  if (!hostname) return false;
  if (hostname === "dashscope-intl.aliyuncs.com") return true;
  const workspaceMaas = hostname.match(/^[a-z0-9-]+\.([a-z0-9-]+)\.(?:pre-)?maas\.aliyuncs\.com$/i);
  if (workspaceMaas?.[1] === "ap-southeast-1") return true;
  const regionalDashscope = hostname.match(/^([a-z0-9-]+)\.dashscope\.aliyuncs\.com$/i);
  return regionalDashscope?.[1] === "ap-southeast-1";
}

/**
 * Infer the MaaS workspace region (e.g. `cn-beijing`, `ap-southeast-1`, `us-east-1`)
 * from a configured model/workspace host or URL. Returns `undefined` for unknown
 * or custom proxy hosts.
 */
export function inferWorkspaceRegion(hostOrUrl: string | undefined): string | undefined {
  const hostname = hostnameOf(hostOrUrl);
  if (!hostname) return undefined;

  const workspaceMaasMatch = hostname.match(workspaceHost);
  if (workspaceMaasMatch) return workspaceMaasMatch[2]!.toLowerCase();

  const regionalDashscopeMatch = hostname.match(/^([a-z0-9-]+)\.dashscope\.aliyuncs\.com$/i);
  if (regionalDashscopeMatch) return regionalDashscopeMatch[1]!.toLowerCase();

  if (hostname === "dashscope-intl.aliyuncs.com") return "ap-southeast-1";
  if (hostname === "dashscope-us.aliyuncs.com") return "us-east-1";
  if (
    DOMESTIC_HOSTS.has(hostname) ||
    hostname === PRE_DASHSCOPE_HOST ||
    hostname === ONLINE_BATCH_DASHSCOPE_HOST ||
    hostname === PRE_BATCH_DASHSCOPE_HOST
  ) {
    return "cn-beijing";
  }

  return undefined;
}
