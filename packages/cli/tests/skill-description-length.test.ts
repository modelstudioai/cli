import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateSkillDir } from "bailian-cli-core";
import { expect, test } from "vite-plus/test";

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const skillsRoot = join(repositoryRoot, "skills");
const MAX_DESCRIPTION_LENGTH = 1024;

test("every shipped SKILL.md description fits the Agent Skills 1024-character limit", () => {
  const skillNames = readdirSync(skillsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  expect(skillNames).toEqual(expect.arrayContaining(["bailian-cli", "bailian-finetune"]));

  for (const skillName of skillNames) {
    const { description } = validateSkillDir(join(skillsRoot, skillName), skillName);
    expect(
      description.length,
      `${skillName} description has ${description.length} characters`,
    ).toBeLessThanOrEqual(MAX_DESCRIPTION_LENGTH);
  }
});
