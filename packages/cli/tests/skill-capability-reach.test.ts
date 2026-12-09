import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";
import { capabilityCatalog } from "../src/capabilities/catalog.ts";

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const protocolSkill = join(repositoryRoot, "skills/bailian-protocol/SKILL.md");
const reachContract = join(repositoryRoot, "skills/bailian-protocol/assets/reach.md");

function read(path: string): string {
  return readFileSync(path, "utf8");
}

test("protocol skill 在 Setup & auth 与 Color output 之间声明 Capability reach", () => {
  const markdown = read(protocolSkill);
  const setup = markdown.indexOf("## Setup & auth");
  const reach = markdown.indexOf("## Capability reach");
  const color = markdown.indexOf("## Color output");
  expect(setup).toBeGreaterThan(-1);
  expect(reach).toBeGreaterThan(-1);
  expect(color).toBeGreaterThan(-1);
  expect(reach).toBeGreaterThan(setup);
  expect(reach).toBeLessThan(color);
  expect(markdown).toContain("assets/reach.md");
});

test("触达契约带齐硬规则", () => {
  const markdown = read(reachContract);
  expect(existsSync(reachContract)).toBe(true);
  // Read source: offline, only through the local read entry, silent skip on failure.
  expect(markdown).toMatch(/offline/i);
  expect(markdown).toMatch(/skip reach silently/i);
  expect(markdown).toMatch(/never guess/i);
  // Triggers and dedup belong to the CLI; the host keeps no ledger of its own.
  expect(markdown).toMatch(/CLI owns trigger facts and dedup/i);
  expect(markdown).toMatch(/Do not keep your own ledger/i);
  expect(markdown).toMatch(/once per machine per type/i);
  // Lay-out discipline and tiers.
  expect(markdown).toMatch(/≤5/);
  expect(markdown).toMatch(/not a quota/i);
  expect(markdown).toMatch(/Other entries only/i);
  expect(markdown).toMatch(/Tier \(hard, T3 only\)/i);
  // A suggestion is not an authorization.
  expect(markdown).toMatch(
    /never run a recommended command|A suggestion is \*\*not\*\* an authorization/i,
  );
});

test("触达契约不写死命令语法，也不复制清单内容", () => {
  const markdown = read(reachContract);
  // The contract only says "discover the read entry from help / schema"; it never fixes a concrete command name.
  expect(markdown).not.toMatch(/bl capability (list|updates)/);
  // List data lives only in the CLI package; any entry id appearing in the contract would be a copy.
  for (const entry of capabilityCatalog.entries) {
    expect(markdown).not.toContain(`\`${entry.id}\``);
  }
});

test("每个业务 skill 都引用共享协议的触达规则", () => {
  const businessSkills = readdirSync(join(repositoryRoot, "skills"), { withFileTypes: true })
    .filter((directory) => directory.isDirectory() && directory.name.startsWith("bailian-"))
    .map((directory) => directory.name);

  expect(businessSkills.length).toBeGreaterThan(5);
  for (const skillName of businessSkills) {
    const markdown = read(join(repositoryRoot, "skills", skillName, "SKILL.md"));
    // The reference lives in the shared protocol: domain skills point at the rules instead of copying them.
    expect(markdown, `skill ${skillName} 必须引用 bailian-protocol`).toContain("bailian-protocol");
    const referencesReach = /Capability reach/i.test(markdown) || /能力触达/i.test(markdown);
    expect(referencesReach, `skill ${skillName} 缺少能力触达引用`).toBe(true);
  }
});
