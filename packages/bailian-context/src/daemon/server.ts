import { z } from "zod";
import { timingSafeEqual } from "node:crypto";
import { usageForHome } from "../v3/runtime.ts";
import { pctxEntry } from "../v3/meter.ts";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  ContextError,
  LogLevelSchema,
  type LogLevel,
  type QueryMode,
  type Scope,
} from "../shared/index.ts";
import type { ContextEngine } from "../engine/index.ts";
import type { CloudInitType, SetupPatch } from "../adapters/bailian/index.ts";
import { computeHomeHash } from "./lifecycle.ts";
import { handleMcpJsonRpc, type JsonRpcRequest } from "./mcp.ts";
import { startLocalMarkdownWatcher, type LocalWatcherHandle } from "./watcher.ts";

export interface DaemonExtensions {
  hostPolicy?: (
    host: string,
    flags: Record<string, unknown>,
    revision?: string,
    preview?: boolean,
  ) => unknown;
  dream?: (options: { dryRun?: boolean; ifDue?: boolean }) => Promise<unknown>;
  inboxList?: () => Promise<unknown>;
  inboxApprove?: (id: string) => Promise<unknown>;
  inboxReject?: (id: string) => Promise<unknown>;
  kbSync?: (req: {
    path?: string;
    scope?: Scope;
    categoryId?: string;
    indexId?: string;
    dryRun?: boolean;
  }) => Promise<unknown>;
  forget?: (req: { query: string; scope?: Scope; dryRun?: boolean }) => Promise<unknown>;
  pluginsList?: () => Promise<unknown>;
  pluginsReload?: () => Promise<unknown>;
  pluginsToggle?: (
    id: string,
    enabled: boolean,
    skipDoctor?: boolean,
    since?: string,
  ) => Promise<unknown>;
  pluginsMode?: (id: string, mode: unknown) => Promise<unknown>;
  setupStatus?: () => Promise<unknown>;
  permissions?: () => Promise<unknown>;
  setupUpdate?: (patch: SetupPatch) => Promise<unknown>;
  cloudInit?: (req: {
    type?: CloudInitType;
    prefix?: string;
    dryRun?: boolean;
  }) => Promise<unknown>;
  renderWebUi?: (authToken?: string) => string;
  onStop?: () => Promise<void>;
}

export interface DaemonServerOptions {
  engine: ContextEngine;
  version: string;
  host?: string;
  port?: number;
  authToken?: string;
  watchFiles?: boolean;
  extensions?: DaemonExtensions;
}

export interface RunningDaemon {
  host: string;
  port: number;
  url: string;
  authToken?: string;
  server: Server;
  stop(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendHtml(res: ServerResponse, html: string): void {
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
  });
  res.end(html);
}

function isLoopbackHostname(hostname: string, boundHost: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "127.0.0.1" ||
    lower === "localhost" ||
    lower === "::1" ||
    lower === "[::1]" ||
    lower === boundHost.toLowerCase()
  );
}

function extractHostWithoutPort(rawHostHeader: string): string {
  const trimmed = rawHostHeader.trim();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end >= 0 ? trimmed.slice(0, end + 1) : trimmed;
  }
  return trimmed.split(":")[0] ?? trimmed;
}

function tokensMatch(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function verifyRequestSecurity(
  req: IncomingMessage,
  method: string,
  pathname: string,
  boundHost: string,
  boundPort: number,
  authToken?: string,
): void {
  // 1. DNS-rebinding guard on Host header
  const hostHeader = req.headers.host;
  if (typeof hostHeader === "string" && hostHeader.trim()) {
    const hostOnly = extractHostWithoutPort(hostHeader);
    if (!isLoopbackHostname(hostOnly, boundHost)) {
      throw new ContextError(
        "SCOPE_DENIED",
        `Rejected non-loopback Host header "${hostOnly}".`,
        403,
      );
    }
  }

  // 2. Browser Fetch Metadata CSRF guard
  const secFetchSite = req.headers["sec-fetch-site"];
  if (typeof secFetchSite === "string") {
    const normalized = secFetchSite.toLowerCase();
    if (normalized !== "same-origin" && normalized !== "none") {
      throw new ContextError(
        "SCOPE_DENIED",
        `Blocked cross-site browser request (Sec-Fetch-Site=${secFetchSite}).`,
        403,
      );
    }
  }

  // 3. Browser Origin CSRF guard
  const originHeader = req.headers.origin;
  if (typeof originHeader === "string" && originHeader.trim()) {
    let originUrl: URL;
    try {
      originUrl = new URL(originHeader);
    } catch {
      throw new ContextError("SCOPE_DENIED", "Blocked invalid Origin header.", 403);
    }
    const originPort = originUrl.port || (originUrl.protocol === "https:" ? "443" : "80");
    if (!isLoopbackHostname(originUrl.hostname, boundHost) || originPort !== String(boundPort)) {
      throw new ContextError(
        "SCOPE_DENIED",
        `Blocked cross-origin request from "${originHeader}".`,
        403,
      );
    }
  }

  // 4. Local token guard on mutating / sensitive /v1/* endpoints when daemon authToken is active
  if (authToken) {
    const requiresToken =
      (pathname.startsWith("/v1/") && method !== "GET") ||
      pathname === "/v1/setup" ||
      pathname === "/v1/permissions" ||
      pathname.startsWith("/v1/usage/") ||
      pathname === "/v1/logs" ||
      pathname === "/v1/memories";
    if (requiresToken) {
      const headerToken =
        typeof req.headers["x-pctx-token"] === "string" ? req.headers["x-pctx-token"] : undefined;
      const authHeader =
        typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
      const bearerToken = authHeader?.startsWith("Bearer ")
        ? authHeader.slice("Bearer ".length).trim()
        : undefined;
      if (!tokensMatch(headerToken ?? bearerToken, authToken)) {
        throw new ContextError(
          "SCOPE_DENIED",
          "Missing or invalid x-pctx-token for local daemon authentication.",
          401,
        );
      }
    }
  }
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    throw new ContextError("INVALID_INPUT", "Request body must be a JSON object.", 400);
  } catch (error) {
    if (error instanceof ContextError) throw error;
    throw new ContextError("INVALID_INPUT", "Malformed JSON request body.", 400);
  }
}

export async function startDaemonServer(options: DaemonServerOptions): Promise<RunningDaemon> {
  const { engine, version, extensions, authToken } = options;
  const cfg = engine.getConfig();
  const host = options.host ?? cfg.daemon.host;
  const requestedPort = options.port ?? cfg.daemon.port;
  const startedAt = Date.now();
  const homeHash = computeHomeHash(engine.stateStore.paths.home);
  let actualPort = requestedPort;

  let watcher: LocalWatcherHandle | undefined;
  if (options.watchFiles !== false) {
    watcher = startLocalMarkdownWatcher(engine.stateStore.paths.home, () => {
      engine.reindex({ fromWatcher: true });
    });
  }

  const server = createServer((req, res) => {
    const reqStart = Date.now();
    const reqMethod = req.method ?? "GET";
    const reqPath = (req.url ?? "/").split("?")[0] ?? "/";
    void pctxEntry(req.headers.origin ? "web" : "daemon", () => handleRequest(req, res)).catch(
      (error: unknown) => {
        const durationMs = Date.now() - reqStart;
        if (error instanceof ContextError) {
          engine.logger.warn({
            module: "daemon",
            event: "http.request_error",
            message: `${reqMethod} ${reqPath} -> ${error.statusCode} (${error.code}): ${error.message}`,
            durationMs,
            meta: { status: error.statusCode, code: error.code, method: reqMethod, path: reqPath },
          });
          sendJson(res, error.statusCode, {
            error: { code: error.code, message: error.message, details: error.details },
          });
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        engine.logger.error({
          module: "daemon",
          event: "http.internal_error",
          message: `${reqMethod} ${reqPath} -> 500: ${message}`,
          durationMs,
          meta: { status: 500, method: reqMethod, path: reqPath },
        });
        sendJson(res, 500, { error: { code: "INTERNAL_ERROR", message } });
      },
    );
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const parsedUrl = new URL(req.url ?? "/", `http://${host}`);
    const pathname = parsedUrl.pathname;

    verifyRequestSecurity(req, method, pathname, host, actualPort, authToken);

    if (method === "GET" && pathname === "/health") {
      const plugins = extensions?.pluginsList ? await extensions.pluginsList() : [];
      sendJson(res, 200, {
        ok: true,
        pid: process.pid,
        version,
        homeHash,
        uptimeMs: Date.now() - startedAt,
        indexVersion: engine.index.version,
        docCount: engine.index.size,
        queuePending: engine.queue.pending,
        plugins,
      });
      return;
    }

    if (method === "GET" && pathname === "/") {
      const html =
        extensions?.renderWebUi?.(authToken) ??
        `<!doctype html><html><body><h1>bailian-context (pctx) v${version}</h1><p>Daemon running.</p></body></html>`;
      sendHtml(res, html);
      return;
    }

    if (method === "POST" && pathname === "/v1/hosts") {
      const body = z
        .strictObject({
          host: z.enum(["codex", "claude", "cursor", "qoder", "antigravity"]),
          revision: z.string().optional(),
          preview: z.boolean().optional(),
          flags: z.strictObject({
            mode: z.enum(["manual", "local", "search", "auto"]).optional(),
            chat: z.enum(["on", "off"]).optional(),
            documents: z.enum(["on", "off"]).optional(),
            inherit: z.literal(true).optional(),
          }),
        })
        .safeParse(await readJsonBody(req));
      const identity = engine.getConfig().v3;
      if (
        !body.success ||
        !authToken ||
        !extensions?.hostPolicy ||
        identity?.mode !== "shadow" ||
        identity.tenant !== "local" ||
        identity.principal !== "local"
      )
        throw new ContextError("SCOPE_DENIED", "宿主接口未就绪", 403);
      const result = extensions.hostPolicy(
        body.data.host,
        body.data.flags,
        body.data.revision,
        body.data.preview,
      );
      sendJson(res, 200, result);
      return;
    }
    if (pathname === "/v1/permissions" && extensions?.permissions) {
      if (method === "POST" && extensions.setupUpdate) {
        const body = await readJsonBody(req);
        if (
          !Object.keys(body).length ||
          Object.keys(body).some(
            (k) => !["mode", "defaultScope", "dingtalk", "agent", "attachments"].includes(k),
          )
        )
          throw new ContextError("INVALID_INPUT", "Invalid permission options", 400);
        await extensions.setupUpdate(body as SetupPatch);
      }
      if (method === "GET" || method === "POST") {
        sendJson(res, 200, await extensions.permissions());
        return;
      }
    }
    if (method === "GET" && pathname === "/v1/setup" && extensions?.setupStatus) {
      const data = await extensions.setupStatus();
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/v1/setup" && extensions?.setupUpdate) {
      const body = await readJsonBody(req);
      const data = await extensions.setupUpdate(body as SetupPatch);
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/v1/cloud/init" && extensions?.cloudInit) {
      const body = await readJsonBody(req);
      const data = await extensions.cloudInit({
        type:
          body["type"] === "memory" || body["type"] === "knowledge" || body["type"] === "all"
            ? body["type"]
            : "all",
        prefix: typeof body["prefix"] === "string" ? body["prefix"] : undefined,
        dryRun: body["dryRun"] === true,
      });
      sendJson(res, 200, data);
      return;
    }

    if (method === "GET" && pathname === "/v1/profile") {
      const scope = (parsedUrl.searchParams.get("scope") ?? undefined) as Scope | undefined;
      const hostProfile = parsedUrl.searchParams.get("host") ?? undefined;
      const data = await engine.profile({ scope, host: hostProfile });
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/v1/query") {
      const body = await readJsonBody(req);
      const data = await engine.query({
        query: typeof body["query"] === "string" ? body["query"] : "",
        mode: typeof body["mode"] === "string" ? (body["mode"] as QueryMode) : "memories",
        scope: typeof body["scope"] === "string" ? (body["scope"] as Scope) : undefined,
        host: typeof body["host"] === "string" ? body["host"] : undefined,
        topK: typeof body["topK"] === "number" ? body["topK"] : undefined,
        asOf: typeof body["asOf"] === "string" ? body["asOf"] : undefined,
      });
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/v1/expand") {
      const body = await readJsonBody(req);
      const ids = Array.isArray(body["ids"]) ? body["ids"].map(String) : [];
      const data = await engine.expand(ids, {
        host: typeof body["host"] === "string" ? body["host"] : undefined,
        scope: typeof body["scope"] === "string" ? (body["scope"] as Scope) : undefined,
      });
      sendJson(res, 200, { items: data });
      return;
    }

    if (method === "GET" && pathname === "/v1/traverse") {
      const target = parsedUrl.searchParams.get("path") ?? "";
      const depth = Number(parsedUrl.searchParams.get("depth") ?? "1");
      const hostProfile = parsedUrl.searchParams.get("host") ?? undefined;
      const scope = (parsedUrl.searchParams.get("scope") ?? undefined) as Scope | undefined;
      const data = engine.traverse(target, { host: hostProfile, scope, depth });
      sendJson(res, 200, data);
      return;
    }

    if (method === "GET" && pathname.startsWith("/v1/skills/")) {
      const skillId = decodeURIComponent(pathname.slice("/v1/skills/".length));
      const hostProfile = parsedUrl.searchParams.get("host") ?? undefined;
      const scope = (parsedUrl.searchParams.get("scope") ?? undefined) as Scope | undefined;
      const data = await engine.skillUse(skillId, { host: hostProfile, scope });
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/v1/curate") {
      const body = await readJsonBody(req);
      const reqPayload = {
        localOnly: body["localOnly"] === true,
        verifiedSelf: body["verifiedSelf"] === true && !body["host"],
        text: typeof body["text"] === "string" ? body["text"] : "",
        title: typeof body["title"] === "string" ? body["title"] : undefined,
        scope: typeof body["scope"] === "string" ? (body["scope"] as Scope) : undefined,
        host: typeof body["host"] === "string" ? body["host"] : undefined,
        kind:
          typeof body["kind"] === "string"
            ? (body["kind"] as "daily" | "personal" | "procedure" | "wiki" | "skill")
            : "daily",
        files: Array.isArray(body["files"]) ? body["files"].map(String) : undefined,
        source: typeof body["source"] === "string" ? body["source"] : undefined,
        tags: Array.isArray(body["tags"]) ? body["tags"].map(String) : undefined,
        links: Array.isArray(body["links"]) ? body["links"].map(String) : undefined,
        summary: typeof body["summary"] === "string" ? body["summary"] : undefined,
      };

      if (body["detach"] === true) {
        void engine.curate(reqPayload).catch((err: unknown) => {
          engine.logger.warn({
            module: "daemon",
            event: "curate.detached_failed",
            message: `Detached curate failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        });
        sendJson(res, 202, { accepted: true, detached: true });
        return;
      }

      const data = await engine.curate(reqPayload);
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/v1/reindex") {
      sendJson(res, 200, engine.reindex());
      return;
    }

    if (method === "GET" && pathname.startsWith("/v1/usage/")) {
      if (!authToken)
        throw new ContextError(
          "SCOPE_DENIED",
          "Usage requires authentication / 用量查询需鉴权",
          403,
        );
      const match = /^\/v1\/usage\/(summary|events)(?:\/([\w.-]+))?$/.exec(pathname);
      if (!match || (match[1] === "summary" && match[2]))
        throw new ContextError("NOT_FOUND", "Unknown usage endpoint / 未知用量入口", 404);
      const mode = match[1] === "summary" ? "summary" : match[2] ? "show" : "list";
      res.setHeader("Cache-Control", "no-store");
      sendJson(
        res,
        200,
        usageForHome(
          engine.stateStore.paths.home,
          engine.getConfig(),
          mode,
          parsedUrl.searchParams,
          match[2],
        ),
      );
      return;
    }

    if (method === "GET" && pathname === "/v1/traces") {
      const date = parsedUrl.searchParams.get("date") ?? undefined;
      const limit = Number(parsedUrl.searchParams.get("limit") ?? "100");
      sendJson(res, 200, {
        traces: engine.getTraces({ date, limit }),
        stats: engine.getStats(),
      });
      return;
    }

    if (method === "GET" && pathname === "/v1/memories") {
      const docId = parsedUrl.searchParams.get("id") ?? undefined;
      if (docId) {
        const doc = engine.index.getById(docId);
        if (!doc) {
          throw new ContextError("NOT_FOUND", `Memory document "${docId}" not found.`, 404);
        }
        const links = engine.index.getLinks(doc.relPath);
        sendJson(res, 200, {
          document: {
            id: doc.id,
            relPath: doc.relPath,
            title: doc.title,
            kind: doc.kind,
            scope: doc.scope,
            summary: doc.summary,
            body: doc.body,
            frontmatter: doc.frontmatter,
            inlinks: links.inlinks,
            outlinks: links.outlinks,
            mtimeMs: doc.mtimeMs,
          },
        });
        return;
      }

      const kindFilter = parsedUrl.searchParams.get("kind") ?? undefined;
      const scopeFilter = parsedUrl.searchParams.get("scope") ?? undefined;
      const includeSuperseded = parsedUrl.searchParams.get("includeSuperseded") === "true";

      const liveCfg = engine.getConfig();
      const state = engine.stateStore.loadState();
      const stats = engine.getStats();

      const docs = engine.index
        .listAll()
        .filter((d) => {
          if (!includeSuperseded && d.frontmatter.valid_until) return false;
          if (kindFilter && d.kind !== kindFilter) return false;
          if (scopeFilter && d.scope !== scopeFilter) return false;
          return true;
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .map((d) => ({
          id: d.id,
          relPath: d.relPath,
          title: d.title,
          kind: d.kind,
          scope: d.scope,
          summary: d.summary,
          source: d.frontmatter.source,
          trust: d.frontmatter.trust,
          tags: d.frontmatter.tags,
          valid_from: d.frontmatter.valid_from,
          valid_until: d.frontmatter.valid_until ?? null,
          superseded_by: d.frontmatter.superseded_by ?? null,
          cloudSynced: Boolean(d.frontmatter.cloud_node_id),
          hits: stats.entries[d.id]?.hits ?? 0,
          mtimeMs: d.mtimeMs,
        }));

      sendJson(res, 200, {
        home: engine.stateStore.paths.home,
        profile: engine.mdStore.readProfile(),
        active: engine.mdStore.readActive(),
        interests: engine.mdStore.readInterests(),
        dreamCheckpoint: state.dreamCheckpoint,
        kbDocsCount: Object.keys(state.kbDocs).length,
        statusSummary: {
          cloudEnabled: liveCfg.bailian.enabled,
          syncPrivate: !liveCfg.v3 && liveCfg.bailian.syncPrivate,
          dreamEnabled: liveCfg.dream.enabled,
          dreamCron: liveCfg.dream.cron,
          dreamIncludePrivate: !liveCfg.v3 && liveCfg.dream.includePrivate,
          memoryConfigured: Boolean(liveCfg.bailian.memory.libraryId),
          knowledgeConfigured: Boolean(
            liveCfg.bailian.knowledge.indexId && liveCfg.bailian.knowledge.agentId,
          ),
        },
        documents: docs,
      });
      return;
    }

    if (method === "GET" && pathname === "/v1/logs") {
      const date = parsedUrl.searchParams.get("date") ?? undefined;
      const rawLevel = parsedUrl.searchParams.get("level") ?? undefined;
      let level: LogLevel | undefined;
      if (rawLevel) {
        const parsedLvl = LogLevelSchema.safeParse(rawLevel.toLowerCase());
        if (!parsedLvl.success) {
          throw new ContextError(
            "INVALID_INPUT",
            `Invalid log level "${rawLevel}". Expected debug | info | warn | error.`,
            400,
          );
        }
        level = parsedLvl.data;
      }
      const moduleFilter = parsedUrl.searchParams.get("module") ?? undefined;
      const limit = Number(parsedUrl.searchParams.get("limit") ?? "80");
      sendJson(res, 200, {
        logs: engine.getLogs({ date, level, module: moduleFilter, limit }),
        logDir: engine.stateStore.paths.cacheDir,
        storage: engine.getLogStorageStats(),
      });
      return;
    }

    if (method === "POST" && pathname === "/v1/logs/clean") {
      const body = await readJsonBody(req);
      const keepDays = typeof body["keepDays"] === "number" ? body["keepDays"] : 0;
      const includeTraces = body["includeTraces"] === true || body["all"] === true;
      const dryRun = body["dryRun"] === true;
      const result = engine.cleanLogs({ keepDays, includeTraces, dryRun });
      sendJson(res, 200, {
        ...result,
        storage: engine.getLogStorageStats(),
      });
      return;
    }

    if (method === "POST" && pathname === "/v1/dream" && extensions?.dream) {
      const body = await readJsonBody(req);
      const data = await extensions.dream({
        dryRun: body["dryRun"] === true,
        ifDue: body["ifDue"] === true,
      });
      sendJson(res, 200, data);
      return;
    }

    if (method === "GET" && pathname === "/v1/inbox") {
      const data = extensions?.inboxList
        ? await extensions.inboxList()
        : engine.stateStore.loadInbox();
      sendJson(res, 200, data);
      return;
    }

    if (
      method === "POST" &&
      pathname.startsWith("/v1/inbox/") &&
      pathname.endsWith("/approve") &&
      extensions?.inboxApprove
    ) {
      const id = decodeURIComponent(
        pathname.slice("/v1/inbox/".length, pathname.length - "/approve".length),
      );
      const data = await extensions.inboxApprove(id);
      sendJson(res, 200, data);
      return;
    }

    if (
      method === "POST" &&
      pathname.startsWith("/v1/inbox/") &&
      pathname.endsWith("/reject") &&
      extensions?.inboxReject
    ) {
      const id = decodeURIComponent(
        pathname.slice("/v1/inbox/".length, pathname.length - "/reject".length),
      );
      const data = await extensions.inboxReject(id);
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/v1/kb/sync" && extensions?.kbSync) {
      const body = await readJsonBody(req);
      const data = await extensions.kbSync({
        path: typeof body["path"] === "string" ? body["path"] : undefined,
        scope: typeof body["scope"] === "string" ? (body["scope"] as Scope) : undefined,
        categoryId: typeof body["categoryId"] === "string" ? body["categoryId"] : undefined,
        indexId: typeof body["indexId"] === "string" ? body["indexId"] : undefined,
        dryRun: body["dryRun"] === true,
      });
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/v1/forget" && extensions?.forget) {
      const body = await readJsonBody(req);
      const data = await extensions.forget({
        query: typeof body["query"] === "string" ? body["query"] : "",
        scope: typeof body["scope"] === "string" ? (body["scope"] as Scope) : undefined,
        dryRun: body["dryRun"] !== false,
      });
      sendJson(res, 200, data);
      return;
    }

    if (method === "GET" && pathname === "/v1/plugins") {
      const data = extensions?.pluginsList ? await extensions.pluginsList() : [];
      sendJson(res, 200, { plugins: data });
      return;
    }

    if (
      method === "POST" &&
      pathname === "/v1/plugins/dingtalk-dws/mode" &&
      extensions?.pluginsMode
    ) {
      const body = await readJsonBody(req);
      sendJson(res, 200, await extensions.pluginsMode("dingtalk-dws", body.mode));
      return;
    }
    if (method === "POST" && pathname === "/v1/plugins/reload" && extensions?.pluginsReload) {
      const data = await extensions.pluginsReload();
      sendJson(res, 200, data);
      return;
    }

    if (
      method === "POST" &&
      pathname.startsWith("/v1/plugins/") &&
      (pathname.endsWith("/enable") || pathname.endsWith("/disable")) &&
      extensions?.pluginsToggle
    ) {
      const enable = pathname.endsWith("/enable");
      const suffix = enable ? "/enable" : "/disable";
      const id = decodeURIComponent(
        pathname.slice("/v1/plugins/".length, pathname.length - suffix.length),
      );
      const body = await readJsonBody(req);
      const data = await extensions.pluginsToggle(
        id,
        enable,
        body.skipDoctor === true,
        typeof body.since === "string" ? body.since : undefined,
      );
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/mcp") {
      const body = (await readJsonBody(req)) as unknown as JsonRpcRequest;
      const resp = await handleMcpJsonRpc(engine, body, version);
      if (!resp) {
        res.writeHead(202);
        res.end();
        return;
      }
      sendJson(res, 200, resp);
      return;
    }

    sendJson(res, 404, {
      error: { code: "NOT_FOUND", message: `No route: ${method} ${pathname}` },
    });
  }

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(requestedPort, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  actualPort = typeof addr === "object" && addr ? addr.port : requestedPort;
  const url = `http://${host}:${actualPort}`;

  engine.logger.info({
    module: "daemon",
    event: "server.started",
    message: `pctx daemon v${version} listening on ${url}`,
    meta: { url, pid: process.pid, docCount: engine.index.size },
  });

  let stopped = false;
  return {
    host,
    port: actualPort,
    url,
    authToken,
    server,
    async stop() {
      if (stopped) return;
      stopped = true;
      const stopStart = Date.now();
      watcher?.close();
      await extensions?.onStop?.();
      await engine.queue.drain();
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
      engine.logger.info({
        module: "daemon",
        event: "server.stopped",
        message: `pctx daemon stopped cleanly`,
        durationMs: Date.now() - stopStart,
        meta: { pid: process.pid },
      });
    },
  };
}
