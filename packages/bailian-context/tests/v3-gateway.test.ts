import { expect, it } from "vitest";
import { mkdirSync, writeFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./v3-fixture.ts";
import { Delivery, hostEvent, Vault } from "../src/v3/delivery.ts";
import { digest } from "../src/v3/store.ts";
import { Gateway, type Remote } from "../src/v3/gateway.ts";
import type { Job } from "../src/v3/jobs.ts";

function setup() {
  const env = fixture();
  const { grant, registry, home, jobs } = env;
  const root = join(home, "managed");
  mkdirSync(root);
  const delivery = new Delivery(registry, {
    grant,
    root,
    extensions: [".md"],
    exclude: [],
    contextRoot: join(home, "v3"),
    maxBytes: 1024,
  });
  const file = (alias: string, text: string) => writeFileSync(join(root, alias), text);
  const keys = new Map<string, Buffer>();
  const vault = new Vault(registry, {
    get: (key) => keys.get(key),
    put: (key, data) => keys.set(key, data),
    remove: (key) => keys.delete(key),
  });
  const calls: string[] = [];
  const remote: Remote = {
    async submit(action, _payload, job) {
      calls.push(action);
      return [job.key];
    },
    async event() {
      return { state: "SUCCEEDED", nodes: ["node"] };
    },
    async file(key) {
      return {
        file: key,
        probe: key,
        job: "COMPLETED",
        document: "FINISH",
        parse: "PARSE_SUCCESS",
      };
    },
    async remove() {
      return true;
    },
  };
  const gateway = new Gateway(jobs, remote);
  return { ...env, gateway, remote, calls, vault, keys, delivery, root, file };
}
it("01 host capabilities, no automatic capture, offline declarations only", () => {
  for (const host of ["codex", "claude", "agy", "orca", "desktop", "cursor"] as const) {
    for (const event of ["startup", "resume"] as const)
      expect(hostEvent(host, event, true, true).inject).toBe(
        ["codex", "claude", "agy"].includes(host),
      );
    expect(hostEvent(host, "prompt", true, true).inject).toBe(false);
    expect(hostEvent(host, "stop", false, true).wakeDream).toBe(false);
    expect(hostEvent(host, "bootstrap", false, false).inject).toBe(true);
  }
  const { file, delivery, store, root } = setup();
  for (const name of ["one", "two", "secret"]) file(name + ".md", name);
  delivery.declare("one", "one.md");
  delivery.declare("two", "two.md");
  expect(() => delivery.declare("secret", "secret.md", { derived: true })).toThrow();
  symlinkSync(join(root, "secret.md"), join(root, "link.md"));
  expect(() => delivery.declare("link", "link.md")).toThrow();
  expect(store.all("delivery")).toHaveLength(2);
  expect(store.all("job")).toHaveLength(0);
});
it("03 debounce, paired rename, stale approval, failed parse and late version", async () => {
  const { file, delivery, registry, clock, jobs, grant, gateway, root, remote, store } = setup();
  const edit = (text: string, alias = "one.md", ended = true) => {
    file(alias, text);
    return delivery.declare("doc", alias, { taskEnded: ended, final: true }).source;
  };
  const source = edit("one");
  const approve = (text: string) => {
    const revision = delivery.evaluate(source)!;
    const evidence = registry.evidence(revision, text, "file");
    return {
      revision,
      key: jobs.approve("knowledge", [evidence], revision.hash, "owner", grant.until).key,
    };
  };
  const first = approve("one");
  await gateway.send(first.key, () => delivery.read(first.revision));
  await gateway.poll(first.key);
  edit("two", "one.md", false);
  clock.now += 180000;
  edit("three", "one.md", false);
  renameSync(join(root, "one.md"), join(root, "moved.md"));
  delivery.move(source, "moved.md");
  clock.now += 299999;
  expect(delivery.evaluate(source)).toBeUndefined();
  clock.now++;
  const third = approve("three");
  edit("four", "moved.md");
  expect(() => registry.current(third.revision)).toThrow();
  const fourth = approve("four");
  expect(jobs.claim(third.key)).toBeUndefined();
  await gateway.send(fourth.key, () => delivery.read(fourth.revision));
  const original = remote.file.bind(remote);
  remote.file = async (key) => ({ ...(await original(key)), parse: "PARSE_FAILED" });
  expect(await gateway.poll(fourth.key)).toBe("failed");
  edit("five", "moved.md");
  const fifth = approve("five");
  await gateway.send(fifth.key, () => delivery.read(fifth.revision));
  remote.file = async (key) => ({ ...(await original(key)), probe: "other" });
  await gateway.poll(fifth.key);
  expect(registry.check(source, []).active).toBe(first.revision.version);
  remote.file = original;
  await gateway.poll(fifth.key);
  expect(
    jobs.finish(store.require<Job>("job", fourth.key), {
      file: "late",
      ids: ["late"],
      state: "done",
    }),
  ).toBe(false);
  expect(registry.check(source, []).active).toBe(fifth.revision.version);
});
it("04 divergent parent goes to review, outside move locks access", () => {
  const { file, delivery, registry, store } = setup();
  file("doc.md", "one");
  const { source } = delivery.declare("doc", "doc.md", { taskEnded: true, final: true });
  const first = delivery.evaluate(source)!;
  registry.revise(source, digest("two"), "east", first.version);
  expect(registry.revise(source, digest("other"), "west", first.version).fork).toBe(true);
  expect(store.all("review")).toHaveLength(1);
  expect(() => delivery.move(source, "../outside.md")).toThrow();
  expect(() => registry.check(source, ["read"])).toThrow();
});
it("11 multiple events, empty extraction, unrecorded, failed document and unknown submission", async () => {
  const { seed, remote, jobs, grant, gateway, store, calls } = setup();
  for (const state of ["empty", "unrecorded", "unknown", "failed"]) {
    const { evidence } = seed(state);
    const payload = Buffer.from(JSON.stringify([state]));
    const job = jobs.approve(
      state === "failed" ? "knowledge" : "messages",
      [evidence],
      digest(payload),
      "owner",
      grant.until,
    );
    remote.submit = async () => {
      calls.push(state);
      if (state === "unknown") throw Error();
      return state === "failed" ? ["file"] : ["one", "two"];
    };
    remote.event = async (event) => ({
      state: event === "two" && state === "unrecorded" ? "UNRECORDED" : "SUCCEEDED",
      nodes: [],
    });
    remote.file = async () => ({
      parse: "PARSE_SUCCESS",
      file: "file",
      job: "COMPLETED",
      document: "FAILED",
    });
    await gateway.send(job.key, () => payload);
    await gateway.poll(job.key);
    await gateway.send(job.key, () => payload);
    expect(store.require<Job>("job", job.key).state).toBe(state);
  }
  expect(calls).toHaveLength(4);
});
it("12 filtered fusion degrades, references recheck tombstones", async () => {
  const { registry, seed, gateway, jobs, grant } = setup();
  const { source, evidence } = seed("rule");
  const job = jobs.approve("knowledge", [evidence], evidence.hash, "owner", grant.until);
  await gateway.send(job.key, () => Buffer.from("rule"));
  await gateway.poll(job.key);
  const hit = { kind: "knowledge" as const, remote: job.key, text: "rule" };
  const result = await gateway.search(
    [hit],
    [
      { source, query: async () => [hit, hit] },
      {
        source,
        query: async () => {
          throw Error();
        },
      },
    ],
  );
  expect(result.degraded).toBe(true);
  expect(result.hits).toHaveLength(1);
  registry.revoke(source, true);
  expect(() => gateway.expand(job.key, job.key)).toThrow();
  expect(() => seed("rule")).toThrow("deleted");
  expect((await gateway.search([hit], [])).hits).toHaveLength(0);
});
it("13 encrypted snapshot has a hard deadline independent of unknown receipt", async () => {
  const { seed, clock, vault, store, keys, home, remote, jobs, gateway, grant } = setup();
  const { revision, evidence } = seed("sensitive");
  const key = vault.save(revision, Buffer.from("sensitive"), "snapshot", clock.now + 100);
  expect(JSON.stringify(store.all("copy"))).not.toContain("sensitive");
  expect(() => vault.read(key, "cache")).toThrow();
  const other = new (store.constructor as typeof import("../src/v3/store.ts").Catalog)(
    home,
    "local",
    "another",
  );
  expect(other.get("copy", key)).toBeUndefined();
  other.close();
  remote.submit = async () => {
    throw Error();
  };
  const job = jobs.approve("knowledge", [evidence], revision.hash, "owner", grant.until);
  await gateway.send(job.key, () => vault.read(key, "snapshot"));
  clock.now += 100;
  vault.sweep();
  expect(keys.size).toBe(0);
  expect(store.require<Job>("job", job.key).state).toBe("unknown");
});
it("14 TTL independent of publish, offline, revoke, retry cleanup", async () => {
  const { clock, grant, registry, remote, vault, store, gateway, jobs } = setup();
  const { source } = registry.register("dws", "doc", { ...grant, onlineOnly: true });
  const revision = registry.revise(source, digest("text"));
  const evidence = registry.evidence(revision, "text", "one");
  const key = vault.save(revision, Buffer.from("text"), "cache", clock.now + 100);
  const job = jobs.approve("knowledge", [evidence], revision.hash, "owner", grant.until);
  await gateway.send(job.key, () => Buffer.from("text"));
  await gateway.poll(job.key);
  clock.online = false;
  expect(() => vault.read(key, "cache")).toThrow();
  clock.online = true;
  clock.now += 101;
  vault.sweep();
  expect(gateway.expand(job.key, job.key)).toBeTruthy();
  registry.revoke(source);
  remote.remove = async () => false;
  await gateway.cleanup();
  expect(store.all("ref")).toHaveLength(1);
  expect(() => gateway.expand(job.key, job.key)).toThrow();
  remote.remove = async () => true;
  await gateway.cleanup();
  expect(store.all("ref")).toHaveLength(0);
});
it("20 overlapping claims, empty result and rollback never repeat extraction or direct write", async () => {
  const { grant, seed, jobs, calls, gateway, remote, open } = setup();
  const { evidence } = seed("memory");
  const bytes = Buffer.from(JSON.stringify(["memory"]));
  const submit = () => jobs.approve("messages", [evidence], digest(bytes), "owner", grant.until);
  remote.event = async () => ({ state: "SUCCEEDED", nodes: [] });
  await Promise.all([1, 2, 3].map(() => gateway.send(submit().key, () => bytes)));
  await gateway.poll(submit().key);
  expect(calls).toEqual(["messages"]);
  expect(() =>
    open().jobs.approve("custom", [evidence], evidence.hash, "owner", grant.until),
  ).toThrow("already_reserved");
});
it("03 conditional rollback rechecks the live old file and never retires the restored version", async () => {
  const { grant, seed, gateway, jobs, clock, registry } = setup();
  async function publish(value: string) {
    const { source, evidence } = seed("manual", value);
    const job = jobs.approve("knowledge", [evidence], digest(value), "review", grant.until);
    await gateway.send(job.key, () => Buffer.from(value));
    await gateway.poll(job.key);
    return { source, key: job.key };
  }
  const first = await publish("one");
  const next = await publish("two");
  await expect(gateway.rollback(first.key, 2, async () => false)).rejects.toThrow();
  expect(registry.check(first.source, []).active).toBe(2);
  await gateway.rollback(first.key, 2, async () => true);
  clock.now += 86400001;
  await gateway.cleanup();
  expect(gateway.expand(first.key, first.key).version).toBe(1);
  expect(() => gateway.expand(next.key, next.key)).toThrow();
});
it("11/14 late Memory node after withdrawal is invisible but retained for removal", async () => {
  const { seed, registry, jobs, gateway, grant, remote, store } = setup();
  const { source, evidence } = seed("text");
  const bytes = Buffer.from(JSON.stringify(["text"]));
  const job = jobs.approve("messages", [evidence], digest(bytes), "owner", grant.until);
  await gateway.send(job.key, () => bytes);
  registry.revoke(source, true);
  remote.event = async () => ({ state: "SUCCEEDED", nodes: ["late"] });
  expect(await gateway.poll(job.key)).toBe("obsolete");
  expect(() => gateway.expand(job.key, "late")).toThrow();
  let removals = 0;
  remote.remove = async (key) => {
    expect(key).toBe("late");
    removals++;
    return true;
  };
  await gateway.cleanup();
  expect(store.all("ref")).toHaveLength(0);
  expect(removals).toBe(1);
});
