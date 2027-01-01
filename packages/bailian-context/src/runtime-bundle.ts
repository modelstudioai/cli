import { lstatSync } from "node:fs";
import { join } from "node:path";
import { lookup } from "./plugins/dingtalk-dws/search.ts";
import { keyOf, digest } from "./v3/store.ts";
import {
  BailianKnowledgeAdapter,
  BailianMemoryAdapter,
  BailianParsexAdapter,
  FetchBailianTransport,
  resolveBailianAuth,
  runCloudInit,
  type CloudInitType,
  type BailianTransport,
} from "./adapters/bailian/index.ts";
import { HeuristicLlmProvider, type LlmProvider } from "./adapters/llm/index.ts";
import { LocalContext } from "./v3/local-context.ts";
import { prepareRecall, recordFollowUpLookup, report } from "./v3/recall.ts";
import { recordMaterial, readMaterials } from "./v3/recall-material.ts";
import { ContextEngine, CronScheduler, DreamEngine, GovernanceEngine } from "./engine/index.ts";
import { PluginHost, type ContextSourcePlugin } from "./plugins/index.ts";
import { assertEvalIsolation, ContextError, isCaptureDisabledByEnv } from "./shared/index.ts";
import { Archive, type ArchiveOptions } from "./v3/runtime.ts";
import { PctxMeter } from "./v3/meter.ts";
import { automation } from "./v3/permissions.ts";
import { manualBridge } from "./v3/bailian.ts";
import { ManualArchive } from "./v3/manual.ts";
import { observeSend } from "./v3/ports.ts";

export interface RuntimeBundleOptions {
  /** Caller-owned, scoped test/pilot ports. Never infer model grants from credentials. */
  archive?: Omit<ArchiveOptions, "home" | "tenant" | "principal">;
  home?: string;
  transport?: BailianTransport;
  llm?: LlmProvider;
  blConfigPath?: string;
  debounceMs?: number;
  maxEventsBeforeFlush?: number;
  builtinLoaders?: Record<string, () => Promise<ContextSourcePlugin>>;
}

export interface RuntimeBundle {
  initializeCloud: (
    options: import("./v3/memory-rules.ts").RuleOptions & {
      type?: CloudInitType;
      prefix?: string;
      dryRun?: boolean;
    },
  ) => ReturnType<typeof runCloudInit>;
  archive?: Archive;
  manual?: ManualArchive;
  engine: ContextEngine;
  transport: BailianTransport;
  bailianMemory: BailianMemoryAdapter;
  bailianKnowledge: BailianKnowledgeAdapter;
  bailianParsex: BailianParsexAdapter;
  llm: LlmProvider;
  dream: DreamEngine;
  governance: GovernanceEngine;
  scheduler: CronScheduler;
  pluginHost: PluginHost;
}

import { access, agentSource } from "./v3/source-policy.ts";
import { policy as hostPolicy } from "./v3/host-policy.ts";
import { budgetTransport } from "./v3/budget.ts";
export function createRuntimeBundle(options: RuntimeBundleOptions = {}): RuntimeBundle {
  const engine = new ContextEngine({ home: options.home });
  const initial = engine.getConfig();
  assertEvalIsolation({ targetHome: engine.stateStore.paths.home, config: initial });
  const scope = initial.v3;
  const writable = scope?.mode === "shadow";
  const getAuth = () => resolveBailianAuth(engine.getConfig(), options.blConfigPath);
  const bridge =
    writable &&
    !options.archive &&
    scope.tenant === "local" &&
    scope.principal === "local" &&
    automation(initial) !== "local" &&
    initial.bailian.enabled
      ? manualBridge(engine, initial, () => getAuth().apiKey, options.transport)
      : undefined;
  const archive = scope
    ? new Archive({
        ...(writable ? options.archive : {}),
        ...bridge?.options,
        home: engine.stateStore.paths.home,
        tenant: scope.tenant,
        principal: scope.principal,
        scopeValid: () => {
          const live = engine.getConfig().v3;
          return (
            !!live &&
            live.tenant === scope.tenant &&
            live.principal === scope.principal &&
            live.epoch === scope.epoch &&
            live.mode === scope.mode &&
            options.archive?.scopeValid?.() !== false
          );
        },
        access: () => {
          const live = engine.getConfig().v3;
          const allowed =
            !!live && live.tenant === scope.tenant && live.principal === scope.principal;
          return { epoch: live?.epoch ?? 0, aggregate: allowed, detail: allowed && !!live?.detail };
        },
        grant:
          writable && options.archive
            ? options.archive.grant
            : {
                rights: ["read", "retain"],
                target: "local",
                readers: [scope.principal],
                until: Number.MAX_SAFE_INTEGER,
              },
        dream: writable && initial.dream.enabled,
        enabled: {
          privacy: !!(
            writable &&
            initial.models &&
            bridge &&
            automation(initial) === "auto" &&
            initial.split?.enabled &&
            initial.route?.enabled
          ),
          split: !!(
            writable &&
            initial.models &&
            initial.split?.enabled &&
            ((bridge && automation(initial) !== "search") || options.archive?.enabled?.split)
          ),
          route: !!(
            writable &&
            initial.models &&
            initial.route?.enabled &&
            ((bridge && automation(initial) !== "search") || options.archive?.enabled?.route)
          ),
          synthesis: !!(
            writable &&
            initial.models &&
            ((bridge &&
              automation(initial) !== "search" &&
              initial.dream.autoKnowledge?.target === bridge.target &&
              initial.dream.synthesisEnabled) ||
              (initial.dream.synthesisEnabled && options.archive?.enabled?.synthesis))
          ),
        },
      })
    : undefined;
  if (archive)
    engine.allowCapture = (kind, host) =>
      !(host && isCaptureDisabledByEnv()) &&
      archive.registry.scopeValid() &&
      access(archive.store, kind === "wiki" ? "wiki" : host ? agentSource(host) : "daily")
        .collect &&
      (!host ||
        (access(archive.store, agentSource(host)).collect &&
          hostPolicy(archive.store, host, engine.getConfig()).override.chat !== "off"));
  if (archive && writable) engine.localContext = new LocalContext(archive, engine);
  if (archive && !writable) archive.store.put("mode", "writer", "readonly");
  if (archive?.options.dailyGrant && writable) {
    engine.recordDaily = async (journal, segmentId, text) => {
      try {
        await archive.curateDaily(journal, segmentId, text);
      } catch {
        engine.logger.warn({
          module: "engine",
          event: "curate.review",
          message: "Daily entry requires review / 日记条目待复核",
        });
      }
    };
  }
  if (archive?.delivery?.manifest.entries && scope && writable) {
    engine.declareDocument = (object, final, taskEnded) => {
      const current = engine.getConfig().v3;
      if (
        !current ||
        current.mode !== "shadow" ||
        current.tenant !== scope.tenant ||
        current.principal !== scope.principal ||
        current.epoch !== scope.epoch
      )
        throw new ContextError("SCOPE_DENIED", "Grant changed / 授权已变化", 403);
      try {
        return archive.declareDocument(object, final, taskEnded);
      } catch {
        throw new ContextError(
          "SCOPE_DENIED",
          "Cannot declare this document / 无法登记此交付件",
          403,
        );
      }
    };
  }

  const legacyTransport =
    options.transport ??
    new FetchBailianTransport(() => getAuth().apiKey, {
      logger: engine.logger,
      observe: observeSend,
    });
  const meter = new PctxMeter(engine.stateStore.paths.home, archive?.usage);
  engine.recordCacheHit = (kind) => meter.cache(kind);
  const ensureLegacy = () => {
    if (archive || engine.getConfig().v3) {
      throw new ContextError(
        "SCOPE_DENIED",
        "Legacy cloud writer disabled / V3 已关闭旧云端通路",
        403,
      );
    }
  };
  const transport: BailianTransport = meter.bind({
    requestJson(request) {
      ensureLegacy();
      return legacyTransport.requestJson(request);
    },
    putRaw(url, data, headers) {
      ensureLegacy();
      return legacyTransport.putRaw(url, data, headers);
    },
  });

  const bailianMemory = new BailianMemoryAdapter({
    transport,
    getConfig: () => engine.getConfig(),
    getWorkspaceId: () => getAuth().workspaceId,
  });

  const bailianKnowledge = new BailianKnowledgeAdapter({
    meter,
    transport,
    getConfig: () => engine.getConfig(),
    getWorkspaceId: () => getAuth().workspaceId,
    stateStore: engine.stateStore,
  });

  const bailianParsex = new BailianParsexAdapter(transport, {
    getWorkspaceId: () => getAuth().workspaceId,
    uploadLocalForUrl: async (filePath: string) => {
      const ws = getAuth().workspaceId;
      if (!ws) {
        throw new ContextError(
          "BAILIAN_ERROR",
          "Missing Bailian workspaceId for ParseX temporary file upload.",
          400,
        );
      }
      const uploaded = await bailianKnowledge.uploadFileToDataCenter({
        workspaceId: ws,
        filePath,
        categoryId: engine.getConfig().bailian.knowledge.categoryId ?? "default",
        categoryType: "SESSION_FILE",
      });
      return uploaded.signedUrl;
    },
  });

  // Memory / Knowledge credentials never imply consent to Chat Completions.
  const llm = options.llm ?? new HeuristicLlmProvider();

  engine.setCloudProviders({
    cloudMemory: bailianMemory,
    cloudKnowledge: bailianKnowledge,
  });

  const manual =
    bridge && archive && automation(initial) !== "search"
      ? new ManualArchive(archive, bridge, engine)
      : undefined;
  if (bridge && archive) bridge.attach(archive, meter, manual);
  if (archive && writable)
    engine.bindMaterial = (...args) => recordMaterial(archive.store, engine, ...args);
  if (archive) {
    engine.publicClaims = () =>
      archive.registry.scopeValid()
        ? engine.recallRead(() => archive.cloudDream?.publicClaims() ?? [])
        : [];
    engine.documentAllowed = (doc) => {
      if (!archive.registry.scopeValid() || archive.store.containsDwsCopy(doc.body)) return false;
      const text = doc.body.trim().replace(/^# [^\n]+\n\n/u, "");
      const source = doc.kind === "wiki" ? "wiki" : "daily";
      const record = keyOf(archive.store.scope, source, keyOf(text), digest(text), []);
      const limits = access(archive.store, source, [record]);
      const finding = archive.store.get<{ result: string }>("privacyRecord", record);
      if (!limits.collect || limits.private || (finding && finding.result !== "ordinary"))
        return false;
      return doc.kind !== "daily" || doc.scope === "private";
    };
    engine.installedHost = (host) => !!archive.store.get("hostInstall", host);
    engine.requiresProject = (host) =>
      !!archive.store.get("hostInstall", host) || !!archive.store.get("legacyDenied", host);
    engine.documents = (term, supplement, allowed, budget, signal, titlesOnly) =>
      lookup(engine, archive, term, supplement, allowed, budget, signal, titlesOnly);
    engine.queryAllowed = (host, text) => {
      const config = engine.getConfig();
      if (
        !writable ||
        !archive.registry.scopeValid() ||
        automation(config) === "local" ||
        archive.store.containsDwsCopy(text)
      )
        return false;
      if (!host || host === "desktop" || host === "cli") return true;
      const permission = hostPolicy(archive.store, host, config);
      const grant = access(archive.store, agentSource(host));
      return (
        permission.chat &&
        permission.mode !== "local" &&
        permission.strategy !== "local" &&
        grant.sync &&
        !grant.private &&
        config.controls?.daily !== "local"
      );
    };
  }
  if (archive && writable)
    engine.onQueryStats = (tier, returned, diagnostics) => {
      try {
        if (!archive.registry.scopeValid() || !engine.getConfig().v3?.detail) return;
        const states = Object.values(diagnostics.status ?? {});
        report(archive.store, "general", {
          at: archive.store.now(),
          channel: "active",
          searched: true,
          reason: returned ? "hit" : "no_match",
          candidates: diagnostics.local?.local ?? 0,
          local: diagnostics.local?.local ?? 0,
          cloud:
            tier === "T0"
              ? "cache"
              : states.includes("success")
                ? states.every((state) => state === "success")
                  ? "requested"
                  : "partial"
                : states.includes("timeout")
                  ? "timeout"
                  : states.includes("error")
                    ? "error"
                    : (states[0] ?? "none"),
          cached: tier === "T0",
          tokens: 0,
          returned,
          diagnostics,
        });
      } catch {
        // A diagnostics write must not turn a completed query into a failure.
      }
    };
  if (archive && writable)
    engine.onExpandLookup = (rawHost, _ids, explicitCwd) => {
      if (!archive.registry.scopeValid() || !engine.getConfig().v3?.detail || !rawHost) return;
      const host =
        rawHost === "claude-code" ? "claude" : rawHost === "agy" ? "antigravity" : rawHost;
      const cwd = explicitCwd ?? engine.managedProject ?? engine.mdStore.paths.home;
      recordFollowUpLookup(archive.store, host, cwd, "expand");
    };
  if (archive && writable) {
    const fileBoundaryCache = new Map<string, { validFrom?: number; validUntil?: number }>();
    engine.projectRecall = async (request) => {
      const live = () => engine.getConfig();
      const config = live();
      if (!archive.registry.scopeValid()) throw Error("Identity changed / 身份已变化");
      const extrasStamp = () => {
        if (archive.store.historyFallback) return undefined;
        const rev = archive.store.extrasRevision();
        if (!rev) return undefined;
        const now = archive.store.now();
        let nextExpiryAt = archive.store.earliestSourceEvidenceExpiry(now, rev);
        const trackBoundary = (timestamp: number | undefined) => {
          if (
            typeof timestamp === "number" &&
            Number.isFinite(timestamp) &&
            timestamp > now &&
            timestamp < nextExpiryAt
          ) {
            nextExpiryAt = timestamp;
          }
        };
        const liveConfig = live();
        const homeRoot = engine.mdStore.paths.home;
        const seenFiles = new Set<string>();
        const fileStats: string[] = [];
        const addFileStat = (relFile: string) => {
          if (!relFile || seenFiles.has(relFile)) return;
          seenFiles.add(relFile);
          const fullPath = join(homeRoot, relFile);
          try {
            const stat = lstatSync(fullPath);
            const sig = `${relFile}:${stat.mtimeMs}:${stat.size}:${stat.ino}`;
            fileStats.push(sig);
            let boundaries = fileBoundaryCache.get(sig);
            if (!boundaries) {
              try {
                const doc = engine.mdStore.loadDocument(fullPath);
                const validFrom = doc.frontmatter.valid_from
                  ? Date.parse(doc.frontmatter.valid_from)
                  : undefined;
                const validUntil = doc.frontmatter.valid_until
                  ? Date.parse(doc.frontmatter.valid_until)
                  : undefined;
                boundaries = { validFrom, validUntil };
              } catch {
                boundaries = {};
              }
              if (fileBoundaryCache.size > 128) fileBoundaryCache.clear();
              fileBoundaryCache.set(sig, boundaries);
            }
            trackBoundary(boundaries.validFrom);
            trackBoundary(boundaries.validUntil);
          } catch {
            fileStats.push(`${relFile}:missing`);
          }
        };
        for (const row of archive.store.db
          .prepare(
            "SELECT json_extract(value,'$.file') AS file FROM records WHERE kind IN ('projectMaterial','projection')",
          )
          .all()) {
          if (typeof row.file === "string") addFileStat(row.file);
        }
        for (const row of archive.store.db
          .prepare(
            "SELECT json_extract(value,'$.journal') AS journal FROM records WHERE kind='dreamNote' AND json_extract(value,'$.journal') LIKE 'daily/%'",
          )
          .all()) {
          if (typeof row.journal === "string") addFileStat(row.journal);
        }
        const privateDigest =
          !request.session &&
          request.includePrivate === true &&
          liveConfig.scopes.profiles[request.host]?.includes("private")
            ? engine.index
                .listAll()
                .filter((doc) => doc.scope === "private" && doc.kind !== "daily")
                .map((doc) => {
                  trackBoundary(
                    doc.frontmatter.valid_from ? Date.parse(doc.frontmatter.valid_from) : undefined,
                  );
                  trackBoundary(
                    doc.frontmatter.valid_until
                      ? Date.parse(doc.frontmatter.valid_until)
                      : undefined,
                  );
                  try {
                    const stat = lstatSync(doc.absPath);
                    return `${doc.id}:${doc.mtimeMs}:${doc.raw.length}:${stat.mtimeMs}:${stat.size}:${stat.ino}`;
                  } catch {
                    return `${doc.id}:missing`;
                  }
                })
            : [];
        return {
          stamp: keyOf(rev, liveConfig, fileStats.sort(), privateDigest),
          nextExpiryAt,
        };
      };
      return engine
        .recallRead(() =>
          prepareRecall(archive.store, config, request, {
            read: (work) => engine.recallRead(work),
            live,
            documents: engine.documents,
            extrasStamp,
            extras: (project, _proofs, matches, checks) => [
              ...(request.publicOnly
                ? (archive.cloudDream?.publicClaims(matches, checks) ?? [])
                : (archive.cloudDream?.projectReferences(
                    request.host,
                    project,
                    matches,
                    checks,
                    request.session ? "automatic" : "lookup",
                  ) ?? [])),
              ...(!request.session &&
              request.includePrivate === true &&
              config.scopes.profiles[request.host]?.includes("private")
                ? engine.index
                    .listAll()
                    .filter(
                      (doc) =>
                        doc.scope === "private" &&
                        doc.kind !== "daily" &&
                        engine.currentDocument(doc),
                    )
                    .map((doc) => ({
                      text: doc.body,
                      source: "private",
                      score: 0,
                      ref: "pctx-ref-" + keyOf(doc.id, doc.raw),
                    }))
                : []),
              ...readMaterials(
                archive.store,
                engine,
                request.host,
                request.cwd,
                request.publicOnly,
              ),
              ...(engine.localContext?.active() ?? [])
                .filter(
                  (row) =>
                    !config.bailian.memory.profileEnabled ||
                    !["profile", "interest"].includes(row.kind),
                )
                .map((row) => ({
                  text: row.value,
                  source: row.kind,
                  score: 0,
                  ref: "pctx-ref-" + row.id,
                })),
            ],
            cloud: (proofs, project, parents, views) =>
              engine.projectCloud?.(proofs, request.host, project, parents, views),
          }),
        )
        .execute();
    };
  }
  // Provisioning is a closed workflow. Its transport is never given to plugins or legacy writers.
  const initializeCloud: RuntimeBundle["initializeCloud"] = (request) => {
    const initTransport = meter.bind(
      budgetTransport(
        options.transport ??
          new FetchBailianTransport(() => getAuth().apiKey, {
            observe: observeSend,
            redirect: "error",
          }),
        () => engine.getConfig(),
        () => archive?.store,
      ),
    );
    const adapter = new BailianKnowledgeAdapter({
      transport: initTransport,
      getConfig: () => engine.getConfig(),
      getWorkspaceId: () => getAuth().workspaceId,
      stateStore: engine.stateStore,
    });
    return runCloudInit({
      ...request,
      stateStore: engine.stateStore,
      transport: initTransport,
      knowledgeAdapter: adapter,
      blConfigPath: options.blConfigPath,
    });
  };

  const pluginHost = new PluginHost({
    archive,
    archiveDws:
      manual && automation(initial) === "auto"
        ? async (input) => (getAuth().apiKey ? manual.autoDws(input) : undefined)
        : undefined,
    // The local CLI owns the legacy plugin configuration. SDK scopes require an explicit policy.
    inheritDws:
      writable && !options.archive && scope.tenant === "local" && scope.principal === "local",
    engine,
    llm,
    bailianMemory,
    bailianKnowledge,
    bailianParsex,
    debounceMs: options.debounceMs,
    maxEventsBeforeFlush: options.maxEventsBeforeFlush,
    builtinLoaders: options.builtinLoaders,
  });

  engine.setPluginBridges({
    dirtyFlusher: pluginHost,
    pointerResolver: pluginHost,
  });

  const dream = new DreamEngine({
    archive,
    engine,
    llm,
    bailianMemory,
  });

  const governance = new GovernanceEngine({
    engine,
    bailianMemory,
    bailianKnowledge,
    pointerResolver: pluginHost,
  });

  engine.previewForget = (query, scope) =>
    governance.forgetSemantic({ query, scope, dryRun: true });
  const scheduler = new CronScheduler();

  return {
    initializeCloud,
    archive,
    manual,
    engine,
    transport,
    bailianMemory,
    bailianKnowledge,
    bailianParsex,
    llm,
    dream,
    governance,
    scheduler,
    pluginHost,
  };
}
