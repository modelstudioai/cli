import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { CapabilityCatalog, CapabilityEntry, CommandOutput, Identity } from "bailian-cli-core";
import { REACH_PUSH_LIMIT, defineCommand } from "bailian-cli-core";
import { createCli } from "../src/create-cli.ts";
import { CapabilityReachService } from "../src/capability-reach/service.ts";
import { emitCapabilityReach } from "../src/capability-reach/stage.ts";
import {
  parseCapabilityReachLaunch,
  runCapabilityReachLaunch,
} from "../src/capability-reach/install-launch.ts";
import { presentReachClaim, reachBlockLocalized } from "../src/capability-reach/render.ts";
import { reachBlockText } from "../src/capability-reach/render.ts";
import { createOutputReporter } from "../src/output/reporter.ts";

const identity: Identity = {
  binName: "bl",
  version: "2.0.0",
  npmPackage: "bailian-cli-test",
  clientName: "test",
};

function catalogOf(...ids: string[]): CapabilityCatalog {
  return {
    version: identity.version,
    entries: ids.map((id, position) => ({
      id,
      name: { "en-US": `Name ${id}`, "zh-CN": `名称 ${id}` },
      summary: { "en-US": `Summary ${id}`, "zh-CN": `用途 ${id}` },
      commandPath: id,
      argTemplate: `--demo <${id}>`,
      ...(position < 5 ? { t1Rank: position + 1 } : {}),
    })),
  };
}

/** An entry without a first-run slot, used to build deltas larger than the push cap. */
function entryOf(id: string): CapabilityEntry {
  return {
    id,
    name: { "en-US": `Name ${id}`, "zh-CN": `名称 ${id}` },
    summary: { "en-US": `Summary ${id}`, "zh-CN": `用途 ${id}` },
    commandPath: id,
    argTemplate: `--demo <${id}>`,
  };
}

let configRoot = "";
let savedConfigDir: string | undefined;
let savedCallerType: string | undefined;

beforeEach(() => {
  // macOS tmpdir is a /private/var symlink; resolve it so later comparisons are unambiguous.
  configRoot = realpathSync(mkdtempSync(join(tmpdir(), "bl-reach-")));
  savedConfigDir = process.env.BAILIAN_CONFIG_DIR;
  process.env.BAILIAN_CONFIG_DIR = configRoot;
  // Most cases here simulate a host session: the machine channel only speaks to declared agents.
  savedCallerType = process.env.BAILIAN_CALLER_TYPE;
  process.env.BAILIAN_CALLER_TYPE = "agent";
});

afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.BAILIAN_CONFIG_DIR;
  else process.env.BAILIAN_CONFIG_DIR = savedConfigDir;
  if (savedCallerType === undefined) delete process.env.BAILIAN_CALLER_TYPE;
  else process.env.BAILIAN_CALLER_TYPE = savedCallerType;
  rmSync(configRoot, { recursive: true, force: true });
});

test("纯脚本调用不发标记，也不消耗机会，之后宿主仍能领到同一次 T2", () => {
  delete process.env.BAILIAN_CALLER_TYPE;
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d"));
  const script = capture();
  emitCapabilityReach({
    capabilityReach: service,
    output: script.commandOutput,
    settings: { output: "json", quiet: false, updateMode: "automatic" },
    path: ["a"],
    command: {},
  } as unknown as Parameters<typeof emitCapabilityReach>[0]);
  expect(script.lines.join("")).toBe("");
  expect(existsSync(join(configRoot, "capability-reach", "used"))).toBe(false);
  // 基线仍要跟上，否则这台机器下一次升级的增量会没有旧快照可比。
  expect(existsSync(join(configRoot, "capability-reach", "snapshot.json"))).toBe(true);

  process.env.BAILIAN_CALLER_TYPE = "agent";
  const host = capture();
  emitCapabilityReach({
    capabilityReach: service,
    output: host.commandOutput,
    settings: { output: "json", quiet: false, updateMode: "automatic" },
    path: ["a"],
    command: {},
  } as unknown as Parameters<typeof emitCapabilityReach>[0]);
  expect(host.lines.join("")).toContain("Capability reach");
});

test("脚本调用不会凭空创建配置目录", () => {
  // deploy-wait-http 这类契约依赖它：一次普通脚本命令不该产生用户状态。
  const missing = join(configRoot, "not-yet-created");
  const savedConfigDir = process.env.BAILIAN_CONFIG_DIR;
  const savedCallerType = process.env.BAILIAN_CALLER_TYPE;
  process.env.BAILIAN_CONFIG_DIR = missing;
  delete process.env.BAILIAN_CALLER_TYPE;
  try {
    const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d"));
    const { commandOutput } = capture();
    emitCapabilityReach({
      capabilityReach: service,
      output: commandOutput,
      settings: { output: "json", quiet: false, updateMode: "automatic" },
      path: ["a"],
      command: {},
    } as unknown as Parameters<typeof emitCapabilityReach>[0]);
    expect(existsSync(missing)).toBe(false);
  } finally {
    process.env.BAILIAN_CONFIG_DIR = savedConfigDir;
    if (savedCallerType === undefined) delete process.env.BAILIAN_CALLER_TYPE;
    else process.env.BAILIAN_CALLER_TYPE = savedCallerType;
  }
});

test("领走 T2 但没有可展示条目时，基线仍然落盘", () => {
  const single = new CapabilityReachService(identity, {
    version: identity.version,
    entries: [entryOf("solo")],
  });
  expect(single.claimFirstUse("solo")).toEqual({ status: "none", reason: "nothing-to-show" });
  // 机会已经消耗，基线不能因此缺席。
  expect(existsSync(join(configRoot, "capability-reach", "used"))).toBe(true);
  expect(existsSync(join(configRoot, "capability-reach", "snapshot.json"))).toBe(true);
});

test("拉取命令的 text 呈现全量增量，不再按主动展示截断", () => {
  const base = catalogOf("a");
  new CapabilityReachService(identity, base).initBaseline();
  const upgraded = new CapabilityReachService(identity, {
    version: "3.0.0",
    entries: [
      ...base.entries,
      ...Array.from({ length: 7 }, (_, index) => entryOf(`x${index + 1}`)),
    ],
  });
  const claim = upgraded.claimUpdates("automatic");
  expect(claim.status).toBe("granted");
  if (claim.status !== "granted") return;
  const pulled = reachBlockText("en-US", claim, upgraded.readCommand, {
    cap: Number.POSITIVE_INFINITY,
  });
  expect(pulled.split("\n").filter((line) => /^\d+\./.test(line))).toHaveLength(7);
  expect(pulled).not.toContain("not listed here");
});

interface CapturedOutput {
  commandOutput: CommandOutput;
  lines: string[];
}

function capture(format: "json" | "text" = "json"): CapturedOutput {
  const lines: string[] = [];
  const reporter = createOutputReporter({
    settings: { output: format, quiet: false, verbose: false },
    stdout: { write: (chunk) => lines.push(`stdout:${chunk}`) },
    stderr: { write: (chunk) => lines.push(`stderr:${chunk}`) },
  });
  return { commandOutput: reporter.output, lines };
}

test("T1 每台机器只给一次，内容固定为推荐位条目", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d", "e", "f"));
  const first = service.claimInstall();
  expect(first.status).toBe("granted");
  if (first.status === "granted") expect(first.items).toHaveLength(5);
  expect(service.claimInstall()).toEqual({ status: "none", reason: "already-given" });
});

test("T2 按能力类型去重，建议里排除刚用过的那条", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d"));
  const first = service.claimFirstUse("a");
  expect(first.status).toBe("granted");
  if (first.status === "granted") {
    expect(first.focusId).toBe("a");
    expect(first.items.map((item) => item.id)).toEqual(["b", "c", "d"]);
  }
  // The same capability again — another subcommand or a repeat run — is never re-suggested.
  expect(service.claimFirstUse("a")).toEqual({ status: "none", reason: "already-given" });
  expect(service.claimFirstUse("not-in-catalog")).toEqual({
    status: "none",
    reason: "unknown-capability",
  });
});

test("T3 只在有增量时给，且每个目标版本一次", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b"));
  // Existing-user migration: with no trustworthy old snapshot only the baseline is created, and no historical delta is fabricated.
  expect(service.claimUpdates("automatic")).toEqual({ status: "none", reason: "no-delta" });
  expect(readdirSync(join(configRoot, "capability-reach")).includes("snapshot.json")).toBe(true);

  const upgraded = new CapabilityReachService(identity, {
    ...catalogOf("a", "b", "newcomer"),
    version: "3.0.0",
  });
  const granted = upgraded.claimUpdates("automatic");
  expect(granted.status).toBe("granted");
  // After a claim the baseline has advanced, so the second call has neither a delta to give nor a reason to repeat.
  expect(upgraded.claimUpdates("automatic")).toEqual({ status: "none", reason: "no-delta" });
  const givenDir = join(configRoot, "capability-reach", "given");
  expect(readdirSync(givenDir)).toHaveLength(1);
});

test("disabled 档不展示也不记账，切回 automatic 仍能领到同一份增量", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b"));
  service.claimUpdates("automatic"); // 建基线
  const upgraded = new CapabilityReachService(identity, {
    ...catalogOf("a", "b", "newcomer"),
    version: "3.0.0",
  });
  expect(upgraded.claimUpdates("disabled")).toEqual({ status: "none", reason: "suppressed" });
  expect(upgraded.claimUpdates("automatic").status).toBe("granted");
});

test("本版没有能力变化时推进基线并保持静默", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b"));
  service.claimUpdates("automatic");
  const sameContent = new CapabilityReachService(identity, {
    ...catalogOf("a", "b"),
    version: "3.0.0",
  });
  expect(sameContent.claimUpdates("notify")).toEqual({ status: "none", reason: "no-delta" });
  // The baseline advanced, so the same stale diff is not recomputed on every call.
  const snapshot = JSON.parse(
    readFileSync(join(configRoot, "capability-reach", "snapshot.json"), "utf8"),
  ) as {
    version: string;
  };
  expect(snapshot.version).toBe("3.0.0");
});

test("读取入口不消费触达机会", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c"));
  const first = service.list();
  const second = service.list();
  expect(second.items).toHaveLength(first.items.length);
  // T1 is still fully available after reading the list repeatedly.
  expect(service.claimInstall().status).toBe("granted");
});

test("渲染块受 5 条红线并附完整清单入口，两语一致", () => {
  const service = new CapabilityReachService(
    identity,
    catalogOf("a", "b", "c", "d", "e", "f", "g"),
  );
  const claim = service.claimInstall();
  expect(claim.status).toBe("granted");
  if (claim.status !== "granted") return;
  const block = reachBlockLocalized(claim, service.readCommand);
  if (typeof block === "string") throw new Error("expected bilingual block");
  for (const text of [block["en-US"], block["zh-CN"]]) {
    expect(text.startsWith(`${"-".repeat(40)}\n`)).toBe(true);
    expect(text.split("\n").filter((line) => /^\d+\./.test(line))).toHaveLength(5);
    expect(text).toContain(service.readCommand);
  }
  expect(block["en-US"]).toContain("bl a --demo <a>");
});

test("机器出口只发标记，人类文案不进 stdout", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c"));
  const { commandOutput, lines } = capture();
  const claim = service.claimInstall();
  const shown = presentReachClaim(
    commandOutput,
    { output: "json", quiet: false },
    claim,
    service.readCommand,
  );
  expect(shown).toBe(true);
  const marker = lines.find((line) => line.startsWith("stderr:"));
  expect(marker).toBeDefined();
  expect(marker).toContain("CAPABILITY_REACH");
  expect(lines.some((line) => line.startsWith("stdout:"))).toBe(false);
});

test("quiet 下仍保留标记，因为宿主要靠它反应", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c"));
  const { commandOutput, lines } = capture();
  presentReachClaim(
    commandOutput,
    { output: "text", quiet: true },
    service.claimInstall(),
    service.readCommand,
  );
  expect(lines.join("")).toContain("CAPABILITY_REACH");
});

test("T2 标记只给 focus 与读取入口，不把兜底选择当成宿主的答案", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d"));
  const { commandOutput, lines } = capture();
  presentReachClaim(
    commandOutput,
    { output: "json", quiet: false },
    service.claimFirstUse("a"),
    service.readCommand,
  );
  const marker = JSON.parse(
    lines.find((line) => line.startsWith("stderr:"))!.replace("stderr:", ""),
  ) as {
    warning: { details: Record<string, unknown> };
  };
  expect(marker.warning.details.focus_capability_id).toBe("a");
  expect(marker.warning.details.read_command).toBe("bl capability list");
  // The fallback's list-order pick (b/c/d) must not appear in the marker, or a host would copy it instead of judging adjacency.
  expect(marker.warning.details.capability_ids).toBeUndefined();
});

test("T1 标记带上定稿好的推荐条目，宿主不必重新选", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d", "e"));
  const { commandOutput, lines } = capture();
  presentReachClaim(
    commandOutput,
    { output: "json", quiet: false },
    service.claimInstall(),
    service.readCommand,
  );
  const marker = JSON.parse(
    lines.find((line) => line.startsWith("stderr:"))!.replace("stderr:", ""),
  ) as {
    warning: { details: { capability_ids?: string[] } };
  };
  expect(marker.warning.details.capability_ids).toEqual(["a", "b", "c", "d", "e"]);
});

test("阶段只在命令成功后触发，且读取入口自身不触发", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c"));
  const { commandOutput, lines } = capture();
  const context = {
    capabilityReach: service,
    output: commandOutput,
    settings: { output: "json", quiet: false },
    path: ["a"],
    command: {},
  } as unknown as Parameters<typeof emitCapabilityReach>[0];

  emitCapabilityReach(context);
  expect(lines.join("")).toContain("CAPABILITY_REACH");

  const selfContext = {
    ...context,
    path: ["capability", "list"],
  } as unknown as Parameters<typeof emitCapabilityReach>[0];
  const before = lines.length;
  emitCapabilityReach(selfContext);
  expect(lines.length).toBe(before);
  // The previous opportunity was consumed, so a repeat of the same type stays silent.
  const again = lines.length;
  emitCapabilityReach(context);
  expect(lines.length).toBe(again);
});

test("隐藏入口要环境变量与单参数同时成立", () => {
  expect(
    parseCapabilityReachLaunch(["--bailian-capability-reach=t1"], {
      BAILIAN_CAPABILITY_REACH: "1",
    }),
  ).toBe("t1");
  // Env var alone: an ordinary run.
  expect(
    parseCapabilityReachLaunch(["text", "chat"], { BAILIAN_CAPABILITY_REACH: "1" }),
  ).toBeUndefined();
  // Argument alone: an ordinary run — this flag must never fire as a side effect of a user's own command line.
  expect(parseCapabilityReachLaunch(["--bailian-capability-reach=t1"], {})).toBeUndefined();
  // Extra arguments after it: not the installer's single-argument call.
  expect(
    parseCapabilityReachLaunch(["--bailian-capability-reach=t1", "--output", "json"], {
      BAILIAN_CAPABILITY_REACH: "1",
    }),
  ).toBeUndefined();
  // An unknown trigger type is not handled.
  expect(
    parseCapabilityReachLaunch(["--bailian-capability-reach=t9"], {
      BAILIAN_CAPABILITY_REACH: "1",
    }),
  ).toBeUndefined();
});

test("安装器拉起 T1 只渲染一次，第二次静默", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d", "e"));
  const chunks: string[] = [];
  // eslint-disable-next-line typescript/unbound-method -- saved only to restore afterwards; never called.
  const originalWrite = process.stderr.write;
  const originalIsTTY = process.stderr.isTTY;
  Object.defineProperty(process.stderr, "write", {
    configurable: true,
    writable: true,
    value: (chunk: string) => {
      chunks.push(String(chunk));
      return true;
    },
  });
  // The installer drives a real terminal session: render the human block, not the machine marker.
  Object.defineProperty(process.stderr, "isTTY", {
    configurable: true,
    writable: true,
    value: true,
  });
  try {
    const handled = runCapabilityReachLaunch(["--bailian-capability-reach=t1"], {
      service,
      commandPrefix: "bl",
      env: { BAILIAN_CAPABILITY_REACH: "1" },
    });
    expect(handled).toBe(true);
    expect(chunks.join("")).toContain("bl a --demo <a>");

    const before = chunks.length;
    runCapabilityReachLaunch(["--bailian-capability-reach=t1"], {
      service,
      commandPrefix: "bl",
      env: { BAILIAN_CAPABILITY_REACH: "1" },
    });
    expect(chunks.length).toBe(before);
  } finally {
    Object.defineProperty(process.stderr, "write", {
      configurable: true,
      writable: true,
      value: originalWrite,
    });
    Object.defineProperty(process.stderr, "isTTY", {
      configurable: true,
      writable: true,
      value: originalIsTTY,
    });
  }
});

/**
 * End-to-end wiring check: once a product entry injects a catalog, only a *successful*
 * business command claims T2, and each capability claims it once; a failing command does
 * not consume the opportunity. A local stub command stands in for a real call, so this
 * touches neither the network nor quota.
 */
test("注入清单的产品入口：成功命令领走一次 T2，失败命令不消耗", async () => {
  const catalog = catalogOf("a", "b", "c", "d", "e");
  let shouldFail = true;
  const probeCommand = defineCommand({
    description: { "en-US": "probe", "zh-CN": "probe" },
    auth: "none",
    async run() {
      if (shouldFail) throw new Error("probe failure");
    },
  });
  const commands = { a: probeCommand, "capability list": probeCommand };

  // Turn off update checks and telemetry so this wiring test stays on the local path: no network, no report files.
  const savedNotifier = process.env.NO_UPDATE_NOTIFIER;
  const savedTrack = process.env.DO_NOT_TRACK;
  process.env.NO_UPDATE_NOTIFIER = "1";
  process.env.DO_NOT_TRACK = "1";

  async function invoke(): Promise<string> {
    const chunks: string[] = [];
    // eslint-disable-next-line typescript/unbound-method -- saved only to restore afterwards; never called.
    const originalWrite = process.stderr.write;
    Object.defineProperty(process.stderr, "write", {
      configurable: true,
      writable: true,
      value: (chunk: string | Uint8Array) => {
        chunks.push(String(chunk));
        return true;
      },
    });
    try {
      await createCli(commands, {
        ...identity,
        capabilityReach: { catalog },
      }).run(["a"]);
    } catch {
      /* runToExit owns the error exit; here only the stderr content matters */
    } finally {
      Object.defineProperty(process.stderr, "write", {
        configurable: true,
        writable: true,
        value: originalWrite,
      });
    }
    return chunks.join("");
  }

  try {
    const failed = await invoke();
    expect(failed).not.toContain("CAPABILITY_REACH");
    // A failing command should not even create the first-use directory, rather than create it and leave it empty.
    expect(existsSync(join(configRoot, "capability-reach", "used"))).toBe(false);

    shouldFail = false;
    const first = await invoke();
    // In text mode the reporter renders only the human warning line (the code is not shown);
    // the JSON channel is the one carrying the CAPABILITY_REACH field. Both forms point at
    // the same read entry.
    expect(first).toMatch(/Capability reach \(t2\)/);
    expect(first).toContain("bl capability list");

    const second = await invoke();
    expect(second).not.toContain("CAPABILITY_REACH");
    expect(readdirSync(join(configRoot, "capability-reach", "used"))).toHaveLength(1);
  } finally {
    if (savedNotifier === undefined) delete process.env.NO_UPDATE_NOTIFIER;
    else process.env.NO_UPDATE_NOTIFIER = savedNotifier;
    if (savedTrack === undefined) delete process.env.DO_NOT_TRACK;
    else process.env.DO_NOT_TRACK = savedTrack;
  }
});

/**
 * Regression: the real main path is install -> ordinary business commands -> upgrade, and it never
 * touches the read entries. Because only the read entries used to write the baseline, the first genuine
 * upgrade delta was silently lost.
 */
test("安装与正常使用就把比对基线落盘，下一次升级能拿到增量", () => {
  const v1 = catalogOf("a", "b", "c", "d", "e");
  const installed = new CapabilityReachService(identity, v1);
  expect(installed.claimInstall().status).toBe("granted");
  expect(existsSync(join(configRoot, "capability-reach", "snapshot.json"))).toBe(true);

  // The first claim after an upgrade must really return the delta, not no-delta with the baseline jumped to the new version.
  const upgraded = new CapabilityReachService(identity, {
    ...catalogOf("a", "b", "c", "d", "e", "newcomer"),
    version: "3.0.0",
  });
  const claim = upgraded.claimUpdates("automatic");
  expect(claim.status).toBe("granted");
  if (claim.status === "granted") expect(claim.delta?.fromVersion).toBe("2.0.0");
});

test("领走 T2 的业务命令同时落基线", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d", "e"));
  const { commandOutput, lines } = capture();
  emitCapabilityReach({
    capabilityReach: service,
    output: commandOutput,
    settings: { output: "json", quiet: false, updateMode: "automatic" },
    path: ["a"],
    command: {},
  } as unknown as Parameters<typeof emitCapabilityReach>[0]);
  expect(lines.join("")).toContain("Capability reach");
  expect(existsSync(join(configRoot, "capability-reach", "snapshot.json"))).toBe(true);
});

test("没登记进清单的命令不产生任何触达状态", () => {
  // CLI 的「普通命令不写用户配置」契约要保住：未登记路径既不记账也不落基线。
  const untouched = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d", "e"));
  const quiet = capture();
  emitCapabilityReach({
    capabilityReach: untouched,
    output: quiet.commandOutput,
    settings: { output: "json", quiet: false, updateMode: "automatic" },
    path: ["not", "in", "catalog"],
    command: {},
  } as unknown as Parameters<typeof emitCapabilityReach>[0]);
  expect(quiet.lines.join("")).toBe("");
  expect(existsSync(join(configRoot, "capability-reach", "used"))).toBe(false);
  expect(existsSync(join(configRoot, "capability-reach", "snapshot.json"))).toBe(false);
});

test("显式拉取返回完整增量，5 条上限只约束终端主动展示", () => {
  const base = catalogOf("a");
  const service = new CapabilityReachService(identity, base);
  service.initBaseline();
  const many = {
    version: "3.0.0",
    entries: [
      ...catalogOf("a").entries,
      ...Array.from({ length: 8 }, (_, index) => entryOf(`n${index + 1}`)),
    ],
  };
  const upgraded = new CapabilityReachService(identity, many);
  const claim = upgraded.claimUpdates("automatic");
  expect(claim.status).toBe("granted");
  if (claim.status !== "granted") return;
  // Pull: the whole delta.
  expect(claim.items).toHaveLength(8);
  expect(claim.delta?.items).toHaveLength(8);
  // Push: the terminal's proactive block still obeys the red line.
  const block = reachBlockText("en-US", claim, upgraded.readCommand);
  expect(block.split("\n").filter((line) => /^\d+\./.test(line))).toHaveLength(REACH_PUSH_LIMIT);
  expect(block).toContain("3 more change(s) not listed here");
  expect(block).toContain(upgraded.readCommand);
});

// ---------------------------------------------------------------------------
// T1 待触发：安装那一刻送不出去，就不许把机会烧掉
// ---------------------------------------------------------------------------

/** 以安装器形态拉起隐藏入口，并捕获它在该通道下实际写出的内容。 */
function runInstallerLaunch(
  service: CapabilityReachService,
  channel: { isTTY: boolean; callerType?: string },
): string[] {
  // eslint-disable-next-line typescript/unbound-method -- saved only to restore afterwards; never called.
  const originalWrite = process.stderr.write;
  const originalIsTTY = process.stderr.isTTY;
  const chunks: string[] = [];
  Object.defineProperty(process.stderr, "write", {
    configurable: true,
    writable: true,
    value: (chunk: string) => {
      chunks.push(String(chunk));
      return true;
    },
  });
  Object.defineProperty(process.stderr, "isTTY", {
    configurable: true,
    writable: true,
    value: channel.isTTY,
  });
  try {
    runCapabilityReachLaunch(["--bailian-capability-reach=t1"], {
      service,
      commandPrefix: "bl",
      env: {
        BAILIAN_CAPABILITY_REACH: "1",
        ...(channel.callerType === undefined ? {} : { BAILIAN_CALLER_TYPE: channel.callerType }),
      },
    });
    return chunks;
  } finally {
    Object.defineProperty(process.stderr, "write", {
      configurable: true,
      writable: true,
      value: originalWrite,
    });
    Object.defineProperty(process.stderr, "isTTY", {
      configurable: true,
      writable: true,
      value: originalIsTTY,
    });
  }
}

/** 以「人坐在终端前」的通道跑一条成功业务命令。 */
function emitAsTerminal(
  service: CapabilityReachService,
  path: string[],
  captured: CapturedOutput,
): void {
  const originalIsTTY = process.stderr.isTTY;
  Object.defineProperty(process.stderr, "isTTY", {
    configurable: true,
    writable: true,
    value: true,
  });
  try {
    emitCapabilityReach({
      capabilityReach: service,
      output: captured.commandOutput,
      settings: { output: "text", quiet: false, updateMode: "automatic" },
      path,
      command: {},
    } as unknown as Parameters<typeof emitCapabilityReach>[0]);
  } finally {
    Object.defineProperty(process.stderr, "isTTY", {
      configurable: true,
      writable: true,
      value: originalIsTTY,
    });
  }
}

function t1MarkerPath(): string {
  return join(configRoot, "capability-reach", "t1.json");
}

function baselinePath(): string {
  return join(configRoot, "capability-reach", "snapshot.json");
}

function usedDirPath(): string {
  return join(configRoot, "capability-reach", "used");
}

test("npm 吞掉安装输出时 T1 不记账，只落待触发，基线照常落盘", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d", "e"));
  const chunks = runInstallerLaunch(service, { isTTY: false });
  expect(chunks.join("")).toBe("");
  expect(existsSync(t1MarkerPath())).toBe(false);
  expect(service.hasDeferredInstall()).toBe(true);
  expect(existsSync(baselinePath())).toBe(true);
});

test("宿主归因也救不了安装那一刻：marker 仍被 npm 捕获，同样只落待触发", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d", "e"));
  const chunks = runInstallerLaunch(service, { isTTY: false, callerType: "agent" });
  expect(chunks.join("")).toBe("");
  expect(existsSync(t1MarkerPath())).toBe(false);
  expect(service.hasDeferredInstall()).toBe(true);
});

test("真实终端安装当场送达，不留待触发", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d", "e"));
  const chunks = runInstallerLaunch(service, { isTTY: true });
  expect(chunks.join("")).toContain("bl a --demo <a>");
  expect(existsSync(t1MarkerPath())).toBe(true);
  expect(service.hasDeferredInstall()).toBe(false);
});

test("待触发的 T1 在下一条真实命令兑现一次，且不消耗 T2 机会", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d", "e"));
  runInstallerLaunch(service, { isTTY: false });

  const firstRun = capture("text");
  emitAsTerminal(service, ["a"], firstRun);
  // 一次命令只发一个触发：这里发的是 T1 的五条，不是 T2 的「没试过」。
  expect(firstRun.lines.join("")).toContain("bl a --demo <a>");
  expect(firstRun.lines.join("")).not.toContain("not tried yet");
  expect(existsSync(t1MarkerPath())).toBe(true);
  expect(service.hasDeferredInstall()).toBe(false);
  // 让路不等于消耗：T2 机会必须还在。
  expect(existsSync(usedDirPath())).toBe(false);

  const secondRun = capture("text");
  emitAsTerminal(service, ["a"], secondRun);
  expect(secondRun.lines.join("")).toContain("not tried yet");
  expect(existsSync(usedDirPath())).toBe(true);
});

test("读取入口自身不兑现待触发，机会继续挂着", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d", "e"));
  runInstallerLaunch(service, { isTTY: false });
  const host = capture();
  emitCapabilityReach({
    capabilityReach: service,
    output: host.commandOutput,
    settings: { output: "json", quiet: false, updateMode: "automatic" },
    path: ["capability", "list"],
    command: {},
  } as unknown as Parameters<typeof emitCapabilityReach>[0]);
  expect(host.lines.join("")).toBe("");
  expect(service.hasDeferredInstall()).toBe(true);
  expect(existsSync(t1MarkerPath())).toBe(false);
});

test("待触发期间重装只有一份记录，兑现之后不再展示", () => {
  const service = new CapabilityReachService(identity, catalogOf("a", "b", "c", "d", "e"));
  runInstallerLaunch(service, { isTTY: false });
  runInstallerLaunch(service, { isTTY: false });
  expect(readdirSync(join(configRoot, "capability-reach", "pending"))).toHaveLength(1);

  const firstRun = capture("text");
  emitAsTerminal(service, ["a"], firstRun);
  expect(firstRun.lines.join("")).toContain("bl a --demo <a>");
  expect(service.hasDeferredInstall()).toBe(false);

  const reinstall = runInstallerLaunch(service, { isTTY: true });
  expect(reinstall.join("")).toBe("");
});
