/**
 * Diagnostic tool host: argv serialization, in-process capture (no subprocess,
 * no parent-stream writes), manifest whitelist governance and the transport
 * status mapping (auth → no_permission, timeout → timeout, empty → no_data).
 */
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  BailianError,
  DOCTOR_TOOL_MANIFEST,
  ExitCode,
  buildSources,
  defineCommand,
  isDoctorTool,
  type AnyCommand,
  type CommandContext,
  type FlagsDef,
} from "bailian-cli-core";
import { invokeCommandInProcess, serializeToolArgs } from "../src/doctor/invoke.ts";
import { createDoctorToolHost } from "../src/doctor/tool-host.ts";

const identity = {
  binName: "bl",
  version: "0.0.0-test",
  clientName: "bailian-cli-test",
  npmPackage: "bailian-cli",
};
const localize = (text: { "en-US": string; "zh-CN": string } | string): string =>
  typeof text === "string" ? text : text["en-US"];
const sources = buildSources({});

const streamSpies: ReturnType<typeof vi.spyOn>[] = [];
afterEach(() => {
  for (const spy of streamSpies.splice(0)) spy.mockRestore();
});

/** Guard the parent's stdout/stderr: a tool call must never write to them. */
function guardParentStreams(): void {
  streamSpies.push(
    vi.spyOn(process.stdout, "write").mockImplementation(() => true),
    vi.spyOn(process.stderr, "write").mockImplementation(() => true),
  );
}

function echoCommand(behavior?: (ctx: CommandContext) => void): AnyCommand {
  return defineCommand({
    description: { "en-US": "Echo flags", "zh-CN": "回显参数" },
    auth: "none",
    flags: {
      model: {
        type: "string",
        valueHint: "<model>",
        description: { "en-US": "Model", "zh-CN": "模型" },
      },
      days: {
        type: "number",
        valueHint: "<days>",
        description: { "en-US": "Days", "zh-CN": "天数" },
      },
      deep: { type: "switch", description: { "en-US": "Deep", "zh-CN": "深度" } },
    },
    positionals: [{ name: "code", valueHint: "<code>", required: false }],
    async run(ctx) {
      behavior?.(ctx);
      ctx.output.result(
        {
          model: ctx.flags.model ?? null,
          days: ctx.flags.days ?? null,
          deep: ctx.flags.deep,
          positionals: ctx.positionals,
        },
        { text: "echo" },
      );
    },
  }) as AnyCommand;
}

function failingCommand(error: BailianError): AnyCommand {
  return defineCommand({
    description: { "en-US": "Fail", "zh-CN": "失败" },
    auth: "none",
    async run() {
      throw error;
    },
  }) as AnyCommand;
}

describe("serializeToolArgs", () => {
  const defs: FlagsDef = {
    modelName: { type: "string", valueHint: "<model>", description: "model" },
    days: { type: "number", valueHint: "<days>", description: "days" },
    deep: { type: "switch", description: "deep" },
    tag: { type: "array", valueHint: "<tag>", description: "tag" },
  };

  test("camelCase keys become kebab argv tokens with typed values", () => {
    expect(
      serializeToolArgs({ modelName: "qwen-plus", days: 7, deep: true, tag: ["a", "b"] }, defs),
    ).toEqual(["--model-name", "qwen-plus", "--days", "7", "--deep", "--tag", "a", "--tag", "b"]);
  });

  test("undefined, null and false values are omitted; switches emit no value", () => {
    expect(
      serializeToolArgs({ modelName: undefined, days: null, deep: false, tag: [] }, defs),
    ).toEqual([]);
    expect(serializeToolArgs({ deep: true }, defs)).toEqual(["--deep"]);
  });
});

describe("invokeCommandInProcess", () => {
  test("captures the JSON result and warnings without touching parent streams", async () => {
    guardParentStreams();
    const invoked = await invokeCommandInProcess({
      command: echoCommand((ctx) => {
        ctx.output.warning({
          code: "DOCTOR_TEST_WARNING",
          message: { "en-US": "heads up", "zh-CN": "注意" },
        });
      }),
      path: ["auth", "status"],
      args: { model: "qwen-plus", days: 3, deep: true },
      identity,
      sources,
      localize,
    });
    expect(invoked.ok).toBe(true);
    expect(invoked.result).toEqual({
      model: "qwen-plus",
      days: 3,
      deep: true,
      positionals: {},
    });
    expect(invoked.warnings).toHaveLength(1);
    expect(JSON.stringify(invoked.warnings[0])).toContain("DOCTOR_TEST_WARNING");
    for (const spy of streamSpies) expect(spy).not.toHaveBeenCalled();
  });

  test("positional values reach the command context", async () => {
    const invoked = await invokeCommandInProcess({
      command: echoCommand(),
      path: ["doctor", "error"],
      args: {},
      positionals: { code: "InvalidApiKey" },
      identity,
      sources,
      localize,
    });
    expect(invoked.ok).toBe(true);
    expect(invoked.result).toMatchObject({ positionals: { code: "InvalidApiKey" } });
  });

  test("command validate failures surface as USAGE without running", async () => {
    const command = defineCommand({
      description: { "en-US": "Validated", "zh-CN": "校验" },
      auth: "none",
      flags: {
        model: {
          type: "string",
          valueHint: "<model>",
          description: { "en-US": "Model", "zh-CN": "模型" },
        },
      },
      validate: (flags) =>
        flags.model === "bad"
          ? { "en-US": "model must not be bad", "zh-CN": "model 不能为 bad" }
          : undefined,
      async run() {
        throw new Error("run must not happen");
      },
    }) as AnyCommand;
    const invoked = await invokeCommandInProcess({
      command,
      path: ["auth", "status"],
      args: { model: "bad" },
      identity,
      sources,
      localize,
    });
    expect(invoked.ok).toBe(false);
    expect(invoked.error).toMatchObject({ code: "USAGE", exitCode: 2 });
    expect(invoked.error!.message).toContain("model must not be bad");
  });

  test("unknown flags fail parsing before any stage runs", async () => {
    const invoked = await invokeCommandInProcess({
      command: echoCommand(),
      path: ["auth", "status"],
      args: { notAFlag: "x" },
      identity,
      sources,
      localize,
    });
    expect(invoked.ok).toBe(false);
    expect(invoked.error).toMatchObject({ code: "USAGE", exitCode: 2 });
  });

  test("server errors pass through verbatim with api context", async () => {
    const invoked = await invokeCommandInProcess({
      command: failingCommand(
        new BailianError("server boom", ExitCode.GENERAL, undefined, {
          api: { httpStatus: 500, apiCode: "InternalError", requestId: "req-1" },
        }),
      ),
      path: ["monitor", "errors"],
      args: {},
      identity,
      sources,
      localize,
    });
    expect(invoked.ok).toBe(false);
    expect(invoked.error).toMatchObject({
      code: "GENERAL",
      message: "server boom",
      exitCode: 1,
      httpStatus: 500,
      apiCode: "InternalError",
      requestId: "req-1",
    });
  });
});

describe("createDoctorToolHost", () => {
  function makeHost(commands: Record<string, AnyCommand>) {
    return createDoctorToolHost({ commands, identity, sources, localize });
  }

  test("list exposes the baseline whitelist when no product commands are registered", () => {
    expect(makeHost({}).list()).toEqual(DOCTOR_TOOL_MANIFEST);
  });

  test("list derives read-only product commands and never write or risk commands", () => {
    const command = (extra: Partial<AnyCommand> = {}) =>
      ({ description: "x", ...extra }) as AnyCommand;
    const host = makeHost({
      "billing trend": command({ auth: "openapi" }),
      "usage models": command({ auth: "openapi" }),
      "billing details": command(),
      "monitor errors": command({ auth: "console" }),
      "billing export": command(),
      "auth logout": command(),
      "token-plan create-key": command(),
      "deploy delete": command({ risk: { level: "high", message: "x" } }),
      "text chat": command(),
    });
    const tools = host.list().map((entry) => entry.commandPath.join(" "));
    expect(tools).toEqual(
      expect.arrayContaining(["billing trend", "usage models", "billing details"]),
    );
    expect(tools).not.toEqual(
      expect.arrayContaining([
        "billing export",
        "auth logout",
        "token-plan create-key",
        "deploy delete",
        "text chat",
      ]),
    );
    for (const entry of host.list()) expect(entry.readOnly).toBe(true);
    const derived = host.list().filter((entry) => !isDoctorTool(entry.tool));
    expect(derived.map((entry) => [entry.tool, entry.credential])).toEqual([
      ["billing.trend", "apiKey"],
      ["usage.models", "apiKey"],
      ["billing.details", "none"],
    ]);
    // "monitor errors" is a baseline path: the baseline entry wins over derivation.
    expect(
      host.list().filter((entry) => entry.commandPath.join(" ") === "monitor errors"),
    ).toHaveLength(1);
    expect(isDoctorTool("monitor.errors")).toBe(true);
  });

  test("unknown tools are rejected by validate and call", async () => {
    const host = makeHost({});
    expect(await host.validate("rm.rf", {})).toMatchObject({ ok: false });
    const result = await host.call({ tool: "rm.rf", args: {} });
    expect(result.status).toBe("error");
    expect(result.error!.message).toContain("tool not registered");
  });

  test("manifest tools missing from the command map are not callable", async () => {
    const host = makeHost({});
    const result = await host.call({ tool: "auth.status", args: {} });
    expect(result).toMatchObject({ status: "error", error: { code: "GENERAL" } });
    expect(result.error!.message).toContain("tool not registered");
  });

  test("args are validated against the target command's own flag defs", async () => {
    const host = makeHost({ "auth status": echoCommand() });
    expect(await host.validate("auth.status", { model: "qwen-plus", days: 7 })).toMatchObject({
      ok: true,
      resolvedArgs: { model: "qwen-plus", days: 7 },
    });
    expect(await host.validate("auth.status", { bogus: "x" })).toMatchObject({ ok: false });
    const invalid = await host.call({ tool: "auth.status", args: { bogus: "x" } });
    expect(invalid).toMatchObject({ status: "error", error: { code: "USAGE" } });
  });

  test("empty arrays become no_data; non-empty results stay ok", async () => {
    const empty = defineCommand({
      description: { "en-US": "Empty", "zh-CN": "空" },
      auth: "none",
      async run(ctx) {
        ctx.output.result([], { text: "none" });
      },
    }) as AnyCommand;
    const host = makeHost({ "auth status": empty, "config show": echoCommand() });
    expect(await host.call({ tool: "auth.status", args: {} })).toMatchObject({ status: "no_data" });
    expect(await host.call({ tool: "config.show", args: { model: "qwen-plus" } })).toMatchObject({
      status: "ok",
    });
  });

  test.each([
    { exitCode: ExitCode.AUTH, status: "no_permission" },
    { exitCode: ExitCode.TIMEOUT, status: "timeout" },
    { exitCode: ExitCode.GENERAL, status: "error" },
    { exitCode: ExitCode.NETWORK, status: "error" },
  ])("exit code $exitCode maps to tool status $status", async ({ exitCode, status }) => {
    const host = makeHost({
      "auth status": failingCommand(new BailianError("transport failure", exitCode)),
    });
    const result = await host.call({ tool: "auth.status", args: {} });
    expect(result.status).toBe(status);
    expect(result.error!.message).toBe("transport failure");
  });
});
