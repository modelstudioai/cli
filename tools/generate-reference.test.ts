import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { writeReference } from "./generate-reference.ts";
import { knowledgeReferenceSchemas } from "./generate-knowledge-reference.ts";
import { renderKnowledgeReference } from "./knowledge-reference-renderer.ts";

test("the full generator migrates knowledge ownership and uses the introspection renderer for both products", async () => {
  const directory = await mkdtemp(join(tmpdir(), "skill-reference-routing-"));
  try {
    const hub = join(directory, "bailian-cli", "reference");
    await mkdir(hub, { recursive: true });
    await writeFile(join(hub, "knowledge.md"), "stale hub reference");
    await writeFile(join(hub, "asset.txt"), "preserve");
    writeReference(directory);
    expect(await readdir(hub)).not.toContain("knowledge.md");
    expect(await readFile(join(hub, "asset.txt"), "utf8")).toBe("preserve");
    expect(await readFile(join(hub, "index.md"), "utf8")).not.toContain("knowledge.md");
    const knowledge = join(directory, "bailian-knowledge", "reference");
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
    const hub = join(directory, "bailian-cli", "reference");
    const domain = join(directory, "bailian-usage-and-billing", "reference");
    await mkdir(hub, { recursive: true });
    await writeFile(join(hub, "billing.md"), "previous owner");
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
    expect(hubIndex).toContain("`bl quota list`");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
