import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";
import { versionedSkills } from "../packages/cli/src/versioned-skills.ts";
import cliPackage from "../packages/cli/package.json" with { type: "json" };

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skills = join(root, "skills");
const names = readdirSync(skills, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name.startsWith("bailian-"))
  .map((entry) => entry.name);

function localLinks(file: string): string[] {
  return [...readFileSync(file, "utf8").matchAll(/\]\(([^)]+)\)/g)]
    .map((match) => match[1].split("#")[0])
    .filter((link) => link && !/^[a-z]+:/i.test(link))
    .map((link) => resolve(dirname(file), link));
}

test.each(names)(
  "%s links directly to command manuals and guides with valid relative paths",
  (name) => {
    const directory = join(skills, name);
    const entry = join(directory, "SKILL.md");
    const links = localLinks(entry);
    const files = readdirSync(directory, { recursive: true, encoding: "utf8" });
    expect(files).not.toContain("reference");
    for (const relative of files.filter(
      (file) => file.toLowerCase().endsWith(".md") && !/^README(?:\.[\w-]+)?\.md$/.test(file),
    )) {
      const path = join(directory, relative);
      if (path !== entry) {
        expect(relative.replaceAll("\\", "/")).toMatch(
          /^references\/(commands|guides)\/[^/]+\.md$/,
        );
        expect(links, entry).toContain(path);
      }
      for (const target of localLinks(path)) {
        expect(existsSync(target), path + " -> " + target).toBe(true);
      }
    }
  },
);

test("formatting, commit and release cover command groups without collecting guides", () => {
  const hook = readFileSync(join(root, ".vite-hooks/pre-commit"), "utf8");
  const release = readFileSync(join(root, "tools/release/check.mjs"), "utf8");
  for (const script of [hook, release, cliPackage.scripts["generate:reference"]]) {
    expect(script).toContain("skills/bailian-*/references/commands");
    expect(script).not.toContain("references/guides");
  }
  for (const script of [hook, release]) {
    expect(script).toContain("skills/bailian-*/SKILL.md");
  }
});

test("the CLI and the protocol compare exactly the skills released with the CLI", () => {
  // release-automation.test.mjs also checks SKILL_MANIFESTS against these files.
  const releaseSkills = names.filter((name) => existsSync(join(skills, name, "SKILL.md"))).sort();
  expect([...versionedSkills].sort()).toEqual(releaseSkills);
  const protocol = join(skills, "bailian-protocol");
  const guide = readFileSync(join(protocol, "references/guides/versioning.md"), "utf8");
  const scope = guide.split("## Versioned skills")[1]?.split("\n## ")[0] ?? "";
  const listed = [...scope.matchAll(/`(bailian-[a-z0-9-]+)`/g)].map((match) => match[1]);
  expect(listed.sort()).toEqual(releaseSkills);
  expect(guide).toContain("SKILL_VERSION_BEHIND");
  expect(guide).not.toContain("all `bailian-*` skills share the same version");
});
