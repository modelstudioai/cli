import { afterAll, describe, expect, test } from "vite-plus/test";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { buildStoredZip } from "./helpers/zip.ts";
import {
  EVAL_DATASET_SCENARIOS,
  EVAL_DATASET_SCHEMA_NAMES,
  type EvalDatasetSchema,
  evalGroupTypesByScenario,
  evalSchemaByGroupType,
  isEvalDatasetSchema,
  parseDatasetSchemaFlag,
  validateEvalDataset,
} from "../src/index.ts";

const tmp = join(tmpdir(), `bl-eval-test-${process.pid}`);
mkdirSync(tmp, { recursive: true });
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function text(name: string, content: string): string {
  const path = join(tmp, name);
  writeFileSync(path, content);
  return path;
}

function zip(name: string, files: Record<string, string>): string {
  const path = join(tmp, name);
  writeFileSync(path, buildStoredZip(files));
  return path;
}

function codes(result: { errors: { code: string }[]; warnings: { code: string }[] }) {
  return {
    errors: result.errors.map((issue) => issue.code),
    warnings: result.warnings.map((issue) => issue.code),
  };
}

const CHATML_OK =
  '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"hello"}]}';

describe("evaluation dataset schema table", () => {
  test("every scenario maps to its console datasetGroupTypes", () => {
    expect([...EVAL_DATASET_SCENARIOS]).toEqual([
      "text-generation",
      "vision-understanding",
      "text-to-image",
      "image-to-image",
      "image-to-video-first-frame",
      "image-to-video-first-last-frame",
    ]);
    expect(evalGroupTypesByScenario("text-generation")).toEqual([2, 17]);
    expect(evalGroupTypesByScenario("image-to-video-first-frame")).toEqual([19]);
    expect(evalGroupTypesByScenario("unknown")).toEqual([]);
  });

  test("group types resolve back to one schema; training types stay unmapped", () => {
    expect(evalSchemaByGroupType(17)).toBe("eval-chatml");
    expect(evalSchemaByGroupType(22)).toBe("eval-text-to-image");
    expect(evalSchemaByGroupType(1)).toBeUndefined();
    expect(isEvalDatasetSchema("eval-vision")).toBe(true);
    expect(isEvalDatasetSchema("chatml")).toBe(false);
    expect(isEvalDatasetSchema(undefined)).toBe(false);
    expect(EVAL_DATASET_SCHEMA_NAMES).toHaveLength(7);
  });
});

describe("validateEvalDataset — eval-chatml", () => {
  test("valid chatml passes; missing assistant tail and bad role fail with line info", async () => {
    const valid = await validateEvalDataset(text("ok.jsonl", `${CHATML_OK}\n\n`), {
      schema: "eval-chatml",
    });
    expect(valid.valid).toBe(true);
    expect(valid.stats.totalRecords).toBe(1);

    const invalid = await validateEvalDataset(
      text(
        "bad.jsonl",
        [
          CHATML_OK,
          '{"messages":[{"role":"user","content":"hi"}]}',
          '{"messages":[{"role":"tool","content":"x"},{"role":"assistant","content":"y"}]}',
          "not json",
        ].join("\n"),
      ),
      { schema: "eval-chatml" },
    );
    expect(invalid.valid).toBe(false);
    expect(codes(invalid).errors).toEqual([
      "LAST_MESSAGE_NOT_ASSISTANT",
      "INVALID_ROLE",
      "MALFORMED_LINE",
    ]);
    expect(invalid.errors[0]!.line).toBe(2);
  });

  test("blank lines do not change non-blank record sampling", async () => {
    const invalidRecord = '{"messages":[{"role":"user","content":"hi"}]}';
    const leadingBlank = await validateEvalDataset(
      text("leading-blank.jsonl", `\n${invalidRecord}`),
      {
        schema: "eval-chatml",
      },
    );
    expect(leadingBlank.valid).toBe(false);
    expect(codes(leadingBlank).errors).toEqual(["LAST_MESSAGE_NOT_ASSISTANT"]);
    expect(leadingBlank.errors[0]!.line).toBe(2);
    expect(leadingBlank.stats).toMatchObject({ totalRecords: 1, sampledRecords: 1 });

    const records = [...Array.from({ length: 60 }, () => CHATML_OK), invalidRecord];
    const interleavedBlanks = await validateEvalDataset(
      text("interleaved-blanks.jsonl", records.join("\n\n")),
      { schema: "eval-chatml" },
    );
    expect(interleavedBlanks.valid).toBe(false);
    expect(codes(interleavedBlanks).errors).toEqual(["LAST_MESSAGE_NOT_ASSISTANT"]);
    expect(interleavedBlanks.errors[0]!.line).toBe(121);
    expect(interleavedBlanks.stats).toMatchObject({ totalRecords: 61, sampledRecords: 61 });
  });

  test("empty file, unsupported extension and training-schema rejection", async () => {
    const empty = await validateEvalDataset(text("empty.jsonl", " \n\n"), {
      schema: "eval-chatml",
    });
    expect(empty.valid).toBe(false);
    expect(codes(empty).errors).toEqual(["EMPTY_FILE"]);

    const wrongExt = await validateEvalDataset(text("set.txt", CHATML_OK), {
      schema: "eval-chatml",
    });
    expect(wrongExt.valid).toBe(false);
    expect(codes(wrongExt).errors).toContain("UNSUPPORTED_EXTENSION");

    // Training validation keeps its own schema set and never accepts eval-* names.
    expect(() => parseDatasetSchemaFlag("eval-chatml")).toThrow(/Unsupported --schema/);
  });
});

describe("validateEvalDataset — multimodal ZIP", () => {
  test("text-to-image zip passes; a referenced media file that is absent fails", async () => {
    const good = zip("good.zip", {
      "data.jsonl": '{"prompt":"a cat"}',
    });
    const ok = await validateEvalDataset(good, { schema: "eval-text-to-image" });
    expect(ok.valid).toBe(true);
    expect(ok.format).toBe("zip");

    const missingMedia = zip("missing.zip", {
      "data.jsonl": '{"prompt":"a cat","image":"imgs/cat.png"}',
    });
    const bad = await validateEvalDataset(missingMedia, { schema: "eval-text-to-image" });
    expect(bad.valid).toBe(false);
    expect(codes(bad).errors).toContain("MISSING_MEDIA");

    const presentMedia = zip("present.zip", {
      "data.jsonl": '{"prompt":"a cat","image":"./imgs/cat.png"}',
      "imgs/cat.png": "png",
    });
    expect((await validateEvalDataset(presentMedia, { schema: "eval-text-to-image" })).valid).toBe(
      true,
    );
  });

  test("default sampling still checks media refs in unsampled records", async () => {
    const records = Array.from({ length: 161 }, () => '{"prompt":"a cat"}');
    records[99] = '{"prompt":"a cat","image":"missing.png"}';
    const result = await validateEvalDataset(
      zip("unsampled-missing-media.zip", { "data.jsonl": records.join("\n") }),
      { schema: "eval-text-to-image" },
    );
    expect(result.valid).toBe(false);
    expect(codes(result).errors).toEqual(["MISSING_MEDIA"]);
    expect(result.stats.totalRecords).toBe(161);
    expect(result.stats.sampledRecords).toBeLessThan(161);
  });

  test("directory refs require full paths while bare names retain basename fallback", async () => {
    const directoryRef = zip("directory-ref.zip", {
      "data.jsonl": '{"prompt":"a cat","image":"imgs/cat.png"}',
      "other/cat.png": "png",
    });
    const bad = await validateEvalDataset(directoryRef, { schema: "eval-text-to-image" });
    expect(bad.valid).toBe(false);
    expect(codes(bad).errors).toContain("MISSING_MEDIA");

    const bareRef = zip("bare-ref.zip", {
      "data.jsonl": '{"prompt":"a cat","image":"cat.png"}',
      "other/cat.png": "png",
    });
    expect((await validateEvalDataset(bareRef, { schema: "eval-text-to-image" })).valid).toBe(true);
  });

  test("missing data.jsonl and wrong extension fail before record inspection", async () => {
    const noIndex = zip("noindex.zip", { "other.jsonl": '{"prompt":"x"}' });
    const result = await validateEvalDataset(noIndex, { schema: "eval-vision" });
    expect(result.valid).toBe(false);
    expect(codes(result).errors).toContain("MISSING_DATA_JSONL");

    const wrongExt = text("set.jsonl", CHATML_OK);
    const rejected = await validateEvalDataset(wrongExt, { schema: "eval-vision" });
    expect(rejected.valid).toBe(false);
    expect(codes(rejected).errors).toEqual(["UNSUPPORTED_EXTENSION"]);
  });

  test("per-schema record rules", async () => {
    const cases: {
      schema: EvalDatasetSchema;
      record: string;
      valid: boolean;
      code?: string;
      media?: string[];
    }[] = [
      { schema: "eval-vision", record: CHATML_OK, valid: true },
      { schema: "eval-vision", record: '{"prompt":"x"}', valid: false, code: "INVALID_MESSAGES" },
      {
        schema: "eval-image-to-image",
        record: '{"prompt":"x","input_imgs":["a.png"],"img_path":"b.png"}',
        valid: true,
        media: ["a.png", "b.png"],
      },
      {
        schema: "eval-image-to-image",
        record: '{"prompt":"x","img_path":"b.png"}',
        valid: false,
        code: "INVALID_FIELD",
      },
      {
        schema: "eval-video-first-frame",
        record: '{"prompt":"x","first_frame_path":"a.jpg"}',
        valid: true,
        media: ["a.jpg"],
      },
      {
        schema: "eval-video-first-last-frame",
        record: '{"prompt":"x","first_frame_path":"a.jpg"}',
        valid: false,
        code: "INVALID_FIELD",
      },
    ];
    for (const [index, testCase] of cases.entries()) {
      const media = Object.fromEntries((testCase.media ?? []).map((name) => [name, "media"]));
      const result = await validateEvalDataset(
        zip(`rule-${index}.zip`, { "data.jsonl": testCase.record, ...media }),
        {
          schema: testCase.schema,
        },
      );
      expect(result.valid, `${testCase.schema}: ${testCase.record}`).toBe(testCase.valid);
      if (!testCase.valid) expect(codes(result).errors).toContain(testCase.code);
    }
  });
});

describe("validateEvalDataset — spreadsheets", () => {
  test("xls/xlsx only check extension and size", async () => {
    const result = await validateEvalDataset(text("set.xlsx", "x"), {
      schema: "eval-prompt-completion",
    });
    expect(result.valid).toBe(true);
    expect(result.format).toBe("spreadsheet");
    expect(codes(result).warnings).toEqual(["CONTENT_NOT_CHECKED"]);
    const wrong = await validateEvalDataset(text("set.jsonl", CHATML_OK), {
      schema: "eval-prompt-completion",
    });
    expect(wrong.valid).toBe(false);
  });
});
