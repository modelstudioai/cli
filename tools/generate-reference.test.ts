import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { writeReference } from "./generate-reference.ts";
import { knowledgeReferenceSchemas } from "./generate-knowledge-reference.ts";
import { renderKnowledgeReference } from "./knowledge-reference-renderer.ts";

const generatedStub =
  "# Old group\n\n> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.";

test("the full generator migrates knowledge ownership and uses the introspection renderer for both products", async () => {
  const directory = await mkdtemp(join(tmpdir(), "skill-reference-routing-"));
  try {
    const hub = join(directory, "bailian-cli", "references", "commands");
    await mkdir(hub, { recursive: true });
    await writeFile(join(hub, "knowledge.md"), generatedStub);
    await writeFile(join(hub, "asset.txt"), "preserve");
    writeReference(directory);
    expect(await readdir(hub)).not.toContain("knowledge.md");
    expect(await readFile(join(hub, "asset.txt"), "utf8")).toBe("preserve");
    const index = await readFile(join(hub, "index.md"), "utf8");
    expect(index).not.toContain("knowledge.md");
    expect(index).toContain("`DASHSCOPE_API_KEY` and `DASHSCOPE_BASE_URL`");
    expect(index).toContain("bl auth login --api-key <key> --base-url <url>");
    expect(index).toContain("sk-sp-");
    const knowledge = join(directory, "bailian-knowledge", "references", "commands");
    expect((await readdir(knowledge)).sort()).toEqual(["index.md", "knowledge.md", "kscli.md"]);
    const schemas = knowledgeReferenceSchemas();
    expect(await readFile(join(knowledge, "knowledge.md"), "utf8")).toBe(
      renderKnowledgeReference(schemas.bl),
    );
    expect(await readFile(join(knowledge, "kscli.md"), "utf8")).toBe(
      renderKnowledgeReference(schemas.kscli),
    );
    expect(await readFile(join(hub, "config.md"), "utf8")).toContain("bl config");
    const firstIndex = await readFile(join(knowledge, "index.md"), "utf8");
    writeReference(directory);
    expect(await readFile(join(knowledge, "index.md"), "utf8")).toBe(firstIndex);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("usage and billing own model usage, billing and benefits while plan usage stays in the hub", async () => {
  const directory = await mkdtemp(join(tmpdir(), "skill-usage-routing-"));
  try {
    const hub = join(directory, "bailian-cli", "references", "commands");
    const domain = join(directory, "bailian-usage-and-billing", "references", "commands");
    await mkdir(hub, { recursive: true });
    await writeFile(join(hub, "billing.md"), generatedStub);
    writeReference(directory);
    const hubIndex = await readFile(join(hub, "index.md"), "utf8");
    expect(hubIndex).not.toContain("`bl usage trend`");
    expect(await readdir(hub)).not.toContain("billing.md");
    expect(await readdir(hub)).not.toContain("benefit.md");
    expect((await readdir(domain)).sort()).toEqual([
      "benefit.md",
      "billing.md",
      "index.md",
      "usage.md",
    ]);
    const domainIndex = await readFile(join(domain, "index.md"), "utf8");
    const hubUsage = await readFile(join(hub, "usage.md"), "utf8");
    const modelUsage = await readFile(join(domain, "usage.md"), "utf8");
    for (const plan of ["token-plan", "coding-plan"]) {
      expect(hubUsage).toContain(`### \`bl usage ${plan}\``);
      expect(domainIndex).not.toContain(`\`bl usage ${plan}\``);
    }
    for (const name of [
      "overview",
      "trend",
      "models",
      "breakdown",
      "dimensions",
      "stats",
      "free",
      "freetier",
      "summary",
    ]) {
      expect(modelUsage).toContain(`### \`bl usage ${name}\``);
      expect(hubUsage).not.toContain(`### \`bl usage ${name}\``);
    }
    expect(domainIndex).toContain("`bl billing trend`");
    expect(domainIndex).toContain("`bl benefit free-tier free-quota-only`");
    expect(hubIndex).not.toContain("`bl monitor quota list`");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([
  ["bailian-usage-and-billing", "billing.md"],
  ["bailian-usage-and-billing", "BILLING.MD"],
  ["bailian-opd", "notes.md"],
])("preflight protects %s/%s before changing any command pages", async (name, filename) => {
  const directory = await mkdtemp(join(tmpdir(), "skill-reference-protection-"));
  try {
    const hub = join(directory, "bailian-cli", "references", "commands");
    const references = join(directory, name, "references");
    const manual = join(references, "commands", filename);
    const guide = join(references, "guides", "billing.md");
    for (const folder of [hub, join(references, "commands"), join(references, "guides")]) {
      await mkdir(folder, { recursive: true });
    }
    await writeFile(join(hub, "obsolete.md"), generatedStub);
    await writeFile(manual, "# Handwritten");
    await writeFile(guide, "Keep this guide");
    expect(() => writeReference(directory)).toThrow(filename);
    expect(await readFile(manual, "utf8")).toBe("# Handwritten");
    expect(await readdir(hub)).toEqual(["obsolete.md"]);
    await rm(manual);
    await writeFile(join(references, "commands", "orphan.md"), generatedStub);
    writeReference(directory);
    expect(await readdir(hub)).not.toContain("obsolete.md");
    expect(await readdir(join(references, "commands"))).not.toContain("orphan.md");
    expect(await readFile(guide, "utf8")).toBe("Keep this guide");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("move domain manuals out of the hub and retain only subscription usage there", async () => {
  const directory = await mkdtemp(join(tmpdir(), "skill-domain-routing-"));
  try {
    const commandsDir = (skill: string) => join(directory, skill, "references", "commands");
    const hub = commandsDir("bailian-cli");
    const owners = {
      "bailian-eval": ["eval"],
      "bailian-ops": ["monitor", "doctor", "ticket"],
      "bailian-finetune": ["cmodel"],
    };
    await mkdir(hub, { recursive: true });
    for (const group of Object.values(owners).flat()) {
      await writeFile(join(hub, `${group}.md`), generatedStub);
    }
    writeReference(directory);
    const hubIndex = await readFile(join(hub, "index.md"), "utf8");
    for (const [skill, groups] of Object.entries(owners)) {
      for (const group of groups) {
        const file = group + ".md";
        expect(await readdir(hub)).not.toContain(file);
        expect(hubIndex).not.toContain("](" + file + ")");
        expect(await readFile(join(commandsDir(skill), "index.md"), "utf8")).toContain(
          "](" + file + ")",
        );
        expect(await readFile(join(commandsDir(skill), file), "utf8")).toContain("bl " + group);
      }
    }
    expect(hubIndex).toContain("`bl usage coding-plan`");
    expect(hubIndex).toContain("`bl token-plan harness-quota`");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
