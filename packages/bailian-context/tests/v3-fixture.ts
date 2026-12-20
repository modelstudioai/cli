import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach } from "vitest";
import { Catalog, digest } from "../src/v3/store.ts";
import { Registry, type Grant } from "../src/v3/registry.ts";
import { Jobs } from "../src/v3/jobs.ts";
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
});
export function fixture() {
  const home = mkdtempSync(join(tmpdir(), "test-v3-"));
  const clock = { now: 1_800_000_000_000, online: true };
  const grant: Grant = {
    rights: [
      "read",
      "retain",
      "split",
      "route",
      "synthesis",
      "publish",
      "messages",
      "search",
      "query",
      "cache",
      "custom",
      "delete",
    ],
    target: "test",
    readers: ["owner"],
    until: clock.now + 864000000,
  };
  cleanup.push(() => rmSync(home, { force: true, recursive: true }));
  function open() {
    const store = new Catalog(home, "local", "owner", () => clock.now);
    cleanup.push(() => store.db.isOpen && store.close());
    const registry = new Registry(store, () => clock.online);
    const jobs = new Jobs(registry, () => 0);
    function seed(name: string, text = name) {
      const { source } = registry.register("agent", name, grant);
      const revision = registry.revise(source, digest(text));
      const evidence = registry.evidence(revision, text, "one", undefined, {
        self: "self",
        speaker: "owner",
        subject: "owner",
      });
      return { source, revision, evidence };
    }
    return { store, registry, jobs, seed };
  }
  return { home, clock, grant, open, ...open() };
}
