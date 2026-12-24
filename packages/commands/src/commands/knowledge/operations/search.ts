import {
  knowledgeSearchEndpoint,
  type Client,
  type KnowledgeSearchRequest,
  type KnowledgeSearchResponse,
} from "bailian-cli-core";

export function searchKnowledge(
  client: Client,
  body: KnowledgeSearchRequest,
): Promise<KnowledgeSearchResponse> {
  return client.requestJson({ path: knowledgeSearchEndpoint(client), method: "POST", body });
}
