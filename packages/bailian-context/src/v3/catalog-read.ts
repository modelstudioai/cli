import {
  memoryEndpoint,
  memoryListPath,
  ragEndpoint,
  RAG_PATHS,
  type RagIndexFilesResponse,
  type MemoryNodeListResponse,
} from "bailian-cli-core";
import type { BailianTransport } from "../adapters/bailian/index.ts";
import type { PctxConfig } from "../shared/index.ts";
import { unsafeText } from "./privacy.ts";
import { binding } from "./memory-rules.ts";

export type DirectoryKind = "memory" | "skill" | "knowledge";
export interface DirectoryRow {
  title: string;
  detail: string;
}
export type DirectoryRead = (
  kind: DirectoryKind,
  page: number,
) => Promise<{ rows: DirectoryRow[]; more: boolean }>;
export function directoryReader(
  transport: BailianTransport,
  authorize: () => PctxConfig,
  visible: (id: string, knowledge: boolean, source?: string) => boolean,
  approved: (id: string) => Promise<{ title: string; content: string } | undefined>,
): DirectoryRead {
  return async (kind, page) => {
    const cfg = authorize();
    const { workspaceId, knowledge, memory } = cfg.bailian;
    if (!workspaceId || !Number.isSafeInteger(page) || page < 1 || page > 1000000)
      throw Error("invalid_page");
    const query = new URLSearchParams({ page_num: String(page), page_size: "10" });
    const rows: DirectoryRow[] = [];
    if (kind === "knowledge") {
      if (!knowledge.indexId) throw Error("no_index");
      query.set("index_id", knowledge.indexId);
      const response = await transport.requestJson<RagIndexFilesResponse>({
        method: "GET",
        url: ragEndpoint(workspaceId, RAG_PATHS.indexFiles) + "?" + query,
        meter: { kind: "knowledge", operation: "doc.list" },
      });
      authorize();
      const data = response.data;
      if (
        !Array.isArray(data?.rows) ||
        data.rows.length > 10 ||
        (data.index_id !== undefined && data.index_id !== knowledge.indexId)
      )
        throw Error("invalid_directory");
      for (const file of data.rows) {
        if (
          typeof file.doc_id !== "string" ||
          typeof file.doc_name !== "string" ||
          !visible(file.doc_id, true)
        )
          continue;
        rows.push({
          title: file.doc_name,
          detail: [file.doc_type, file.status, file.size]
            .filter((value) => typeof value === "string" || typeof value === "number")
            .join(" · "),
        });
      }
      return {
        rows,
        more:
          data.total_count === undefined ? data.rows.length === 10 : page * 10 < data.total_count,
      };
    }
    const skill = kind === "skill";
    const project = skill ? binding(cfg, "skill")?.id : memory.obsProjectId;
    if (!project || !memory.userId || !memory.libraryId) throw Error("no_project");
    query.set("project_id", project);
    query.set("user_id", memory.userId);
    query.set("memory_library_id", memory.libraryId);
    const result = await transport.requestJson<MemoryNodeListResponse>({
      method: "GET",
      url: memoryEndpoint(workspaceId, memoryListPath()) + "?" + query,
      meter: { kind: "memory", operation: "list" },
    });
    authorize();
    if (!Array.isArray(result.memory_nodes) || result.memory_nodes.length > 10)
      throw Error("invalid_directory");
    for (const node of result.memory_nodes) {
      if (
        node.user_id !== memory.userId ||
        node.project_id !== project ||
        node.status !== "valid" ||
        (node.meta_data?.scope !== undefined && node.meta_data.scope !== "default") ||
        typeof node.memory_node_id !== "string"
      )
        continue;
      if (skill && node.memory_type === "skill") {
        const item = await approved(node.memory_node_id);
        if (item && item.content === node.content)
          rows.push({ title: item.title, detail: item.content });
      } else if (
        !skill &&
        node.memory_type === "observation" &&
        typeof node.content === "string" &&
        !unsafeText(node.content, cfg) &&
        visible(
          node.memory_node_id,
          false,
          typeof node.meta_data?.source === "string" ? node.meta_data.source : undefined,
        )
      ) {
        rows.push({ title: node.content.slice(0, 48), detail: node.content });
      }
    }
    authorize();
    return {
      rows,
      more:
        result.total === undefined ? result.memory_nodes.length === 10 : page * 10 < result.total,
    };
  };
}
