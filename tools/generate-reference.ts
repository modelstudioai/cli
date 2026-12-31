/**
 * Generator: reads the bl product command map (`packages/cli/src/commands.ts`) and writes
 * per-skill reference trees:
 *   - `skills/<skill>/references/commands/index.md` — skill-scoped quick index + global flags
 *   - `skills/<skill>/references/commands/<group>.md` — per top-level command group details
 *
 * Group ownership defaults to `GROUP_OWNER_SKILL`. Individual exceptions live in `ownerSkillForCommand`.
 * Unmapped groups fall back to `bailian-cli` (hub) so new commands never block generation.
 *
 * Committed to git; consumed by bailian-* Agent Skills (`bl skill init`).
 *
 * Run: pnpm --filter bailian-cli run generate:reference
 * Also run via `pnpm run sync:skill-assets` or the repo pre-commit hook.
 * Uses tsx and reads workspace packages from source
 */
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONSOLE_AUTH_FLAGS,
  GLOBAL_FLAGS,
  MODEL_AUTH_FLAGS,
  OPENAPI_AUTH_FLAGS,
  credentialFlagDefs,
  renderCommandText,
  type AnyCommand,
  type AuthRequirement,
  type FlagDef,
  type FlagsDef,
  type LocalizedText,
} from "../packages/core/src/index.ts";
import { commands } from "../packages/cli/src/commands.ts";
import { confirmationFlagDefs } from "../packages/runtime/src/confirm.ts";
import { checkedCommandFiles, commandDirectory, commandHeader } from "./command-reference-files.ts";
import { writeKnowledgeReferences } from "./generate-knowledge-reference.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = join(__dirname, "../skills");

/** Default owner when a top-level group is not listed in GROUP_OWNER_SKILL. */
const DEFAULT_OWNER_SKILL = "bailian-cli";

/**
 * Top-level command group → owning skill.
 * When adding a new top-level `bl <group>`, either add it here or accept the hub fallback.
 */
const GROUP_OWNER_SKILL: Readonly<Record<string, string>> = {
  eval: "bailian-eval",
  monitor: "bailian-ops",
  doctor: "bailian-ops",
  ticket: "bailian-ops",
  cmodel: "bailian-finetune",
  usage: "bailian-usage-and-billing",
  billing: "bailian-usage-and-billing",
  benefit: "bailian-usage-and-billing",
  // bailian-gen — media generation / A/V understanding
  image: "bailian-gen",
  video: "bailian-gen",
  music: "bailian-gen",
  speech: "bailian-gen",
  omni: "bailian-gen",
  vision: "bailian-gen",
  task: "bailian-gen",
  // bailian-finetune — training pipeline
  dataset: "bailian-finetune",
  finetune: "bailian-finetune",
  deploy: "bailian-finetune",
  // bailian-managed-agent — agents.yaml IaC
  "managed-agent": "bailian-managed-agent",
  // bailian-sandbox — Sandbox control-plane lifecycle
  sandbox: "bailian-sandbox",
  // bailian-memory — personal memory and explicit Memory resource operations
  memory: "bailian-memory",
  knowledge: "bailian-knowledge",
  // bailian-cli (hub) — application / flow-agent control plane
  "flow-agent": "bailian-cli",
  // everything else → bailian-cli (hub)
};

const GENERATED_BANNER =
  commandHeader + "\n> Regenerate: `pnpm --filter bailian-cli run generate:reference`.";

/**
 * Optional agent-facing notice injected at the top of a group's reference file.
 * Link to task guides owned by this skill or explain a required hand-off.
 */
const GROUP_AGENT_NOTICE: Readonly<Record<string, string>> = {
  text: "[PDF input](../guides/pdf-parsing.md) · [Structured output](../guides/structured-output.md) · [Batch Chat](../guides/batch-inference.md) · [Intent detection](../guides/intent-detection.md)",
  parsex: "[Choose PDF input or ParseX](../guides/pdf-parsing.md)",
  decision: "[Classification and decision models](../guides/structured-output.md)",
  batch: "[File batch or synchronous Chat](../guides/batch-inference.md)",
  "flow-agent": "[Apps and workflow drafts](../guides/workflow-canvas.md)",
  "token-plan": "[Token Plan offers, usage, seats and agent setup](../guides/token-plan.md)",
  eval: "[Evaluation workflow](../guides/evaluation-workflow.md) · [Graders](../guides/custom-grader.md) · [Reports](../guides/report-comparison.md) · [Annotation](../guides/human-annotation.md)",
  monitor:
    "[Errors](../guides/error-diagnosis.md) · [Latency](../guides/latency-analysis.md) · " +
    "[Rate limits](../guides/rate-limit-troubleshooting.md) · [Trace a request](../guides/trace-analysis.md) · " +
    "[Alert management](../guides/alert-management.md)",
  doctor:
    "[Diagnosis](../guides/error-diagnosis.md) · [Support handoff](../guides/ticket-workflow.md)",
  ticket: "[Ticket workflow](../guides/ticket-workflow.md)",
  search:
    "> **Agent routing (mandatory):** Before running any `bl search *` command, " +
    "Read skill `bailian-web-search` if installed and follow its routing " +
    "(default `bl search web` = model mode for every identity, including Token Plan; " +
    "the WebSearch MCP service requires explicit `--mode mcp` and a regular DashScope key; " +
    "eligible MCP failures → fall back to model mode once). " +
    "Do **not** route Token Plan keys to `bl search web --mode mcp` — they cannot " +
    "authorize Bailian MCP search. If that skill is missing, run `bl skill init` or fall back to " +
    "`bl search web --help` / `bl text chat --help` after checking `bl config show --output json`.",
};

const AUTH_LABELS = {
  apiKey: "API Key",
  console: "Console",
  openapi: "AK/SK",
  none: "No Auth",
} satisfies Record<AuthRequirement, string>;

function authLabel(command: AnyCommand): string {
  if (command.useOpenApiWhen) return "Console or OpenAPI by mode";
  if (command.requiresOpenApi) return "API Key + OpenAPI for live queries";
  return command.requiresApiKey ? "API Key when required by source" : AUTH_LABELS[command.auth];
}

function escCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ").trim();
}

/** Skill references are English artifacts; localized CLI text keeps English here. */
function referenceText(text: LocalizedText): string {
  return renderCommandText(typeof text === "string" ? text : text["en-US"], "bl");
}

function topLevel(path: string): string {
  return path.split(" ")[0]!;
}

/** maxTokens → max-tokens. Flags are keyed by camelCase flag name. */
function camelToKebab(str: string): string {
  return str.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** "--max-tokens <count>" for a value flag, "--quiet" for a switch. */
function flagDisplay(key: string, def: FlagDef): string {
  const flag = `--${camelToKebab(key)}`;
  if (def.type === "switch") return flag;
  const hint = def.choices ? `<${def.choices.join("|")}>` : def.valueHint;
  return `${flag} ${hint}`;
}

function flagType(def: FlagDef): string {
  return def.type;
}

function formatFlagsTable(flags: FlagsDef | undefined): string {
  const entries = Object.entries(flags ?? {});
  if (!entries.length) return "_No command-specific flags._\n";
  const rows = entries.map(([key, def]) => {
    const req = def.type !== "switch" && def.required ? "yes" : "no";
    return `| \`${escCell(flagDisplay(key, def))}\` | ${escCell(flagType(def))} | ${req} | ${escCell(referenceText(def.description))} |`;
  });
  return [
    "| Flag | Type | Required | Description |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

function formatExamples(
  path: string,
  exampleArgs: LocalizedText[] | undefined,
  highRisk: boolean,
): string {
  if (!exampleArgs?.length) return "_No examples._\n";
  // Commands store argument-only examples; prepend `bl <path>` for the reference.
  return (
    exampleArgs
      .map((example) => {
        const text = referenceText(example);
        const line = text.startsWith("#") ? text : `bl ${path}${text ? ` ${text}` : ""}`;
        const confirmationComment =
          highRisk && /(?:^|\s)--yes(?:\s|$)/.test(text)
            ? ["# Only after explicit user confirmation:"]
            : [];
        return ["```bash", ...confirmationComment, line, "```"].join("\n");
      })
      .join("\n\n") + "\n"
  );
}

function formatNotes(notes: LocalizedText[] | undefined): string {
  if (!notes?.length) return "";
  return notes.map((note) => `- ${referenceText(note)}`).join("\n") + "\n";
}

function commandSection(path: string, cmd: AnyCommand): string {
  const lines: string[] = [];
  lines.push(`### \`bl ${path}\``, "");
  lines.push(`| Field | Value |`, `| --- | --- |`);
  lines.push(`| **Name** | \`${escCell(path)}\` |`);
  lines.push(`| **Description** | ${escCell(referenceText(cmd.description))} |`);
  lines.push(`| **Authentication** | ${authLabel(cmd)} |`);
  // Commands store argument-only usage; the `bl <path>` prefix is added here.
  const usage = `bl ${path}${cmd.usageArgs ? ` ${cmd.usageArgs}` : ""}`;
  lines.push(`| **Usage** | \`${escCell(usage)}\` |`);
  if (cmd.risk !== undefined) {
    lines.push(`| **Risk** | \`${cmd.risk.level}\` |`);
    lines.push(`| **Risk message** | ${escCell(referenceText(cmd.risk.message))} |`);
  }
  lines.push("");

  if (cmd.risk !== undefined) {
    lines.push(
      '> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, ' +
        "stop and ask for explicit user confirmation of the same action and scope.",
      "",
    );
  }

  // 与命令 help 的 Flags 区一致:自有 + 该命令可见的凭证域 flag。
  lines.push("#### Flags", "");
  lines.push(
    formatFlagsTable({
      ...cmd.flags,
      ...confirmationFlagDefs(cmd),
      ...credentialFlagDefs(cmd),
    }),
  );

  if (cmd.hiddenGlobalFlags?.length) {
    lines.push(
      "",
      `Not accepted by this command (global flags it opts out of): ${cmd.hiddenGlobalFlags
        .map(
          (key) => `\`--${key.replace(/[A-Z]/g, (character) => `-${character.toLowerCase()}`)}\``,
        )
        .join(", ")}.`,
    );
  }

  if (cmd.notes?.length) {
    lines.push("#### Notes", "");
    lines.push(formatNotes(cmd.notes));
  }

  lines.push("#### Examples", "");
  lines.push(formatExamples(path, cmd.exampleArgs, cmd.risk !== undefined));

  return lines.join("\n");
}

function groupByTopLevel(entries: [string, AnyCommand][]): Map<string, [string, AnyCommand][]> {
  const groups = new Map<string, [string, AnyCommand][]>();
  for (const entry of entries) {
    const key = topLevel(entry[0]);
    const list = groups.get(key) ?? [];
    list.push(entry);
    groups.set(key, list);
  }
  for (const list of groups.values()) {
    list.sort(([a], [b]) => a.localeCompare(b));
  }
  return groups;
}

function ownerSkillForCommand(path: string): string {
  // Subscription quotas share the usage prefix but still belong to the hub.
  if (path === "usage token-plan" || path === "usage coding-plan") return DEFAULT_OWNER_SKILL;
  return GROUP_OWNER_SKILL[topLevel(path)] ?? DEFAULT_OWNER_SKILL;
}

function buildGroupFile(group: string, groupEntries: [string, AnyCommand][]): string {
  const agentNotice = GROUP_AGENT_NOTICE[group];
  const lines: string[] = [
    `# \`bl ${group}\` commands`,
    "",
    GENERATED_BANNER,
    "",
    ...(agentNotice ? [agentNotice, ""] : []),
    `Index: [index.md](index.md)`,
    "",
    "## Commands in this group",
    "",
    "| Command | Authentication | Description |",
    "| --- | --- | --- |",
  ];

  for (const [path, cmd] of groupEntries) {
    lines.push(
      `| \`bl ${path}\` | ${authLabel(cmd)} | ${escCell(referenceText(cmd.description))} |`,
    );
  }

  lines.push("", "## Command details", "");
  for (const [path, cmd] of groupEntries) {
    lines.push(commandSection(path, cmd));
  }

  return lines.join("\n");
}

function buildIndex(
  skillName: string,
  entries: [string, AnyCommand][],
  groups: Map<string, [string, AnyCommand][]>,
): string {
  const lines: string[] = [
    `# \`${skillName}\` command reference`,
    "",
    GENERATED_BANNER,
    "",
    "Command **details** are in sibling `<group>.md` files in this directory.",
    "This index only covers groups owned by this skill. Other `bl` groups live in sibling bailian-* skills.",
    "Use this index for the skill-scoped quick index and global flags.",
    "",
    "## Quick index",
    "",
    "| Command | Authentication | Description | Detail |",
    "| --- | --- | --- | --- |",
  ];

  for (const [path, cmd] of entries) {
    const group = topLevel(path);
    lines.push(
      `| \`bl ${path}\` | ${authLabel(cmd)} | ${escCell(referenceText(cmd.description))} | [${group}.md](${group}.md) |`,
    );
  }

  lines.push("", "## By group", "", "| Group | Commands | Reference |", "| --- | --- | --- |");

  const sortedGroups = [...groups.keys()].sort((a, b) => a.localeCompare(b));
  for (const group of sortedGroups) {
    const groupEntries = groups.get(group)!;
    const names = groupEntries.map(([path]) => path.slice(group.length).trim() || "(root)");
    lines.push(
      `| \`${group}\` | ${names.map((n) => `\`${n}\``).join(", ")} | [${group}.md](${group}.md) |`,
    );
  }

  lines.push(
    "",
    "## Global flags",
    "",
    "Available on every command (in addition to command-specific flags):",
    "",
    formatFlagsTable(GLOBAL_FLAGS),
    "",
    "A few commands opt out of specific global flags; the command's own reference lists them under its flags table.",
    "",
    "## Model auth flags",
    "",
    "Available on model-domain commands (API-key auth); also listed per command below:",
    "",
    formatFlagsTable(MODEL_AUTH_FLAGS),
    "",
    "## Console auth flags",
    "",
    "Available on console-domain commands (console login auth); also listed per command below:",
    "",
    formatFlagsTable(CONSOLE_AUTH_FLAGS),
    "",
    "## OpenAPI auth flags",
    "",
    "Available on OpenAPI-domain commands (AK/SK auth); also listed per command below:",
    "",
    formatFlagsTable(OPENAPI_AUTH_FLAGS),
    "",
    "## Notes",
    "",
    "- Use this index to locate commands. Before giving command-specific steps, read the linked command-group reference for its authentication requirements, flags, notes, and examples; the index is not a substitute for that reference.",
    "- For first interactive Console or OpenAPI use, prefer `bl auth login --oauth` (Console session + OpenAPI STS). Credentials do not imply full business permissions.",
    "- Console commands (`flow-agent list`, `benefit free-tier`, `console call`) need console credentials: preferred `bl auth login --oauth`; compatible `bl auth login --console`.",
    "- Most API commands use `DASHSCOPE_API_KEY` or `bl auth login --api-key`. Token Plan subscription API Keys are for model consumption, not Token Plan management.",
    "- For OpenAPI commands, prefer `bl auth login --oauth` (STS). Alternatives include `bl auth login --open-api` / `BAILIAN_ACCESS_KEY_*` / `ALIBABA_CLOUD_ACCESS_KEY_*` (include Security Token for STS).",
    "- Output defaults vary by command and may depend on whether stdout is a terminal. For scripts, set `--output json` explicitly where supported. Check `DASHSCOPE_OUTPUT` and config for overrides.",
    "",
  );

  return lines.join("\n");
}

function writeSkillReference(
  skillName: string,
  skillGroups: Map<string, [string, AnyCommand][]>,
  skillsDirectory: string,
): { groupCount: number; commandCount: number } {
  const refDir = commandDirectory(skillsDirectory, skillName);
  mkdirSync(refDir, { recursive: true });

  if (skillName === "bailian-knowledge") {
    writeKnowledgeReferences(refDir);
    return {
      groupCount: skillGroups.size,
      commandCount: [...skillGroups.values()].reduce((count, entries) => count + entries.length, 0),
    };
  }

  const entries: [string, AnyCommand][] = [];
  for (const group of [...skillGroups.keys()].sort((a, b) => a.localeCompare(b))) {
    const groupEntries = skillGroups.get(group)!;
    entries.push(...groupEntries);
    writeFileSync(join(refDir, `${group}.md`), buildGroupFile(group, groupEntries), "utf-8");
  }
  entries.sort(([a], [b]) => a.localeCompare(b));

  writeFileSync(join(refDir, "index.md"), buildIndex(skillName, entries, skillGroups), "utf-8");

  return { groupCount: skillGroups.size, commandCount: entries.length };
}

export function writeReference(skillsDirectory: string = SKILLS_DIR): void {
  const entries = Object.entries(commands).sort(([a], [b]) => a.localeCompare(b));
  const bySkill = new Map<string, [string, AnyCommand][]>();
  for (const entry of entries) {
    const skillName = ownerSkillForCommand(entry[0]);
    const owned = bySkill.get(skillName) ?? [];
    owned.push(entry);
    bySkill.set(skillName, owned);
  }

  // Include former owners and skills without commands. The hook covers them too.
  const skillNames = new Set(bySkill.keys());
  if (existsSync(skillsDirectory)) {
    for (const entry of readdirSync(skillsDirectory, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith("bailian-")) skillNames.add(entry.name);
    }
  }
  // Finish every check before deleting anything. Only delete the files we checked.
  const previousFiles = [...skillNames].flatMap((name) =>
    checkedCommandFiles(commandDirectory(skillsDirectory, name)),
  );
  for (const path of previousFiles) rmSync(path);

  const summaries: string[] = [];
  for (const skillName of [...bySkill.keys()].sort((a, b) => a.localeCompare(b))) {
    const result = writeSkillReference(
      skillName,
      groupByTopLevel(bySkill.get(skillName)!),
      skillsDirectory,
    );
    summaries.push(`${skillName}: ${result.groupCount} groups / ${result.commandCount} commands`);
  }

  console.log(`Wrote skill references:\n  - ${summaries.join("\n  - ")}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeReference();
}
