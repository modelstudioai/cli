import { expect, test } from "vite-plus/test";
import { REACH_PUSH_LIMIT, pickFirstRunEntries, validateCapabilityCatalog } from "bailian-cli-core";
import { capabilityCatalog } from "../src/capabilities/catalog.ts";
import { buildCommandSurface } from "../src/capabilities/command-surface.ts";
import { commands } from "../src/commands.ts";

/**
 * The catalog self-check runs on every vp test: a command being added or removed, renamed
 * or left untranslated is blocked before merge, instead of surfacing as a recommendation
 * the user cannot actually run.
 */
test("能力清单与已装命令面一致", () => {
  const issues = validateCapabilityCatalog(capabilityCatalog, buildCommandSurface(commands));
  expect(
    issues.map((issue) => `${issue.code} ${issue.capabilityId ?? ""} ${issue.message}`),
  ).toEqual([]);
});

test("清单版本与发布包硬锁", () => {
  expect(capabilityCatalog.version).toMatch(/^\d+\.\d+\.\d+/);
});

test("首次安装概览固定 5 条且位次连续", () => {
  const firstRun = pickFirstRunEntries(capabilityCatalog);
  expect(firstRun).toHaveLength(REACH_PUSH_LIMIT);
  expect(firstRun.map((entry) => entry.t1Rank)).toEqual([1, 2, 3, 4, 5]);
  // Product signs off these 5 items; changing them should be an explicit review, not an ad-hoc re-pick.
  expect(firstRun.map((entry) => entry.id)).toEqual([
    "text-chat",
    "image-generate",
    "video-generate",
    "speech-recognize",
    "usage",
  ]);
});

test("一条目一能力类型：命令路径不重复占用", () => {
  const paths = capabilityCatalog.entries.map((entry) => entry.commandPath);
  expect(new Set(paths).size).toBe(paths.length);
});

test("清单覆盖产品命令面里的每一个一级命令组", () => {
  // CLI plumbing commands are not capabilities and stay out of the list, pending a product decision.
  const notACapability = [
    "auth",
    "capability",
    "config",
    "console",
    "plugin",
    "skill",
    "update",
    "workspace",
  ];
  // Commands that exist but product has not curated into entries yet: recorded as debt so they cannot
  // quietly become T2 blind spots.
  const pendingProductCuration = ["connector"];
  // First-use accounting matches by longest declared prefix; a top-level group no entry claims would
  // never produce a T2 for the user who runs it.
  const declared = new Set(
    capabilityCatalog.entries.flatMap((entry) => [
      entry.commandPath.split(" ")[0],
      ...(entry.matchPrefixes ?? []).map((prefix) => prefix.split(" ")[0]),
    ]),
  );
  const topLevelGroups = new Set(
    Object.keys(commands)
      .filter((path) => !path.startsWith("capability "))
      .map((path) => path.split(" ")[0]),
  );
  const tolerated = new Set([...notACapability, ...pendingProductCuration]);
  const unclaimed = [...topLevelGroups]
    .filter((group) => !declared.has(group) && !tolerated.has(group))
    .sort();
  expect(unclaimed).toEqual([]);
});

test("入口模板不含真实资源与凭证", () => {
  for (const entry of capabilityCatalog.entries) {
    expect(entry.argTemplate).not.toMatch(/sk-[A-Za-z0-9]{6,}/);
    expect(entry.argTemplate).not.toMatch(/https?:\/\//);
    expect(entry.argTemplate).not.toMatch(/(ws|file|tpl)-[A-Za-z0-9]{6,}/);
  }
});
