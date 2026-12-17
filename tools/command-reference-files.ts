import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const commandHeader =
  "> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.";
export const knowledgeHeader =
  "> Generated from the same schema as `--introspect`. Do not edit by hand.";
export const knowledgeIndexHeader =
  "> Generated from the same command schema as `--introspect`. Do not edit by hand.";

export function commandDirectory(skillsDirectory: string, skillName: string): string {
  return join(skillsDirectory, skillName, "references", "commands");
}

// Check the title-adjacent banner, not arbitrary examples further down the page.
// Preflight all owners before the first cleanup so a misplaced guide cannot be lost.
export function checkedCommandFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.name.toLowerCase().endsWith(".md")) continue;
    const path = join(directory, entry.name);
    const banner = entry.isFile() ? readFileSync(path, "utf8").split(/\r?\n/, 3)[2] : undefined;
    if (banner !== commandHeader && banner !== knowledgeHeader && banner !== knowledgeIndexHeader) {
      throw new Error(
        `Refusing to overwrite unrecognized Markdown at ${path}. Move handwritten documentation to references/guides/.`,
      );
    }
    files.push(path);
  }
  return files;
}
