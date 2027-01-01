import { claims, currentClaim, claimParents, type Claim } from "./orca-delivery.ts";
import { referenceIndex } from "./dream-ledger.ts";
import { access, classify, pathScopes, readPolicy, rememberObject } from "./source-policy.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync, lstatSync, readdirSync } from "node:fs";
import { isAbsolute, relative, resolve, parse, basename, dirname } from "node:path";
import { homedir } from "node:os";
import { inspect, type Manifest } from "./delivery.ts";
import { documentAuto, targetOf } from "./permissions.ts";
import { structured } from "./document-text.ts";
import { documentTypes, byteLimit, eligibleName, inspectOriginal } from "./document-check.ts";
import { digest, keyOf, type Catalog } from "./store.ts";
import { validDws, dwsPolicyKey, dwsGuard } from "./dws-cloud.ts";
import type { Evidence, Source } from "./registry.ts";
import type { Archive } from "./runtime.ts";
import type { Job } from "./jobs.ts";
import {
  isAutomatedSessionEnv,
  isCaptureDisabledByEnv,
  isExcludedCapturePath,
  type PctxConfig,
} from "../shared/index.ts";
import { policy as hostPolicy } from "./host-policy.ts";

type Pending = {
  claim?: Claim;
  watch?: string;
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
  if (row.watch && !store.get("deliveryWatch", row.watch)) return false;
  if (!row.host) return true;
  return (
    hostPolicy(store, row.host, cfg).documents &&
    (!row.binding || store.get<{ token: string }>("hostInstall", row.host)?.token === row.binding)
  );
}
type Binding = {
  claim?: Claim;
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
  if (
    isCaptureDisabledByEnv() ||
    isAutomatedSessionEnv() ||
    !documentAuto(cfg, "agent") ||
    !file ||
    !isAbsolute(cwd) ||
    isExcludedCapturePath(cwd, cfg, { storeHome: home }) ||
    !eligibleName(basename(file))
  )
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

type Watch = {
  root: string;
  host: string;
  binding: string;
  policy: string;
  version: number;
  since: number;
  identity: string;
  baseline: string[];
  key: string;
};
export function deliveryWatch(
  store: Catalog,
  cfg: PctxConfig,
  cwd: string,
  file: string,
  host: string,
  remove: boolean,
) {
  const root = resolve(cwd, file);
  const key = keyOf(root, host);
  if (remove) {
    store.atomic(() => {
      store.drop("deliveryWatch", key);
      for (const row of store.all<Pending>("agentPending"))
        if (row.watch === key) store.drop("agentPending", row.key);
    });
    return true;
  }
  const info = lstatSync(root);
  const binding = store.get<{ token: string }>("hostInstall", host)?.token;
  if (
    !binding ||
    !hostPolicy(store, host, cfg).documents ||
    !root.startsWith(realpathSync(cwd) + "/") ||
    !root.startsWith(realpathSync(homedir()) + "/") ||
    realpathSync(root) !== root ||
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o022 ||
    !eligibleName(relative(realpathSync(homedir()), root) + ".md") ||
    /(?:^|\/)(?:Library|tmp|Temp|Downloads|private-data|chat-scratch)(?:\/|$)/iu.test(
      relative(realpathSync(homedir()), root),
    )
  )
    return false;
  const grant = access(store, "agents.documents", pathScopes(store, "agents.documents", root));
  if (!grant.sync || grant.private) return false;
  store.put<Watch>("deliveryWatch", key, {
    root,
    key,
    binding,
    host,
    policy: documentPolicy(cfg, "agent"),
    version: grant.version,
    since: store.now(),
    identity: keyOf(info.dev, info.ino, info.birthtimeMs),
    baseline: readdirSync(root).map((name) => keyOf(name)),
  });
  return true;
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
      (!link.claim || this.claimValid(link.claim, link.object)) &&
      (link.version ?? 0) === readPolicy(this.store).version &&
      access(this.store, link.kind === "agent" ? "agents.documents" : "dingtalk.attachments")
        .sync &&
      row.target === this.target &&
      documentAuto(cfg, link.kind) &&
      link.policy === documentPolicy(cfg, link.kind) &&
      (link.kind === "agent" || validDws(this.archive, cfg, row))
    );
  }
  private claimValid(claim: Claim, object: string) {
    try {
      currentClaim(this.store, this.config(), claim);
      const live = inspect(manifest(claim.root, this.home, this.store), claim.alias, true);
      return this.store.get<{ hash: string }>("agentLatest", object)?.hash === digest(live.bytes!);
    } catch {
      return false;
    }
  }
  check(job: Job) {
    if (!this.store.get("originalBinding", job.source)) return;
    this.liveCheck.getStore()?.();
    this.archive.jobs.check(job);
    const binding = this.store.require<Binding>("originalBinding", job.source);
    if (
      binding.kind === "agent" &&
      this.store.get<{ hash: string }>("agentLatest", binding.object)?.hash !==
        (this.store.get<{ original: string }>("projection", job.key)?.original ?? job.payload)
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
  private folders(config: PctxConfig) {
    const store = this.store;
    for (const watch of store.all<Watch>("deliveryWatch"))
      try {
        if (
          !hostAllowed(store, config, { ...watch, alias: "", hash: "", stamp: "", due: 0 }) ||
          watch.policy !== documentPolicy(config, "agent")
        )
          continue;
        const { root, host, binding } = watch;
        const info = lstatSync(root);
        if (
          realpathSync(root) !== root ||
          info.mode & 0o022 ||
          watch.identity !== keyOf(info.dev, info.ino, info.birthtimeMs)
        )
          continue;
        let captured = 0;
        for (const alias of readdirSync(root)) {
          if (!eligibleName(alias) || watch.baseline.includes(keyOf(alias))) continue;
          const path = resolve(root, alias);
          const stats = lstatSync(path);
          if (
            !stats.isFile() ||
            stats.nlink !== 1 ||
            stats.uid !== process.getuid?.() ||
            stats.birthtimeMs <= watch.since ||
            stats.mtimeMs <= watch.since
          )
            continue;
          const key = keyOf(root, alias);
          const stamp = inspect(manifest(root, this.home, store), alias, false).stamp;
          if (store.get<string>("watchStamp", key) === stamp || store.get("agentPending", key))
            continue;
          store.atomic(() => {
            if (!store.get("deliveryWatch", watch.key)) return;
            if (recordDocument(store, config, this.home, root, alias, false, host, binding)) {
              store.put("watchStamp", key, stamp);
              store.put("agentPending", key, {
                ...store.require<Pending>("agentPending", key),
                watch: watch.key,
              });
            }
          });
          if (++captured >= 10) break;
        }
      } catch {
        continue;
      }
  }
  private discover(config: PctxConfig) {
    const store = this.store;
    const now = store.now();
    const policy = documentPolicy(config, "agent");
    const generation = keyOf(
      policy,
      readPolicy(store).version,
      store.all("hostInstall"),
      store.all("hostPolicy"),
    );
    const since = store.get<number>("orcaSince", generation);
    if (since === undefined) {
      store.put("orcaSince", generation, now);
      return;
    }
    try {
      for (const claim of claims(
        store,
        config,
        Math.max(
          since,
          now - 600000,
          config.documents?.agentSince ?? config.documents?.since ?? now,
        ),
      )) {
        const { root, alias, host, binding, version } = claim;
        const key = keyOf("orca", claim.upload);
        if (store.get("agentLatest", key)) continue;
        let snapshot;
        try {
          snapshot = inspect(manifest(root, this.home, store), alias, true);
        } catch {
          store.put("documentSkip", key, { reason: "invalid_document" });
          continue;
        }
        const hash = digest(snapshot.bytes!);
        store.atomic(() => {
          if (store.get("agentLatest", key)) return;
          const members = store.get<Record<string, string>>("deliveryGroup", claim.group) ?? {};
          store.put("deliveryGroup", claim.group, { ...members, [key]: hash });
          store.put("agentLatest", key, { hash, policy, group: claim.group });
          store.put<Pending>("agentPending", key, {
            root,
            alias,
            host,
            binding,
            version,
            claim,
            key,
            stamp: snapshot.stamp,
            hash,
            policy,
            due: now,
          });
        });
      }
    } catch {
      /* Missing local Orca or incompatible schema. */
    }
  }
  async drain() {
    if (isCaptureDisabledByEnv()) return;
    // Missed hooks cannot prove authorship. Check metadata only until the next declaration.
    const config = this.config();
    if (documentAuto(config, "agent") && this.ready()) {
      this.folders(config);
      this.discover(config);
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
          if (row.claim) currentClaim(this.store, cfg, row.claim);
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
            claim: row.claim,
            parents: row.claim
              ? claimParents(this.store, row.claim)
              : pathScopes(this.store, "agents.documents", resolve(row.root, row.alias)),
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
    const projected = structured.includes(extension);
    const payload = projected ? Buffer.from(body) : bytes;
    const hash = digest(payload);
    if (
      (projected || [".md", ".txt"].includes(extension)) &&
      this.store.get("generatedKnowledge", digest(payload.toString().trim()))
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
      const revision = registry.revise(
        source,
        hash,
        undefined,
        undefined,
        projected ? digest(bytes) : undefined,
      );
      const key = keyOf(source, revision.version, "original", hash);
      const evidence = this.store.put<Evidence>("evidence", key, {
        key,
        source,
        version: revision.version,
        epoch: revision.epoch,
        hash,
        span: [0, payload.length],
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
      if (projected)
        this.store.put("projection", row.key, { source, original: digest(bytes), extension });
      this.store.put("originalExt", row.key, projected ? ".txt" : extension);
      return row;
    });
    if (job.state === "done") return;
    this.features.set(job.key, { text: feature, until: this.store.now() + 900000 });
    await this.liveCheck.run(check, () =>
      gateway.send(job.key, () => {
        check();
        return payload;
      }),
    );
    if (this.store.require<Job>("job", job.key).state === "pending") await gateway.poll(job.key);
    const source = link.kind === "agent" ? "agents.documents" : "dingtalk.attachments";
    const parents = [...(link.parents ?? []), decision.row.id];
    const limits = access(this.store, source, parents);
    if (decision.row.result === "ordinary" && decision.valid() && limits.dream !== "off")
      referenceIndex(
        this.store,
        this.store.require<Job>("job", job.key),
        body,
        source,
        limits.generation,
        "default",
        parents,
      );
  }
}
