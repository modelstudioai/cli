import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  REACH_PUSH_LIMIT,
  REACH_T2_LIMIT,
  claimReachTouch,
  computeCapabilityDelta,
  digestCatalog,
  pickFirstRunEntries,
  pickNextStepEntries,
  capabilityIdForCommandPath,
  readCapabilitySnapshot,
  validateCapabilityCatalog,
  writeCapabilitySnapshot,
  type CapabilityCatalog,
  type CapabilityEntry,
} from "../src/index.ts";
import { withIsolatedHome } from "./helpers/isolation.ts";

function entry(overrides: Partial<CapabilityEntry> & { id: string }): CapabilityEntry {
  return {
    name: { "en-US": `Name ${overrides.id}`, "zh-CN": `名称 ${overrides.id}` },
    summary: { "en-US": `Summary ${overrides.id}`, "zh-CN": `用途 ${overrides.id}` },
    commandPath: overrides.id,
    argTemplate: "--demo <value>",
    ...overrides,
  };
}

function catalog(overrides: Partial<CapabilityCatalog> = {}): CapabilityCatalog {
  return {
    version: overrides.version ?? "1.0.0",
    entries: overrides.entries ?? [entry({ id: "alpha" }), entry({ id: "beta" })],
  };
}

test("一次触达机会只能领取一次", async () => {
  await withIsolatedHome(async () => {
    expect(claimReachTouch("t1", "install")).toBe(true);
    expect(claimReachTouch("t1", "install")).toBe(false);
  });
});

test("T2 按能力类型分别记账，同类重复静默", async () => {
  await withIsolatedHome(async () => {
    expect(claimReachTouch("used", "image-generate")).toBe(true);
    expect(claimReachTouch("used", "image-generate")).toBe(false);
    expect(claimReachTouch("used", "video-generate")).toBe(true);
  });
});

test("T3 按目标版本去重，不同版本各自一次", async () => {
  await withIsolatedHome(async () => {
    expect(claimReachTouch("given", "2.12.0")).toBe(true);
    expect(claimReachTouch("given", "2.12.0")).toBe(false);
    expect(claimReachTouch("given", "2.13.0")).toBe(true);
  });
});

test("遥测开关不影响触达账本", async () => {
  await withIsolatedHome(async () => {
    process.env.DO_NOT_TRACK = "1";
    try {
      expect(claimReachTouch("t1", "install")).toBe(true);
      expect(claimReachTouch("t1", "install")).toBe(false);
    } finally {
      delete process.env.DO_NOT_TRACK;
    }
  });
});

test("账本落在配置目录内，随 BAILIAN_CONFIG_DIR 一起隔离", async () => {
  await withIsolatedHome(async (_home, configDir) => {
    claimReachTouch("used", "alpha");
    const reachDir = join(configDir, "capability-reach");
    expect(existsSync(reachDir)).toBe(true);
    expect(readdirSync(join(reachDir, "used")).length).toBe(1);
    const record = JSON.parse(
      readFileSync(join(reachDir, "used", readdirSync(join(reachDir, "used"))[0]!), "utf8"),
    ) as {
      kind: string;
      value: string;
    };
    expect(record).toMatchObject({ kind: "used", value: "alpha" });
  });
});

test("增量只认新增与带说明的用途变化", () => {
  const previous = catalog({
    entries: [entry({ id: "alpha" }), entry({ id: "gamma" })],
  });
  const current = catalog({
    version: "1.1.0",
    entries: [
      // Renamed and re-entryed, but the purpose is unchanged → not a capability change.
      entry({ id: "alpha", name: { "en-US": "Renamed", "zh-CN": "改名了" } }),
      entry({
        id: "beta",
        summary: { "en-US": "New purpose", "zh-CN": "新用途" },
        changeNote: { "en-US": "Now covers video", "zh-CN": "现在覆盖视频" },
      }),
      // gamma was removed (deprecated) → it never enters the delta and is never suggested.
    ],
  });

  const delta = computeCapabilityDelta(current, digestCatalog(previous));
  expect(delta).not.toBeNull();
  expect(delta?.fromVersion).toBe("1.0.0");
  expect(delta?.toVersion).toBe("1.1.0");
  expect(delta?.items).toEqual([
    { id: "beta", kind: "added", note: { "en-US": "Now covers video", "zh-CN": "现在覆盖视频" } },
  ]);
});

test("用途变了但没写变化说明时保持静默", () => {
  const previous = catalog();
  const current = catalog({
    version: "1.1.0",
    entries: [
      entry({ id: "alpha", summary: { "en-US": "Different", "zh-CN": "不一样了" } }),
      entry({ id: "beta" }),
    ],
  });
  expect(computeCapabilityDelta(current, digestCatalog(previous))).toBeNull();
});

test("同版本或无可信旧快照时不产生增量", () => {
  const same = catalog();
  expect(computeCapabilityDelta(same, digestCatalog(same))).toBeNull();
  expect(computeCapabilityDelta(catalog({ version: "1.1.0" }), undefined)).toBeNull();
});

test("首次安装概览按推荐位取，不超过红线", () => {
  const ranked = catalog({
    entries: [
      entry({ id: "plain" }),
      entry({ id: "third", t1Rank: 3 }),
      entry({ id: "first", t1Rank: 1 }),
      entry({ id: "second", t1Rank: 2 }),
    ],
  });
  expect(pickFirstRunEntries(ranked).map((item) => item.id)).toEqual(["first", "second", "third"]);
  expect(pickFirstRunEntries(ranked).length).toBeLessThanOrEqual(REACH_PUSH_LIMIT);
});

test("下一步建议只挑其他条目，且上限是建议而非配额", () => {
  const many = catalog({
    entries: Array.from({ length: 8 }, (_, index) => entry({ id: `cap-${index}` })),
  });
  const next = pickNextStepEntries(many, "cap-0");
  expect(next).toHaveLength(REACH_T2_LIMIT);
  expect(next.map((item) => item.id)).toEqual(["cap-1", "cap-2", "cap-3"]);

  const onlyFocus = catalog({ entries: [entry({ id: "solo" })] });
  expect(pickNextStepEntries(onlyFocus, "solo")).toEqual([]);
});

test("命令路径映射到条目标识，多余空白不影响", () => {
  const mapped = catalog({
    entries: [entry({ id: "image-generate", commandPath: "image generate" })],
  });
  expect(capabilityIdForCommandPath(mapped, "image generate")).toBe("image-generate");
  expect(capabilityIdForCommandPath(mapped, "  image   generate ")).toBe("image-generate");
  expect(capabilityIdForCommandPath(mapped, "image edit")).toBeUndefined();
});

test("快照读写：缺失或坏文件都不伪造历史", async () => {
  await withIsolatedHome(async () => {
    expect(readCapabilitySnapshot()).toBeUndefined();
    writeCapabilitySnapshot(digestCatalog(catalog()));
    expect(readCapabilitySnapshot()).toMatchObject({ version: "1.0.0" });
  });
});

test("清单自检挡住重复 id、未知命令与 T1 条数", () => {
  const known = [
    { path: "alpha", requiredFlags: [] },
    { path: "beta", requiredFlags: [] },
  ];
  const broken = catalog({
    entries: [entry({ id: "alpha", t1Rank: 1 }), entry({ id: "alpha", t1Rank: 1 })],
  });
  const issues = validateCapabilityCatalog(broken, known);
  expect(issues.map((issue) => issue.code)).toContain("duplicate-id");
  expect(issues.map((issue) => issue.code)).toContain("first-run-rank-duplicate");
  expect(issues.map((issue) => issue.code)).toContain("first-run-count");

  const unknownPath = catalog({ entries: [entry({ id: "alpha", commandPath: "nope missing" })] });
  expect(validateCapabilityCatalog(unknownPath, known).map((issue) => issue.code)).toContain(
    "unknown-command-path",
  );

  expect(validateCapabilityCatalog(catalog(), known).map((issue) => issue.code)).toContain(
    "first-run-count",
  );
});

test("自检挡住跑不通的入口、凭证 flag、高风险直改与重复占用命令前缀", () => {
  const surface = [
    { path: "alpha", requiredFlags: ["name", "strategy"] },
    { path: "beta", requiredFlags: ["api-key"] },
    { path: "gamma", requiredFlags: [], riskLevel: "high" as const },
    { path: "alpha sub", requiredFlags: [] },
  ];
  const missingFlags = catalog({ entries: [entry({ id: "alpha", commandPath: "alpha" })] });
  expect(validateCapabilityCatalog(missingFlags, surface).map((issue) => issue.code)).toContain(
    "entry-not-executable",
  );

  const secretEntry = catalog({
    entries: [entry({ id: "beta", commandPath: "beta", argTemplate: "--api-key <key>" })],
  });
  expect(validateCapabilityCatalog(secretEntry, surface).map((issue) => issue.code)).toContain(
    "credential-in-entry",
  );
  // Pointing at --help is the accepted escape hatch: these commands have no safely copyable line.
  const helpEntry = catalog({
    entries: [entry({ id: "beta", commandPath: "beta", argTemplate: "--help" })],
  });
  // --help is the accepted escape hatch: only the first-run rules may still complain.
  expect(
    validateCapabilityCatalog(helpEntry, surface)
      .map((issue) => issue.code)
      .filter((code) => !code.startsWith("first-run")),
  ).toEqual([]);

  const risky = catalog({ entries: [entry({ id: "gamma", commandPath: "gamma" })] });
  expect(validateCapabilityCatalog(risky, surface).map((issue) => issue.code)).toContain(
    "risk-preview-missing",
  );

  const contested = catalog({
    entries: [
      entry({ id: "alpha", commandPath: "alpha" }),
      entry({ id: "other", commandPath: "alpha" }),
    ],
  });
  expect(validateCapabilityCatalog(contested, surface).map((issue) => issue.code)).toContain(
    "ambiguous-command-path",
  );
});

test("组前缀让同一能力的任何子命令都算同一次首用", () => {
  const grouped = catalog({
    entries: [
      entry({ id: "finetune-sft", commandPath: "finetune", argTemplate: "" }),
      entry({ id: "finetune-rl", commandPath: "finetune rl run", matchPrefixes: ["finetune rl"] }),
    ],
  });
  // The more specific prefix wins: the rl group belongs to reinforcement learning, the rest to SFT.
  expect(capabilityIdForCommandPath(grouped, "finetune rl get")).toBe("finetune-rl");
  expect(capabilityIdForCommandPath(grouped, "finetune rl watch")).toBe("finetune-rl");
  expect(capabilityIdForCommandPath(grouped, "finetune list")).toBe("finetune-sft");
  expect(capabilityIdForCommandPath(grouped, "finetune")).toBe("finetune-sft");
  expect(capabilityIdForCommandPath(grouped, "deploy text create")).toBeUndefined();
});
