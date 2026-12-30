import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";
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

test("all task skills link to the shared authentication guidance", () => {
  const heading = "鉴权失败时的首次回复";
  const protocol = readFileSync(join(skills, "bailian-protocol/SKILL.md"), "utf8");
  expect(protocol.split(/\r?\n/)).toContain(`## ${heading}`);
  for (const name of names) {
    if (name === "bailian-protocol") continue;
    const entry = readFileSync(join(skills, name, "SKILL.md"), "utf8");
    expect(entry, name).toContain(`](../bailian-protocol/SKILL.md#${heading})`);
  }
});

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
      const contents = readFileSync(path, "utf8");
      for (const [, manual, anchor] of contents.matchAll(
        /\]\(([^)#]*commands\/[^)#]+\.md)#(bl-[^)]+)\)/g,
      )) {
        const target = resolve(dirname(path), manual);
        const headings = [...readFileSync(target, "utf8").matchAll(/^### `(bl [^`]+)`$/gm)];
        expect(
          headings.map((match) => match[1].replaceAll(" ", "-")),
          path + " -> " + manual,
        ).toContain(anchor);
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

test("route from product sections to domain skills and on-demand task guides", () => {
  const hub = readFileSync(join(skills, "bailian-cli/SKILL.md"), "utf8");
  const routes = hub.split("## When to use which command\n")[1].split(/^## /m)[0];
  const sections = routes.split(/^### /m).slice(1);
  expect(sections.map((section) => section.split("\n")[0])).toEqual([
    "模型调用",
    "模型训练与部署",
    "Agent 基础设施",
    "平台管理与工具",
    "CLI 工具",
  ]);
  expect(sections[0]).toContain("references/guides/pdf-parsing.md");
  expect(sections[0]).toContain("references/guides/structured-output.md");
  expect(sections[1]).toContain("bailian-eval");
  expect(sections[1]).toContain("bailian-finetune");
  expect(sections[3]).toContain("bailian-ops");
  expect(sections[3]).toContain("bailian-usage-and-billing");
  expect(sections[4]).toMatch(/doctor.*bailian-ops/i);
});
