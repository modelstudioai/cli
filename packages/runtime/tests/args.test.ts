import { expect, test } from "vite-plus/test";
import { ExitCode, GLOBAL_FLAGS, type FlagsDef } from "bailian-cli-core";
import { parsePath, parseFlags } from "../src/args.ts";

const IMAGE_GENERATE_FLAGS = {
  prompt: { type: "string", valueHint: "<text>", description: "Image description", required: true },
  model: { type: "string", valueHint: "<model>", description: "Model ID" },
  image: { type: "array", valueHint: "<url>", description: "Image URL (repeatable)" },
  n: { type: "number", valueHint: "<count>", description: "Number of images" },
  watermark: { type: "boolean", valueHint: "<bool>", description: "Watermark" },
  thinking: {
    type: "boolean",
    valueHint: "[true|false]",
    implicitValue: true,
    description: "Thinking",
  },
  async: { type: "switch", description: "Return immediately" },
} satisfies FlagsDef;
const OPTS = { ...GLOBAL_FLAGS, ...IMAGE_GENERATE_FLAGS };

// ---- parsePath: routing (leading GLOBAL_FLAGS + command path + trailing flags) ----

test("parsePath splits leading bare tokens as the command path", () => {
  const r = parsePath(["image", "generate", "--prompt", "cat"]);
  expect(r.path).toEqual(["image", "generate"]);
  expect(r.rest).toEqual(["--prompt", "cat"]);
});

test("parsePath stops the path at the first trailing flag", () => {
  const r = parsePath(["speech"]);
  expect(r.path).toEqual(["speech"]);
  expect(r.rest).toEqual([]);
});

test("parsePath detects --help and --version in the flag region", () => {
  expect(parsePath(["image", "generate", "--help"]).hasHelpFlag).toBe(true);
  const v = parsePath(["--version"]);
  expect(v.hasVersionFlag).toBe(true);
  expect(v.path).toEqual([]);
  expect(v.rest).toEqual(["--version"]);
});

test("parsePath peels leading --config before the command path", () => {
  const r = parsePath(["--config", "token-plan", "config", "show"]);
  expect(r.path).toEqual(["config", "show"]);
  expect(r.rest).toEqual(["--config", "token-plan"]);
});

test("parsePath peels leading --config=value before the command path", () => {
  const r = parsePath(["--config=token-plan", "auth", "status"]);
  expect(r.path).toEqual(["auth", "status"]);
  expect(r.rest).toEqual(["--config=token-plan"]);
});

test("parsePath peels multiple leading global flags and keeps trailing flags", () => {
  const r = parsePath(["--verbose", "--config", "token-plan", "text", "chat", "--prompt", "hi"]);
  expect(r.path).toEqual(["text", "chat"]);
  expect(r.rest).toEqual(["--verbose", "--config", "token-plan", "--prompt", "hi"]);
});

test("parsePath still accepts global flags after the command path", () => {
  const r = parsePath(["config", "show", "--config", "token-plan", "--quiet"]);
  expect(r.path).toEqual(["config", "show"]);
  expect(r.rest).toEqual(["--config", "token-plan", "--quiet"]);
});

test("parsePath rejects unknown flags before the command path", () => {
  expect(() => parsePath(["--prompt", "hi", "text", "chat"])).toThrowError(
    expect.objectContaining({
      name: "UsageError",
      exitCode: ExitCode.USAGE,
      message: expect.stringContaining('Unknown flag "--prompt" before the command path'),
    }),
  );
});

test("parsePath rejects short flags before the command path", () => {
  expect(() => parsePath(["-h", "config", "show"])).toThrowError(
    expect.objectContaining({
      name: "UsageError",
      message: expect.stringContaining("Use the --long form"),
    }),
  );
});

test.each(["constructor", "to-string", "__proto__"])(
  "parsePath rejects inherited property --%s as a leading global flag",
  (flagName) => {
    expect(() => parsePath([`--${flagName}=ignored`, "config", "show"])).toThrowError(
      expect.objectContaining({ name: "UsageError", exitCode: ExitCode.USAGE }),
    );
  },
);

test.each([
  ["--config"],
  ["--timeout", "--quiet", "auth"],
  ["--timeout", "--help"],
  ["--config", "work", "--timeout", "--version"],
])(
  "parsePath leaves missing leading values for unified flag validation: %j",
  (...argumentsList) => {
    expect(parsePath(argumentsList)).toMatchObject({ path: [], rest: argumentsList });
  },
);

test.each([
  ["--timeout", "invalid"],
  ["--timeout", "0"],
  ["--timeout=-1"],
  ["--quiet=true"],
  ["--config", "first", "--config", "second"],
])("parsePath preserves raw leading values for later validation: %j", (...leadingFlags) => {
  expect(parsePath([...leadingFlags, "auth"])).toMatchObject({
    path: ["auth"],
    rest: leadingFlags,
  });
});

// ---- parseFlags: typed parsing ----

test("parseFlags parses string / number / switch", () => {
  const flags = parseFlags(["--prompt", "cat", "--n", "3", "--async"], OPTS);
  expect(flags.prompt).toBe("cat");
  expect(flags.n).toBe(3);
  expect(flags.async).toBe(true);
});

test("help mode skips required enforcement while still parsing supplied values", () => {
  expect(parseFlags(["--n", "2"], OPTS, undefined, { enforceRequired: false })).toMatchObject({
    n: 2,
  });
  expect(() =>
    parseFlags(["--n", "invalid"], OPTS, undefined, { enforceRequired: false }),
  ).toThrowError(expect.objectContaining({ exitCode: ExitCode.USAGE }));
});

test("parseFlags supports the --flag=value form", () => {
  expect(parseFlags(["--prompt=cat"], OPTS).prompt).toBe("cat");
});

test("parseFlags normalizes legacy choices and still validates the canonical value", () => {
  const flags = {
    mode: {
      type: "string",
      description: "Mode",
      valueHint: "<fast|full>",
      choices: ["fast", "full"],
      choiceAliases: { quick: "fast", broken: "missing" },
    },
  } as const;
  expect(parseFlags(["--mode=quick"], flags).mode).toBe("fast");
  for (const invalid of ["broken", "constructor"]) {
    expect(() => parseFlags(["--mode", invalid], flags)).toThrow(/fast, full/);
  }
});

test("parseFlags coerces boolean flags to real booleans", () => {
  expect(parseFlags(["--prompt", "x", "--watermark", "false"], OPTS).watermark).toBe(false);
  expect(parseFlags(["--prompt", "x", "--watermark=true"], OPTS).watermark).toBe(true);
});

test("parseFlags keeps omitted opt-in booleans undefined", () => {
  expect(parseFlags(["--prompt", "x"], OPTS).thinking).toBeUndefined();
});

test.each([
  { argumentsList: ["--prompt", "x", "--thinking"], expected: true },
  { argumentsList: ["--prompt", "x", "--thinking", "true"], expected: true },
  { argumentsList: ["--prompt", "x", "--thinking=true"], expected: true },
  { argumentsList: ["--prompt", "x", "--thinking", "false"], expected: false },
  { argumentsList: ["--prompt", "x", "--thinking=false"], expected: false },
  { argumentsList: ["--prompt", "x", "--thinking", "--async"], expected: true },
])("parseFlags parses opt-in boolean form $argumentsList", ({ argumentsList, expected }) => {
  const flags = parseFlags(argumentsList, OPTS);
  expect(flags.thinking).toBe(expected);
  expect(flags.async).toBe(argumentsList.includes("--async"));
});

test("parseFlags rejects invalid and repeated opt-in booleans", () => {
  expect(() => parseFlags(["--prompt", "x", "--thinking", "yes"], OPTS)).toThrowError(
    expect.objectContaining({ message: expect.stringContaining("true or false") }),
  );
  expect(() => parseFlags(["--prompt", "x", "--thinking", "--thinking=false"], OPTS)).toThrowError(
    expect.objectContaining({ message: expect.stringContaining("more than once") }),
  );
});

test("parseFlags keeps ordinary booleans value-required and switches unchanged", () => {
  expect(() => parseFlags(["--prompt", "x", "--watermark"], OPTS)).toThrowError(
    expect.objectContaining({ message: expect.stringContaining("requires a value") }),
  );
  expect(parseFlags(["--prompt", "x", "--async"], OPTS).async).toBe(true);
  expect(() => parseFlags(["--prompt", "x", "--async=false"], OPTS)).toThrowError(
    expect.objectContaining({ message: expect.stringContaining("takes no value") }),
  );
});

test("parseFlags collects repeated array flags", () => {
  expect(parseFlags(["--prompt", "x", "--image", "a", "--image", "b"], OPTS).image).toEqual([
    "a",
    "b",
  ]);
});

test("parseFlags accepts a lone - (stdin) and negative numbers as values", () => {
  expect(parseFlags(["--prompt", "x", "--model", "-"], OPTS).model).toBe("-");
  expect(parseFlags(["--prompt", "x", "--n", "-5"], OPTS).n).toBe(-5);
});

// ---- parseFlags: validation (all UsageError = exit 2) ----

test("parseFlags rejects a non true/false boolean value", () => {
  expect(() => parseFlags(["--prompt", "x", "--watermark", "yes"], OPTS)).toThrowError(
    expect.objectContaining({
      name: "UsageError",
      message: expect.stringContaining("true or false"),
    }),
  );
});

test("parseFlags rejects a repeated non-array flag", () => {
  expect(() => parseFlags(["--prompt", "a", "--prompt", "b"], OPTS)).toThrowError(
    expect.objectContaining({
      name: "UsageError",
      message: expect.stringContaining("more than once"),
    }),
  );
});

test("parseFlags rejects a switch given a value", () => {
  expect(() => parseFlags(["--prompt", "x", "--async=true"], OPTS)).toThrowError(
    expect.objectContaining({
      name: "UsageError",
      message: expect.stringContaining("takes no value"),
    }),
  );
});

test("parseFlags rejects unknown long flags", () => {
  expect(() => parseFlags(["--prompt", "cat", "--xxxx", "a"], OPTS)).toThrowError(
    expect.objectContaining({
      name: "UsageError",
      exitCode: ExitCode.USAGE,
      message: expect.stringContaining('Unknown flag "--xxxx"'),
    }),
  );
});

test.each(["constructor", "to-string", "__proto__"])(
  "parseFlags rejects inherited property --%s instead of ignoring it",
  (flagName) => {
    expect(() => parseFlags(["--prompt", "cat", `--${flagName}=ignored`], OPTS)).toThrowError(
      expect.objectContaining({ name: "UsageError", exitCode: ExitCode.USAGE }),
    );
  },
);

test("parseFlags rejects short flags", () => {
  expect(() => parseFlags(["--prompt", "x", "-h"], OPTS)).toThrowError(
    expect.objectContaining({ name: "UsageError" }),
  );
});

test("parseFlags rejects unexpected bare tokens (no positionals)", () => {
  expect(() => parseFlags(["--prompt", "x", "stray"], OPTS)).toThrowError(
    expect.objectContaining({
      name: "UsageError",
      message: expect.stringContaining("Unexpected argument"),
    }),
  );
});

test("parseFlags rejects a value flag whose value is missing", () => {
  expect(() => parseFlags(["--prompt", "cat", "--model"], OPTS)).toThrowError(
    expect.objectContaining({ message: expect.stringContaining("Flag --model requires a value") }),
  );
});

test("parseFlags validates number flags", () => {
  expect(() => parseFlags(["--prompt", "x", "--n", "abc"], OPTS)).toThrowError(
    expect.objectContaining({ message: expect.stringContaining("finite number") }),
  );
});

test("parseFlags rejects illegal --output values", () => {
  expect(() => parseFlags(["--prompt", "x", "--output", "yaml"], OPTS)).toThrowError(
    expect.objectContaining({
      name: "UsageError",
      exitCode: ExitCode.USAGE,
      message: expect.stringContaining("Flag --output must be one of: text, json"),
    }),
  );
});

test("parseFlags accepts legal --output values", () => {
  expect(parseFlags(["--prompt", "x", "--output", "json"], OPTS).output).toBe("json");
  expect(parseFlags(["--prompt", "x", "--output", "text"], OPTS).output).toBe("text");
});

test("parseFlags throws UsageError when a required flag is missing", () => {
  expect(() => parseFlags(["--model", "qwen-image-2.0"], OPTS)).toThrowError(
    expect.objectContaining({
      name: "UsageError",
      exitCode: ExitCode.USAGE,
      message: expect.stringContaining("Missing required flag: --prompt"),
    }),
  );
});
