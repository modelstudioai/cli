import type { Scope } from "../shared/schemas.ts";

export interface ActiveSignal {
  id: string;
  category: "calendar" | "todo" | "approval" | "mention" | "custom";
  title: string;
  detail?: string;
  dueAt?: string;
  sourceUri?: string;
  updatedAt?: string;
}

export interface StandardAttachment {
  externalShare?: boolean;
  resource?: { type: "mediaId" | "fileId"; id: string };
  name: string;
  uri?: string;
  mime?: string;
  sizeBytes?: number;
  sender?: string;
}

export interface StandardMessage {
  externalShare?: boolean;
  chatKind?: "group" | "private" | "unknown";
  revision?: number;
  subjectId?: string;
  withdrawn?: boolean;
  quoted?: boolean;
  replyTo?: string;
  localOnly?: boolean;
  id: string;
  bucketId: string;
  bucketName?: string;
  sender: string;
  senderId?: string;
  profile?: string;
  isSelf?: boolean;
  identityUnknown?: boolean;
  timestamp: string;
  text: string;
  mentionsMe?: boolean;
  attachments?: StandardAttachment[];
  links?: string[];
}

export interface ArtifactRef {
  id: string;
  kind: "minutes" | "document" | "custom";
  bucketId?: string;
  title?: string;
  uri?: string;
  autoKb?: boolean;
  metadata?: Record<string, unknown>;
}

export interface StandardArtifact {
  id: string;
  kind: "minutes" | "document" | "custom";
  title: string;
  summary: string;
  actionItems: string[];
  decisions: string[];
  fullText?: string;
  sourceUri: string;
  participants?: string[];
  createdAt: string;
  autoKb?: boolean;
}

export interface PointerResolution {
  text?: string;
  tempFilePath?: string;
  mime?: string;
  title?: string;
  unavailable?: boolean;
  message?: string;
}

export interface PluginDoctorResult {
  ok: boolean;
  details: string[];
}

export type PluginHealthStatus = "running" | "stopped" | "degraded";

export interface PluginHostContext {
  /** Only the local shadow collector may resume the built-in plugin's local projections. */
  localDws?: {
    bind(
      profile: string,
      direct: string | undefined,
      ignored: string[],
      privateChats: boolean,
    ): void;
    check(): void;
    directArtifacts?(): boolean;
    canCollect?(kind: "documents" | "minutes" | "attachments"): boolean;
  };
  acceptsChat?: (chat: string, kind: "group" | "private" | "unknown") => boolean;
  readonly pluginId: string;
  readonly dataDir: string;
  readonly scope: Scope;
  ingestMessages(messages: StandardMessage[]): Promise<void>;
  offerKnowledge?(
    uri: string,
    title: string,
    text: string,
    conversationId?: string,
    groups?: import("../v3/dws-cloud.ts").GroupReference[],
    externalShare?: boolean,
  ): Promise<void>;
  getState<T extends Record<string, unknown>>(): T;
  setState<T extends Record<string, unknown>>(patch: Partial<T>): void;
  emitActiveSignal(item: ActiveSignal): void;
  markDirty(bucketId: string, meta?: { atMe?: boolean; bucketName?: string; since?: string }): void;
  emitArtifactReady(ref: ArtifactRef): void;
  reportHealth(status: PluginHealthStatus, reason?: string): void;
  log?(
    level: "debug" | "info" | "warn" | "error",
    event: string,
    message: string,
    meta?: Record<string, unknown>,
  ): void;
}

export interface ContextSourcePlugin {
  readonly id: string;
  readonly version: string;
  readonly description?: string;
  readonly schemes?: readonly string[];

  doctor(cfg: Record<string, unknown>): Promise<PluginDoctorResult>;
  start?(host: PluginHostContext, cfg: Record<string, unknown>): Promise<void>;
  stop?(): Promise<void>;
  switchMode?(mode: "live" | "poll"): Promise<void>;

  listActiveBuckets?(sinceIso: string, cfg: Record<string, unknown>): Promise<string[]>;
  readAttachment?(row: StandardMessage, att: StandardAttachment): Promise<Buffer>;
  pullMessages?(
    bucketId: string,
    sinceIso: string,
    untilIso: string,
    cfg: Record<string, unknown>,
  ): Promise<StandardMessage[]>;
  pullArtifact?(ref: ArtifactRef, cfg: Record<string, unknown>): Promise<StandardArtifact>;
  resolvePointer?(uri: string, cfg: Record<string, unknown>): Promise<PointerResolution>;
}

export function defineContextPlugin(plugin: ContextSourcePlugin): ContextSourcePlugin {
  return plugin;
}
