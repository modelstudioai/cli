import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";
import { parse } from "yaml";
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

test.each(names)("%s keeps its description within the Agent Skills limit", (name) => {
  const source = readFileSync(join(skills, name, "SKILL.md"), "utf8");
  const frontmatter = parse(source.split(/^---$/m)[1]) as { description: string };
  expect(frontmatter.description.length).toBeLessThanOrEqual(1024);
});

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
