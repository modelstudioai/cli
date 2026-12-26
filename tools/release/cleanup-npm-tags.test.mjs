import { ALL_PACKAGES } from "./lib/packages.mjs";
import { describe, expect, test } from "vite-plus/test";
import { cleanupNpmTags, parseCleanupInputs } from "./cleanup-npm-tags.mjs";

const onlyCli = {
  CLEANUP_CORE: "false",
  CLEANUP_RUNTIME: "false",
  CLEANUP_COMMANDS: "false",
  CLEANUP_KSCLI: "false",
  CLEANUP_PCTX: "false",
  CLEANUP_DSH: "false",
};

describe("npm tag cleanup", () => {
  test("defaults to previewing all seven packages and accepts mixed tag separators", () => {
    expect(parseCleanupInputs({ CLEANUP_TAGS: "skill, harness\nknowledge skill" })).toEqual({
      packages: [
        "bailian-cli",
        "bailian-cli-core",
        "bailian-cli-runtime",
        "bailian-cli-commands",
        "knowledge-studio-cli",
        "bailian-context",
        "bailian-kb-dsh",
      ],
      tags: ["skill", "harness", "knowledge"],
      dryRun: true,
    });
  });

  test("explicit false package selections limit an actual run to bailian-cli", () => {
    expect(
      parseCleanupInputs({ ...onlyCli, CLEANUP_TAGS: "release-test", CLEANUP_DRY_RUN: "false" }),
    ).toEqual({ packages: ["bailian-cli"], tags: ["release-test"], dryRun: false });
  });

  test.each(["", "latest", "skill latest", "--registry=evil", "skill;echo", "*", "1.2.3"])(
    "rejects unsafe or empty tag input %j before requests",
    (tags) => {
      expect(() => parseCleanupInputs({ CLEANUP_TAGS: tags })).toThrow();
    },
  );

  test("rejects no selected package and malformed booleans", () => {
    expect(() =>
      parseCleanupInputs({ ...onlyCli, CLEANUP_CLI: "false", CLEANUP_TAGS: "skill" }),
    ).toThrow(/package/i);
    expect(() => parseCleanupInputs({ CLEANUP_TAGS: "skill", CLEANUP_DRY_RUN: "no" })).toThrow();
  });

  const prepared = {
    GITHUB_ACTIONS: "true",
    RELEASE_ENTRY: "manual",
    CLEANUP_MEMO_DSH: "true",
    CLEANUP_TAGS: "prepared-2.9.0, prepared-2.10.0 prepared-2.9.0",
    CLEANUP_DRY_RUN: "false",
  };

  test("only versioned prepared aliases can be deleted outside maintenance", () => {
    const mixed = { ...prepared, CLEANUP_TAGS: "prepared-2.9.0 beta" };
    expect(() => parseCleanupInputs(mixed)).toThrow(/maintenance/);
    expect(() => parseCleanupInputs({ ...mixed, CLEANUP_TAGS: "prepared-beta" })).toThrow(
      /maintenance/,
    );
    expect(parseCleanupInputs({ ...mixed, RELEASE_ENTRY: "maintenance" }).tags).toHaveLength(2);
    expect(parseCleanupInputs({ ...mixed, CLEANUP_DRY_RUN: "true" }).dryRun).toBe(true);
    expect(() => parseCleanupInputs({ ...prepared, RELEASE_ENTRY: "" })).toThrow();
    expect(() => parseCleanupInputs({ ...prepared, RELEASE_ENTRY: "prepared" })).toThrow();
  });

  test.each([
    "beta.2",
    "prepared-1.0",
    "prepared-02.1.0",
    "prepared-2.0.0-rc.1",
    "prepared-2.0.0 latest",
  ])("does not widen tag syntax for %s", (tags) => {
    expect(() => parseCleanupInputs({ CLEANUP_TAGS: tags })).toThrow();
  });

  function preparedFixture() {
    const { registry, operations } = registryFixture();
    const selection = parseCleanupInputs(prepared);
    for (const { name } of ALL_PACKAGES) {
      registry.set(name, {
        latest: "2.10.0",
        beta: "0.0.0-beta-old",
        "prepared-2.9.0": "2.9.0",
        "prepared-2.10.0": "2.10.0",
      });
    }
    delete registry.get("bailian-cli")["prepared-2.9.0"];
    delete registry.get("bailian-cli")["prepared-2.10.0"];
    return { registry, operations, selection };
  }

  test("previews all eight packages and resumes after a partial failure without repeating deletes", async () => {
    const { registry, operations, selection } = preparedFixture();
    expect(selection.packages.toSorted()).toEqual(ALL_PACKAGES.map(({ name }) => name).toSorted());
    const preview = await cleanupNpmTags({ ...selection, dryRun: true }, operations);
    expect(preview.filter((entry) => entry.status === "preview")).toHaveLength(14);
    expect(preview.filter((entry) => entry.status === "absent")).toHaveLength(2);
    const remove = operations.removeTag;
    let calls = 0;
    operations.removeTag = async (name, tag) => {
      calls++;
      if (calls === 3) throw new Error("permission denied");
      await remove(name, tag);
    };
    await expect(cleanupNpmTags(selection, operations)).rejects.toThrow("permission denied");
    expect(calls).toBe(3);
    const resumed = await cleanupNpmTags(selection, operations);
    expect(resumed.filter((entry) => entry.status === "deleted")).toHaveLength(12);
    expect(calls).toBe(15);
    for (const tags of registry.values())
      expect(tags).toEqual({ latest: "2.10.0", beta: "0.0.0-beta-old" });
  });

  test.each([
    { latest: "2.9.0" },
    { latest: "2.11.0" },
    { latest: "2.10.0-rc.1" },
    { latest: undefined },
    { "prepared-2.9.0": "2.10.0" },
  ])(
    "refuses inconsistent releases before the first write even for a subset: %j",
    async (change) => {
      const { registry, operations, selection } = preparedFixture();
      Object.assign(registry.get("bailian-memo-dsh"), change);
      if ("latest" in change) selection.packages = ["bailian-cli-core"];
      const before = structuredClone(registry);
      await expect(cleanupNpmTags(selection, operations)).rejects.toThrow(/latest|prepared/i);
      expect(registry).toEqual(before);
    },
  );

  test.each([{ latest: "2.9.0" }, { "prepared-2.9.0": "2.10.0" }])(
    "rechecks the target just before deletion: %j",
    async (change) => {
      const { registry, operations, selection } = preparedFixture();
      const read = operations.readTags;
      let reads = 0;
      operations.readTags = async (name) => {
        const tags = await read(name);
        if (name === "bailian-cli-core" && ++reads === 2) Object.assign(tags, change);
        return tags;
      };
      await expect(cleanupNpmTags(selection, operations)).rejects.toThrow(/changed|latest/);
      expect(registry.get("bailian-cli-core")["prepared-2.9.0"]).toBe("2.9.0");
    },
  );

  function registryFixture() {
    const registry = new Map([
      ["bailian-cli", { latest: "2.3.0", skill: "0.0.0-beta-old" }],
      ["bailian-cli-core", { latest: "2.3.0" }],
    ]);
    return {
      registry,
      operations: {
        readTags: async (packageName) => ({ ...registry.get(packageName) }),
        removeTag: async (packageName, tag) => {
          delete registry.get(packageName)[tag];
        },
        report: () => {},
        wait: async () => {},
      },
    };
  }

  test("preview reports present and absent tags without modifying the registry", async () => {
    const { registry, operations } = registryFixture();
    const result = await cleanupNpmTags(
      { packages: ["bailian-cli", "bailian-cli-core"], tags: ["skill"], dryRun: true },
      operations,
    );
    expect(result).toEqual([
      { packageName: "bailian-cli", tag: "skill", version: "0.0.0-beta-old", status: "preview" },
      { packageName: "bailian-cli-core", tag: "skill", version: null, status: "absent" },
    ]);
    expect(registry.get("bailian-cli")).toEqual({ latest: "2.3.0", skill: "0.0.0-beta-old" });
  });

  test("actual cleanup removes only the selected tag and preserves latest", async () => {
    const { registry, operations } = registryFixture();
    const result = await cleanupNpmTags(
      { packages: ["bailian-cli", "bailian-cli-core"], tags: ["skill"], dryRun: false },
      operations,
    );
    expect(result.map((entry) => entry.status)).toEqual(["deleted", "absent"]);
    expect(registry.get("bailian-cli")).toEqual({ latest: "2.3.0" });
    expect(registry.get("bailian-cli-core")).toEqual({ latest: "2.3.0" });
  });

  test("waits for stale registry reads without repeating deletion", async () => {
    const { registry, operations } = registryFixture();
    const originalReadTags = operations.readTags;
    const originalRemoveTag = operations.removeTag;
    const staleTags = { ...registry.get("bailian-cli") };
    let deletionCount = 0;
    let staleReads = 0;
    operations.removeTag = async (packageName, tag) => {
      deletionCount += 1;
      await originalRemoveTag(packageName, tag);
      staleReads = 2;
    };
    operations.readTags = async (packageName) => {
      if (staleReads > 0) {
        staleReads -= 1;
        return { ...staleTags };
      }
      return originalReadTags(packageName);
    };
    const results = await cleanupNpmTags(
      { packages: ["bailian-cli"], tags: ["skill"], dryRun: false },
      operations,
    );
    expect(results[0].status).toBe("deleted");
    expect(deletionCount).toBe(1);
    expect(staleReads).toBe(0);
    expect(registry.get("bailian-cli")).toEqual({ latest: "2.3.0" });
  });

  test("an unreadable package aborts preflight before deleting from any package", async () => {
    const { registry, operations } = registryFixture();
    const readTags = operations.readTags;
    operations.readTags = async (packageName) => {
      if (packageName === "bailian-cli-core") throw new Error("registry unavailable");
      return readTags(packageName);
    };
    await expect(
      cleanupNpmTags(
        { packages: ["bailian-cli", "bailian-cli-core"], tags: ["skill"], dryRun: false },
        operations,
      ),
    ).rejects.toThrow("registry unavailable");
    expect(registry.get("bailian-cli").skill).toBe("0.0.0-beta-old");
  });

  test("failed deletion verification is not reported as success", async () => {
    const { operations } = registryFixture();
    operations.removeTag = async () => {};
    const delays = [];
    operations.wait = async (delay) => {
      delays.push(delay);
    };
    await expect(
      cleanupNpmTags({ packages: ["bailian-cli"], tags: ["skill"], dryRun: false }, operations),
    ).rejects.toThrow(/still exists/i);
    expect(delays).toEqual([1000, 2000, 4000, 8000]);
  });

  test("direct callers cannot bypass latest and package protections", async () => {
    const { registry, operations } = registryFixture();
    await expect(
      cleanupNpmTags({ packages: ["bailian-cli"], tags: ["latest"], dryRun: false }, operations),
    ).rejects.toThrow();
    await expect(
      cleanupNpmTags(
        { packages: ["unrelated-package"], tags: ["skill"], dryRun: false },
        operations,
      ),
    ).rejects.toThrow();
    expect(registry.get("bailian-cli").latest).toBe("2.3.0");
  });
});
