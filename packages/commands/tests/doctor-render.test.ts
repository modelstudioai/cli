import { expect, test } from "vite-plus/test";
import {
  DoctorReason,
  DoctorSection,
  DoctorStatus,
  buildDoctorReport,
  type DoctorCheckResult,
  type DoctorReport,
  type Language,
  type LocalizedText,
} from "bailian-cli-core";
import { displayWidth } from "bailian-cli-runtime";
import { structuredOutputCommand } from "../src/commands/doctor/emit.ts";
import {
  renderDoctorText,
  reportExitCode,
  type DoctorRenderMeta,
} from "../src/commands/doctor/render.ts";

const META: DoctorRenderMeta = { version: "2.18.2", platform: "darwin", arch: "arm64" };
const WIDTH = 80;
const plain = (text: string) => text;

function localizeFor(language: Language) {
  return (text: LocalizedText) => (typeof text === "string" ? text : text[language]);
}

const LONG_PATH = `~/Workspace/very/long/path/that/keeps/going/and/going/and/going/packages/cli/src/main.ts`;

function sampleReport(): DoctorReport {
  const checks: DoctorCheckResult[] = [
    {
      id: "path",
      section: DoctorSection.Install,
      scope: "entry",
      status: DoctorStatus.Warn,
      reason: null,
      headline: `${LONG_PATH} · npm`,
      evidence: [`入口 ${LONG_PATH}`, "PATH 上有 2 份安装：/usr/local/bin/bl"],
      suggestion:
        "PATH 上存在多份 `bl`，请确认命中的是预期副本（调整 PATH 顺序或删除旧副本），再重跑 doctor。",
    },
    {
      id: "version",
      section: DoctorSection.Install,
      scope: "version",
      status: DoctorStatus.Pass,
      reason: null,
      headline: "2.18.2 (npm)",
      evidence: ["2.18.2 (npm)"],
    },
    {
      id: "compat",
      section: DoctorSection.Install,
      scope: "compat",
      status: DoctorStatus.Fail,
      reason: null,
      headline: "darwin arm64 · Node 16.14.0 (< 18.17.0)",
      evidence: ["Node 16.14.0 低于要求 18.17.0"],
      suggestion: "请将 Node 升级到 >=18.17.0。",
      subchecks: [
        {
          name: "binary_arch_match",
          status: DoctorStatus.Unknown,
          reason: DoctorReason.NotApplicable,
          detail: "npm 渠道，二进制/架构检查不适用",
        },
      ],
    },
    {
      id: "identity",
      section: DoctorSection.Credentials,
      scope: "identity",
      status: DoctorStatus.Pass,
      reason: null,
      headline: "本地 · api-key(config) · console(oauth) · openapi(oauth)",
      evidence: ["本地 · api-key(config) · console(oauth) · openapi(oauth)"],
      subchecks: [
        {
          name: "server_side_verify",
          status: DoctorStatus.Unknown,
          reason: DoctorReason.NotRun,
          detail: "离线运行，未校验有效性与权限",
        },
      ],
    },
    {
      id: "config",
      section: DoctorSection.Environment,
      scope: "config",
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      headline: "无法读取配置文件 · ~/.bailian/config.json",
      evidence: ["profile default · key=unset url=default · ~/.bailian/config.json"],
      suggestion: "用 bl config show 核对配置文件路径与权限",
    },
  ];
  return buildDoctorReport({ command: "doctor", mode: "offline", checks });
}

function render(language: Language): string[] {
  return renderDoctorText(sampleReport(), {
    localize: localizeFor(language),
    meta: META,
    colorize: plain,
    width: WIDTH,
  }).split("\n");
}

/** Rows that carry a status tag, i.e. the check lines. */
function statusRows(lines: string[]): string[] {
  return lines.filter((line) => /^ {2}[\u2713\u26a0\u2717?]/.test(line));
}

test("structured-output hints preserve safe filters and shell-quote values", () => {
  const command = structuredOutputCommand(
    {
      identity: { binName: "bl" },
      flags: { host: "a b'c" },
      settings: {
        workspaceId: "ws 1",
        consoleRegion: "cn-beijing",
        consoleSite: "domestic",
      },
    } as never,
    "doctor agent",
    "linux",
  );
  expect(command).toBe("bl doctor agent --output json --host 'a b'\\''c'");
  expect(
    structuredOutputCommand(
      { identity: { binName: "bl" }, flags: { host: "a b" }, settings: {} } as never,
      "doctor agent",
      "win32",
    ),
  ).toBe("bl doctor agent --output json --host VALUE_REQUIRES_REENTRY");
});

test("structured-output hints keep filters, the active profile and dry-run", () => {
  const context = {
    identity: { binName: "bl" },
    flags: { host: "ignored", model: "fixture", type: "console" },
    settings: {
      workspaceId: "ws 1",
      consoleRegion: "cn-beijing",
      consoleSite: "domestic",
      consoleSwitchAgent: 22,
      configName: "team profile",
      dryRun: true,
    },
  } as never;
  // An explicit platform: the expected strings below use POSIX single-quoting, so
  // leaving it to `process.platform` made this case pass on macOS/Linux and fail on
  // a Windows runner without proving anything about the hint.
  // A non-default profile must survive into the hint even for the plain command,
  // otherwise the re-run reads a different config than the report described.
  expect(structuredOutputCommand(context, "doctor", "linux")).toBe(
    "bl doctor --output json --config 'team profile' --dry-run",
  );
  expect(
    structuredOutputCommand(
      { identity: { binName: "bl" }, flags: {}, settings: { configName: "default" } } as never,
      "doctor",
      "linux",
    ),
  ).toBe("bl doctor --output json");
});

test("re-run hints repeat the model origin and never a credential", () => {
  const context = {
    identity: { binName: "bl" },
    flags: {
      model: "fixture",
      baseUrl: "https://gateway.example.invalid",
      apiKey: "sk-secret-value",
    },
    // An explicit `--config default` beside an active named Profile: the hint has to say
    // "default", or the re-run reads the other account the report never described.
    settings: { configName: "team profile", recoveryConfigName: "default" },
  } as never;
  // `bl doctor` and `bl doctor agent` reject --base-url, so repeating it would print a
  // command that cannot run.
  expect(structuredOutputCommand(context, "doctor", "linux")).toBe(
    "bl doctor --output json --config default",
  );
  expect(structuredOutputCommand(context, "doctor agent", "linux")).toBe(
    "bl doctor agent --output json --config default",
  );
  for (const commandPath of ["doctor", "doctor agent"]) {
    expect(structuredOutputCommand(context, commandPath, "linux")).not.toContain("sk-secret-value");
  }
});

test.each(["doctor auth", "doctor account"])(
  "online %s keeps the original command and credentials private",
  (commandPath) => {
    const context = {
      identity: { binName: "bl" },
      flags: { type: "api-key" },
      sources: { flags: { baseUrl: "https://example.invalid" } },
      settings: { configName: "team" },
      localize: (message: { "en-US": string }) => message["en-US"],
    } as never;
    expect(structuredOutputCommand(context, commandPath, "linux")).toBe("--output json");
  },
);

test("rendering follows the requested locale for bilingual report sources", () => {
  const report = buildDoctorReport({
    command: "doctor",
    mode: "offline",
    checks: [
      {
        id: "identity",
        section: DoctorSection.Credentials,
        scope: "scope",
        status: DoctorStatus.Warn,
        reason: null,
        headline: "中文结论",
        headlineI18n: { "en-US": "English conclusion", "zh-CN": "中文结论" },
        suggestion: "中文建议",
        suggestionI18n: { "en-US": "English suggestion", "zh-CN": "中文建议" },
      },
    ],
  });
  const renderFor = (language: Language) =>
    renderDoctorText(report, {
      localize: localizeFor(language),
      meta: META,
      colorize: plain,
      width: WIDTH,
    });
  expect(renderFor("en-US")).toContain("English conclusion");
  expect(renderFor("en-US")).toContain("English suggestion");
  expect(renderFor("en-US")).not.toContain("中文");
  expect(renderFor("zh-CN")).toContain("中文结论");
  expect(renderFor("zh-CN")).toContain("中文建议");
  expect(renderFor("zh-CN")).not.toContain("English");
});

test("status markers stay one display column in both locales", () => {
  for (const language of ["en-US", "zh-CN"] as const) {
    for (const row of statusRows(render(language))) {
      expect(row.slice(2, 3)).toMatch(/^[\u2713\u26a0\u2717?]$/);
      expect(row.slice(3, 4)).toBe(" ");
      expect(displayWidth(row.slice(2, 4))).toBe(2);
    }
  }
});

test("every check is listed uniformly with a shared headline column", () => {
  const report = sampleReport();
  const ids = report.findings.map((check) => check.id ?? check.label);
  for (const language of ["en-US", "zh-CN"] as const) {
    const lines = render(language);
    const starts: number[] = [];
    for (const id of ids) {
      const row = lines.find(
        (line) => /^ {2}[\u2713\u26a0\u2717?]/.test(line) && line.includes(` ${id} `),
      );
      expect(row, `row for ${id}`).toBeDefined();
      const idIndex = row!.indexOf(id);
      const afterId = row!.slice(idIndex + id.length);
      const padding = afterId.length - afterId.trimStart().length;
      starts.push(displayWidth(row!.slice(0, idIndex)) + id.length + padding);
    }
    // 2 indent + 2 marker column + 8 name column + 1 space
    expect(new Set(starts)).toEqual(new Set([13]));
    expect(statusRows(lines).length).toBe(ids.length);
  }
});

test("layout lists pass and fail checks by section with evidence", () => {
  const lines = render("en-US");
  const text = lines.join("\n");
  expect(statusRows(lines).some((line) => line.includes(" version "))).toBe(true);
  expect(statusRows(lines).some((line) => line.includes(" identity "))).toBe(true);
  expect(statusRows(lines).some((line) => line.includes(" path "))).toBe(true);
  // Pass rows fold credential facts into the headline; non-pass keeps detail.
  expect(text).toContain("api-key(config)");
  expect(text).toContain("console(oauth)");
  expect(text).toContain("openapi(oauth)");
  expect(text).toContain("profile default");
  const order = ["Install", "Credentials", "Environment"].map((title) =>
    lines.findIndex((line) => line.includes(title)),
  );
  expect(order[0]).toBeLessThan(order[1]!);
  expect(order[1]).toBeLessThan(order[2]!);
});

test("stable ids stay verbatim so text rows map onto the JSON contract", () => {
  for (const language of ["en-US", "zh-CN"] as const) {
    const text = render(language).join("\n");
    for (const id of ["path", "version", "compat", "identity", "config"]) {
      expect(text).toContain(id);
    }
  }
});

test("problem checks carry fix details under the same uniform rows", () => {
  const lines = render("zh-CN");
  const fixRows = lines.filter((line) => line.includes("修复"));
  expect(fixRows.length).toBeGreaterThanOrEqual(2);
  expect(statusRows(lines).some((line) => line.includes(" version "))).toBe(true);
  expect(lines.some((line) => line.includes("api-key(config)"))).toBe(true);
});

test("an unjudged row is labelled as a next step, not as a fix", () => {
  const lines = render("en-US");
  const configIndex = lines.findIndex(
    (line) => /^ {2}[\u2713\u26a0\u2717?]/.test(line) && line.includes(" config "),
  );
  const following = lines.slice(configIndex + 1, configIndex + 8).join("\n");
  expect(following).toContain("Next:");
  expect(following).not.toContain("Fix:");
  expect(following).toContain("profile default");
  const isStatusRow = (line: string): boolean => /^ {2}[\u2713\u26a0\u2717?]/.test(line);
  const compatIndex = lines.findIndex((line) => isStatusRow(line) && line.includes(" compat "));
  const block = lines.slice(compatIndex + 1, compatIndex + 5).join("\n");
  expect(block).toContain("Fix:");
  expect(block).not.toContain("Next:");
});

test("pass checks keep facts in the headline without indented evidence", () => {
  const lines = render("zh-CN");
  expect(statusRows(lines).some((line) => line.includes(" version "))).toBe(true);
  const identityRow = statusRows(lines).find((line) => line.includes(" identity "));
  expect(identityRow).toBeDefined();
  expect(identityRow).toContain("api-key(config)");
  expect(identityRow).toContain("console(oauth)");
  expect(identityRow).toContain("openapi(oauth)");
  const identityIndex = lines.findIndex(
    (line) => /^ {2}[\u2713\u26a0\u2717?]/.test(line) && line.includes(" identity "),
  );
  const following = lines.slice(identityIndex + 1, identityIndex + 3);
  expect(following.every((line) => !line.includes("api-key"))).toBe(true);
});

test("a label column always leaves a space before its value", () => {
  for (const language of ["en-US", "zh-CN"] as const) {
    const lines = render(language);
    const labelled = lines.filter((line) => /^( {6})(修复|下一步|Fix|Next):/.test(line));
    expect(labelled.length, "expected some suggestion rows").toBeGreaterThan(0);
    const gutters = new Set<number>();
    for (const line of labelled) {
      const value = line.replace(/^( {6})(修复|下一步|Fix|Next):/, "");
      expect(value).toMatch(/^\s+\S/);
      gutters.add(displayWidth(line) - displayWidth(value.trimStart()));
    }
    expect(gutters.size).toBe(1);
  }
});

test("no rendered line exceeds the requested width", () => {
  for (const language of ["en-US", "zh-CN"] as const) {
    for (const line of render(language)) {
      expect(displayWidth(line)).toBeLessThanOrEqual(WIDTH);
    }
  }
});

test("a too-long path in a check headline is shortened or elided", () => {
  const row = statusRows(render("en-US")).find((line) => line.includes("path"))!;
  expect(row.includes(LONG_PATH)).toBe(false);
  expect(displayWidth(row)).toBeLessThanOrEqual(WIDTH);
});

test("wrapping a suggestion keeps the sentence intact and invents no spaces", () => {
  const lines = render("zh-CN");
  const pathIndex = lines.findIndex(
    (line, index) =>
      index > 0 &&
      /^ {2}[\u2713\u26a0\u2717?]/.test(line) &&
      line.includes(" path ") &&
      lines.slice(0, index).some((header) => header.includes("安装")),
  );
  const fixIndex = lines.findIndex(
    (line, index) => index > pathIndex && line.includes("修复") && line.includes("PATH"),
  );
  expect(fixIndex).toBeGreaterThan(pathIndex);
  const first = lines[fixIndex]!.replace(/^ {6}\S+\s+/, "");
  let joined = first;
  for (let index = fixIndex + 1; index < lines.length; index++) {
    const line = lines[index]!;
    if (!line.startsWith(" ".repeat(12))) break;
    joined += line.trim();
  }
  const original = sampleReport().findings[0]!.suggestion!;
  expect(joined.replace(/\s/g, "")).toBe(original.replace(/\s/g, ""));
  expect(joined).not.toBe(first.trim());
});

/** Render one failing check whose advice embeds a command, at a narrow width. */
function renderAdvice(suggestion: string, language: Language, width = 48): string[] {
  const report = buildDoctorReport({
    command: "doctor",
    mode: "offline",
    checks: [
      {
        id: "identity",
        section: DoctorSection.Credentials,
        scope: "identity",
        status: DoctorStatus.Fail,
        reason: null,
        headline: "fixture",
        suggestion,
      },
    ],
  });
  return renderDoctorText(report, {
    localize: localizeFor(language),
    meta: META,
    colorize: plain,
    width,
    binName: "bl",
  }).split("\n");
}

/** The advice block (fix row plus its continuation rows) re-joined, locale-aware gutter. */
function adviceText(lines: string[]): string {
  const start = lines.findIndex((line) => /^ {6}(Fix|修复|Next|下一步):/.test(line));
  const first = lines[start]!;
  let joined = first.slice(first.indexOf(":") + 1).trim();
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index]!;
    if (!/^ {11,}\S/.test(line)) break;
    joined += line.trim();
  }
  return joined;
}

/** A line holding nothing but the command: it survived wrapping whole and unabridged. */
function standaloneCommandLine(lines: string[], command: string): string | undefined {
  return lines.find((line) => line.trim() === command);
}

test("an advice command is never split, elided, or left half-pasted", () => {
  const command = "bl doctor auth --type console";
  const zh = renderAdvice(
    `请确认配置目录可读后重跑 ${command}。doctor 不会重写会话缓存。`,
    "zh-CN",
  );
  expect(standaloneCommandLine(zh, command)).toBeDefined();
  expect(adviceText(zh).replace(/\s/g, "")).toBe(
    `请确认配置目录可读后重跑${command}。doctor不会重写会话缓存。`.replace(/\s/g, ""),
  );
  const en = renderAdvice(
    `Check that the config directory is readable, then re-run ${command}. Doctor never rewrites the session cache.`,
    "en-US",
  );
  expect(standaloneCommandLine(en, command)).toBeDefined();
  // The sentence period stays outside the copyable run, and no character is lost.
  expect(adviceText(en).replace(/\s/g, "")).toBe(
    `Check that the config directory is readable, then re-run ${command}. Doctor never rewrites the session cache.`.replace(
      /\s/g,
      "",
    ),
  );
});

test("prose after an advice command is not glued into the copyable run", () => {
  const lines = renderAdvice(
    "Doctor stays read-only and does not mint a Console token. Use bl auth login --console or a Console command when you need a session.",
    "en-US",
  );
  expect(standaloneCommandLine(lines, "bl auth login --console")).toBeDefined();
  expect(lines.join("\n")).not.toContain("--console or");
  const confirm = renderAdvice(
    "The running copy is older than another PATH hit. Remove the stale copy or fix PATH order, then re-run bl doctor to confirm the winner.",
    "en-US",
  );
  expect(standaloneCommandLine(confirm, "bl doctor")).toBeDefined();
  expect(confirm.join("\n")).not.toContain("bl doctor to");
});

test("quoted arguments and placeholders stay attached to their flag", () => {
  const lines = renderAdvice(
    "Re-select a valid key with bl auth login --api-key <key>, then run bl doctor --config 'team profile' to verify that profile only.",
    "en-US",
  );
  expect(standaloneCommandLine(lines, "bl auth login --api-key <key>")).toBeDefined();
  expect(standaloneCommandLine(lines, "bl doctor --config 'team profile'")).toBeDefined();
  expect(lines.join("\n")).not.toContain("<key>, then");
  expect(lines.join("\n")).not.toContain("'team profile' to");
});

test("not-verified footer lists subcheck gaps and skips body-duplicated top-level ids", () => {
  const report = sampleReport();
  report.findings
    .find((finding) => finding.id === "identity")!
    .subchecks!.push({
      name: "other_check",
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NotRun,
      detail: "other check not run",
    });
  report.summary.unverified += 1;
  const text = renderDoctorText(report, {
    localize: localizeFor("en-US"),
    meta: META,
    colorize: plain,
    width: WIDTH,
  });
  expect(text).not.toContain("identity.server_side_verify");
  expect(text).not.toContain("compat.binary_arch_match");
  const stillOpen = text.slice(text.indexOf("Still open"));
  expect(stillOpen).not.toMatch(/^ {2}config\b/m);
  expect(stillOpen).toContain("identity.other_check");
  expect(text).toContain("2 still open");
  expect(report.findings.find((finding) => finding.id === "identity")?.subchecks?.[0]?.name).toBe(
    "server_side_verify",
  );
});

test("footer uses one human summary with remaining open-gap count", () => {
  const text = render("en-US").join("\n");
  expect(text).toMatch(/issue\(s\) to handle/);
  expect(text).toMatch(/\b\d+ still open\b/);
  expect(text).not.toMatch(/report (partially )?complete/);
  expect(text).not.toContain("Needs attention");
});

test("footer distinguishes offline, inconclusive, partial, and complete online reports", () => {
  const renderSummary = (mode: "offline" | "online", status: DoctorStatus) =>
    renderDoctorText(
      buildDoctorReport({
        command: "doctor",
        mode,
        checks: [
          {
            id: "identity",
            section: DoctorSection.Credentials,
            scope: "identity",
            status,
            reason: status === DoctorStatus.Unknown ? DoctorReason.NotRun : null,
            headline: "fixture",
          },
        ],
      }),
      { localize: localizeFor("en-US"), meta: META, colorize: plain, width: WIDTH },
    );
  expect(renderSummary("offline", DoctorStatus.Pass)).toContain("No issue found");
  expect(renderSummary("online", DoctorStatus.Unknown)).toContain("No online verdict");
  expect(renderSummary("online", DoctorStatus.Pass)).toContain("Online checks passed");
  const partial = renderDoctorText(
    buildDoctorReport({
      command: "doctor",
      mode: "online",
      checks: [
        {
          id: "identity",
          section: DoctorSection.Credentials,
          scope: "identity",
          status: DoctorStatus.Pass,
          reason: null,
          headline: "local",
          subchecks: [
            {
              name: "server_side_verify",
              status: DoctorStatus.Unknown,
              reason: DoctorReason.NotRun,
              detail: "offline",
            },
          ],
        },
      ],
    }),
    { localize: localizeFor("en-US"), meta: META, colorize: plain, width: WIDTH },
  );
  expect(partial).toContain("No issues in verified checks");
});

test("unknown reason wording stays product-facing", () => {
  const zh = render("zh-CN").join("\n");
  const en = render("en-US").join("\n");
  expect(zh).toMatch(/未能核验|无数据/);
  expect(zh).not.toContain("未运行");
  expect(en).toMatch(/not verified|no data/);
  expect(en).not.toMatch(/\bnot run\b/);
});

test("terminal sanitises subcheck details and hints without changing JSON evidence", () => {
  const escape = String.fromCharCode(27);
  const detail = `remote${escape}[31m detail`;
  const hint = `follow${escape}[2J up`;
  const longHint = `cp /${"nested-directory/".repeat(20)}source.json /tmp/destination.json`;
  const report = buildDoctorReport({
    command: "doctor",
    mode: "offline",
    checks: [
      {
        id: "identity",
        section: DoctorSection.Credentials,
        scope: "identity",
        status: DoctorStatus.Pass,
        reason: null,
        headline: "local",
        subchecks: [
          {
            name: "other_check",
            status: DoctorStatus.Unknown,
            reason: DoctorReason.NotRun,
            detail,
          },
        ],
      },
    ],
  });
  const rendered = renderDoctorText(report, {
    localize: localizeFor("en-US"),
    meta: META,
    colorize: plain,
    width: WIDTH,
    hints: [hint, longHint],
  });
  expect(rendered).not.toContain(escape);
  expect(rendered).toContain(longHint);
  expect(report.findings[0]?.subchecks?.[0]?.detail).toBe(detail);
});

test("multiline server text cannot forge additional status rows", () => {
  const headline = "remote rejected\n  ✓ forged-headline";
  const evidence = "first evidence\n  ✓ forged-evidence";
  const report = buildDoctorReport({
    command: "doctor",
    mode: "online",
    checks: [
      {
        id: "identity",
        section: DoctorSection.Credentials,
        scope: "identity",
        status: DoctorStatus.Fail,
        reason: null,
        headline,
        evidence: [evidence],
      },
    ],
  });
  const rendered = renderDoctorText(report, {
    localize: localizeFor("en-US"),
    meta: META,
    colorize: plain,
    width: WIDTH,
  });
  expect(statusRows(rendered.split("\n"))).toHaveLength(1);
  expect(rendered).toContain("remote rejected\\n  ✓ forged-headline");
  expect(rendered).toContain("first evidence\\n");
  expect(rendered).toContain("forged-evidence");
  expect(report.findings[0]?.headline).toBe(headline);
  expect(report.findings[0]?.evidence).toEqual([evidence]);
});

test("exit code follows fail only", () => {
  const report = sampleReport();
  expect({ ...report.summary.counts, unverified: report.summary.unverified }).toEqual({
    pass: 2,
    warn: 1,
    fail: 1,
    unknown: 1,
    unverified: 2,
  });
  expect(reportExitCode(report)).toBe(1);
});
