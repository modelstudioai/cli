import {
  ragEndpoint,
  RAG_PATHS,
  type Client,
  type RagAgentConfig,
  type RagAgentGetResponse,
  type RagAgentMutationResponse,
} from "bailian-cli-core";

export const AGENT_BOOLEAN_FIELDS = [
  "enable_anti_leak",
  "enable_citation",
  "enable_kb_router",
  "enable_refusal",
  "enable_rich_text",
  "enable_session_file",
] as const;

/** Older config files and saved agent versions used quoted JSON booleans. */
export function normalizeLegacyAgentBooleans(config: Record<string, unknown>): void {
  for (const field of AGENT_BOOLEAN_FIELDS) {
    const value = config[field];
    if (value === "true" || value === "false") config[field] = value === "true";
  }
}

export interface CreateServiceRequest {
  agent_name: string;
  agent_scene: string;
  agent_desc?: string;
  agent_config?: RagAgentConfig;
}

export interface UpdateServiceRequest {
  agent_id: string;
  agent_name?: string;
  agent_desc?: string;
  agent_version?: string;
  agent_version_desc?: string;
  agent_config?: RagAgentConfig;
}

export function createKnowledgeService(
  client: Client,
  workspaceId: string,
  body: CreateServiceRequest,
): Promise<RagAgentMutationResponse> {
  return client.requestJson({
    path: ragEndpoint(workspaceId, RAG_PATHS.agentCreate),
    method: "POST",
    body,
  });
}

export async function getKnowledgeService(
  client: Client,
  workspaceId: string,
  agentId: string,
  agentVersion?: string,
): Promise<RagAgentGetResponse> {
  const response = await client.requestJson<RagAgentGetResponse>({
    path: ragEndpoint(workspaceId, RAG_PATHS.agentGet),
    method: "POST",
    body: { agent_id: agentId, ...(agentVersion ? { agent_version: agentVersion } : {}) },
  });
  for (const detail of response.data?.agent_details ?? []) {
    if (detail.agent_config) normalizeLegacyAgentBooleans(detail.agent_config);
  }
  return response;
}

export function updateKnowledgeService(
  client: Client,
  workspaceId: string,
  body: UpdateServiceRequest,
): Promise<RagAgentMutationResponse> {
  return client.requestJson({
    path: ragEndpoint(workspaceId, RAG_PATHS.agentUpdate),
    method: "POST",
    body,
  });
}
