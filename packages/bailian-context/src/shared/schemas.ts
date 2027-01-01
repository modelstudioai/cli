import { z } from "zod";
const DwsChannel = z
  .object({ mode: z.enum(["local", "auto"]), since: z.number().int().nonnegative() })
  .strict();

/**
 * Simplified two-level visibility scope:
 * - "default": normal personal & work/engineering context (eligible for cloud sync when enabled)
 * - "private": personal private notes (hidden from restricted hosts; local-only by default unless
 *              `bailian.syncPrivate` / `dream.includePrivate` are explicitly enabled)
 * Legacy "dev" / "work" values in older markdown frontmatter normalize transparently to "default".
 */
export const ScopeSchema = z.preprocess(
  (val) => {
    if (val === "dev" || val === "work") return "default";
    return val;
  },
  z.enum(["default", "private"]),
);
export type Scope = z.infer<typeof ScopeSchema>;

export const DocumentKindSchema = z.enum(["personal", "procedure", "wiki", "skill", "daily"]);
export type DocumentKind = z.infer<typeof DocumentKindSchema>;

export const QueryModeSchema = z.enum(["memories", "chunks", "hybrid"]);
export type QueryMode = z.infer<typeof QueryModeSchema>;

export const TrustLevelSchema = z.enum(["user", "agent", "dream", "external_untrusted"]);
export type TrustLevel = z.infer<typeof TrustLevelSchema>;

export const PluginEntrySchema = z.object({
  enabled: z.boolean().default(false),
  source: z.string().min(1),
  scope: ScopeSchema.default("default"),
  config: z.record(z.string(), z.unknown()).default({}),
});
export type PluginEntryConfig = z.infer<typeof PluginEntrySchema>;

export const BailianMemoryConfigSchema = z.object({
  userId: z.string().optional(),
  libraryId: z.string().optional(),
  obsProjectId: z.string().optional(),
  skillProjectId: z.string().optional(),
  profileEnabled: z.boolean().optional(),
  rules: z
    .object({
      scope: z.string(),
      version: z.literal(1),
      bindings: z.record(
        z.string(),
        z.object({
          id: z.string(),
          hash: z.string(),
          name: z.string(),
          mapping: z.record(z.string(), z.string()).optional(),
        }),
      ),
      previous: z.record(z.string(), z.array(z.string())),
      monthlyLimitFen: z.number().int().nonnegative().optional(),
    })
    .optional(),
  planVersion: z.enum(["pro", "lite"]).default("pro"),
});
export type BailianMemoryConfig = z.infer<typeof BailianMemoryConfigSchema>;

export const BailianKnowledgeConfigSchema = z.object({
  categoryId: z.string().optional(),
  indexId: z.string().optional(),
  agentId: z.string().optional(),
});
export type BailianKnowledgeConfig = z.infer<typeof BailianKnowledgeConfigSchema>;

export const AutomationSchema = z.enum(["local", "search", "manual", "auto"]);
export type Automation = z.infer<typeof AutomationSchema>;
export const ArchiveControlsSchema = z
  .object({
    generation: z.number().int().nonnegative().optional(),
    wiki: z.enum(["auto", "local"]).optional(),
    daily: z.enum(["auto", "local"]).optional(),
    facts: z.enum(["auto", "manual"]).optional(),
    skillReview: z.enum(["auto", "manual"]).optional(),
    backfill: z.enum(["off", "manual"]).optional(),
    sensitiveTerms: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(128)
          .refine(
            (s) =>
              !!s
                .normalize("NFKC")
                .replace(/\p{Cf}/gu, "")
                .trim(),
          ),
      )
      .max(128)
      .optional(),
    cloudLimitFen: z.number().int().min(0).max(100000000).nullable().optional(),
    reserveFen: z.number().int().min(1).max(100000000).optional(),
  })
  .strict();
export type ArchiveControls = z.infer<typeof ArchiveControlsSchema>;
export const CaptureConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    excludePaths: z.array(z.string().trim().min(1).max(512)).max(256).default([]),
  })
  .strict();
export type CaptureConfig = z.infer<typeof CaptureConfigSchema>;

export const ConfigSchema = z.object({
  capture: CaptureConfigSchema.optional(),
  controls: ArchiveControlsSchema.optional(),
  version: z.literal(1).default(1),
  documents: z
    .object({
      agent: z.enum(["auto", "local"]),
      attachments: z.enum(["auto", "local"]),
      agentSince: z.number().int().nonnegative().optional(),
      since: z.number().int().nonnegative(),
    })
    .optional(),
  dingtalkArchive: z
    .object({
      mode: z.enum(["local", "auto"]),
      since: z.number().int().nonnegative(),
      groups: DwsChannel.optional(),
      direct: DwsChannel.optional(),
      documents: DwsChannel.optional(),
      minutes: DwsChannel.optional(),
    })
    .strict()
    .optional(),
  v3: z
    .object({
      tenant: z.string().min(1),
      principal: z.string().min(1),
      epoch: z.number().int().positive().default(1),
      detail: z.boolean().default(false),
      mode: z.enum(["shadow", "readonly"]).default("shadow"),
      cloud: z.literal("manual").optional(),
      automation: AutomationSchema.optional(),
    })
    .strict()
    .optional(),
  models: z
    .object({ generation: z.literal("qwen-plus"), classification: z.literal("decision-model") })
    .strict()
    .optional(),
  split: z
    .object({
      enabled: z.boolean(),
      temperature: z.literal(0),
      enableThinking: z.literal(false),
      maxTokens: z.literal(512),
      maxFacts: z.literal(8),
    })
    .strict()
    .optional(),
  route: z
    .object({
      enabled: z.boolean(),
      mode: z.literal("systemone"),
      questionType: z.literal("choice"),
    })
    .strict()
    .optional(),
  policy: z
    .object({ onInvalid: z.literal("review"), autoPublish: z.literal(false) })
    .strict()
    .optional(),
  daemon: z
    .object({
      host: z.string().default("127.0.0.1"),
      port: z.number().int().min(0).max(65535).default(4321),
      cacheTtlMs: z.number().int().positive().default(600_000),
      traceRetentionDays: z.number().int().min(1).default(7),
      logMaxFileBytes: z
        .number()
        .int()
        .min(65_536)
        .default(10 * 1024 * 1024),
      logMaxTotalBytes: z
        .number()
        .int()
        .min(262_144)
        .default(50 * 1024 * 1024),
    })
    .default({
      host: "127.0.0.1",
      port: 4321,
      cacheTtlMs: 600_000,
      traceRetentionDays: 7,
      logMaxFileBytes: 10 * 1024 * 1024,
      logMaxTotalBytes: 50 * 1024 * 1024,
    }),
  scopes: z
    .object({
      default: ScopeSchema.default("default"),
      profiles: z.record(z.string(), z.array(ScopeSchema).min(1)).default({
        "claude-code": ["default"],
        cursor: ["default"],
        codex: ["default"],
        desktop: ["default", "private"],
        cli: ["default", "private"],
        external: ["default"],
      }),
    })
    .default({
      default: "default",
      profiles: {
        "claude-code": ["default"],
        cursor: ["default"],
        codex: ["default"],
        desktop: ["default", "private"],
        cli: ["default", "private"],
        external: ["default"],
      },
    }),
  retrieval: z
    .object({
      t1MinScore: z.number().nonnegative().default(2.5),
      t1ScoreGap: z.number().nonnegative().default(0.8),
      rrfK: z.number().int().positive().default(60),
      defaultTopK: z.number().int().min(1).max(50).default(8),
      shortContentMaxChars: z.number().int().min(60).default(240),
    })
    .default({
      t1MinScore: 2.5,
      t1ScoreGap: 0.8,
      rrfK: 60,
      defaultTopK: 8,
      shortContentMaxChars: 240,
    }),
  dream: z
    .object({
      enabled: z.boolean().default(true),
      cron: z.string().default("0 23 * * *"),
      scanDays: z.number().int().min(1).max(30).default(2),
      synthesisEnabled: z.boolean().optional(),
      // Only newly initialized homes opt into using existing channel rights for Dream.
      chatSince: z.number().int().positive().optional(),
      autoKnowledge: z
        .object({ since: z.number().int().positive(), target: z.string().regex(/^[0-9a-f]{64}$/) })
        .strict()
        .optional(),
      maxUnits: z.number().int().min(1).max(20).default(5),
      includePrivate: z.boolean().default(false),
    })
    .default({
      enabled: true,
      cron: "0 23 * * *",
      scanDays: 2,
      maxUnits: 5,
      includePrivate: false,
    }),
  bailian: z
    .object({
      enabled: z.boolean().default(false),
      syncPrivate: z.boolean().default(false),
      apiKey: z.string().optional(),
      workspaceId: z.string().optional(),
      baseUrl: z.string().optional(),
      memory: BailianMemoryConfigSchema.default({ planVersion: "pro" }),
      knowledge: BailianKnowledgeConfigSchema.default({}),
      llm: z
        .object({
          summaryModel: z.string().default("qwen-turbo"),
          dreamModel: z.string().default("qwen-plus"),
        })
        .default({
          summaryModel: "qwen-turbo",
          dreamModel: "qwen-plus",
        }),
    })
    .default({
      enabled: false,
      syncPrivate: false,
      memory: { planVersion: "pro" },
      knowledge: {},
      llm: { summaryModel: "qwen-turbo", dreamModel: "qwen-plus" },
    }),
  plugins: z.record(z.string(), PluginEntrySchema).default({
    "dingtalk-dws": {
      enabled: false,
      source: "builtin:dingtalk-dws",
      scope: "default",
      config: {
        profile: "default",
        subscriptions: ["at-me", "all-direct", "calendar", "todo", "minutes"],
        tiers: {
          tier1: [],
          tier2Keywords: [],
          tier3Ignore: [],
        },
        minutesAutoKb: [],
      },
    },
  }),
});
export type PctxConfig = z.infer<typeof ConfigSchema>;

export const FrontmatterSchema = z.object({
  id: z.string().optional(),
  title: z.string().optional(),
  scope: ScopeSchema.default("default"),
  kind: DocumentKindSchema.optional(),
  summary: z.string().optional(),
  valid_from: z.string().optional(),
  valid_until: z.string().nullable().optional(),
  superseded_by: z.string().nullable().optional(),
  ingested_at: z.string().optional(),
  source: z.string().optional(),
  trust: TrustLevelSchema.optional(),
  tags: z.array(z.string()).default([]),
  links: z.array(z.string()).default([]),
  skill_name: z.string().optional(),
  skill_description: z.string().optional(),
  skill_tags: z.array(z.string()).optional(),
  cloud_node_id: z.string().optional(),
});
export type MemoryFrontmatter = z.infer<typeof FrontmatterSchema>;

export const KbDocRecordSchema = z.object({
  docId: z.string(),
  fileId: z.string().optional(),
  indexId: z.string().optional(),
  contentHash: z.string(),
  scope: ScopeSchema,
  categoryId: z.string(),
  updatedAt: z.string(),
});
export type KbDocRecord = z.infer<typeof KbDocRecordSchema>;

export const StateSchema = z.object({
  version: z.literal(1).default(1),
  dreamCheckpoint: z.string().nullable().default(null),
  kbDocs: z.record(z.string(), KbDocRecordSchema).default({}),
  plugins: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
});
export type PctxState = z.infer<typeof StateSchema>;

export const InboxItemKindSchema = z.enum([
  "profile_update",
  "skill_update",
  "digest_derive",
  "kb_candidate",
]);
export type InboxItemKind = z.infer<typeof InboxItemKindSchema>;

export const InboxItemSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  status: z.enum(["pending", "approved", "rejected"]).default("pending"),
  decidedAt: z.string().optional(),
  kind: InboxItemKindSchema,
  scope: ScopeSchema,
  title: z.string(),
  reason: z.string(),
  source: z.string().optional(),
  trust: TrustLevelSchema,
  payload: z.object({
    targetPath: z.string().optional(),
    before: z.string().optional(),
    after: z.string().optional(),
    filePath: z.string().optional(),
    uri: z.string().optional(),
    categoryId: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type InboxItem = z.infer<typeof InboxItemSchema>;

export const InboxSchema = z.object({
  version: z.literal(1).default(1),
  items: z.array(InboxItemSchema).default([]),
});
export type PctxInbox = z.infer<typeof InboxSchema>;

export const AttachmentTriageSchema = z.object({
  name: z.string(),
  uri: z.string().optional(),
  disposition: z.enum(["ignore", "temp_review", "kb_candidate"]),
  scope: ScopeSchema.default("default"),
  reason: z.string(),
});
export type AttachmentTriage = z.infer<typeof AttachmentTriageSchema>;

export const LlmSummarizeBatchOutputSchema = z.object({
  summary: z.string(),
  actionItems: z.array(z.string()).default([]),
  decisions: z.array(z.string()).default([]),
  attachments: z.array(AttachmentTriageSchema).default([]),
});
export type LlmSummarizeBatchOutput = z.infer<typeof LlmSummarizeBatchOutputSchema>;

export const DreamOperationSchema = z.object({
  type: z.enum(["updates", "extends", "derives"]),
  targetKind: z.enum(["personal", "procedure", "wiki", "profile", "skill"]),
  targetId: z.string().optional(),
  title: z.string(),
  summary: z.string(),
  content: z.string(),
  scope: ScopeSchema.default("default"),
  source: z.string(),
  links: z.array(z.string()).default([]),
});
export type DreamOperation = z.infer<typeof DreamOperationSchema>;

export const LlmDistillDreamOutputSchema = z.object({
  operations: z.array(DreamOperationSchema).default([]),
  interests: z.array(z.string()).default([]),
});
export type LlmDistillDreamOutput = z.infer<typeof LlmDistillDreamOutputSchema>;

export const LlmSynthesizeOutputSchema = z.object({
  answer: z.string(),
  citations: z.array(z.string()).default([]),
});
export type LlmSynthesizeOutput = z.infer<typeof LlmSynthesizeOutputSchema>;

export const InterestsSchema = z.object({
  updatedAt: z.string().optional(),
  topics: z.array(z.string()).default([]),
});
export type InterestsFile = z.infer<typeof InterestsSchema>;

export const TraceRecordSchema = z.object({
  traceId: z.string(),
  timestamp: z.string(),
  kind: z.enum(["query", "profile", "expand", "curate", "dream", "plugin"]),
  host: z.string().optional(),
  scopes: z.array(ScopeSchema).default([]),
  mode: QueryModeSchema.optional(),
  query: z.string().optional(),
  tier: z.enum(["T0", "T1", "T2", "T3", "N/A"]).default("N/A"),
  hitCount: z.number().int().nonnegative().default(0),
  sources: z.array(z.string()).default([]),
  latencyMs: z.number().nonnegative().default(0),
  approxTokens: z.number().int().nonnegative().default(0),
  note: z.string().optional(),
});
export type TraceRecord = z.infer<typeof TraceRecordSchema>;

export const LogLevelSchema = z.enum(["debug", "info", "warn", "error"]);
export type LogLevel = z.infer<typeof LogLevelSchema>;

export const LogModuleSchema = z.enum([
  "bailian",
  "engine",
  "dream",
  "governance",
  "plugin",
  "daemon",
  "cli",
]);
export type LogModule = z.infer<typeof LogModuleSchema>;

export const LogRecordSchema = z.object({
  ts: z.string(),
  level: LogLevelSchema,
  pid: z.number().int(),
  module: LogModuleSchema,
  event: z.string(),
  message: z.string(),
  durationMs: z.number().nonnegative().optional(),
  requestId: z.string().optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type LogRecord = z.infer<typeof LogRecordSchema>;

export function createDefaultConfig(): PctxConfig {
  // Only new homes receive these defaults. Parsing an existing profile must never grant new access.
  return ConfigSchema.parse({
    dream: { chatSince: Date.now() },
    documents: { agent: "auto", attachments: "auto", since: Date.now() },
    dingtalkArchive: {
      mode: "auto",
      since: Date.now(),
      groups: { mode: "auto", since: Date.now() },
      direct: { mode: "auto", since: Date.now() },
      documents: { mode: "auto", since: Date.now() },
      minutes: { mode: "auto", since: Date.now() },
    },
    v3: {
      tenant: "local",
      principal: "local",
      mode: "shadow",
      detail: true,
      cloud: "manual",
      automation: "auto",
    },
    models: { generation: "qwen-plus", classification: "decision-model" },
    split: { enabled: true, temperature: 0, enableThinking: false, maxTokens: 512, maxFacts: 8 },
    route: { enabled: true, mode: "systemone", questionType: "choice" },
    bailian: { enabled: true },
  });
}

export function createDefaultState(): PctxState {
  return StateSchema.parse({});
}

export function createDefaultInbox(): PctxInbox {
  return InboxSchema.parse({});
}
