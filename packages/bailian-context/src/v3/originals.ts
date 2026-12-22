import { referenceIndex } from "./dream-ledger.ts";
import { access, classify, pathScopes, readPolicy, rememberObject } from "./source-policy.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, parse, basename, dirname } from "node:path";
import { homedir } from "node:os";
import { inspect, type Manifest } from "./delivery.ts";
import { documentAuto, targetOf } from "./permissions.ts";
import { documentTypes, byteLimit, eligibleName, inspectOriginal } from "./document-check.ts";
import { digest, keyOf, type Catalog } from "./store.ts";
import { validDws, dwsPolicyKey, dwsGuard } from "./dws-cloud.ts";
import type { Evidence, Source } from "./registry.ts";
import type { Archive } from "./runtime.ts";
import type { Job } from "./jobs.ts";
import type { PctxConfig } from "../shared/index.ts";
import { policy as hostPolicy } from "./host-policy.ts";

type Pending = {
  version?: number;
  host?: string;
  binding?: string;
  root: string;
  alias: string;
  key: string;
  stamp: string;
  hash: string;
  due: number;
  policy: string;
};
function hostAllowed(store: Catalog, cfg: PctxConfig, row: Pending) {
  if ((row.version ?? 0) !== readPolicy(store).version || !access(store, "agents.documents").sync)
    return false;
  if (!row.host) return true;
  return (
    hostPolicy(store, row.host, cfg).documents &&
    (!row.binding || store.get<{ token: string }>("hostInstall", row.host)?.token === row.binding)
  );
}
type Binding = {
  version?: number;
  parents?: string[];
  kind: "agent" | "attachments";
  policy: string;
  object: string;
};
export type AttachmentInput = {
  name: string;
  parents?: string[];
  original: Evidence;
  object: string;
  sent: number;
  valid: () => boolean;
  read: () => Promise<Buffer>;
};
export const documentPolicy = (cfg: PctxConfig, kind: Binding["kind"]) =>
  keyOf(
    kind,
    targetOf(cfg),
    cfg.documents?.[kind],
    kind === "agent" ? (cfg.documents?.agentSince ?? cfg.documents?.since) : cfg.documents?.since,
    kind === "agent" ? cfg.scopes.default : dwsPolicyKey(cfg),
  );
function manifest(root: string, home: string, store: Catalog): Manifest {
  return {
    root,
    contextRoot: realpathSync(home),
    extensions: documentTypes,
    maxBytes: byteLimit,
    exclude: [],
    grant: {
      target: "local",
      rights: ["read", "retain"],
      readers: [store.principal],
      until: Number.MAX_SAFE_INTEGER,
    },
  };
}
/** MCP may finalize the exact version already inspected by a hook, never a supplied path. */
export function finalizePending(
  store: Catalog,
  cfg: PctxConfig,
  home: string,
  root: string,
  alias: string,
  final: boolean,
  caller?: string,
) {
  const key = keyOf(realpathSync(root), alias);
  return store.atomic(() => {
    const row = store.get<Pending>("agentPending", key);
    if (
      !row ||
      row.alias !== alias ||
      (caller !== undefined && caller !== row.host) ||
      !hostAllowed(store, cfg, row) ||
      row.policy !== documentPolicy(cfg, "agent") ||
      !documentAuto(cfg, "agent")
    )
      throw Error("Not authorized / 未登记");
    const snapshot = inspect(manifest(row.root, home, store), row.alias, true);
    if (snapshot.stamp !== row.stamp || digest(snapshot.bytes!) !== row.hash)
      throw Error("Changed / 版本已变化");
    if (final) store.put("agentPending", key, { ...row, due: Math.min(row.due, store.now()) });
    return { state: "review", version: row.hash };
  });
}
export function recordDocument(
  store: Catalog,
  cfg: PctxConfig,
  home: string,
  cwd: string,
  file: string,
  final = false,
  host?: string,
  binding?: string,
) {
  if (!documentAuto(cfg, "agent") || !file || !isAbsolute(cwd) || !eligibleName(basename(file)))
    return false;
  const root = realpathSync(cwd),
    alias = relative(resolve(cwd), resolve(cwd, file));
  if (
    root === parse(root).root ||
    root.split(/[\\/]/u).some((part) => part.startsWith(".")) ||
    (root !== resolve(cwd) &&
      !(
        process.platform === "darwin" &&
        /^\/(?:tmp|var)\//u.test(cwd) &&
        root === "/private" + resolve(cwd)
      )) ||
    root === homedir() ||
    !eligibleName(alias) ||
    !eligibleName(basename(root) + ".md") ||
    /(?:^|\/)(?:\.ssh|\.config|\.codex|\.claude|\.agents|\.gemini|\.bailian(?:-context)?|\.orca|Library|node_modules|\.git|secrets?|private-data)(?:\/|$)/iu.test(
      root,
    )
  )
    return false;
  const limits = access(
    store,
    "agents.documents",
    pathScopes(store, "agents.documents", resolve(root, alias)),
  );
  if (!limits.sync || (limits.private && !readPolicy(store).privacy.syncPrivate)) return false;
  const snapshot = inspect(manifest(root, home, store), alias, true);
  const key = keyOf(root, alias);
  const hash = digest(snapshot.bytes!);
  const [document, folder] = pathScopes(store, "agents.documents", resolve(root, alias));
  rememberObject(store, cfg, "agents.documents", document, "文件", basename(alias));
  if (folder)
    rememberObject(
      store,
      cfg,
      "agents.documents",
      folder,
      "目录",
      basename(dirname(resolve(root, alias))),
    );
  const policy = documentPolicy(cfg, "agent");
  return store.atomic(() => {
    const prior = store.get<Pending>("agentPending", key);
    const same = prior?.policy === policy && prior.stamp === snapshot.stamp && prior.hash === hash;
    const due = final ? store.now() : same ? prior.due : store.now() + 300000;
    store.put<Pending>("agentPending", key, {
      version: limits.version,
      host,
      binding,
      root,
      alias,
      key,
      hash,
      policy,
      stamp: snapshot.stamp,
      due,
    });
    store.put("agentLatest", key, { hash, policy });
    store.drop("agentManaged", key);
    return true;
  });
}

export class Originals {
  private liveCheck = new AsyncLocalStorage<() => unknown>();
  private features = new Map<string, { text: string; until: number }>();
  constructor(
    readonly archive: Archive,
    readonly config: () => PctxConfig,
    readonly home: string,
    readonly target: string,
    readonly ready: () => boolean,
  ) {}
  private get store() {
    return this.archive.store;
  }
  valid(row: Source) {
    const link = this.store.get<Binding>("originalBinding", row.source);
    const cfg = this.config();
    return (
      !!link &&
      (link.version ?? 0) === readPolicy(this.store).version &&
      access(this.store, link.kind === "agent" ? "agents.documents" : "dingtalk.attachments")
        .sync &&
      row.target === this.target &&
      documentAuto(cfg, link.kind) &&
      link.policy === documentPolicy(cfg, link.kind) &&
      (link.kind === "agent" || validDws(this.archive, cfg, row))
    );
  }
  check(job: Job) {
    if (!this.store.get("originalBinding", job.source)) return;
    this.liveCheck.getStore()?.();
    this.archive.jobs.check(job);
    const binding = this.store.require<Binding>("originalBinding", job.source);
    if (
      binding.kind === "agent" &&
      this.store.get<{ hash: string }>("agentLatest", binding.object)?.hash !== job.payload
    )
      throw Error("superseded");
  }
  extension(job: Job) {
    return this.store.get<string>("originalExt", job.key);
  }
  feature(job: Job) {
    const value = this.features.get(job.key);
    if (value && value.until > this.store.now()) return value.text;
    this.features.delete(job.key);
  }
  async attachment(input: AttachmentInput) {
    const cfg = this.config();
    if (
      !this.ready() ||
      !documentAuto(cfg, "attachments") ||
      !eligibleName(input.name) ||
      !(
        input.sent >= Math.max(cfg.documents!.since, cfg.dingtalkArchive!.since) &&
        input.sent <= this.store.now()
      )
    )
      return;
    const version = readPolicy(this.store).version;
    const policy = documentPolicy(cfg, "attachments");
    const check = () => {
      const live = this.config();
      if (
        !input.valid() ||
        version !== readPolicy(this.store).version ||
        !access(this.store, "dingtalk.attachments", input.parents, input.sent).sync ||
        !documentAuto(live, "attachments") ||
        policy !== documentPolicy(live, "attachments")
      )
        throw Error("disabled");
      this.archive.registry.verify(input.original, ["read", "retain"]);
      return true;
    };
    check();
    const bytes = await input.read();
    return dwsGuard.run(check, () =>
      this.publish(
        { kind: "attachments", policy, object: input.object, parents: input.parents, version },
        input.name,
        bytes,
        check,
        input.original,
      ),
    );
  }
  async drain() {
    // Missed hooks cannot prove authorship. Check metadata only until the next declaration.
    const config = this.config();
    if (documentAuto(config, "agent") && this.ready()) {
      const policy = documentPolicy(config, "agent");
      const managed = this.store.all<Pending>("agentManaged");
      const offset = this.store.get<number>("agentScan", "offset") ?? 0;
      for (const row of managed.slice(offset, offset + 32)) {
        if (row.policy !== policy || !hostAllowed(this.store, config, row)) continue;
        try {
          if (
            realpathSync(row.root) === row.root &&
            inspect(manifest(row.root, this.home, this.store), row.alias, false).stamp === row.stamp
          )
            continue;
        } catch {
          // An unreadable or replaced path needs a new declaration too.
        }
        this.store.atomic(() => {
          if (keyOf(this.store.get("agentManaged", row.key)) !== keyOf(row)) return;
          this.store.drop("agentManaged", row.key);
          this.store.put("review", keyOf("edit", row.key, row.stamp), {
            reason: "document_requires_new_declaration",
          });
        });
      }
      if (managed.length > 32 || offset)
        this.store.put("agentScan", "offset", offset + 32 >= managed.length ? 0 : offset + 32);
    }
    for (const [key, value] of this.features)
      if (value.until <= this.store.now()) this.features.delete(key);
    const rows = this.store
      .all<Pending>("agentPending")
      .filter((row) => row.due <= this.store.now())
      .sort((left, right) => left.due - right.due)
      .slice(0, 10);
    for (const row of rows) {
      const current = () => keyOf(this.store.get("agentPending", row.key)) === keyOf(row);
      if (!current()) continue;
      try {
        const check = () => {
          const cfg = this.config();
          if (
            !current() ||
            !hostAllowed(this.store, cfg, row) ||
            !documentAuto(cfg, "agent") ||
            row.policy !== documentPolicy(cfg, "agent") ||
            targetOf(cfg) !== this.target ||
            !this.ready()
          )
            throw Error("disabled");
          if (realpathSync(row.root) !== row.root) throw Error("changed_root");
          const snapshot = inspect(manifest(row.root, this.home, this.store), row.alias, true);
          if (snapshot.stamp !== row.stamp || digest(snapshot.bytes!) !== row.hash)
            throw Error("changed");
          return snapshot.bytes!;
        };
        await this.publish(
          {
            kind: "agent",
            policy: row.policy,
            object: row.key,
            version: row.version,
            parents: pathScopes(this.store, "agents.documents", resolve(row.root, row.alias)),
          },
          row.alias,
          check(),
          check,
        );
        this.store.atomic(() => {
          if (current()) this.store.put("agentManaged", row.key, row);
        });
      } catch {
        this.store.put("review", keyOf("agent", row.key, row.hash), {
          reason: "document_changed_or_restricted",
        });
      } finally {
        this.store.atomic(() => {
          if (current()) this.store.drop("agentPending", row.key);
        });
      }
    }
  }
  private async publish(
    link: Binding,
    name: string,
    bytes: Buffer,
    check: () => unknown,
    parent?: Evidence,
  ) {
    const { registry, jobs, gateway } = this.archive;
    if (!gateway) throw Error("unbound");
    const { extension, feature, body } = await inspectOriginal(name, bytes, this.config());
    const decision = await classify(
      this.archive,
      this.config(),
      {
        source: link.kind === "agent" ? "agents.documents" : "dingtalk.attachments",
        object: link.object,
        parents: link.parents,
      },
      body,
      () => {
        check();
        return true;
      },
    );
    if (!decision.allow) throw Error("document_restricted");
    const hash = digest(bytes);
    if (
      [".md", ".txt"].includes(extension) &&
      this.store.get("generatedKnowledge", digest(bytes.toString().trim()))
    )
      throw Error("derived");
    check();
    const job = this.store.atomic(() => {
      const { source } = registry.register(
        parent ? "dws" : "agent",
        keyOf("original", this.target, link.object),
        {
          onlineOnly: true,
          rights: ["read", "retain", "publish", "search", "query"],
          readers: [this.store.principal],
          target: this.target,
          until: Number.MAX_SAFE_INTEGER,
        },
      );
      if (parent)
        this.store.put("dwsLink", source, {
          original: parent.key,
          version: readPolicy(this.store).version,
          policy: dwsPolicyKey(this.config()),
        });
      this.store.put("originalBinding", source, link);
      const revision = registry.revise(source, hash);
      const key = keyOf(source, revision.version, "original", hash);
      const evidence = this.store.put<Evidence>("evidence", key, {
        key,
        source,
        version: revision.version,
        epoch: revision.epoch,
        hash,
        span: [0, bytes.length],
        segment: "original-bytes",
        until: Number.MAX_SAFE_INTEGER,
      });
      const row = jobs.approve(
        "knowledge",
        [evidence],
        hash,
        "auto-" + link.kind,
        this.store.now() + 86400000,
      );
      this.store.put("originalExt", row.key, extension);
      return row;
    });
    if (job.state === "done") return;
    this.features.set(job.key, { text: feature, until: this.store.now() + 900000 });
    await this.liveCheck.run(check, () =>
      gateway.send(job.key, () => {
        check();
        return bytes;
      }),
    );
    if (this.store.require<Job>("job", job.key).state === "pending") await gateway.poll(job.key);
    const source = link.kind === "agent" ? "agents.documents" : "dingtalk.attachments";
    const limits = access(this.store, source, link.parents);
    if (decision.row.result === "ordinary" && decision.valid() && limits.dream !== "off")
      referenceIndex(
        this.store,
        this.store.require<Job>("job", job.key),
        body,
        source,
        limits.generation,
        link.kind === "agent" ? "default" : keyOf(link.parents),
      );
  }
}
