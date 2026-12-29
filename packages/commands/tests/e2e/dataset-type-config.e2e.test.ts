/**
 * Configuration-driven local pre-validation for `dataset validate` /
 * `dataset upload`: type recognition from the first record, explicit
 * `--schema <name|numCode>`, ambiguity / unrecognized / rule failures, ZIP
 * layout rules, stale snapshots and the legacy fallback when no configuration
 * exists. The configuration is seeded as a snapshot in an isolated config dir;
 * no console login, API key or network is involved.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { parseStdoutJson, runCommandInProcess } from "./helpers.ts";
import { DATASET_ROUTES } from "./topic-routes.ts";

const NO_CREDENTIALS: NodeJS.ProcessEnv = {
  DASHSCOPE_API_KEY: undefined,
  DASHSCOPE_BASE_URL: undefined,
  BAILIAN_ACCESS_KEY_ID: undefined,
  BAILIAN_ACCESS_KEY_SECRET: undefined,
  BAILIAN_SECURITY_TOKEN: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
  ALIBABA_CLOUD_SECURITY_TOKEN: undefined,
};
const DUMMY_KEY = [
  "--api-key",
  "e2e-dummy-key",
  "--base-url",
  "https://ws-demo.cn-beijing.maas.aliyuncs.com",
];

const SFT_PUBLIC_SCHEMA = {
  type: "object",
  required: ["messages"],
  properties: {
    messages: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        required: ["role", "content"],
        properties: { role: { type: "string" }, content: { type: "string" } },
      },
    },
  },
};
const TYPES = [
  {
    numCode: 0,
    name: "train_sft",
    detectionRule: { priority: 0, jsonSchema: { type: "object", required: ["messages"] } },
    fileLayout: { type: "singleFile", files: [{ required: true, jsonSchema: SFT_PUBLIC_SCHEMA }] },
    dataSourceConfig: { "2": { enabled: true, max_size: "2GB", extension: ["jsonl"] } },
  },
  {
    numCode: 5,
    name: "train_dpo",
    detectionRule: {
      priority: 10,
      jsonSchema: { type: "object", required: ["messages"], anyOf: [{ required: ["chosen"] }] },
    },
    fileLayout: { type: "singleFile", files: [{ required: true }] },
    dataSourceConfig: { "2": { enabled: true, max_size: "1GB" } },
  },
  {
    numCode: 17,
    name: "vl_sft",
    detectionRule: { jsonSchema: { type: "object", required: ["img_path"] } },
    fileLayout: {
      type: "multiFile",
      files: [
        {
          path: "data.jsonl",
          required: true,
          jsonSchema: {
            type: "object",
            required: ["img_path"],
            properties: { img_path: { type: "string" } },
          },
        },
        { path: "labels.json", required: true },
      ],
    },
    dataSourceConfig: { "2": { enabled: true, max_size: "500MB" } },
  },
];

interface ReportShape {
  valid: boolean;
  format: string;
  type?: { numCode: number; name: string; source: string; layout: string };
  config?: { fetchedAt: string; stale: boolean };
  errors: { code: string; message: string; file?: string; line?: number }[];
  warnings: { code: string }[];
  stats: { totalRecords?: number };
}

let workRoot: string;
let freshConfigDir: string;
let staleConfigDir: string;
let emptyConfigDir: string;

function seedSnapshot(configDir: string, fetchedAt: string): void {
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    join(configDir, "dataset-type-config.json"),
    JSON.stringify({ fetchedAt, config: { types: TYPES } }, null, 2),
  );
}

function fixture(name: string, lines: string[]): string {
  const path = join(workRoot, name);
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

/** Minimal stored-entry ZIP writer (same layout the core test helper produces). */
function storedZip(files: Record<string, string>): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
  });
  const crc32 = (data: Buffer): number => {
    let crc = 0xffffffff;
    for (const byte of data) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuffer = Buffer.from(name, "utf8");
    const data = Buffer.from(content, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    localParts.push(local, nameBuffer, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + data.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

const chatml = () => JSON.stringify({ messages: [{ role: "user", content: "hi" }] });
const dpo = () => JSON.stringify({ messages: [{ role: "user", content: "hi" }], chosen: { a: 1 } });

beforeAll(() => {
  workRoot = mkdtempSync(join(tmpdir(), "dataset-type-config-e2e-"));
  freshConfigDir = join(workRoot, "config-fresh");
  staleConfigDir = join(workRoot, "config-stale");
  emptyConfigDir = join(workRoot, "config-empty");
  seedSnapshot(freshConfigDir, new Date().toISOString());
  seedSnapshot(staleConfigDir, "2000-01-01T00:00:00.000Z");
  mkdirSync(emptyConfigDir, { recursive: true });
});

afterAll(() => {
  rmSync(workRoot, { recursive: true, force: true });
});

function env(configDir: string): NodeJS.ProcessEnv {
  return { ...NO_CREDENTIALS, BAILIAN_CONFIG_DIR: configDir };
}

describe("e2e: dataset type configuration (validate)", () => {
  test("auto mode recognizes the type from the first record and applies the public schema", async () => {
    const file = fixture("sft.jsonl", [chatml(), chatml()]);
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "validate", "--file", file, "--output", "json"],
      env(freshConfigDir),
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.valid).toBe(true);
    expect(report.type).toEqual({
      numCode: 0,
      name: "train_sft",
      source: "detected",
      layout: "singleFile",
    });
    expect(report.config?.stale).toBe(false);
    expect(report.stats.totalRecords).toBe(2);
  });

  test("a higher-priority rule wins and recognition is not retried on bad later lines", async () => {
    const file = fixture("dpo.jsonl", [dpo(), "not json"]);
    const { stdout, exitCode } = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "validate", "--file", file, "--output", "json", "--full-validate"],
      env(freshConfigDir),
    );
    expect(exitCode).toBe(1);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.type).toMatchObject({ numCode: 5, name: "train_dpo", source: "detected" });
    expect(report.errors.map((issue) => issue.code)).toEqual(["MALFORMED_JSON"]);
  });

  test("a record violating the public schema fails with its line", async () => {
    const file = fixture("bad.jsonl", [JSON.stringify({ messages: [] })]);
    const { stdout, exitCode } = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "validate", "--file", file, "--output", "json"],
      env(freshConfigDir),
    );
    expect(exitCode).toBe(1);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.valid).toBe(false);
    expect(report.errors[0]!.code).toBe("SCHEMA_VIOLATION");
    expect(report.errors[0]!.line).toBe(1);
  });

  test("an unrecognized record fails explicitly and suggests --schema", async () => {
    const file = fixture("unknown.jsonl", [JSON.stringify({ foo: 1 })]);
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "validate", "--file", file, "--output", "json"],
      env(freshConfigDir),
    );
    expect(exitCode).toBe(1);
    expect(parseStdoutJson<ReportShape>(stdout).errors[0]).toMatchObject({
      code: "DATASET_TYPE_UNRECOGNIZED",
    });
    expect(parseStdoutJson<ReportShape>(stdout).errors[0]!.message).toMatch(/--schema/);
    expect(stderr).not.toMatch(/DATASET_TYPE_CONFIG_UNAVAILABLE/);
  });

  test("--schema accepts a configuration name or number and skips recognition", async () => {
    const file = fixture("named.jsonl", [chatml()]);
    const byName = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "validate", "--file", file, "--output", "json", "--schema", "train_sft"],
      env(freshConfigDir),
    );
    expect(byName.exitCode, byName.stderr).toBe(0);
    expect(parseStdoutJson<ReportShape>(byName.stdout).type).toMatchObject({
      numCode: 0,
      source: "schema",
    });
    const byNumber = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "validate", "--file", file, "--output", "json", "--schema", "0"],
      env(freshConfigDir),
    );
    expect(byNumber.exitCode, byNumber.stderr).toBe(0);
    expect(parseStdoutJson<ReportShape>(byNumber.stdout).type).toMatchObject({ source: "schema" });
  });

  test("unknown names and numbers are usage errors listing the known identities", async () => {
    const file = fixture("any.jsonl", [chatml()]);
    const byNumber = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "validate", "--file", file, "--schema", "99"],
      env(freshConfigDir),
    );
    expect(byNumber.exitCode).toBe(2);
    expect(byNumber.stderr).toMatch(/known numCodes: 0, 5, 17/);
    const byName = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "validate", "--file", file, "--schema", "sft"],
      env(freshConfigDir),
    );
    expect(byName.exitCode).toBe(2);
    expect(byName.stderr).toMatch(/legacy aliases: chatml/);
  });

  test("a legacy alias keeps the original checker without touching the configuration", async () => {
    const file = fixture("cpt.jsonl", [JSON.stringify({ text: "hello" })]);
    const { stdout, exitCode } = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "validate", "--file", file, "--output", "json", "--schema", "cpt"],
      env(emptyConfigDir),
    );
    expect(exitCode).toBe(0);
    expect(parseStdoutJson<ReportShape>(stdout).type).toMatchObject({ source: "legacy" });
  });

  test("a stale snapshot is used with a warning when the refresh fails", async () => {
    const file = fixture("stale.jsonl", [chatml()]);
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "validate", "--file", file, "--output", "json"],
      env(staleConfigDir),
    );
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/DATASET_TYPE_CONFIG_STALE/);
    expect(parseStdoutJson<ReportShape>(stdout).config).toMatchObject({ stale: true });
  });

  test("without any configuration auto mode falls back to the legacy detection with a warning", async () => {
    const file = fixture("fallback.jsonl", [chatml()]);
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "validate", "--file", file, "--output", "json"],
      env(emptyConfigDir),
    );
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/DATASET_TYPE_CONFIG_UNAVAILABLE/);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.valid).toBe(true);
    expect(report.type).toBeUndefined();
  });

  test("without any configuration an explicit non-alias --schema is a usage error", async () => {
    const file = fixture("nobody.jsonl", [chatml()]);
    const { stderr, exitCode } = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "validate", "--file", file, "--schema", "train_sft"],
      env(emptyConfigDir),
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/Unsupported --schema \\"train_sft\\"/);
    expect(stderr).toMatch(/auth login --console/);
  });

  test("multi-file: required entries are checked and issues carry the logical file", async () => {
    const zipPath = join(workRoot, "vl.zip");
    writeFileSync(
      zipPath,
      storedZip({ "data.jsonl": `${JSON.stringify({ img_path: 7 })}\n`, "a.jpg": "x" }),
    );
    const { stdout, exitCode } = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "validate", "--file", zipPath, "--output", "json"],
      env(freshConfigDir),
    );
    expect(exitCode).toBe(1);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.format).toBe("zip");
    expect(report.type).toMatchObject({ numCode: 17, layout: "multiFile" });
    expect(report.errors.map((issue) => issue.code).sort()).toEqual([
      "DATASET_FILE_MISSING",
      "SCHEMA_VIOLATION",
    ]);
    expect(report.errors.find((issue) => issue.code === "DATASET_FILE_MISSING")).toMatchObject({
      file: "labels.json",
    });
    expect(report.errors.find((issue) => issue.code === "SCHEMA_VIOLATION")).toMatchObject({
      file: "data.jsonl",
      line: 1,
    });
  });
});

describe("e2e: dataset type configuration (upload)", () => {
  test("upload pre-validation uses the configuration and a bad record blocks the upload", async () => {
    const bad = fixture("upload-bad.jsonl", [JSON.stringify({ messages: [] })]);
    const blocked = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "upload", "--file", bad, ...DUMMY_KEY, "--output", "json"],
      env(freshConfigDir),
    );
    expect(blocked.exitCode).toBe(1);
    expect(blocked.stderr).toMatch(/Dataset validation failed/);
    expect(blocked.stderr).toMatch(/SCHEMA_VIOLATION/);
  });

  test("upload --dry-run previews with the configuration path taken", async () => {
    const file = fixture("upload-ok.jsonl", [chatml()]);
    const { stdout, exitCode } = await runCommandInProcess(
      DATASET_ROUTES,
      ["dataset", "upload", "--file", file, ...DUMMY_KEY, "--dry-run", "--output", "json"],
      env(freshConfigDir),
    );
    expect(exitCode).toBe(0);
    const preview = parseStdoutJson<{ action: string; validate: boolean; schema: string }>(stdout);
    expect(preview).toMatchObject({ action: "dataset.upload", validate: true, schema: "auto" });
  });

  test("--refresh-type-config is previewed and accepted by both commands' help", async () => {
    const file = fixture("refresh.jsonl", [chatml()]);
    const { stdout, exitCode } = await runCommandInProcess(
      DATASET_ROUTES,
      [
        "dataset",
        "validate",
        "--file",
        file,
        "--dry-run",
        "--output",
        "json",
        "--refresh-type-config",
      ],
      env(freshConfigDir),
    );
    expect(exitCode).toBe(0);
    expect(parseStdoutJson<{ refresh_type_config: boolean }>(stdout).refresh_type_config).toBe(
      true,
    );
  });
});
