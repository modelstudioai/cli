import { resolve } from "node:path";
import { ContextError, type QueryMode, type Scope } from "../shared/index.ts";
import { initPctxHome } from "../store/index.ts";
import {
  probeDaemonHealth,
  removePidFile,
  runMcpStdio,
  startDaemonServer,
  stopDaemonByPid,
  writePidFile,
} from "../daemon/index.ts";
import { createRuntimeBundle, type RuntimeBundle } from "../runtime-bundle.ts";
import { renderLocalWebUi } from "../web-ui/index.ts";
import { installConnector, type SupportedConnectorAgent } from "./connectors.ts";
import pkg from "../../package.json" with { type: "json" };

export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
}

function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};
  const multiFlags = new Set(["f", "file", "tag"]);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const key = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (eq >= 0) {
        const val = token.slice(eq + 1);
        appendFlag(flags, key, val, multiFlags.has(key));
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-")) {
          appendFlag(flags, key, next, multiFlags.has(key));
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else if (token.startsWith("-") && token.length === 2) {
      const key = token.slice(1);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        appendFlag(flags, key, next, multiFlags.has(key));
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function appendFlag(
  flags: Record<string, string | boolean | string[]>,
  key: string,
  val: string,
  isMulti: boolean,
): void {
  if (!isMulti) {
    flags[key] = val;
    return;
  }
  const prev = flags[key];
  if (Array.isArray(prev)) prev.push(val);
  else if (typeof prev === "string") flags[key] = [prev, val];
  else flags[key] = [val];
}

function strFlag(flags: ParsedArgs["flags"], key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

function boolFlag(flags: ParsedArgs["flags"], key: string): boolean {
  return flags[key] === true;
}

function listFlag(flags: ParsedArgs["flags"], ...keys: string[]): string[] {
  const out: string[] = [];
  for (const k of keys) {
    const v = flags[k];
    if (Array.isArray(v)) out.push(...v);
    else if (typeof v === "string") out.push(v);
  }
  return out;
}

function writeOut(data: unknown, asJson: boolean, humanText: string): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  } else {
    process.stdout.write(`${humanText.trimEnd()}\n`);
  }
}

export interface CliRuntimeHooks {
  createBundle?: (home?: string) => RuntimeBundle;
  handleExtendedCommand?: (
    command: string,
    args: ParsedArgs,
    ctx: { home?: string; asJson: boolean; bundle: RuntimeBundle },
  ) => Promise<number | undefined>;
}

const HELP_TEXT = `pctx v${pkg.version} — Bailian Personal Agent Context CLI (packages/bailian-context)

Usage:
  pctx init [--home <dir>] [--force] [--json]
  pctx serve [--home <dir>] [--port <n>] [--host <ip>]
  pctx stop [--home <dir>]
  pctx status [--home <dir>] [--quiet] [--json]
  pctx profile [--scope <dev|work|private>] [--host <profile>] [--json]
  pctx query <text> [--mode <memories|chunks|hybrid>] [--scope <scope>] [--top-k <n>] [--as-of <iso>] [--json]
  pctx expand <id...> [--scope <scope>] [--json]
  pctx traverse <path_or_id> [--depth <n>] [--json]
  pctx skill use <id> [--json]
  pctx curate <text> [--title <t>] [--kind <daily|personal|procedure|wiki|skill>] [--scope <scope>] [-f <file>] [--detach] [--json]
  pctx dream [--dry-run] [--json]
  pctx inbox <list|approve|reject> [id] [--json]
  pctx kb sync <filePath> [--scope <dev|work>] [--category <id>] [--dry-run] [--json]
  pctx forget <query> [--scope <scope>] [--apply] [--json]
  pctx plugin <list|enable|disable|add|remove|doctor> [args...] [--json]
  pctx reindex [--json]
  pctx mcp-stdio [--home <dir>]
  pctx connectors install <claude|cursor|codex|desktop> [--dir <path>] [--type <skill|mcp|all>] [--json]
`;

export async function runCli(argv: string[], hooks: CliRuntimeHooks = {}): Promise<number> {
  const parsed = parseArgv(argv);
  const [command, ...restPos] = parsed.positionals;
  const asJson = boolFlag(parsed.flags, "json");
  const home = strFlag(parsed.flags, "home");

  if (!command || boolFlag(parsed.flags, "help") || boolFlag(parsed.flags, "h")) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  if (boolFlag(parsed.flags, "version") || boolFlag(parsed.flags, "v")) {
    process.stdout.write(`${pkg.version}\n`);
    return 0;
  }

  if (command === "init") {
    const result = initPctxHome({ home, force: boolFlag(parsed.flags, "force") });
    writeOut(
      result,
      asJson,
      `Initialized bailian-context at ${result.home}\n  created: ${result.created.length}, skipped: ${result.skipped.length}`,
    );
    return 0;
  }

  if (command === "connectors") {
    const [sub, agent] = restPos;
    if (sub !== "install" || !agent) {
      throw new ContextError(
        "INVALID_INPUT",
        "Usage: pctx connectors install <claude|cursor|codex|desktop> [--dir <path>] [--type <skill|mcp|all>]",
        400,
      );
    }
    const projectDir = resolve(strFlag(parsed.flags, "dir") ?? process.cwd());
    const type = strFlag(parsed.flags, "type") as "skill" | "mcp" | "all" | undefined;
    const daemonUrl = strFlag(parsed.flags, "url");
    const res = installConnector({
      agent: agent as SupportedConnectorAgent,
      projectDir,
      type,
      daemonUrl,
    });
    writeOut(
      res,
      asJson,
      `Installed ${res.agent} connector:\n${res.writtenFiles.map((f) => `  - ${f}`).join("\n")}`,
    );
    return 0;
  }

  const bundle = hooks.createBundle ? hooks.createBundle(home) : createRuntimeBundle({ home });
  const { engine, dream, governance, scheduler, pluginHost } = bundle;
  const cfg = engine.getConfig();
  const daemonUrl = `http://${cfg.daemon.host}:${cfg.daemon.port}`;

  if (command === "status") {
    const health = await probeDaemonHealth(daemonUrl);
    if (!health) {
      if (!boolFlag(parsed.flags, "quiet")) {
        writeOut(
          { running: false, url: daemonUrl },
          asJson,
          `pctx daemon is not running (${daemonUrl})`,
        );
      }
      return 1;
    }
    if (!boolFlag(parsed.flags, "quiet")) {
      writeOut(
        { running: true, url: daemonUrl, ...health },
        asJson,
        `pctx daemon running at ${daemonUrl} (pid=${health.pid}, docs=${health.docCount}, indexVersion=${health.indexVersion})`,
      );
    }
    return 0;
  }

  if (command === "stop") {
    const stopped = stopDaemonByPid(engine.stateStore.paths.home);
    writeOut(
      { stopped },
      asJson,
      stopped ? "Sent SIGTERM to pctx daemon." : "No running pctx daemon PID found.",
    );
    return stopped ? 0 : 1;
  }

  if (command === "serve") {
    const host = strFlag(parsed.flags, "host") ?? cfg.daemon.host;
    const portStr = strFlag(parsed.flags, "port");
    const port = portStr ? Number(portStr) : cfg.daemon.port;

    if (cfg.dream.enabled) {
      scheduler.start(cfg.dream.cron, async () => {
        await dream.run({ dryRun: false });
        engine.sidecar.pruneOldTraces(cfg.daemon.traceRetentionDays);
      });
    }

    await pluginHost.startAll();

    const running = await startDaemonServer({
      engine,
      version: pkg.version,
      host,
      port,
      extensions: {
        dream: (opts) => dream.run(opts),
        inboxList: async () => governance.listInbox(),
        inboxApprove: (id) => governance.approveInboxItem(id),
        inboxReject: (id) => governance.rejectInboxItem(id),
        kbSync: (req) => {
          if (!req.path) {
            throw new ContextError("INVALID_INPUT", "Missing file path for kb sync.", 400);
          }
          return governance.syncKnowledge({
            filePath: req.path,
            scope: req.scope,
            categoryId: req.categoryId,
            dryRun: req.dryRun,
          });
        },
        forget: (req) => governance.forgetSemantic(req),
        pluginsList: async () => pluginHost.listPlugins(),
        pluginsReload: () => pluginHost.reload(),
        pluginsToggle: (id, enabled) =>
          enabled ? pluginHost.enablePlugin(id) : pluginHost.disablePlugin(id),
        renderWebUi: () => renderLocalWebUi(pkg.version),
        onStop: async () => {
          scheduler.stop();
          await pluginHost.stopAll();
        },
      },
    });

    writePidFile(engine.stateStore.paths.home, process.pid, running.port);
    process.stdout.write(`pctx daemon listening on ${running.url}\n`);

    await new Promise<void>((resolveStop) => {
      const shutdown = () => {
        void running.stop().finally(() => {
          removePidFile(engine.stateStore.paths.home);
          resolveStop();
        });
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    });
    return 0;
  }

  if (command === "mcp-stdio") {
    await runMcpStdio(engine, pkg.version);
    return 0;
  }

  if (command === "reindex") {
    const res = engine.reindex();
    writeOut(res, asJson, `Reindexed ${res.count} local markdown files (version=${res.version}).`);
    return 0;
  }

  if (command === "profile") {
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    const data = await engine.profile({ scope, host: hostProfile });
    writeOut(
      data,
      asJson,
      `# pctx Profile (scopes: ${data.scopes.join(", ")}, ~${data.approxTokens} tokens)\n\n` +
        `${data.profile.trim()}\n\n${data.active.trim()}\n\n` +
        `Interests: ${data.interests.join(", ") || "(none)"}\n` +
        `Skills (${data.catalog.skills.length}): ${data.catalog.skills.map((s) => `${s.id} (${s.name})`).join(", ") || "(none)"}`,
    );
    return 0;
  }

  if (command === "query") {
    const queryText = restPos.join(" ").trim() || strFlag(parsed.flags, "q") || "";
    const mode = (strFlag(parsed.flags, "mode") ?? "memories") as QueryMode;
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    const topKRaw = strFlag(parsed.flags, "top-k");
    const topK = topKRaw ? Number(topKRaw) : undefined;
    const asOf = strFlag(parsed.flags, "as-of");

    const data = await engine.query({
      query: queryText,
      mode,
      scope,
      host: hostProfile,
      topK,
      asOf,
    });
    const lines = data.items.map((item, idx) => {
      const body = item.content ?? item.preview ?? item.skill?.description ?? "";
      return `${idx + 1}. [${item.origin}/${item.kind}] ${item.title} (id=${item.id}, score=${item.score}${item.expandable ? ", expandable" : ""})\n   ${body}`;
    });
    writeOut(
      data,
      asJson,
      `[${data.tier}] ${data.items.length} hits (${data.latencyMs}ms, ~${data.approxTokens} tokens)\n` +
        (lines.join("\n") || "(no hits)"),
    );
    return 0;
  }

  if (command === "expand") {
    const ids = restPos;
    if (ids.length === 0) {
      throw new ContextError("INVALID_INPUT", "Usage: pctx expand <id...>", 400);
    }
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    const items = await engine.expand(ids, { scope, host: hostProfile });
    const text = items
      .map((it) =>
        it.found
          ? `## ${it.title} (${it.id})\n${it.content ?? ""}`
          : `## ${it.id} (not found)\n${it.message ?? ""}`,
      )
      .join("\n\n");
    writeOut({ items }, asJson, text);
    return 0;
  }

  if (command === "traverse") {
    const target = restPos[0];
    if (!target) {
      throw new ContextError("INVALID_INPUT", "Usage: pctx traverse <path_or_id>", 400);
    }
    const depth = Number(strFlag(parsed.flags, "depth") ?? "1");
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    const data = engine.traverse(target, { scope, host: hostProfile, depth });
    writeOut(
      data,
      asJson,
      data.root
        ? `Root: ${data.root.title} (${data.root.key})\nNeighbors (${data.neighbors.length}):\n` +
            data.neighbors.map((n) => `  - ${n.title} (${n.key}): ${n.summary}`).join("\n")
        : `Node "${target}" not found.`,
    );
    return 0;
  }

  if (command === "skill") {
    const [sub, id] = restPos;
    if (sub !== "use" || !id) {
      throw new ContextError("INVALID_INPUT", "Usage: pctx skill use <id>", 400);
    }
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    const item = await engine.skillUse(id, { scope, host: hostProfile });
    writeOut(item, asJson, `# ${item.title}\n\n${item.content ?? ""}`);
    return 0;
  }

  if (command === "curate") {
    const text = restPos.join(" ").trim();
    const files = listFlag(parsed.flags, "f", "file");
    const tags = listFlag(parsed.flags, "tag");
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    const title = strFlag(parsed.flags, "title");
    const kind = strFlag(parsed.flags, "kind") as
      | "daily"
      | "personal"
      | "procedure"
      | "wiki"
      | "skill"
      | undefined;
    const detach = boolFlag(parsed.flags, "detach");

    if (detach) {
      const health = await probeDaemonHealth(daemonUrl, 300);
      if (health) {
        const resp = await fetch(`${daemonUrl}/v1/curate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text,
            files,
            tags,
            scope,
            host: hostProfile,
            title,
            kind,
            detach: true,
          }),
        });
        const data = await resp.json();
        writeOut(data, asJson, "Queued curate asynchronously via pctx daemon.");
        return 0;
      }
    }

    const res = await engine.curate({
      text,
      files,
      tags,
      scope,
      host: hostProfile,
      title,
      kind,
    });
    writeOut(res, asJson, `Curated ${res.kind} entry (${res.id}) -> ${res.relPath}`);
    return 0;
  }

  if (command === "dream") {
    const res = await dream.run({ dryRun: boolFlag(parsed.flags, "dry-run") });
    writeOut(
      res,
      asJson,
      `Auto Dream (${res.dryRun ? "dry-run" : "applied"}): scanned=${res.scannedDailyFiles.length}, applied=${res.applied.length}, inbox=${res.queuedToInbox.length}`,
    );
    return 0;
  }

  if (command === "inbox") {
    const [sub = "list", id] = restPos;
    if (sub === "list") {
      const inbox = governance.listInbox();
      const pending = inbox.items.filter((i) => i.status === "pending");
      writeOut(
        inbox,
        asJson,
        pending.length > 0
          ? pending
              .map((i) => `- [${i.id}] (${i.kind}/${i.scope}) ${i.title}: ${i.reason}`)
              .join("\n")
          : "Inbox has no pending items.",
      );
      return 0;
    }
    if (sub === "approve" && id) {
      const res = await governance.approveInboxItem(id);
      writeOut(res, asJson, `Approved inbox item ${id} (${res.item.title}).`);
      return 0;
    }
    if (sub === "reject" && id) {
      const res = await governance.rejectInboxItem(id);
      writeOut(res, asJson, `Rejected inbox item ${id} (${res.title}).`);
      return 0;
    }
    throw new ContextError("INVALID_INPUT", "Usage: pctx inbox <list|approve|reject> [id]", 400);
  }

  if (command === "kb") {
    const [sub, filePath] = restPos;
    if (sub !== "sync" || !filePath) {
      throw new ContextError(
        "INVALID_INPUT",
        "Usage: pctx kb sync <filePath> [--scope <dev|work>] [--category <id>] [--dry-run]",
        400,
      );
    }
    const res = await governance.syncKnowledge({
      filePath,
      scope: strFlag(parsed.flags, "scope") as Scope | undefined,
      categoryId: strFlag(parsed.flags, "category"),
      dryRun: boolFlag(parsed.flags, "dry-run"),
    });
    writeOut(
      res,
      asJson,
      `KB sync (${res.action}): ${res.filePath} (hash=${res.contentHash.slice(0, 12)}, docId=${res.docId ?? "n/a"})`,
    );
    return 0;
  }

  if (command === "forget") {
    const queryText = restPos.join(" ").trim();
    const dryRun = !boolFlag(parsed.flags, "apply");
    const res = await governance.forgetSemantic({
      query: queryText,
      scope: strFlag(parsed.flags, "scope") as Scope | undefined,
      host: strFlag(parsed.flags, "host"),
      dryRun,
    });
    writeOut(
      res,
      asJson,
      dryRun
        ? `[dry-run] Matched ${res.candidates.length} entries (re-run with --apply to soft-invalidate):\n` +
            res.candidates.map((c) => `  - [${c.origin}/${c.scope}] ${c.id}: ${c.title}`).join("\n")
        : `Soft-invalidated ${res.invalidatedIds.length} entries: ${res.invalidatedIds.join(", ")}`,
    );
    return 0;
  }

  if (command === "plugin") {
    const [sub = "list", id, source] = restPos;
    if (sub === "list") {
      const list = pluginHost.listPlugins();
      writeOut(
        { plugins: list },
        asJson,
        list
          .map(
            (p) =>
              `- ${p.id} [${p.enabled ? "enabled" : "disabled"} / ${p.status}] scope=${p.scope} source=${p.source}`,
          )
          .join("\n") || "No plugins registered.",
      );
      return 0;
    }
    if (sub === "doctor") {
      const targetId = id ?? "dingtalk-dws";
      const res = await pluginHost.doctorPlugin(targetId);
      writeOut(
        res,
        asJson,
        `Doctor (${targetId}): ${res.ok ? "OK" : "FAILED"}\n${res.details.join("\n")}`,
      );
      return res.ok ? 0 : 1;
    }
    if (sub === "enable" && id) {
      const summary = await pluginHost.enablePlugin(id, {
        skipDoctor: boolFlag(parsed.flags, "skip-doctor"),
      });
      await fetch(`${daemonUrl}/v1/plugins/reload`, { method: "POST" }).catch(() => undefined);
      writeOut(summary, asJson, `Enabled plugin "${id}" (status=${summary.status}).`);
      return 0;
    }
    if (sub === "disable" && id) {
      const summary = await pluginHost.disablePlugin(id);
      await fetch(`${daemonUrl}/v1/plugins/reload`, { method: "POST" }).catch(() => undefined);
      writeOut(summary, asJson, `Disabled plugin "${id}".`);
      return 0;
    }
    if (sub === "add" && id && source) {
      const scope = (strFlag(parsed.flags, "scope") ?? "work") as Scope;
      const entry = pluginHost.addExternalPlugin(id, source, scope);
      writeOut(entry, asJson, `Registered external plugin "${id}" (${source}, scope=${scope}).`);
      return 0;
    }
    if (sub === "remove" && id) {
      await pluginHost.removePlugin(id);
      await fetch(`${daemonUrl}/v1/plugins/reload`, { method: "POST" }).catch(() => undefined);
      writeOut({ removed: id }, asJson, `Removed plugin "${id}".`);
      return 0;
    }
    throw new ContextError(
      "INVALID_INPUT",
      "Usage: pctx plugin <list|enable|disable|add|remove|doctor> [id] [source]",
      400,
    );
  }

  if (hooks.handleExtendedCommand) {
    const handled = await hooks.handleExtendedCommand(command, parsed, { home, asJson, bundle });
    if (handled !== undefined) return handled;
  }

  throw new ContextError("INVALID_INPUT", `Unknown command: ${command}`, 400);
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  (process.argv[1].endsWith("main.ts") ||
    process.argv[1].endsWith("pctx.mjs") ||
    process.argv[1].endsWith("pctx"));

if (isMain) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`pctx error: ${msg}\n`);
      process.exitCode = 1;
    });
}
