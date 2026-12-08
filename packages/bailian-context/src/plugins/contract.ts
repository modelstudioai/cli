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
  name: string;
  uri?: string;
  mime?: string;
  sizeBytes?: number;
  sender?: string;
}

export interface StandardMessage {
  id: string;
  bucketId: string;
  bucketName?: string;
  sender: string;
  isSelf?: boolean;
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
  readonly pluginId: string;
  readonly scope: Scope;
  getState<T extends Record<string, unknown>>(): T;
  setState<T extends Record<string, unknown>>(patch: Partial<T>): void;
  emitActiveSignal(item: ActiveSignal): void;
  markDirty(bucketId: string, meta?: { atMe?: boolean; bucketName?: string }): void;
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

  listActiveBuckets?(sinceIso: string, cfg: Record<string, unknown>): Promise<string[]>;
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
