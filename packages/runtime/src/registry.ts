import type {
  AnyCommand,
  AuthRequirement,
  CommandRiskLevel,
  FlagDef,
  FlagsDef,
  LocalizedText,
} from "bailian-cli-core";
import {
  renderCommandText,
  formatCommand,
  UsageError,
  CONSOLE_AUTH_FLAGS,
  GLOBAL_FLAGS,
  MODEL_AUTH_FLAGS,
  OPENAPI_AUTH_FLAGS,
  credentialFlagDefs,
  visibleGlobalFlags,
} from "bailian-cli-core";

import { camelToKebab } from "./args.ts";
import { displayWidth, padEnd } from "./output/cjk-width.ts";
import type { Translator } from "./i18n.ts";
import { printQuickStart, printWelcomeBanner } from "./output/banner.ts";
import { ansi } from "./output/color.ts";
import { confirmationFlagDefs } from "./confirm.ts";

export type { Command, AnyCommand, FlagDef, FlagsDef } from "bailian-cli-core";

/** "--max-tokens <count>" for a value flag, "--quiet" for a switch. */
function flagDisplay(key: string, def: FlagDef): string {
  const flag = `--${camelToKebab(key)}`;
  if (def.type === "switch") return flag;
  const hint = def.choices ? `<${def.choices.join("|")}>` : def.valueHint;
  return `${flag} ${hint}`;
}

interface CommandNode {
  command?: AnyCommand;
  children: Map<string, CommandNode>;
}

/** Subcommand names listed in an error before the message collapses. */
const MAX_LISTED_SUBCOMMANDS = 12;

const HELP_TEXT_EXTRA = {
  subcommandGroup: { "en-US": "subcommands", "zh-CN": "子命令组" },
  availableCommands: { "en-US": "Available commands:", "zh-CN": "可用命令：" },
};

const AUTH_LABELS = {
  apiKey: { "en-US": "API Key", "zh-CN": "API Key" },
  modelWithOpenApi: {
    "en-US": "API Key + OpenAPI for live queries",
    "zh-CN": "API Key，实时查询还需 OpenAPI",
  },
  conditionalApiKey: { "en-US": "API Key when required by source", "zh-CN": "按来源使用 API Key" },
  console: { "en-US": "Console", "zh-CN": "Console" },
  openapi: { "en-US": "AK/SK", "zh-CN": "AK/SK" },
  none: { "en-US": "No Auth", "zh-CN": "无需鉴权" },
} satisfies Record<AuthRequirement | "conditionalApiKey" | "modelWithOpenApi", LocalizedText>;

function helpAuth(command: AnyCommand): keyof typeof AUTH_LABELS {
  if (command.requiresOpenApi) return "modelWithOpenApi";
  return command.requiresApiKey ? "conditionalApiKey" : command.auth;
}

const RISK_LEVEL_LABELS = {
  high: { "en-US": "high", "zh-CN": "高风险" },
} satisfies Record<CommandRiskLevel, LocalizedText>;

const HELP_TEXT = {
  usage: { "en-US": "Usage:", "zh-CN": "用法：" },
  commands: { "en-US": "Commands:", "zh-CN": "命令：" },
  authentication: { "en-US": "Authentication:", "zh-CN": "鉴权方式：" },
  risk: { "en-US": "Risk:", "zh-CN": "风险等级：" },
  riskMessage: { "en-US": "Risk message:", "zh-CN": "风险说明：" },
  flags: { "en-US": "Flags:", "zh-CN": "选项：" },
  globalFlags: { "en-US": "Global Flags:", "zh-CN": "全局选项：" },
  modelAuthFlags: { "en-US": "Model Auth Flags:", "zh-CN": "模型鉴权选项：" },
  modelAuthScope: { "en-US": "(model-domain commands)", "zh-CN": "（模型域命令）" },
  consoleAuthFlags: { "en-US": "Console Auth Flags:", "zh-CN": "控制台鉴权选项：" },
  consoleAuthScope: { "en-US": "(console-domain commands)", "zh-CN": "（控制台域命令）" },
  openApiAuthFlags: { "en-US": "OpenAPI Auth Flags:", "zh-CN": "OpenAPI 鉴权选项：" },
  openApiAuthScope: { "en-US": "(openapi-domain commands)", "zh-CN": "（OpenAPI 域命令）" },
  gettingHelp: { "en-US": "Getting Help:", "zh-CN": "获取帮助：" },
  gettingHelpDescription1: {
    "en-US": "Add --help after any command to see its full list of flags, defaults,",
    "zh-CN": "在任意命令后添加 --help，查看完整的选项和默认值，",
  },
  gettingHelpDescription2: {
    "en-US": "and usage examples. For example:",
    "zh-CN": "以及用法示例。例如：",
  },
  notes: { "en-US": "Notes:", "zh-CN": "说明：" },
  examples: { "en-US": "Examples:", "zh-CN": "示例：" },
  subcommands: { "en-US": "Subcommands:", "zh-CN": "子命令：" },
  confirmedExample: {
    "en-US": "# Only after explicit confirmation:",
    "zh-CN": "# 仅在明确确认后执行：",
  },
  minimalWorkflow: { "en-US": "Minimal workflow.yaml:", "zh-CN": "最小 workflow.yaml：" },
  tryIt: { "en-US": "Try it:", "zh-CN": "试一试：" },
} satisfies Record<string, LocalizedText>;

/**
 * What a command path resolves to in the registry. The single judgement that
 * feeds `resolve()` — no scattered `isGroupPath` + throwing `resolve`.
 *  - leaf:    landed *exactly* on an executable command (no leftover tokens).
 *  - group:   landed on a command group with no executable of its own (incl. root []).
 *  - unknown: the path doesn't exist, or a valid command had unexpected trailing
 *             tokens (no positionals); `error` carries the message + hint.
 */
export type LocateResult =
  | {
      kind: "leaf";
      command: AnyCommand;
      matched: string[];
      hasChildren: boolean;
      /** Trailing bare tokens accepted by the command's opt-in `positionals`. */
      positionalValues?: string[];
    }
  | { kind: "group"; matched: string[] }
  | { kind: "unknown"; error: UsageError };

export class CommandRegistry {
  private root: CommandNode = { children: new Map() };
  /** Binary name shown in usage/help/error strings (e.g. "bl", "rag"). */
  private readonly cliName: string;
  private readonly translator?: Translator;
  private readonly authRequirements = new Set<AuthRequirement>();

  constructor(commands: Record<string, AnyCommand>, cliName: string, translator?: Translator) {
    this.cliName = cliName;
    this.translator = translator;
    for (const [path, cmd] of Object.entries(commands)) {
      this.register(path, cmd);
    }
  }

  private localize(text: LocalizedText): string {
    return renderCommandText(
      this.translator?.localize(text) ?? (typeof text === "string" ? text : text["en-US"]),
      this.cliName,
    );
  }

  private register(path: string, command: AnyCommand): void {
    // 同名守卫:命令自有 flag 不得与全局或其可见凭证域 flag 同名。
    const reserved = {
      ...GLOBAL_FLAGS,
      ...confirmationFlagDefs(command),
      ...credentialFlagDefs(command),
    };
    for (const key of Object.keys(command.flags ?? {})) {
      if (key in reserved) {
        throw new Error(`Command "${path}" redeclares reserved flag "${key}".`);
      }
    }
    const positionalNames = new Set<string>();
    let seenOptionalPositional = false;
    for (const positional of command.positionals ?? []) {
      if (positional.name in reserved || positional.name in (command.flags ?? {})) {
        throw new Error(
          `Command "${path}" positional "${positional.name}" collides with a flag name.`,
        );
      }
      if (positionalNames.has(positional.name)) {
        throw new Error(`Command "${path}" redeclares positional "${positional.name}".`);
      }
      if (positional.required === false) seenOptionalPositional = true;
      else if (seenOptionalPositional) {
        throw new Error(`Command "${path}" declares a required positional after an optional one.`);
      }
      positionalNames.add(positional.name);
    }
    const parts = path.split(" ");
    let node = this.root;
    for (const part of parts) {
      if (!node.children.has(part)) {
        node.children.set(part, { children: new Map() });
      }
      node = node.children.get(part)!;
    }
    node.command = command;
    this.authRequirements.add(command.auth);
  }

  getAllCommands(): AnyCommand[] {
    const commands: AnyCommand[] = [];
    const traverse = (node: CommandNode) => {
      if (node.command) commands.push(node.command);
      for (const child of node.children.values()) {
        traverse(child);
      }
    };
    traverse(this.root);
    return commands;
  }

  /** Read-only metadata traversal for command discovery and documentation. */
  entries(
    path: readonly string[] = [],
  ): readonly { path: readonly string[]; command: AnyCommand }[] {
    let node = this.root;
    for (const part of path) {
      const child = node.children.get(part);
      if (!child) return [];
      node = child;
    }
    const entries: { path: readonly string[]; command: AnyCommand }[] = [];
    const visit = (current: CommandNode, currentPath: readonly string[]) => {
      if (current.command) entries.push({ path: currentPath, command: current.command });
      for (const [name, child] of current.children) visit(child, [...currentPath, name]);
    };
    visit(node, [...path]);
    return entries;
  }

  /** No fallback when aliases make the intended product route ambiguous. */
  commandPath(command: AnyCommand): string[] | undefined {
    const matches = this.entries().filter((entry) => entry.command === command);
    return matches.length === 1 ? [...matches[0]!.path] : undefined;
  }

  /** First registered command path, for the "Getting Help" example (e.g. "knowledge search"). */
  private helpExample(): string {
    const walk = (node: CommandNode, path: string[]): string | null => {
      for (const [name, child] of node.children) {
        if (child.command) return [...path, name].join(" ");
        const deeper = walk(child, [...path, name]);
        if (deeper) return deeper;
      }
      return null;
    };
    return walk(this.root, []) ?? "<resource> <command>";
  }

  /**
   * Resolve a command path to a leaf / group / unknown outcome. Pure: walks the
   * trie taking the longest registered prefix as the command. There are no
   * positionals, so a valid command followed by leftover tokens is `unknown`
   * (unexpected argument). Never throws — unknown paths return a carried UsageError.
   */
  locate(commandPath: string[]): LocateResult {
    let node = this.root;
    const matched: string[] = [];

    for (const part of commandPath) {
      const child = node.children.get(part);
      if (!child) break;
      node = child;
      matched.push(part);
    }

    if (node.command) {
      const leftover = commandPath.slice(matched.length);
      if (leftover.length === 0) {
        return {
          kind: "leaf",
          command: node.command,
          matched,
          hasChildren: node.children.size > 0,
        };
      }
      // Opt-in positionals: only commands that declare them accept trailing
      // bare tokens; every other command keeps the strict usage error.
      const positionalDefs = node.command.positionals ?? [];
      if (positionalDefs.length > 0 && leftover.length <= positionalDefs.length) {
        return {
          kind: "leaf",
          command: node.command,
          matched,
          hasChildren: node.children.size > 0,
          positionalValues: leftover,
        };
      }
      return {
        kind: "unknown",
        error: new UsageError(
          // A command that also owns subcommands must say which ones it owns.
          // Otherwise a stale or renamed path ("doctor model") reads as a
          // syntax error with no way to discover what is actually available.
          `Unexpected argument: ${leftover.join(" ")}`,
          this.unknownCommandHint(matched, node),
        ),
      };
    }

    if (matched.length === commandPath.length && node.children.size > 0) {
      return { kind: "group", matched };
    }

    if (matched.length > 0 && node.children.size > 0) {
      const subcommands = Array.from(node.children.entries())
        .map(([name, child]) => {
          if (child.command)
            return `  ${matched.join(" ")} ${name}    ${this.localize(child.command.description)}`;
          const subs = Array.from(child.children.keys()).join(", ");
          return `  ${matched.join(" ")} ${name} [${subs}]`;
        })
        .join("\n");
      return {
        kind: "unknown",
        error: new UsageError(
          `Unknown command: ${this.cliName} ${commandPath.join(" ")}\n\nAvailable commands:\n${subcommands}`,
          `${this.cliName} ${matched.join(" ")} --help`,
        ),
      };
    }

    return {
      kind: "unknown",
      error: new UsageError(
        `Unknown command: ${this.cliName} ${commandPath.join(" ")}`,
        `${this.cliName} --help`,
      ),
    };
  }

  /** Hybrid leaf+group: keep the discovery list on hint so JSON `message` stays a single line. */
  private unknownCommandHint(matched: string[], node: CommandNode): string {
    const help = `${this.cliName} ${matched.join(" ")} --help`;
    const available = this.describeAvailableChildren(node, matched);
    return available ? `${help}${available}` : help;
  }

  /**
   * "Available commands:" block for a hybrid leaf+group node, capped so a wide
   * group still fits one screen.
   */
  private describeAvailableChildren(node: CommandNode, matched: string[]): string {
    if (node.children.size === 0) return "";
    const entries = Array.from(node.children.entries());
    const shown = entries.slice(0, MAX_LISTED_SUBCOMMANDS);
    const labelOf = (name: string, child: CommandNode): string =>
      child.command
        ? `${matched.join(" ")} ${name}`
        : `${matched.join(" ")} ${name} [${Array.from(child.children.keys()).join(", ")}]`;
    const labels = shown.map(([name, child]) => labelOf(name, child));
    // Pad by display columns: these descriptions are Chinese, and a length-based
    // padEnd shifts the column by one cell per full-width character.
    const labelWidth = Math.max(...labels.map((label) => displayWidth(label)));
    const lines = labels.map((label, index) => {
      const child = shown[index]![1];
      const description = child.command
        ? this.localize(child.command.description)
        : this.localize(HELP_TEXT_EXTRA.subcommandGroup);
      return `  ${padEnd(label, labelWidth)}    ${description}`;
    });
    if (entries.length > shown.length) {
      const rest = entries.length - shown.length;
      lines.push(
        `  ${this.localize({
          "en-US": `+${rest} more (see --help)`,
          "zh-CN": `另有 ${rest} 个（见 --help）`,
        })}`,
      );
    }
    return `\n\n${this.localize(HELP_TEXT_EXTRA.availableCommands)}\n${lines.join("\n")}`;
  }

  private buildCommandLines(
    entries: Array<{ path: string; auth: keyof typeof AUTH_LABELS; desc: string }>,
    accent: (text: string) => string,
    dim: (text: string) => string,
  ): string {
    // Pad by display columns, not string length: `[无需鉴权]` is 6 code units
    // but 10 columns, while `[按来源使用 API Key]` is 15 units and 20 columns.
    // Length-based padding makes the description column drift by the number of
    // CJK characters in the auth label, which is exactly what readers see as
    // "the descriptions are not left-aligned".
    const maxPathWidth = Math.max(...entries.map((entry) => displayWidth(entry.path)));
    const maxAuthWidth = Math.max(
      ...entries.map((entry) => displayWidth(`[${this.localize(AUTH_LABELS[entry.auth])}]`)),
    );
    const rows = entries.map((entry) => {
      const authLabel = `[${this.localize(AUTH_LABELS[entry.auth])}]`;
      return `  ${accent(padEnd(entry.path, maxPathWidth + 2))} ${accent(padEnd(authLabel, maxAuthWidth + 2))} ${dim(entry.desc)}`;
    });
    return rows.join("\n");
  }

  private buildResourceLines(
    accent: (text: string) => string,
    dim: (text: string) => string,
  ): string {
    const entries: Array<{ path: string; auth: keyof typeof AUTH_LABELS; desc: string }> = [];

    const collect = (node: CommandNode, prefix: string) => {
      for (const [name, child] of node.children) {
        const fullPath = prefix ? `${prefix} ${name}` : name;
        if (child.command) {
          entries.push({
            path: fullPath,
            auth: helpAuth(child.command),
            desc: this.localize(child.command.description),
          });
        }
        if (child.children.size > 0) {
          collect(child, fullPath);
        }
      }
    };
    collect(this.root, "");

    return this.buildCommandLines(entries, accent, dim);
  }

  private buildFlagLines(
    defs: FlagsDef,
    a: (s: string) => string,
    d: (s: string) => string,
  ): string {
    const lines = Object.entries(defs).map(([k, def]) => ({
      flag: flagDisplay(k, def),
      desc: this.localize(def.description),
    }));
    const maxLen = Math.max(...lines.map((line) => displayWidth(line.flag)));
    return lines.map((line) => `  ${a(padEnd(line.flag, maxLen + 2))} ${d(line.desc)}`).join("\n");
  }

  private buildAuthFlagSection(
    auth: AuthRequirement,
    label: string,
    scope: string,
    defs: FlagsDef,
    b: (s: string) => string,
    a: (s: string) => string,
    d: (s: string) => string,
  ): string | null {
    if (!this.authRequirements.has(auth)) return null;
    return `${b(label)} ${d(scope)}\n${this.buildFlagLines(defs, a, d)}`;
  }

  // Color helpers — no-ops when output is not a TTY.
  private bold = (s: string, out: NodeJS.WriteStream) => ansi(out).bold(s);
  private accent = (s: string, out: NodeJS.WriteStream) => ansi(out).accent(s);
  private dim = (s: string, out: NodeJS.WriteStream) => ansi(out).dim(s);

  printHelp(commandPath: string[], out: NodeJS.WriteStream = process.stdout): void {
    if (commandPath.length === 0) {
      this.printRootHelp(out);
      return;
    }

    let node = this.root;
    for (const part of commandPath) {
      const child = node.children.get(part);
      if (!child) {
        this.printRootHelp(out);
        return;
      }
      node = child;
    }

    if (node.command) {
      this.printCommandHelp(node.command, commandPath, out);
      // Hybrid leaf+group (e.g. `omni` + `omni translate`): append child commands.
      if (node.children.size > 0) {
        const prefix = commandPath.join(" ");
        out.write(
          `\n${this.bold(this.localize(HELP_TEXT.usage), out)} ${this.cliName} ${prefix} <command> [flags]\n`,
        );
        out.write(`\n${this.bold(this.localize(HELP_TEXT.subcommands), out)}\n`);
        this.printChildren(node, prefix, out);
      }
      return;
    }

    // Group help (e.g. `bl auth --help`)
    const prefix = commandPath.join(" ");
    out.write(
      `\n${this.bold(this.localize(HELP_TEXT.usage), out)} ${this.cliName} ${prefix} <command> [flags]\n\n`,
    );
    out.write(`${this.bold(this.localize(HELP_TEXT.commands), out)}\n`);
    this.printChildren(node, prefix, out);
    if (prefix === "pipeline") {
      this.printPipelineQuickStart(out);
    }
    out.write("\n");
  }

  printWelcome(): void {
    printWelcomeBanner(this.cliName, this.translator);
  }

  printQuickStart(tasks: readonly string[]): void {
    printQuickStart(tasks, this.translator?.language);
  }

  private printPipelineQuickStart(out: NodeJS.WriteStream): void {
    const b = (s: string) => this.bold(s, out);
    const d = (s: string) => this.dim(s, out);

    out.write(`
${b(this.localize(HELP_TEXT.minimalWorkflow))}
${d("  version: workflow/v1")}
${d("  steps:")}
${d("    - id: chat")}
${d("      type: text/chat")}
${d("      input:")}
${d('        message: "Who are you?"')}
${d('        system: "You are a concise assistant."')}

${b(this.localize(HELP_TEXT.tryIt))}
${d(`  ${this.cliName} pipeline validate workflow.yaml`)}
${d(`  ${this.cliName} pipeline run workflow.yaml --dry-run --output json`)}
`);
  }

  private printRootHelp(out: NodeJS.WriteStream): void {
    // Bailian brand color: #615ced → RGB(97, 92, 237)
    const LOGO = [
      "██████╗  █████╗ ██╗██╗     ██╗ █████╗ ███╗   ██╗",
      "██╔══██╗██╔══██╗██║██║     ██║██╔══██╗████╗  ██║",
      "██████╔╝███████║██║██║     ██║███████║██╔██╗ ██║",
      "██╔══██╗██╔══██║██║██║     ██║██╔══██║██║╚██╗██║",
      "██████╔╝██║  ██║██║███████╗██║██║  ██║██║ ╚████║",
      "╚═════╝ ╚═╝  ╚═╝╚═╝╚══════╝╚═╝╚═╝  ╚═╝╚═╝  ╚═══╝",
    ];
    const color = ansi(out);

    out.write("\n");
    for (const line of LOGO) {
      out.write(`${color.logo(line)}\n`);
    }

    const b = (s: string) => this.bold(s, out);
    const a = (s: string) => this.accent(s, out);
    const d = (s: string) => this.dim(s, out);

    const commandLines = this.buildResourceLines(a, d);
    const globalFlagLines = this.buildFlagLines(GLOBAL_FLAGS, a, d);
    const authFlagSections = [
      this.buildAuthFlagSection(
        "apiKey",
        this.localize(HELP_TEXT.modelAuthFlags),
        this.localize(HELP_TEXT.modelAuthScope),
        MODEL_AUTH_FLAGS,
        b,
        a,
        d,
      ),
      this.buildAuthFlagSection(
        "console",
        this.localize(HELP_TEXT.consoleAuthFlags),
        this.localize(HELP_TEXT.consoleAuthScope),
        CONSOLE_AUTH_FLAGS,
        b,
        a,
        d,
      ),
      this.buildAuthFlagSection(
        "openapi",
        this.localize(HELP_TEXT.openApiAuthFlags),
        this.localize(HELP_TEXT.openApiAuthScope),
        OPENAPI_AUTH_FLAGS,
        b,
        a,
        d,
      ),
    ]
      .filter((section): section is string => section !== null)
      .join("\n\n");

    out.write(`
${b(this.localize(HELP_TEXT.usage))} ${this.cliName} <resource> <command> [flags]

${b(this.localize(HELP_TEXT.commands))}
${commandLines}

${b(this.localize(HELP_TEXT.globalFlags))}
${globalFlagLines}

${authFlagSections ? `${authFlagSections}\n\n` : ""}${b(this.localize(HELP_TEXT.gettingHelp))}
  ${d(this.localize(HELP_TEXT.gettingHelpDescription1))}
  ${d(this.localize(HELP_TEXT.gettingHelpDescription2))} ${this.cliName} ${this.helpExample()} --help
`);
  }

  private printCommandHelp(cmd: AnyCommand, commandPath: string[], out: NodeJS.WriteStream): void {
    const b = (s: string) => this.bold(s, out);
    const a = (s: string) => this.accent(s, out);
    const d = (s: string) => this.dim(s, out);

    // `<bin> <path>` prefix is rendered here, not stored in the command, so the
    // same command shows the right invocation under any product (bl / rag / …).
    const prefix = formatCommand(this.cliName, commandPath.join(" "));

    out.write(`\n${this.localize(cmd.description)}\n`);
    out.write(
      `${b(this.localize(HELP_TEXT.usage))} ${prefix}${cmd.usageArgs ? ` ${cmd.usageArgs}` : ""}\n`,
    );
    out.write(
      `${b(this.localize(HELP_TEXT.authentication))} ${a(this.localize(AUTH_LABELS[helpAuth(cmd)]))}\n`,
    );
    if (cmd.risk !== undefined) {
      out.write(
        `${b(this.localize(HELP_TEXT.risk))} ${a(this.localize(RISK_LEVEL_LABELS[cmd.risk.level]))}\n`,
      );
      out.write(`${b(this.localize(HELP_TEXT.riskMessage))} ${this.localize(cmd.risk.message)}\n`);
    }
    const flagEntries = [
      ...Object.entries(cmd.flags ?? {}),
      ...Object.entries(confirmationFlagDefs(cmd)),
      ...Object.entries(credentialFlagDefs(cmd)),
    ] as [string, FlagDef][];
    if (flagEntries.length > 0) {
      const lines = flagEntries.map(([key, def]) => ({
        flag: flagDisplay(key, def),
        desc: this.localize(def.description),
      }));
      const maxLen = Math.max(...lines.map((line) => displayWidth(line.flag)));
      out.write(`\n${b(this.localize(HELP_TEXT.flags))}\n`);
      for (const l of lines) {
        out.write(`  ${a(padEnd(l.flag, maxLen + 2))} ${d(l.desc)}\n`);
      }
    }
    out.write(`\n${b(this.localize(HELP_TEXT.globalFlags))}\n`);
    out.write(this.buildFlagLines(visibleGlobalFlags(cmd), a, d) + "\n");
    if (cmd.notes && cmd.notes.length > 0) {
      out.write(`\n${b(this.localize(HELP_TEXT.notes))}\n`);
      for (const note of cmd.notes) {
        out.write(`  ${this.localize(note)}\n`);
      }
    }
    if (cmd.exampleArgs && cmd.exampleArgs.length > 0) {
      out.write(`\n${b(this.localize(HELP_TEXT.examples))}\n`);
      for (const example of cmd.exampleArgs) {
        const localizedExample = this.localize(example);
        if (cmd.risk !== undefined && /(?:^|\s)--yes(?:\s|$)/.test(localizedExample)) {
          out.write(`  ${d(this.localize(HELP_TEXT.confirmedExample))}\n`);
        }
        const line = localizedExample.startsWith("#")
          ? localizedExample
          : localizedExample
            ? `${prefix} ${localizedExample}`
            : prefix;
        out.write(`  ${d(line)}\n`);
      }
    }
  }

  private printChildren(node: CommandNode, prefix: string, out: NodeJS.WriteStream): void {
    const entries: Array<{ path: string; auth: keyof typeof AUTH_LABELS; desc: string }> = [];
    const collect = (currentNode: CommandNode, currentPath: string) => {
      for (const [name, child] of currentNode.children) {
        if (child.command)
          entries.push({
            path: `${currentPath} ${name}`,
            auth: helpAuth(child.command),
            desc: this.localize(child.command.description),
          });
        if (child.children.size > 0) collect(child, `${currentPath} ${name}`);
      }
    };
    collect(node, prefix);
    out.write(
      this.buildCommandLines(
        entries,
        (text) => this.accent(text, out),
        (text) => this.dim(text, out),
      ) + "\n",
    );
  }
}
