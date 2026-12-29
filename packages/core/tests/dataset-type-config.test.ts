/**
 * Dataset type configuration contracts: response parsing, snapshot resolution
 * (fresh / stale / offline), rule-based type recognition (priority, ambiguity,
 * unrecognized, rule error), `--schema` resolution and the configuration-driven
 * validation of JSONL and ZIP inputs.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import {
  DATASET_TYPE_CONFIG_API,
  datasetFileLayout,
  detectDatasetType,
  fetchDatasetTypeConfig,
  loadDatasetTypeConfigSnapshot,
  parseDatasetTypeConfig,
  parseLegacyDatasetSchema,
  parseSizeWithUnit,
  resolveDatasetSchemaSelection,
  resolveDatasetTypeConfig,
  saveDatasetTypeConfigSnapshot,
  validateDatasetByTypeConfig,
  type DatasetTypeConfig,
} from "../src/index.ts";
import { buildStoredZip } from "./helpers/zip.ts";

const SFT_SCHEMA = {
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
const DPO_DETECTION = {
  type: "object",
  required: ["messages"],
  anyOf: [{ required: ["chosen"] }, { required: ["rejected"] }],
};

const CONFIG: DatasetTypeConfig = {
  types: [
    {
      numCode: 0,
      name: "train_sft",
      kind: "training",
      detectionRule: { priority: 0, jsonSchema: { type: "object", required: ["messages"] } },
      fileLayout: { type: "singleFile", files: [{ required: true, jsonSchema: SFT_SCHEMA }] },
      dataSourceConfig: { "2": { enabled: true, max_size: "2GB", extension: ["jsonl"] } },
    },
    {
      numCode: 5,
      name: "dpo",
      kind: "training",
      detectionRule: { priority: 10, jsonSchema: DPO_DETECTION },
      fileLayout: { type: "singleFile", files: [{ required: true }] },
      dataSourceConfig: { "2": { enabled: true, max_size: "1GB" } },
    },
    {
      numCode: 17,
      name: "vl_sft",
      kind: "training",
      forbidUpload: true,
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
  ],
};

let workRoot: string;
const paths: string[] = [];

function writeFile(name: string, content: string): string {
  const path = join(workRoot, name);
  writeFileSync(path, content);
  paths.push(path);
  return path;
}

const chatml = (content = "hi") => JSON.stringify({ messages: [{ role: "user", content }] });

describe("dataset type configuration: parsing", () => {
  test("accepts a types array and keeps extra fields", () => {
    const parsed = parseDatasetTypeConfig({ types: [{ numCode: 0, name: "sft", extra: 1 }] });
    expect(parsed.types).toHaveLength(1);
    expect(parsed.types[0]).toMatchObject({ numCode: 0, name: "sft", extra: 1 });
  });

  test("fetch sends the gateway operation with an empty input body", async () => {
    const calls: unknown[] = [];
    const config = await fetchDatasetTypeConfig(async (api, data) => {
      calls.push({ api, data });
      return { code: 200, data: { types: [{ numCode: 1, name: "x" }] } };
    });
    expect(calls).toEqual([{ api: DATASET_TYPE_CONFIG_API, data: { input: {} } }]);
    expect(config.types[0]!.name).toBe("x");
  });

  test("a response without types or with a malformed entry is rejected", () => {
    expect(() => parseDatasetTypeConfig({})).toThrow(/no "types" array/);
    expect(() => parseDatasetTypeConfig({ types: [{ name: "sft" }] })).toThrow(/numCode/);
  });
});

describe("dataset type configuration: snapshot resolution", () => {
  test("a fresh snapshot is served from cache without a network call", async () => {
    const configDir = join(workRoot, "fresh");
    saveDatasetTypeConfigSnapshot(
      { fetchedAt: new Date().toISOString(), config: CONFIG },
      configDir,
    );
    let fetched = 0;
    const resolution = await resolveDatasetTypeConfig({
      configDir,
      call: async () => {
        fetched += 1;
        return { types: [] };
      },
    });
    expect(fetched).toBe(0);
    expect(resolution?.source).toBe("cache");
    expect(resolution?.config.types.map((entry) => entry.numCode)).toEqual([0, 5, 17]);
    expect(resolution?.stale).toBeUndefined();
  });

  test("an expired snapshot is refreshed and persisted", async () => {
    const configDir = join(workRoot, "expired");
    saveDatasetTypeConfigSnapshot(
      { fetchedAt: "2000-01-01T00:00:00.000Z", config: { types: [] } },
      configDir,
    );
    const resolution = await resolveDatasetTypeConfig({
      configDir,
      call: async () => ({ types: CONFIG.types }),
    });
    expect(resolution?.source).toBe("network");
    expect(loadDatasetTypeConfigSnapshot(configDir)?.config.types).toHaveLength(3);
  });

  test("a failed refresh keeps the last snapshot and flags it stale", async () => {
    const configDir = join(workRoot, "stale");
    saveDatasetTypeConfigSnapshot(
      { fetchedAt: "2000-01-01T00:00:00.000Z", config: CONFIG },
      configDir,
    );
    const resolution = await resolveDatasetTypeConfig({
      configDir,
      call: async () => {
        throw new Error("console: 401");
      },
    });
    expect(resolution?.source).toBe("cache");
    expect(resolution?.stale).toBe(true);
    expect(resolution?.staleReason).toMatch(/401/);
  });

  test("without a snapshot a failed fetch reports the login hint; offline returns undefined", async () => {
    const configDir = join(workRoot, "empty");
    await expect(
      resolveDatasetTypeConfig({
        configDir,
        call: async () => {
          throw new Error("no console credential");
        },
      }),
    ).rejects.toMatchObject({
      exitCode: 1,
      message: expect.stringMatching(/unavailable: no console credential/),
      hint: expect.stringContaining("auth login --console"),
    });
    expect(await resolveDatasetTypeConfig({ configDir })).toBeUndefined();
  });

  test("--refresh forces a network fetch even with a fresh snapshot", async () => {
    const configDir = join(workRoot, "refresh");
    saveDatasetTypeConfigSnapshot(
      { fetchedAt: new Date().toISOString(), config: { types: [] } },
      configDir,
    );
    const resolution = await resolveDatasetTypeConfig({
      configDir,
      refresh: true,
      call: async () => ({ types: CONFIG.types }),
    });
    expect(resolution?.source).toBe("network");
  });

  test("a corrupt snapshot is ignored rather than failing", () => {
    const configDir = join(workRoot, "corrupt");
    saveDatasetTypeConfigSnapshot(
      { fetchedAt: new Date().toISOString(), config: CONFIG },
      configDir,
    );
    writeFileSync(join(configDir, "dataset-type-config.json"), "{not json");
    expect(loadDatasetTypeConfigSnapshot(configDir)).toBeUndefined();
  });
});

describe("dataset type configuration: recognition", () => {
  test("layout comes from the extension", () => {
    expect(datasetFileLayout("a.jsonl")).toBe("singleFile");
    expect(datasetFileLayout("a.zip")).toBe("multiFile");
    expect(datasetFileLayout("a.xlsx")).toBeUndefined();
  });

  test("only messages → the lower-priority SFT rule; messages + chosen → DPO and no fall-through", () => {
    const sft = detectDatasetType(CONFIG, "singleFile", JSON.parse(chatml()));
    expect(sft).toMatchObject({ status: "matched", priority: 0 });
    expect((sft as { entry: { numCode: number } }).entry.numCode).toBe(0);
    const dpo = detectDatasetType(CONFIG, "singleFile", {
      messages: [],
      chosen: "not an object — presence is all recognition checks",
    });
    expect(dpo).toMatchObject({ status: "matched", priority: 10 });
    expect((dpo as { entry: { numCode: number } }).entry.numCode).toBe(5);
  });

  test("rules of the other layout are never considered", () => {
    const outcome = detectDatasetType(CONFIG, "multiFile", { img_path: "a.jpg" });
    expect(outcome).toMatchObject({ status: "matched" });
    expect((outcome as { entry: { numCode: number } }).entry.numCode).toBe(17);
  });

  test("no rule at any level is unrecognized; the same level matching twice is ambiguous", () => {
    expect(detectDatasetType(CONFIG, "singleFile", { foo: 1 })).toMatchObject({
      status: "unrecognized",
      considered: 2,
    });
    const ambiguousConfig: DatasetTypeConfig = {
      types: [
        {
          numCode: 1,
          name: "a",
          fileLayout: { type: "singleFile" },
          detectionRule: { jsonSchema: { required: ["x"] } },
        },
        {
          numCode: 2,
          name: "b",
          fileLayout: { type: "singleFile" },
          detectionRule: { jsonSchema: { required: ["x"] } },
        },
      ],
    };
    expect(detectDatasetType(ambiguousConfig, "singleFile", { x: 1 })).toMatchObject({
      status: "ambiguous",
      priority: 0,
    });
  });

  test("a rule that cannot be compiled is a rule error, not a miss", () => {
    const broken: DatasetTypeConfig = {
      types: [
        {
          numCode: 9,
          name: "broken",
          fileLayout: { type: "singleFile" },
          detectionRule: { jsonSchema: { type: "not-a-type" } },
        },
      ],
    };
    const outcome = detectDatasetType(broken, "singleFile", { x: 1 });
    expect(outcome).toMatchObject({ status: "rule-error", numCode: 9 });
  });
});

describe("dataset type configuration: --schema resolution", () => {
  test("omitted → auto; numeric → numCode; name → config entry; alias → legacy", () => {
    expect(resolveDatasetSchemaSelection(undefined, CONFIG)).toEqual({ mode: "auto" });
    expect(resolveDatasetSchemaSelection(" 5 ", CONFIG)).toMatchObject({
      mode: "config",
      matchedBy: "numCode",
      entry: { numCode: 5 },
    });
    expect(resolveDatasetSchemaSelection("vl_sft", CONFIG)).toMatchObject({
      mode: "config",
      matchedBy: "name",
      entry: { numCode: 17 },
    });
    // "dpo" is both a config name and a legacy alias: the config identity wins.
    expect(resolveDatasetSchemaSelection("dpo", CONFIG)).toMatchObject({ mode: "config" });
    expect(resolveDatasetSchemaSelection("cpt", CONFIG)).toEqual({
      mode: "legacy",
      schema: "cpt",
      alias: "cpt",
    });
    expect(resolveDatasetSchemaSelection("tts", undefined)).toMatchObject({
      mode: "legacy",
      schema: "tts",
    });
  });

  test("unknown values are usage errors that list the known identities", () => {
    expect(() => resolveDatasetSchemaSelection("99", CONFIG)).toThrow(/known numCodes: 0, 5, 17/);
    expect(() => resolveDatasetSchemaSelection("nope", CONFIG)).toThrow(/legacy aliases: chatml/);
    expect(() => resolveDatasetSchemaSelection("5", undefined)).toThrow(
      /no dataset type configuration/,
    );
  });

  test("legacy alias parsing is total (undefined for non-aliases)", () => {
    expect(parseLegacyDatasetSchema("chatml")).toBe("chatml");
    expect(parseLegacyDatasetSchema("vl_sft")).toBeUndefined();
    expect(parseLegacyDatasetSchema(undefined)).toBeUndefined();
  });
});

describe("dataset type configuration: validation", () => {
  test("auto-detects a JSONL type and applies the public schema; bad later lines keep the type", async () => {
    const file = writeFile(
      "mixed.jsonl",
      `${chatml()}\nnot json\n${JSON.stringify({ messages: [] })}\n`,
    );
    const result = await validateDatasetByTypeConfig(file, { mode: "auto" }, CONFIG, {
      fullValidate: true,
    });
    expect(result.type).toMatchObject({
      numCode: 0,
      name: "train_sft",
      source: "detected",
      layout: "singleFile",
    });
    expect(result.valid).toBe(false);
    expect(result.errors.map((issue) => issue.code).sort()).toEqual([
      "MALFORMED_JSON",
      "SCHEMA_VIOLATION",
    ]);
    expect(result.errors.find((issue) => issue.code === "MALFORMED_JSON")).toMatchObject({
      line: 2,
    });
    expect(result.stats.totalRecords).toBe(3);
  });

  test("an explicit numCode skips recognition and reports the schema source", async () => {
    const file = writeFile("sft.jsonl", `${chatml()}\n`);
    const result = await validateDatasetByTypeConfig(
      file,
      { mode: "config", entry: CONFIG.types[0]!, matchedBy: "numCode" },
      CONFIG,
    );
    expect(result.valid).toBe(true);
    expect(result.type).toMatchObject({ source: "schema", numCode: 0 });
    expect(result.config).toBeUndefined();
  });

  test("snapshot metadata is attached, including staleness", async () => {
    const file = writeFile("meta.jsonl", `${chatml()}\n`);
    const result = await validateDatasetByTypeConfig(
      file,
      { mode: "auto" },
      CONFIG,
      {},
      { fetchedAt: "2026-12-23T00:00:00.000Z", stale: true },
    );
    expect(result.config).toEqual({ fetchedAt: "2026-12-23T00:00:00.000Z", stale: true });
  });

  test("unrecognized, ambiguous and unreadable first records fail explicitly", async () => {
    const unknownFile = writeFile("unknown.jsonl", `${JSON.stringify({ foo: 1 })}\n`);
    const unrecognized = await validateDatasetByTypeConfig(unknownFile, { mode: "auto" }, CONFIG);
    expect(unrecognized.valid).toBe(false);
    expect(unrecognized.errors[0]).toMatchObject({ code: "DATASET_TYPE_UNRECOGNIZED" });
    expect(unrecognized.errors[0]!.message).toMatch(/--schema/);

    const ambiguousConfig: DatasetTypeConfig = {
      types: [
        {
          numCode: 1,
          name: "a",
          fileLayout: { type: "singleFile" },
          detectionRule: { jsonSchema: { required: ["x"] } },
        },
        {
          numCode: 2,
          name: "b",
          fileLayout: { type: "singleFile" },
          detectionRule: { jsonSchema: { required: ["x"] } },
        },
      ],
    };
    const ambiguousFile = writeFile("amb.jsonl", `${JSON.stringify({ x: 1 })}\n`);
    const ambiguous = await validateDatasetByTypeConfig(
      ambiguousFile,
      { mode: "auto" },
      ambiguousConfig,
    );
    expect(ambiguous.errors[0]!.code).toBe("DATASET_TYPE_AMBIGUOUS");

    const arrayFile = writeFile("array.jsonl", "[1,2]\n");
    const notObject = await validateDatasetByTypeConfig(arrayFile, { mode: "auto" }, CONFIG);
    expect(notObject.errors[0]).toMatchObject({ code: "DATASET_FIRST_RECORD_UNREADABLE" });
    expect(notObject.errors[0]!.message).toMatch(/not a JSON object/);

    const emptyFile = writeFile("empty.jsonl", "\n\n");
    const empty = await validateDatasetByTypeConfig(emptyFile, { mode: "auto" }, CONFIG);
    expect(empty.errors[0]!.code).toBe("DATASET_FIRST_RECORD_UNREADABLE");
  });

  test("local upload rules: extension list, max_size cap and forbidUpload", async () => {
    const file = writeFile("cap.jsonl", `${chatml("x".repeat(3000))}\n`);
    const config: DatasetTypeConfig = {
      types: [
        {
          ...CONFIG.types[0]!,
          dataSourceConfig: { "2": { enabled: true, max_size: "1KB", extension: ["xlsx"] } },
        },
      ],
    };
    const result = await validateDatasetByTypeConfig(file, { mode: "auto" }, config);
    expect(result.errors.map((issue) => issue.code).sort()).toEqual([
      "DATASET_EXTENSION_UNSUPPORTED",
      "DATASET_FILE_TOO_LARGE",
    ]);
    expect(result.errors.find((issue) => issue.code === "DATASET_FILE_TOO_LARGE")!.message).toMatch(
      /1KB/,
    );

    const forbidden = writeFile("forbidden.jsonl", `${chatml()}\n`);
    const forbidResult = await validateDatasetByTypeConfig(
      forbidden,
      { mode: "auto" },
      { types: [{ ...CONFIG.types[0]!, forbidUpload: true }] },
    );
    expect(forbidResult.valid).toBe(true);
    expect(forbidResult.warnings.map((issue) => issue.code)).toContain("DATASET_TYPE_FORBIDDEN");

    const disabled = await validateDatasetByTypeConfig(
      forbidden,
      { mode: "auto" },
      { types: [{ ...CONFIG.types[0]!, dataSourceConfig: { "2": { enabled: false } } }] },
    );
    expect(disabled.errors.map((issue) => issue.code)).toContain("DATASET_UPLOAD_DISABLED");
  });

  test("a type that keeps a legacy name also runs its registered checker", async () => {
    const dpoConfig: DatasetTypeConfig = {
      types: [
        {
          numCode: 5,
          name: "dpo",
          fileLayout: { type: "singleFile", files: [{ required: true }] },
          detectionRule: { jsonSchema: DPO_DETECTION },
        },
      ],
    };
    // Recognized as DPO by presence, then the legacy DPO checker rejects the malformed pair.
    const file = writeFile("dpo.jsonl", `${JSON.stringify({ messages: [], chosen: "x" })}\n`);
    const result = await validateDatasetByTypeConfig(file, { mode: "auto" }, dpoConfig);
    expect(result.type).toMatchObject({ numCode: 5, name: "dpo" });
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.errors.some((issue) => issue.code === "SCHEMA_VIOLATION")).toBe(false);
  });

  test("multi-file: required entries are checked, the main file drives recognition and its schema", async () => {
    const zipPath = join(workRoot, "vl.zip");
    writeFileSync(
      zipPath,
      buildStoredZip({
        "data.jsonl": `${JSON.stringify({ img_path: "a.jpg" })}\n${JSON.stringify({ img_path: 7 })}\n`,
        "a.jpg": "x",
      }),
    );
    const result = await validateDatasetByTypeConfig(
      zipPath,
      { mode: "config", entry: CONFIG.types[2]!, matchedBy: "name" },
      CONFIG,
      { fullValidate: true },
    );
    expect(result.type).toMatchObject({ numCode: 17, layout: "multiFile" });
    expect(result.format).toBe("zip");
    expect(result.errors.map((issue) => issue.code)).toEqual([
      "DATASET_FILE_MISSING",
      "SCHEMA_VIOLATION",
    ]);
    expect(result.errors.find((issue) => issue.code === "DATASET_FILE_MISSING")).toMatchObject({
      file: "labels.json",
    });
    expect(result.errors.find((issue) => issue.code === "SCHEMA_VIOLATION")).toMatchObject({
      file: "data.jsonl",
      line: 2,
    });

    const missingMain = join(workRoot, "nomain.zip");
    writeFileSync(missingMain, buildStoredZip({ "labels.json": "{}" }));
    const noMain = await validateDatasetByTypeConfig(missingMain, { mode: "auto" }, CONFIG);
    expect(noMain.errors[0]!.code).toBe("DATASET_FIRST_RECORD_UNREADABLE");
    expect(noMain.errors[0]!.message).toMatch(/data\.jsonl/);
  });

  test("a legacy alias keeps the original checker end to end", async () => {
    const file = writeFile("cpt.jsonl", `${JSON.stringify({ text: "hello" })}\n`);
    const result = await validateDatasetByTypeConfig(
      file,
      { mode: "legacy", schema: "cpt", alias: "cpt" },
      undefined,
    );
    expect(result.valid).toBe(true);
    expect(result.type).toEqual({ name: "cpt", source: "legacy", layout: "singleFile" });
  });

  test("missing configuration or an unsupported layout is an explicit error", async () => {
    const file = writeFile("any.jsonl", `${chatml()}\n`);
    await expect(validateDatasetByTypeConfig(file, { mode: "auto" }, undefined)).rejects.toThrow(
      /type configuration is required/,
    );
    const sheet = writeFile("sheet.xlsx", "x");
    await expect(
      validateDatasetByTypeConfig(
        sheet,
        { mode: "config", entry: CONFIG.types[0]!, matchedBy: "name" },
        CONFIG,
      ),
    ).rejects.toThrow(/\.jsonl and \.zip/);
    await expect(
      validateDatasetByTypeConfig(join(workRoot, "missing.jsonl"), { mode: "auto" }, CONFIG),
    ).rejects.toThrow(/File not found/);
  });

  test("size strings with units parse to bytes", () => {
    expect(parseSizeWithUnit("2GB")).toBe(2 * 1024 ** 3);
    expect(parseSizeWithUnit("300MB")).toBe(300 * 1024 ** 2);
    expect(parseSizeWithUnit("1024")).toBe(1024);
    expect(parseSizeWithUnit("soon")).toBeUndefined();
  });
});

describe("dataset type configuration: lifecycle", () => {
  test("workspace is writable", () => {
    expect(workRoot).toContain("dataset-type-config");
  });
});

// Per-file workspace so the suite never touches the developer's config dir.
beforeEach(() => {
  workRoot = mkdtempSync(join(tmpdir(), "dataset-type-config-"));
  paths.length = 0;
});

afterEach(() => {
  rmSync(workRoot, { recursive: true, force: true });
});
