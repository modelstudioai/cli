import type { HttpDeps } from "./http.ts";
import type { Identity, Settings } from "../config/schema.ts";
import { Client, type OpenApiResponse } from "./client.ts";

const VERSION = "2024-08-16";
// BailianControl is a ROA-style product: each API has its own pathname
// (e.g. GetApiKey -> /bailianControl/apiKey/getApiKey), not the RPC `/`.
const CREATE_USER_ACTION = "CreateUser";
const CREATE_USER_PATH = "/bailianControl/User/createUser";
const LIST_WORKSPACES_ACTION = "ListWorkspaces";
const LIST_WORKSPACES_PATH = "/bailianControl/workspaces";
const RESET_POLICIES_ACTION = "ChangeUserPermissions";
const RESET_POLICIES_PATH = "/bailianControl/serviserAuthorityPolicy/resetPolicies4Agent";

function bailianControlHost(regionId: string): string {
  return `bailiancontrol.${regionId}.aliyuncs.com`;
}

type Connection = {
  identity: Identity;
  settings: Settings;
  baseUrl: string;
  debug?: HttpDeps["debug"];
};

/** An injected Client already owns the connection. Keep the explicit AK/SK SDK form. */
type BailianControlInput = { regionId: string } & (
  | (Partial<Connection> & {
      client: Client;
      accessKeyId?: never;
      accessKeySecret?: never;
      securityToken?: never;
    })
  | (Connection & {
      client?: undefined;
      accessKeyId: string;
      accessKeySecret: string;
      securityToken?: string;
    })
);

/** SDK consumers can read all connection fields even when they supply a Client. */
export type BailianControlAuth = Connection & BailianControlInput;

/** Validate the selected route before a multi-step command starts writing resources. */
export function prepareBailianControl(client: Client, regionId: string) {
  client.resolveOpenApiHost(bailianControlHost(regionId));
  return { client, regionId };
}

function bailianControlClient(auth: BailianControlInput): Client {
  if (auth.client) return auth.client;
  return new Client({
    identity: auth.identity,
    settings: auth.settings,
    debug: auth.debug,
    baseUrl: auth.baseUrl,
    openApiCred: {
      accessKeyId: auth.accessKeyId,
      accessKeySecret: auth.accessKeySecret,
      securityToken: auth.securityToken,
      source: "flag",
    },
  });
}

export interface CreateUserReqDTO {
  outerKey: string;
  nickName: string;
  userName: string;
}

/** Create a console user with the selected OpenAPI signer. */
export async function createBailianControlUser(
  opts: BailianControlInput & { reqDTO: CreateUserReqDTO },
): Promise<OpenApiResponse> {
  const client = bailianControlClient(opts);
  // The CreateUser request carries a single `data` param whose value is the
  // console payload re-encoded as a JSON string: {"data":"{\"reqDTO\":{...}}"}.
  return client.openApiJson({
    host: bailianControlHost(opts.regionId),
    path: CREATE_USER_PATH,
    action: CREATE_USER_ACTION,
    version: VERSION,
    method: "POST",
    body: { data: JSON.stringify({ reqDTO: opts.reqDTO }) },
  });
}

/** List workspaces (used to resolve the agent id for permission changes). */
export async function listBailianControlWorkspaces(
  opts: BailianControlInput,
): Promise<OpenApiResponse> {
  const client = bailianControlClient(opts);
  // GET carries the console payload as a `data` query param, re-encoded as a
  // JSON string: ?data={"reqDTO":{}}.
  return client.openApiJson({
    host: bailianControlHost(opts.regionId),
    path: LIST_WORKSPACES_PATH,
    action: LIST_WORKSPACES_ACTION,
    version: VERSION,
    method: "GET",
    queryParams: {
      data: JSON.stringify({ reqDTO: {}, cornerstoneParam: {} }),
    },
  });
}

/**
 * Authorize a user's servicer permissions via `ResetPolicies4Agent`. The single
 * `data` param carries the console payload re-encoded as a JSON string.
 */
export async function resetBailianControlPolicies4Agent(
  opts: BailianControlInput & {
    outerKey: string;
    agentId: number;
    policyIndexList?: number[];
  },
): Promise<OpenApiResponse> {
  const client = bailianControlClient(opts);
  return client.openApiJson({
    host: bailianControlHost(opts.regionId),
    path: RESET_POLICIES_PATH,
    action: RESET_POLICIES_ACTION,
    version: VERSION,
    method: "POST",
    body: {
      data: JSON.stringify({
        cornerstoneParam: {},
        outerKey: opts.outerKey,
        policyIndexList: opts.policyIndexList ?? [1],
        agentId: opts.agentId,
      }),
    },
  });
}
