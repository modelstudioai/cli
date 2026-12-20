import { it, expect } from "vitest";
import { fixture } from "./v3-fixture.ts";
import type { Job } from "../src/v3/jobs.ts";
it("02 two writers reserve one version, retain a distinct object and fence late acknowledgements", () => {
  const { jobs, seed, open, clock, grant, store } = fixture();
  const peer = open();
  const make = (evidence: ReturnType<typeof seed>["evidence"]) =>
    jobs.approve("knowledge", [evidence], evidence.hash, "reviewer", grant.until);
  const first = make(seed("first", "title").evidence);
  expect(make(peer.seed("first", "title").evidence).key).toBe(first.key);
  expect(make(seed("second", "title").evidence).key).not.toBe(first.key);
  const lease = jobs.claim(first.key)!;
  expect(peer.jobs.claim(first.key)).toBeUndefined();
  clock.now += 60001;
  const current = peer.jobs.claim(first.key)!;
  expect(() => jobs.begin(lease)).toThrow("lost_lease");
  peer.jobs.begin(current);
  clock.now += 60001;
  expect(open().jobs.claim(first.key)).toBeUndefined();
  expect(store.require<Job>("job", first.key).state).toBe("unknown");
  expect(jobs.finish(lease, { ids: ["late"], state: "done", file: "obsolete" })).toBe(false);
  expect(store.all("receipt")).toHaveLength(1);
});
it("09 persists four delays, Retry-After and isolates a denied domain until one probe succeeds", () => {
  const { seed, grant, clock, jobs, open } = fixture();
  const enqueue = (name: string, action: "segment" | "knowledge" = "segment") => {
    const { evidence } = seed(name);
    return jobs.approve(action, [evidence], evidence.hash, "reviewer", grant.until).key;
  };
  const key = enqueue("one");
  for (const minutes of [1, 5, 15, 60]) {
    const lease = jobs.claim(key)!;
    const result = jobs.fail(lease, "temporary", clock.now + 90000);
    expect(result.due - clock.now).toBe(Math.max(minutes * 60000, 90000));
    clock.now = result.due - 1;
    expect(open().jobs.claim(key)).toBeUndefined();
    clock.now++;
  }
  expect(jobs.fail(jobs.claim(key)!, "temporary").state).toBe("hold");
  const denied = enqueue("denied"),
    next = enqueue("next");
  jobs.fail(jobs.claim(denied)!, "denied");
  expect(open().jobs.claim(next)).toBeUndefined();
  expect(jobs.claim(enqueue("other", "knowledge"))).toBeTruthy();
  jobs.releaseProbe(denied);
  expect(jobs.claim(next)).toBeUndefined();
  jobs.finish(jobs.claim(denied)!, { ids: [], state: "done" });
  expect(jobs.claim(next)).toBeTruthy();
});
