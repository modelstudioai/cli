import {
  openSync,
  closeSync,
  fstatSync,
  readFileSync,
  constants,
  realpathSync,
  lstatSync,
} from "node:fs";
import { resolve, relative, sep, extname, isAbsolute } from "node:path";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { Registry, type Grant, type Source, type Revision } from "./registry.ts";
import { digest, id, keyOf } from "./store.ts";

export type Host = "codex" | "claude" | "agy" | "orca" | "desktop" | "cursor";
export function hostEvent(
  host: Host,
  event: "startup" | "resume" | "prompt" | "stop" | "bootstrap",
  hooks: boolean,
  dream: boolean,
) {
  const hooked = hooks && ["codex", "claude", "agy"].includes(host);
  return {
    inject: event === "bootstrap" || (hooked && ["startup", "resume"].includes(event)),
    wakeDream: hooked && event === "stop" && dream,
    remind: hooked && event === "prompt" && host === "claude",
  };
}
export interface Manifest {
  /** Trusted host bindings. MCP may select an entry, never supply its path or grant. */
  entries?: ReadonlyMap<string, string>;
  root: string;
  extensions: string[];
  maxBytes: number;
  exclude: RegExp[];
  grant: Grant;
  contextRoot: string;
}
interface Pending {
  source: string;
  alias: string;
  identity: string;
  stamp: string;
  due: number;
  final: boolean;
  generation: number;
}
function inside(root: string, path: string) {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
}
export function inspect(manifest: Manifest, alias: string, read: boolean) {
  const root = realpathSync(manifest.root),
    path = resolve(root, alias);
  if (
    !inside(root, path) ||
    inside(resolve(manifest.contextRoot), path) ||
    isAbsolute(alias) ||
    alias
      .split(/[\\/]/)
      .some(
        (name) =>
          !name ||
          name.startsWith(".") ||
          /^(?:node_modules|cache|dist|logs?|tmp|recall|index|secrets?)(?:\.|$)/i.test(name),
      ) ||
    !manifest.extensions.includes(extname(path).toLowerCase()) ||
    manifest.exclude.some((pattern) => pattern.test(alias)) ||
    /(?:~|\.tmp|\.bak|\.pem|\.key|\.log|\.env|credentials|id_rsa)(?:\.|$)/i.test(alias) ||
    realpathSync(path) !== path ||
    !lstatSync(path).isFile()
  )
    throw Error("outside_manifest");
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = fstatSync(file, { bigint: true });
    if (
      !before.isFile() ||
      before.nlink !== 1n ||
      before.size > manifest.maxBytes ||
      before.size === 0n
    )
      throw Error("invalid_file");
    const identity = keyOf(String(before.dev), String(before.ino), String(before.birthtimeNs));
    const stamp = keyOf(identity, String(before.size), String(before.mtimeNs));
    const bytes = read ? readFileSync(file) : undefined;
    const after = fstatSync(file, { bigint: true });
    if (
      before.mtimeNs !== after.mtimeNs ||
      before.size !== after.size ||
      lstatSync(path, { bigint: true }).ino !== before.ino
    )
      throw Error("unstable");
    return { stamp, identity, bytes };
  } finally {
    closeSync(file);
  }
}
export class Delivery {
  constructor(
    readonly registry: Registry,
    readonly manifest: Manifest,
  ) {}
  get store() {
    return this.registry.store;
  }
  declare(
    object: string,
    alias: string,
    options: { taskEnded?: boolean; final?: boolean; derived?: boolean } = {},
  ) {
    if (
      options.derived ||
      !this.manifest.grant.rights.includes("read") ||
      this.manifest.grant.until <= this.store.now()
    )
      throw Error("not_authorized");
    return this.store.atomic(() => {
      const { source } = this.registry.register(
        "agent",
        keyOf(realpathSync(this.manifest.root), object),
        this.manifest.grant,
      );
      this.registry.check(source, ["read", "retain"]);
      const { identity, stamp } = inspect(this.manifest, alias, false);
      const last = this.store.get<Pending>("delivery", source);
      if (last && last.alias !== alias && last.identity !== identity) throw Error("unpaired_move");
      const changed = last?.stamp !== stamp;
      if (changed) this.store.put("dirty", source, true);
      const due =
        options.taskEnded && options.final
          ? this.store.now()
          : changed
            ? this.store.now() + 300000
            : last.due;
      return this.store.put<Pending>("delivery", source, {
        source,
        identity,
        alias,
        stamp,
        due,
        final: !!options.final,
        generation: (last?.generation ?? 0) + Number(changed),
      });
    });
  }
  rescan() {
    if (!this.manifest.entries) return;
    for (const [object, alias] of this.manifest.entries) {
      const binding = keyOf("agent", keyOf(realpathSync(this.manifest.root), object));
      const source = this.store.get<string>("binding", binding);
      if (!source) continue;
      const prior = this.store.get<Pending>("delivery", source);
      if (!prior) continue;
      try {
        const next = this.declare(object, alias, { final: prior.final });
        if (next.due <= this.store.now() && this.store.get("dirty", source)) this.evaluate(source);
      } catch {
        this.store.put("dirty", source, true);
        this.store.put("review", source, { source, reason: "source_unavailable" });
      }
    }
  }
  evaluate(source: string) {
    this.registry.check(source, ["read", "retain"]);
    const item = this.store.require<Pending>("delivery", source);
    if (item.due > this.store.now()) return;
    const snapshot = inspect(this.manifest, item.alias, true);
    if (snapshot.stamp !== item.stamp) throw Error("rescan");
    return this.store.atomic(() => {
      if (this.store.require<Pending>("delivery", source).generation !== item.generation)
        throw Error("rescan");
      const revision = this.registry.revise(source, digest(snapshot.bytes!));
      this.store.drop("dirty", source);
      if (!item.final)
        this.store.put("review", keyOf(source, revision.version), { source, reason: "draft" });
      return revision;
    });
  }
  read(revision: Revision) {
    this.registry.current(revision, ["read", "publish"]);
    const item = this.store.require<Pending>("delivery", revision.source);
    if (!item.final) throw Error("draft");
    const live = inspect(this.manifest, item.alias, true);
    if (live.stamp !== item.stamp || digest(live.bytes!) !== revision.hash) throw Error("rescan");
    return live.bytes!;
  }
  move(source: string, alias: string) {
    const prior = this.store.require<Pending>("delivery", source);
    try {
      this.registry.check(source, ["read"]);
      const next = inspect(this.manifest, alias, false);
      if (next.identity !== prior.identity || next.stamp !== prior.stamp) throw Error("rescan");
      this.store.put("delivery", source, { ...prior, alias });
    } catch (error) {
      this.registry.revoke(source);
      throw error;
    }
  }
}
export interface KeyStore {
  get(key: string): Buffer | undefined;
  put(key: string, secret: Buffer): void;
  remove(key: string): void;
}
interface Copy {
  key: string;
  source: string;
  version: number;
  epoch: number;
  until: number;
  purpose: "cache" | "snapshot";
  iv: string;
  tag: string;
  data: string;
}
export class Vault {
  constructor(
    readonly registry: Registry,
    readonly keys: KeyStore,
  ) {}
  get store() {
    return this.registry.store;
  }
  save(revision: Revision, bytes: Buffer, purpose: Copy["purpose"], until: number) {
    const row = this.registry.current(revision, [
      "read",
      "retain",
      purpose === "cache" ? "cache" : "publish",
    ]);
    if (digest(bytes) !== revision.hash || !Number.isFinite(until) || until <= this.store.now())
      throw Error("bad_snapshot");
    const key = id(),
      secret = randomBytes(32),
      iv = randomBytes(12);
    const meta = {
      key,
      source: row.source,
      version: revision.version,
      epoch: row.epoch,
      until: Math.min(until, row.until),
      purpose,
    };
    const cipher = createCipheriv("aes-256-gcm", secret, iv);
    cipher.setAAD(Buffer.from(keyOf(this.store.scope, meta)));
    const data = Buffer.concat([cipher.update(bytes), cipher.final()]).toString("base64");
    this.keys.put(key, secret);
    try {
      this.store.put("copy", key, {
        ...meta,
        data,
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
      });
    } catch (error) {
      this.keys.remove(key);
      throw error;
    }
    return key;
  }
  read(key: string, use: Copy["purpose"]) {
    const { iv, tag, data, ...meta } = this.store.require<Copy>("copy", key);
    const row = this.registry.check(
      meta.source,
      ["read", use === "cache" ? "cache" : "publish"],
      meta.epoch,
    );
    if (
      meta.purpose !== use ||
      meta.until <= this.store.now() ||
      row.desired !== meta.version ||
      this.store.get("dirty", meta.source)
    )
      throw Error("expired");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.keys.get(key)!,
      Buffer.from(iv, "base64"),
    );
    decipher.setAAD(Buffer.from(keyOf(this.store.scope, meta)));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]);
  }
  remove(key: string) {
    this.keys.remove(key);
    this.store.drop("copy", key);
  }
  sweep() {
    for (const copy of this.store.all<Copy>("copy")) {
      const source = this.store.require<Source>("source", copy.source);
      if (
        source.epoch !== copy.epoch ||
        source.revoked ||
        source.desired !== copy.version ||
        copy.until <= this.store.now()
      ) {
        try {
          this.remove(copy.key);
        } catch {
          this.store.put("cleanup", copy.key, {
            source: copy.source,
            copy: copy.key,
            state: "pending",
          });
        }
      }
    }
  }
}
