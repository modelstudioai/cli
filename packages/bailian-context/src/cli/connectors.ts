import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ContextError } from "../shared/index.ts";

export type SupportedConnectorAgent = "claude" | "cursor" | "codex" | "desktop";

export interface InstallConnectorOptions {
  agent: SupportedConnectorAgent;
  projectDir: string;
  daemonUrl?: string;
  type?: "skill" | "mcp" | "all";
}

export interface InstallConnectorResult {
  agent: SupportedConnectorAgent;
  writtenFiles: string[];
}

const PCTX_SKILL_MD = `---
name: bailian-context
description: Personal Agent Context (pctx) memory recall and curation workflow. Use at session start to load profile/active context, before complex tasks to recall historical decisions/skills, and after fixing bugs or finalizing decisions to curate memory asynchronously.
---

# Bailian Personal Context (\`pctx\`) Workflow

## 1. Session Bootstrap
At the start of a new task or when personal preferences / recent project context matters:
\`\`\`bash
pctx profile --host claude-code --json
\`\`\`

## 2. Progressive Recall (Before Scanning Whole Repos)
Query compact memories first (Tier 0/1/2, zero-LLM fast path):
\`\`\`bash
pctx query "<concise topic or error symbol>" --mode memories --json
\`\`\`
- Use \`--mode chunks\` or \`--mode hybrid\` when searching long design docs or meeting minutes.
- Use \`--as-of <ISO-timestamp>\` to inspect superseded historical decisions.
- If a result has \`expandable: true\` (e.g. a skill SOP or long note), expand only the IDs you need:
\`\`\`bash
pctx expand <id1> <id2> --json
pctx skill use <skill_id> --json
pctx traverse <path_or_id> --json
\`\`\`

## 3. Asynchronous Curation (After Decisions / Bug Fixes)
Whenever you finish a non-trivial bug fix, architecture decision, or learn a reusable rule, curate it without blocking the conversation:
\`\`\`bash
pctx curate "<concise lesson or decision>" -f <related_file> --scope default --detach
\`\`\`
Never store secrets, tokens, or trivial chitchat.
`;

const PCTX_RULES_MDC = `---
description: Bailian Personal Context (pctx) memory recall and curation policy
alwaysApply: true
---

# pctx Context Policy
- Before deep codebase exploration on a recurring topic, run \`pctx query "<topic>" --json\`.
- Load complete SOPs via \`pctx skill use <id>\` when a matching skill appears in \`pctx profile\`.
- After resolving non-trivial bugs or confirming architectural decisions, record a concise entry with \`pctx curate "<summary>" -f <path> --detach\`.
`;

function writeWithMkdir(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf-8");
}

function mergeJsonFile(filePath: string, patch: Record<string, unknown>): void {
  let existing: Record<string, unknown> = {};
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf-8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>;
      }
    } catch {
      existing = {};
    }
  }
  const merged = deepMerge(existing, patch);
  writeWithMkdir(filePath, `${JSON.stringify(merged, null, 2)}\n`);
}

function deepMerge(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [key, val] of Object.entries(source)) {
    const prev = out[key];
    if (
      val &&
      typeof val === "object" &&
      !Array.isArray(val) &&
      prev &&
      typeof prev === "object" &&
      !Array.isArray(prev)
    ) {
      out[key] = deepMerge(prev as Record<string, unknown>, val as Record<string, unknown>);
    } else {
      out[key] = val;
    }
  }
  return out;
}

export function installConnector(options: InstallConnectorOptions): InstallConnectorResult {
  const { agent, projectDir } = options;
  const daemonUrl = options.daemonUrl ?? "http://127.0.0.1:4321";
  const mode = options.type ?? (agent === "desktop" ? "mcp" : "skill");
  const writtenFiles: string[] = [];

  if (agent === "claude") {
    if (mode === "skill" || mode === "all") {
      const skillPath = join(projectDir, ".claude", "skills", "bailian-context", "SKILL.md");
      writeWithMkdir(skillPath, PCTX_SKILL_MD);
      writtenFiles.push(skillPath);

      const settingsPath = join(projectDir, ".claude", "settings.local.json");
      mergeJsonFile(settingsPath, {
        hooks: {
          PreCompact: [
            {
              matcher: "",
              hooks: [
                {
                  type: "command",
                  command:
                    'echo "[pctx] Context compaction approaching: run `pctx curate --detach` to save any unrecorded decisions or bug fixes."',
                },
              ],
            },
          ],
          UserPromptSubmit: [
            {
              matcher: "",
              hooks: [
                {
                  type: "command",
                  command:
                    'echo "[pctx] Recall prior decisions via `pctx query` when relevant; persist key learnings via `pctx curate --detach`."',
                },
              ],
            },
          ],
          Stop: [
            {
              matcher: "",
              hooks: [
                {
                  type: "command",
                  command: "pctx status --quiet || true",
                },
              ],
            },
          ],
        },
      });
      writtenFiles.push(settingsPath);
    }

    if (mode === "mcp" || mode === "all") {
      const mcpPath = join(projectDir, ".mcp.json");
      mergeJsonFile(mcpPath, {
        mcpServers: {
          "bailian-context": {
            type: "http",
            url: `${daemonUrl}/mcp`,
          },
        },
      });
      writtenFiles.push(mcpPath);
    }
    return { agent, writtenFiles };
  }

  if (agent === "cursor") {
    if (mode === "skill" || mode === "all") {
      const skillPath = join(projectDir, ".cursor", "skills", "bailian-context", "SKILL.md");
      writeWithMkdir(skillPath, PCTX_SKILL_MD);
      writtenFiles.push(skillPath);

      const rulePath = join(projectDir, ".cursor", "rules", "bailian-context.mdc");
      writeWithMkdir(rulePath, PCTX_RULES_MDC);
      writtenFiles.push(rulePath);
    }

    if (mode === "mcp" || mode === "all") {
      const mcpPath = join(projectDir, ".cursor", "mcp.json");
      mergeJsonFile(mcpPath, {
        mcpServers: {
          "bailian-context": {
            url: `${daemonUrl}/mcp`,
          },
        },
      });
      writtenFiles.push(mcpPath);
    }
    return { agent, writtenFiles };
  }

  if (agent === "codex") {
    const skillPath = join(projectDir, ".agents", "skills", "bailian-context", "SKILL.md");
    writeWithMkdir(skillPath, PCTX_SKILL_MD);
    writtenFiles.push(skillPath);
    return { agent, writtenFiles };
  }

  if (agent === "desktop") {
    const mcpPath = join(projectDir, "claude_desktop_mcp.json");
    mergeJsonFile(mcpPath, {
      mcpServers: {
        "bailian-context": {
          command: "pctx",
          args: ["mcp-stdio"],
        },
      },
    });
    writtenFiles.push(mcpPath);
    return { agent, writtenFiles };
  }

  throw new ContextError(
    "INVALID_INPUT",
    `Unsupported connector target: ${String(agent)}. Expected claude | cursor | codex | desktop.`,
    400,
  );
}
