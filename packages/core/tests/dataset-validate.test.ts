import { afterAll, describe, expect, test } from "vite-plus/test";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { buildPcmWav, buildStoredZip } from "./helpers/zip.ts";
import {
  validateDataset,
  parseDatasetSchemaFlag,
  pickValidator,
  resolveDatasetMaxBytes,
  resolveDatasetMaxBytesForFile,
} from "../src/index.ts";

const tmp = join(tmpdir(), `bl-dpo-test-${process.pid}`);
mkdirSync(tmp, { recursive: true });

function file(name: string, lines: string[]): string {
  const p = join(tmp, name);
  writeFileSync(p, lines.join("\n"));
  return p;
}

const DPO_OK =
  '{"messages":[{"role":"user","content":"hi"}],"chosen":{"role":"assistant","content":"good"},"rejected":{"role":"assistant","content":"bad"}}';
const SFT_OK =
  '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"hello"}]}';

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function codes(r: { errors: { code: string }[]; warnings: { code: string }[] }) {
  return {
    errors: r.errors.map((e) => e.code),
    warnings: r.warnings.map((w) => w.code),
  };
}

describe("validateDataset — DPO schema", () => {
  test("valid DPO record passes under auto-detect and --schema dpo", async () => {
    const p = file("ok.jsonl", [DPO_OK]);
    const auto = await validateDataset(p, { fullValidate: true });
    expect(auto.valid).toBe(true);
    const dpo = await validateDataset(p, { fullValidate: true, schema: "dpo" });
    expect(dpo.valid).toBe(true);
  });

  test("missing rejected → MISSING_REJECTED (auto-detect, since chosen present)", async () => {
    const p = file("miss_rej.jsonl", [
      '{"messages":[{"role":"user","content":"hi"}],"chosen":{"role":"assistant","content":"good"}}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("MISSING_REJECTED");
    expect(codes(r).errors).not.toContain("MISSING_CHOSEN");
  });

  test("missing chosen → MISSING_CHOSEN (auto-detect, since rejected present)", async () => {
    const p = file("miss_chosen.jsonl", [
      '{"messages":[{"role":"user","content":"hi"}],"rejected":{"role":"assistant","content":"bad"}}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("MISSING_CHOSEN");
  });

  test('schema "dpo" requires both chosen and rejected on every record', async () => {
    const p = file("sft_under_dpo.jsonl", [SFT_OK]);
    const r = await validateDataset(p, { fullValidate: true, schema: "dpo" });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toEqual(expect.arrayContaining(["MISSING_CHOSEN", "MISSING_REJECTED"]));
  });

  test('schema "chatml" ignores chosen/rejected (no DPO errors)', async () => {
    const p = file("miss_rej_chatml.jsonl", [
      '{"messages":[{"role":"user","content":"hi"}],"chosen":{"role":"assistant","content":"good"}}',
    ]);
    const r = await validateDataset(p, { fullValidate: true, schema: "chatml" });
    expect(r.valid).toBe(true);
    expect(codes(r).errors.filter((c) => c.startsWith("MISSING_"))).toEqual([]);
  });

  test("SFT-only file under auto-detect is unaffected (no DPO checks)", async () => {
    const p = file("sft.jsonl", [SFT_OK]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).errors).toEqual([]);
  });

  test("chosen not a message object → MESSAGE_NOT_OBJECT at path chosen", async () => {
    const p = file("bad_chosen.jsonl", [
      '{"messages":[{"role":"user","content":"hi"}],"chosen":"nope","rejected":{"role":"assistant","content":"bad"}}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    const err = r.errors.find((e) => e.code === "MESSAGE_NOT_OBJECT");
    expect(err).toBeDefined();
    expect(err!.path).toBe("chosen");
  });

  test("chosen role=user → PREFERENCE_ROLE_NOT_ASSISTANT warning", async () => {
    const p = file("role_warn.jsonl", [
      '{"messages":[{"role":"user","content":"hi"}],"chosen":{"role":"user","content":"good"},"rejected":{"role":"assistant","content":"bad"}}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).warnings).toContain("PREFERENCE_ROLE_NOT_ASSISTANT");
  });

  test("multi-turn prompt in messages still validates with DPO preferences", async () => {
    const p = file("multiturn.jsonl", [
      '{"messages":[{"role":"user","content":"a"},{"role":"assistant","content":"b"},{"role":"user","content":"c"}],"chosen":{"role":"assistant","content":"good"},"rejected":{"role":"assistant","content":"bad"}}',
    ]);
    const r = await validateDataset(p, { fullValidate: true, schema: "dpo" });
    expect(r.valid).toBe(true);
  });

  test("DPO messages ending with assistant → DPO_LAST_MSG_NOT_USER error", async () => {
    const p = file("dpo_last_asst.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"yo"}],"chosen":{"role":"assistant","content":"good"},"rejected":{"role":"assistant","content":"bad"}}',
    ]);
    const r = await validateDataset(p, { fullValidate: true, schema: "dpo" });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("DPO_LAST_MSG_NOT_USER");
  });

  test("DPO with image content item → DPO_UNSUPPORTED_ELEMENT error", async () => {
    const p = file("dpo_image.jsonl", [
      '{"messages":[{"role":"user","content":[{"text":"look"},{"image":"a.jpg"}]}],"chosen":{"role":"assistant","content":[{"text":"good"}]},"rejected":{"role":"assistant","content":[{"text":"bad"}]}}',
    ]);
    const r = await validateDataset(p, { fullValidate: true, schema: "dpo" });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("DPO_UNSUPPORTED_ELEMENT");
  });

  test("DPO with tools / tool_calls → DPO_UNSUPPORTED_ELEMENT error", async () => {
    const p = file("dpo_tools.jsonl", [
      '{"tools":[{"type":"function","function":{"name":"f","parameters":{}}}],"messages":[{"role":"user","content":"hi"}],"chosen":{"role":"assistant","content":"good"},"rejected":{"role":"assistant","content":"bad"}}',
    ]);
    const r = await validateDataset(p, { fullValidate: true, schema: "dpo" });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("DPO_UNSUPPORTED_ELEMENT");
  });

  test("DPO chosen carrying an image item → DPO_UNSUPPORTED_ELEMENT error", async () => {
    const p = file("dpo_chosen_image.jsonl", [
      '{"messages":[{"role":"user","content":"hi"}],"chosen":{"role":"assistant","content":[{"text":"good"},{"image":"x.png"}]},"rejected":{"role":"assistant","content":"bad"}}',
    ]);
    const r = await validateDataset(p, { fullValidate: true, schema: "dpo" });
    expect(r.valid).toBe(false);
    const err = r.errors.find((e) => e.code === "DPO_UNSUPPORTED_ELEMENT");
    expect(err?.path).toContain("chosen");
  });
});

describe("validateDataset — decision schema", () => {
  const DECISION_OK = JSON.stringify({
    state: { content: "发票抬头写错了，请重新开票。" },
    questions: {
      department: {
        type: "choice",
        instructions: "应该由哪个团队处理？",
        criteria: { billing: "支付和账单问题", technical: "产品故障问题" },
        label: "billing",
        target: { billing: 0.96, technical: 0.04 },
      },
      escalate: {
        type: "noul",
        instructions: "是否需要立即通知值班人员？",
        label: false,
        target: { true: 0.1, false: 0.9 },
      },
      severity: {
        type: "score",
        instructions: "这个问题有多严重？",
        criteria: ["轻微", "一般", "严重"],
        label: 0,
        target: { "0": 1, "1": 0, "2": 0 },
      },
    },
  });

  test("valid decision record passes under auto-detect and --schema decision", async () => {
    const datasetPath = file("decision_ok.jsonl", [DECISION_OK]);
    const automatic = await validateDataset(datasetPath, { fullValidate: true });
    expect(automatic.valid).toBe(true);
    const explicit = await validateDataset(datasetPath, {
      fullValidate: true,
      schema: "decision",
    });
    expect(explicit.valid).toBe(true);
  });

  test("missing state and empty questions are rejected", async () => {
    const datasetPath = file("decision_missing.jsonl", [JSON.stringify({ questions: {} })]);
    const result = await validateDataset(datasetPath, { fullValidate: true });
    expect(result.valid).toBe(false);
    expect(codes(result).errors).toEqual(
      expect.arrayContaining(["DECISION_INVALID_STATE", "DECISION_INVALID_QUESTIONS"]),
    );
  });

  test("choice criteria and label must use the declared option set", async () => {
    const datasetPath = file("decision_choice_bad.jsonl", [
      JSON.stringify({
        state: { content: "x" },
        questions: {
          department: {
            type: "choice",
            instructions: "team?",
            criteria: { billing: "账单" },
            label: "technical",
          },
        },
      }),
    ]);
    const result = await validateDataset(datasetPath, { fullValidate: true });
    expect(codes(result).errors).toContain("DECISION_INVALID_CHOICE_LABEL");
  });

  test("noul label must be boolean", async () => {
    const datasetPath = file("decision_noul_bad.jsonl", [
      JSON.stringify({
        state: { content: "x" },
        questions: {
          escalate: { type: "noul", instructions: "notify?", label: "false" },
        },
      }),
    ]);
    const result = await validateDataset(datasetPath, { fullValidate: true });
    expect(codes(result).errors).toContain("DECISION_INVALID_NOUL_LABEL");
  });

  test("score label must be an in-range integer", async () => {
    const datasetPath = file("decision_score_bad.jsonl", [
      JSON.stringify({
        state: { content: "x" },
        questions: {
          severity: {
            type: "score",
            instructions: "severity?",
            criteria: ["low", "high"],
            label: 2,
          },
        },
      }),
    ]);
    const result = await validateDataset(datasetPath, { fullValidate: true });
    expect(codes(result).errors).toContain("DECISION_INVALID_SCORE_LABEL");
  });

  test("target must cover all options and sum to one", async () => {
    const datasetPath = file("decision_target_bad.jsonl", [
      JSON.stringify({
        state: { content: "x" },
        questions: {
          department: {
            type: "choice",
            instructions: "team?",
            criteria: { billing: "账单", technical: "技术" },
            label: "billing",
            target: { billing: 0.8 },
          },
          severity: {
            type: "score",
            instructions: "severity?",
            criteria: ["low", "high"],
            label: 0,
            target: { "0": 0.8, "1": 0.3 },
          },
        },
      }),
    ]);
    const result = await validateDataset(datasetPath, { fullValidate: true });
    expect(codes(result).errors).toEqual(
      expect.arrayContaining(["DECISION_INVALID_TARGET_KEYS", "DECISION_TARGET_SUM_NOT_ONE"]),
    );
  });

  test("API-aligned relaxations: string state, optional instructions, noul criteria", async () => {
    const datasetPath = file("decision_relaxed.jsonl", [
      JSON.stringify({
        state: "这段评论是否在索要退款？",
        questions: {
          refund: {
            type: "noul",
            criteria: { true: "索要退款", false: "未索要退款" },
            label: true,
          },
        },
      }),
      JSON.stringify({
        state: [{ role: "user", content: "我要退款" }],
        questions: {
          severity: { type: "score", criteria: ["low", "high"], label: 1 },
        },
      }),
    ]);
    const result = await validateDataset(datasetPath, { fullValidate: true, schema: "decision" });
    expect(result.valid).toBe(true);
  });

  test("criteria bounds follow the API: score needs >= 2 levels, noul only true/false", async () => {
    const datasetPath = file("decision_bounds_bad.jsonl", [
      JSON.stringify({
        state: "x",
        questions: {
          severity: { type: "score", criteria: ["only"], label: 0 },
          refund: { type: "noul", criteria: { maybe: "不确定" }, label: true },
          team: {
            type: "choice",
            instructions: 1,
            criteria: { billing: "账单" },
            label: "billing",
          },
        },
      }),
    ]);
    const result = await validateDataset(datasetPath, { fullValidate: true, schema: "decision" });
    expect(codes(result).errors).toEqual(
      expect.arrayContaining([
        "DECISION_INVALID_SCORE_CRITERIA",
        "DECISION_INVALID_NOUL_CRITERIA",
        "DECISION_INVALID_INSTRUCTIONS",
      ]),
    );
  });

  test("ChatML record with extension state/questions fields remains ChatML", async () => {
    const datasetPath = file("chatml_with_decision_extensions.jsonl", [
      JSON.stringify({
        state: { trace_id: "trace-1" },
        questions: { source: "legacy-metadata" },
        messages: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "hello" },
        ],
      }),
    ]);
    const result = await validateDataset(datasetPath, { fullValidate: true });
    expect(result.valid).toBe(true);
    expect(codes(result).errors).not.toContain("DECISION_INVALID_QUESTIONS");
  });

  const decisionBaseline = JSON.parse(DECISION_OK) as {
    state: unknown;
    questions: Record<string, Record<string, unknown>>;
  };

  function decisionVariant(questions: Record<string, Record<string, unknown>>): string {
    return JSON.stringify({ state: decisionBaseline.state, questions });
  }

  test("repeated identical decision records produce no drift warning", async () => {
    const datasetPath = file("decision_consistent.jsonl", [DECISION_OK, DECISION_OK, DECISION_OK]);
    const result = await validateDataset(datasetPath, { fullValidate: true });
    expect(result.valid).toBe(true);
    expect(codes(result).warnings).not.toContain("DECISION_QUESTION_DRIFT");
  });

  test("changed instructions on a later record warn DECISION_QUESTION_DRIFT (not an error)", async () => {
    const drifted = decisionVariant({
      ...decisionBaseline.questions,
      department: { ...decisionBaseline.questions.department, instructions: "换了一个问法？" },
    });
    const datasetPath = file("decision_drift.jsonl", [DECISION_OK, drifted]);
    const result = await validateDataset(datasetPath, { fullValidate: true });
    expect(result.valid).toBe(true);
    const driftWarnings = result.warnings.filter(
      (warning) => warning.code === "DECISION_QUESTION_DRIFT",
    );
    expect(driftWarnings).toHaveLength(1);
    expect(driftWarnings[0].message).toContain("department");
    expect(driftWarnings[0].message).toContain("重新准备数据并重训");
    expect(driftWarnings[0]).toMatchObject({ line: 2, path: "questions" });
  });

  test("criteria key order does not count as drift", async () => {
    const reordered = decisionVariant({
      ...decisionBaseline.questions,
      department: {
        ...decisionBaseline.questions.department,
        criteria: { technical: "产品故障问题", billing: "支付和账单问题" },
        label: "technical",
        target: { technical: 0.9, billing: 0.1 },
      },
    });
    const datasetPath = file("decision_reordered.jsonl", [DECISION_OK, reordered]);
    const result = await validateDataset(datasetPath, { fullValidate: true });
    expect(result.valid).toBe(true);
    expect(codes(result).warnings).not.toContain("DECISION_QUESTION_DRIFT");
  });

  test("a missing question ID on a later record is reported as drift", async () => {
    const subset = decisionVariant({
      escalate: decisionBaseline.questions.escalate,
      severity: decisionBaseline.questions.severity,
    });
    const datasetPath = file("decision_subset.jsonl", [DECISION_OK, subset]);
    const result = await validateDataset(datasetPath, { fullValidate: true });
    expect(result.valid).toBe(true);
    const driftWarnings = result.warnings.filter(
      (warning) => warning.code === "DECISION_QUESTION_DRIFT",
    );
    expect(driftWarnings).toHaveLength(1);
    expect(driftWarnings[0].message).toContain("department");
  });

  test("mixed ChatML + decision file: session survives other-schema records", async () => {
    const drifted = decisionVariant({
      ...decisionBaseline.questions,
      escalate: { ...decisionBaseline.questions.escalate, instructions: "另一个问法？" },
    });
    const datasetPath = file("decision_mixed.jsonl", [DECISION_OK, SFT_OK, drifted]);
    const result = await validateDataset(datasetPath, { fullValidate: true });
    expect(result.valid).toBe(true);
    expect(codes(result).warnings).toContain("DECISION_QUESTION_DRIFT");
  });
});

describe("validateDataset — CPT schema", () => {
  const CPT_OK = '{"text":"The quick brown fox jumps over the lazy dog."}';

  test("valid CPT record passes under auto-detect and --schema cpt", async () => {
    const p = file("cpt_ok.jsonl", [CPT_OK]);
    const auto = await validateDataset(p, { fullValidate: true });
    expect(auto.valid).toBe(true);
    const cpt = await validateDataset(p, { fullValidate: true, schema: "cpt" });
    expect(cpt.valid).toBe(true);
  });

  test("missing text → MISSING_TEXT under --schema cpt", async () => {
    const p = file("cpt_no_text.jsonl", ['{"title":"doc"}']);
    const r = await validateDataset(p, { fullValidate: true, schema: "cpt" });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("MISSING_TEXT");
  });

  test("non-string text → INVALID_TEXT", async () => {
    const p = file("cpt_bad_text.jsonl", ['{"text":42}']);
    const r = await validateDataset(p, { fullValidate: true, schema: "cpt" });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("INVALID_TEXT");
  });

  test("empty / whitespace-only text → EMPTY_TEXT", async () => {
    const p = file("cpt_empty.jsonl", ['{"text":"   "}']);
    const r = await validateDataset(p, { fullValidate: true, schema: "cpt" });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("EMPTY_TEXT");
  });

  test("auto-detect routes a {text} record to CPT, not ChatML", async () => {
    const p = file("cpt_auto.jsonl", [CPT_OK]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).errors).not.toContain("MISSING_MESSAGES");
  });

  test("SFT record with a stray text field still routes to ChatML", async () => {
    const p = file("mixed.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"yo"}],"text":"noise"}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).errors).toEqual([]);
  });
});

describe("validateDataset — content array format", () => {
  test("content as [{text}] array passes validation", async () => {
    const p = file("content_arr.jsonl", [
      '{"messages":[{"role":"system","content":[{"text":"sys"}]},{"role":"user","content":[{"text":"hi"}]},{"role":"assistant","content":[{"text":"hello"}]}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).errors).toEqual([]);
  });

  test("content as plain string still passes (legacy format)", async () => {
    const p = file("content_str.jsonl", [SFT_OK]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
  });

  test("content array with image item passes (VL multimodal)", async () => {
    const p = file("content_img.jsonl", [
      '{"messages":[{"role":"user","content":[{"text":"describe"},{"image":"img1.jpg"}]},{"role":"assistant","content":[{"text":"a cat"}]}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
  });

  test("content array with video string item passes", async () => {
    const p = file("content_vid.jsonl", [
      '{"messages":[{"role":"user","content":[{"text":"describe"},{"video":"vid1.mp4"}]},{"role":"assistant","content":[{"text":"a car"}]}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
  });

  test("content array with video frame list passes", async () => {
    const p = file("content_frames.jsonl", [
      '{"messages":[{"role":"user","content":[{"text":"describe"},{"video":["0.jpg","1.jpg","2.jpg"]}]},{"role":"assistant","content":[{"text":"frames"}]}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
  });

  test("content array with invalid item (no text/image/video) → error", async () => {
    const p = file("content_bad_item.jsonl", [
      '{"messages":[{"role":"user","content":[{"foo":"bar"}]},{"role":"assistant","content":"ok"}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("CONTENT_ITEM_NO_KNOWN_FIELD");
  });

  test("content as number → INVALID_CONTENT error", async () => {
    const p = file("content_num.jsonl", [
      '{"messages":[{"role":"user","content":42},{"role":"assistant","content":"ok"}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("INVALID_CONTENT");
  });

  test("empty content array → EMPTY_CONTENT_ARRAY error", async () => {
    const p = file("content_empty_arr.jsonl", [
      '{"messages":[{"role":"user","content":[]},{"role":"assistant","content":"ok"}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("EMPTY_CONTENT_ARRAY");
  });

  test("DPO with content array format passes", async () => {
    const p = file("dpo_arr.jsonl", [
      '{"messages":[{"role":"user","content":[{"text":"hi"}]}],"chosen":{"role":"assistant","content":[{"text":"good"}]},"rejected":{"role":"assistant","content":[{"text":"bad"}]}}',
    ]);
    const r = await validateDataset(p, { fullValidate: true, schema: "dpo" });
    expect(r.valid).toBe(true);
  });
});

describe("validateDataset — tool calling (function calling)", () => {
  const TOOL_OK = JSON.stringify({
    tools: [
      {
        type: "function",
        function: {
          name: "get_weather",
          description: "get weather",
          parameters: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
          },
        },
      },
    ],
    messages: [
      { role: "user", content: [{ text: "weather in Beijing" }] },
      {
        role: "assistant",
        content: [{ text: "let me check" }],
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Beijing"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: [{ text: '{"weather":"sunny"}' }] },
      { role: "assistant", content: [{ text: "It is sunny." }] },
    ],
  });

  test("valid tool calling record passes", async () => {
    const p = file("tool_ok.jsonl", [TOOL_OK]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).errors).toEqual([]);
  });

  test("tool role is accepted (no INVALID_ROLE)", async () => {
    const p = file("tool_role.jsonl", [TOOL_OK]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(codes(r).errors).not.toContain("INVALID_ROLE");
  });

  test("tool message without tool_call_id → TOOL_MISSING_CALL_ID", async () => {
    const p = file("tool_no_id.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"","tool_calls":[{"id":"c1","type":"function","function":{"name":"f","arguments":"{}"}}]},{"role":"tool","content":"result"},{"role":"assistant","content":"done"}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("TOOL_MISSING_CALL_ID");
  });

  test("tool_call_id unmatched → TOOL_CALL_ID_UNMATCHED error", async () => {
    const p = file("tool_unmatched.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"","tool_calls":[{"id":"c1","type":"function","function":{"name":"f","arguments":"{}"}}]},{"role":"tool","tool_call_id":"WRONG_ID","content":"result"},{"role":"assistant","content":"done"}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("TOOL_CALL_ID_UNMATCHED");
    // The orphaned call side is advisory
    expect(codes(r).warnings).toContain("TOOL_CALL_NO_RESPONSE");
  });

  test("tool_calls without a tool response → TOOL_CALL_NO_RESPONSE warning", async () => {
    const p = file("tool_no_resp.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"","tool_calls":[{"id":"c1","type":"function","function":{"name":"f","arguments":"{}"}}]},{"role":"assistant","content":"done"}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(codes(r).warnings).toContain("TOOL_CALL_NO_RESPONSE");
  });

  test("tool_calls with missing function name → TOOL_CALL_FN_NO_NAME", async () => {
    const p = file("tool_no_fn_name.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"","tool_calls":[{"id":"c1","type":"function","function":{"arguments":"{}"}}]},{"role":"tool","tool_call_id":"c1","content":"r"},{"role":"assistant","content":"ok"}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("TOOL_CALL_FN_NO_NAME");
  });

  test("assistant with tool_calls but no content is valid", async () => {
    const p = file("tool_no_content.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","tool_calls":[{"id":"c1","type":"function","function":{"name":"f","arguments":"{}"}}]},{"role":"tool","tool_call_id":"c1","content":"r"},{"role":"assistant","content":"ok"}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).errors).not.toContain("MISSING_CONTENT");
  });
});

describe("validateDataset — thinking tags", () => {
  test("think tag in last assistant is valid", async () => {
    const p = file("think_ok.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"<think>\\nreasoning\\n</think>\\n\\nanswer"}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).warnings).not.toContain("THINK_TAG_NOT_LAST");
  });

  test("think tag in non-last assistant → THINK_TAG_NOT_LAST warning", async () => {
    const p = file("think_mid.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"<think>\\nearly\\n</think>\\n\\nmid"},{"role":"user","content":"more"},{"role":"assistant","content":"final"}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).warnings).toContain("THINK_TAG_NOT_LAST");
  });

  test("think tag in content array format detected", async () => {
    const p = file("think_arr.jsonl", [
      '{"messages":[{"role":"user","content":[{"text":"hi"}]},{"role":"assistant","content":[{"text":"<think>\\nreason\\n</think>\\n\\nans"}]},{"role":"user","content":[{"text":"more"}]},{"role":"assistant","content":[{"text":"final"}]}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).warnings).toContain("THINK_TAG_NOT_LAST");
  });

  test("official tool+thinking combo: think in non-last assistant WITH tool_calls is exempt", async () => {
    // Mirrors the platform spec's 工具与思考组合 example: the assistant that
    // issues tool_calls carries the <think> block, the final assistant answers.
    const p = file("think_tool_combo.jsonl", [
      JSON.stringify({
        tools: [
          {
            type: "function",
            function: { name: "get_weather", description: "d", parameters: { type: "object" } },
          },
        ],
        messages: [
          { role: "user", content: [{ text: "weather in Beijing?" }] },
          {
            role: "assistant",
            content: [{ text: "<think>\nneed the weather tool\n</think>\n" }],
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "get_weather", arguments: '{"city":"Beijing"}' },
              },
            ],
          },
          { role: "tool", tool_call_id: "call_1", content: [{ text: '{"weather":"sunny"}' }] },
          { role: "assistant", content: [{ text: "It is sunny in Beijing." }] },
        ],
      }),
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).warnings).not.toContain("THINK_TAG_NOT_LAST");
  });
});

describe("validateDataset — OpenAI migration guards", () => {
  test("message-level name field → UNSUPPORTED_FIELD_NAME error", async () => {
    const p = file("openai_name.jsonl", [
      '{"messages":[{"role":"user","content":"hi","name":"alice"},{"role":"assistant","content":"hello"}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("UNSUPPORTED_FIELD_NAME");
  });

  test("message-level weight field → UNSUPPORTED_FIELD_WEIGHT error", async () => {
    const p = file("openai_weight.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"hello","weight":0.5}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("UNSUPPORTED_FIELD_WEIGHT");
  });

  test("record-level weight field → UNSUPPORTED_FIELD_WEIGHT error", async () => {
    const p = file("record_weight.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"hello"}],"weight":1}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("UNSUPPORTED_FIELD_WEIGHT");
  });
});

describe("validateDataset — loss_weight", () => {
  test("valid loss_weight (0.5) passes", async () => {
    const p = file("lw_ok.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"hello"}],"loss_weight":0.5}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).errors).not.toContain("INVALID_LOSS_WEIGHT");
  });

  test("loss_weight out of range (1.5) → INVALID_LOSS_WEIGHT", async () => {
    const p = file("lw_bad.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"hello"}],"loss_weight":1.5}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("INVALID_LOSS_WEIGHT");
  });

  test("loss_weight negative → INVALID_LOSS_WEIGHT", async () => {
    const p = file("lw_neg.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"hello"}],"loss_weight":-0.1}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("INVALID_LOSS_WEIGHT");
  });

  test("loss_weight non-number → INVALID_LOSS_WEIGHT", async () => {
    const p = file("lw_str.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"hello"}],"loss_weight":"high"}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("INVALID_LOSS_WEIGHT");
  });

  test("loss_weight boundary values 0 and 1 pass", async () => {
    const p = file("lw_boundary.jsonl", [
      '{"messages":[{"role":"user","content":"a"},{"role":"assistant","content":"b"}],"loss_weight":0}',
      '{"messages":[{"role":"user","content":"c"},{"role":"assistant","content":"d"}],"loss_weight":1}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
  });

  test("message-level loss_weight on the LAST assistant passes without warning", async () => {
    const p = file("lw_msg_last.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"hello","loss_weight":0.8}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).warnings).not.toContain("LOSS_WEIGHT_PLACEMENT");
  });

  test("message-level loss_weight on a non-last assistant → LOSS_WEIGHT_PLACEMENT warning", async () => {
    const p = file("lw_msg_mid.jsonl", [
      '{"messages":[{"role":"user","content":"a"},{"role":"assistant","content":"b","loss_weight":0.8},{"role":"user","content":"c"},{"role":"assistant","content":"d"}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(codes(r).warnings).toContain("LOSS_WEIGHT_PLACEMENT");
  });

  test("message-level loss_weight out of range → INVALID_LOSS_WEIGHT", async () => {
    const p = file("lw_msg_range.jsonl", [
      '{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"hello","loss_weight":2}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("INVALID_LOSS_WEIGHT");
  });
});

describe("validateDataset — video content params", () => {
  test("path-mode video with in-range fps and clip times passes", async () => {
    const p = file("video_path_ok.jsonl", [
      '{"messages":[{"role":"user","content":[{"text":"desc"},{"video":"v.mp4","fps":3.0,"video_start":0.0,"video_end":3.0}]},{"role":"assistant","content":[{"text":"ok"}]}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).warnings).not.toContain("VIDEO_PARAM_MODE_MISMATCH");
  });

  test("fps out of [0.1, 10] → INVALID_VIDEO_FPS error", async () => {
    const p = file("video_fps_bad.jsonl", [
      '{"messages":[{"role":"user","content":[{"text":"desc"},{"video":"v.mp4","fps":30}]},{"role":"assistant","content":[{"text":"ok"}]}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("INVALID_VIDEO_FPS");
  });

  test("sample_fps on path-mode video → VIDEO_PARAM_MODE_MISMATCH warning", async () => {
    const p = file("video_mode_mix.jsonl", [
      '{"messages":[{"role":"user","content":[{"text":"desc"},{"video":"v.mp4","sample_fps":2.0}]},{"role":"assistant","content":[{"text":"ok"}]}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(codes(r).warnings).toContain("VIDEO_PARAM_MODE_MISMATCH");
  });

  test("frame-list video with sample_fps passes; fps there is flagged", async () => {
    const p = file("video_frames.jsonl", [
      '{"messages":[{"role":"user","content":[{"text":"desc"},{"video":["0.jpg","1.jpg"],"sample_fps":5.0}]},{"role":"assistant","content":[{"text":"ok"}]}]}',
      '{"messages":[{"role":"user","content":[{"text":"desc"},{"video":["0.jpg"],"fps":2.0}]},{"role":"assistant","content":[{"text":"ok"}]}]}',
    ]);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).warnings).toContain("VIDEO_PARAM_MODE_MISMATCH");
  });
});

describe("validateZipFilenames — macOS metadata entries", () => {
  test("__MACOSX / .DS_Store / ._resource-fork entries are ignored", async () => {
    const { validateZipFilenames } = await import("../src/dataset/validate/zip.ts");
    const issues = validateZipFilenames([
      "data.jsonl",
      "image_1.jpg",
      "__MACOSX/._image_1.jpg",
      "__MACOSX/",
      ".DS_Store",
      "train/._clip.wav",
    ]);
    expect(issues).toEqual([]);
  });

  test("real charset violations are still reported", async () => {
    const { validateZipFilenames } = await import("../src/dataset/validate/zip.ts");
    const issues = validateZipFilenames(["data.jsonl", "图片1.jpg"]);
    expect(issues.map((issue) => issue.code)).toContain("INVALID_FILENAME_CHARSET");
  });
});

describe("parseDatasetSchemaFlag", () => {
  test("undefined / empty → undefined (auto)", () => {
    expect(parseDatasetSchemaFlag(undefined)).toBeUndefined();
    expect(parseDatasetSchemaFlag("")).toBeUndefined();
    expect(parseDatasetSchemaFlag("  ")).toBeUndefined();
  });

  test("chatml / dpo / cpt / decision / tts / image / video pass through", () => {
    expect(parseDatasetSchemaFlag("chatml")).toBe("chatml");
    expect(parseDatasetSchemaFlag("dpo")).toBe("dpo");
    expect(parseDatasetSchemaFlag("cpt")).toBe("cpt");
    expect(parseDatasetSchemaFlag("decision")).toBe("decision");
    expect(parseDatasetSchemaFlag("tts")).toBe("tts");
    expect(parseDatasetSchemaFlag("image")).toBe("image");
    expect(parseDatasetSchemaFlag("video")).toBe("video");
    expect(parseDatasetSchemaFlag("  dpo ")).toBe("dpo");
  });

  test("unrecognized throws", () => {
    expect(() => parseDatasetSchemaFlag("sft")).toThrow(/Unsupported --schema/);
  });
});

describe("dataset size caps (file upload API: fine-tune 300MB, image/video zip 1GB)", () => {
  test("text-like schemas share 300MB; only image/video get 1GB; auto-detect stays conservative", () => {
    const textCap = 300 * 1024 * 1024;
    for (const schema of ["chatml", "dpo", "cpt", "decision", "tts", undefined] as const) {
      expect(resolveDatasetMaxBytes(schema)).toBe(textCap);
    }
    expect(resolveDatasetMaxBytes("image")).toBe(1024 * 1024 * 1024);
    expect(resolveDatasetMaxBytes("video")).toBe(1024 * 1024 * 1024);
  });

  test("oversized file reports exact bytes, cap and the --schema-dependent hint", async () => {
    const p = file("tiny.jsonl", [SFT_OK]);
    await expect(validateDataset(p, { maxBytes: 10 })).rejects.toThrow(
      /^File too large: tiny\.jsonl is \d+ bytes \(0\.00MB\), exceeding the 0\.00MB dataset upload cap \(10 bytes\)\.$/,
    );
    await expect(validateDataset(p, { maxBytes: 10 })).rejects.toMatchObject({
      hint: expect.stringContaining("image / video ZIPs 1 GB"),
    });
  });

  test("unsupported format names the file so telemetry can point at the culprit", () => {
    // A dotfile such as `.size-probe` has no extension: extname() returns "".
    expect(() => pickValidator("/tmp/.size-probe")).toThrow(
      'Unsupported dataset format "(none)" for ".size-probe". Supported: .jsonl, .zip',
    );
  });

  test("zip without --schema is sniffed from its first data.jsonl record", async () => {
    const textCap = 300 * 1024 * 1024;
    const gigabyte = 1024 * 1024 * 1024;
    const imageZip = join(tmp, "sniff-image.zip");
    writeFileSync(imageZip, buildStoredZip({ "data.jsonl": '{"img_path":"1.png","text":"cat"}' }));
    const videoZip = join(tmp, "sniff-video.zip");
    writeFileSync(
      videoZip,
      buildStoredZip({ "data.jsonl": '{"first_frame_path":"1.jpg","video_path":"1.mp4"}' }),
    );
    const audioZip = join(tmp, "sniff-audio.zip");
    writeFileSync(
      audioZip,
      buildStoredZip({ "data.jsonl": '{"wav_fn":"train/1.wav","text":"hi"}' }),
    );
    const brokenZip = join(tmp, "sniff-broken.zip");
    writeFileSync(brokenZip, "not-a-real-zip");

    expect(await resolveDatasetMaxBytesForFile(undefined, imageZip)).toBe(gigabyte);
    expect(await resolveDatasetMaxBytesForFile(undefined, videoZip)).toBe(gigabyte);
    // Audio archives stay at the fine-tune cap even though they are ZIPs.
    expect(await resolveDatasetMaxBytesForFile(undefined, audioZip)).toBe(textCap);
    // Unreadable archive → conservative cap; the validator reports the real error.
    expect(await resolveDatasetMaxBytesForFile(undefined, brokenZip)).toBe(textCap);
    // An explicit --schema still wins over the content.
    expect(await resolveDatasetMaxBytesForFile("tts", imageZip)).toBe(textCap);
  });
});

describe("validateDataset — TTS ZIP (user_data layout / speakers / WAV duration)", () => {
  function ttsZip(
    name: string,
    files: Record<string, string | Buffer>,
    opts: { schema?: "tts" | undefined; model?: string | undefined } = {},
  ) {
    const zipPath = join(tmp, name);
    writeFileSync(zipPath, buildStoredZip(files));
    return validateDataset(zipPath, {
      fullValidate: true,
      schema: opts.schema ?? "tts",
      model: opts.model,
    });
  }

  const SPEAKERS_OK = '{"speaker":"alice","ref_audios":["train/1.wav"],"language":"zh"}\n';

  test("user_data/data.jsonl is the accepted wrapped layout (no DATA_JSONL_NOT_AT_ROOT error)", async () => {
    const r = await ttsZip("tts-wrapped-ok.zip", {
      "user_data/data.jsonl": '{"speaker":"alice","wav_fn":"train/1.wav","text":"hi"}\n',
      "user_data/train/1.wav": buildPcmWav({ seconds: 1801 }),
      "user_data/speakers.jsonl": SPEAKERS_OK,
    });
    expect(r.valid).toBe(true);
    expect(codes(r).errors).toEqual([]);
  });

  test("partial speaker annotation → SPEAKER_PARTIAL error", async () => {
    const r = await ttsZip("tts-speaker-partial.zip", {
      "user_data/data.jsonl":
        '{"speaker":"alice","wav_fn":"train/1.wav","text":"hi"}\n' +
        '{"wav_fn":"train/2.wav","text":"ho"}\n',
      "user_data/train/1.wav": buildPcmWav({ seconds: 1801 }),
      "user_data/train/2.wav": buildPcmWav({ seconds: 1801 }),
      "user_data/speakers.jsonl": SPEAKERS_OK,
    });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("SPEAKER_PARTIAL");
  });

  test("data.jsonl speaker missing from speakers.jsonl → SPEAKER_NOT_IN_SPEAKERS_JSONL error", async () => {
    const r = await ttsZip("tts-speaker-uncovered.zip", {
      "user_data/data.jsonl":
        '{"speaker":"alice","wav_fn":"train/1.wav","text":"hi"}\n' +
        '{"speaker":"bob","wav_fn":"train/2.wav","text":"ho"}\n',
      "user_data/train/1.wav": buildPcmWav({ seconds: 1801 }),
      "user_data/train/2.wav": buildPcmWav({ seconds: 1801 }),
      "user_data/speakers.jsonl": SPEAKERS_OK,
    });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("SPEAKER_NOT_IN_SPEAKERS_JSONL");
  });

  test("speakers.jsonl ref_audios pointing at a missing WAV → SPEAKERS_JSONL_DANGLING_REF", async () => {
    const r = await ttsZip("tts-speaker-dangling.zip", {
      "user_data/data.jsonl": '{"speaker":"alice","wav_fn":"train/1.wav","text":"hi"}\n',
      "user_data/train/1.wav": buildPcmWav({ seconds: 1801 }),
      "user_data/speakers.jsonl":
        '{"speaker":"alice","ref_audios":["train/missing.wav"],"language":"zh"}\n',
    });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("SPEAKERS_JSONL_DANGLING_REF");
  });

  test("unparseable speakers.jsonl → SPEAKERS_JSONL_PARSE error", async () => {
    const r = await ttsZip("tts-speakers-parse.zip", {
      "user_data/data.jsonl": '{"speaker":"alice","wav_fn":"train/1.wav","text":"hi"}\n',
      "user_data/train/1.wav": buildPcmWav({ seconds: 1801 }),
      "user_data/speakers.jsonl": "not json\n",
    });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("SPEAKERS_JSONL_PARSE");
  });

  test("missing data.jsonl → MISSING_DATA_JSONL error", async () => {
    const r = await ttsZip("tts-no-manifest.zip", {
      "user_data/train/1.wav": buildPcmWav({ seconds: 1801 }),
      "user_data/speakers.jsonl": SPEAKERS_OK,
    });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("MISSING_DATA_JSONL");
  });

  test("wav_fn pointing at a missing WAV → DANGLING_MEDIA_REFS error", async () => {
    const r = await ttsZip("tts-wav-missing.zip", {
      "user_data/data.jsonl": '{"speaker":"alice","wav_fn":"train/nope.wav","text":"hi"}\n',
      "user_data/train/1.wav": buildPcmWav({ seconds: 1801 }),
      "user_data/speakers.jsonl": SPEAKERS_OK,
    });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("DANGLING_MEDIA_REFS");
  });

  test("duration gate: qwen model → error; cosyvoice and unknown model → warning only", async () => {
    const files = {
      "user_data/data.jsonl": '{"speaker":"alice","wav_fn":"train/1.wav","text":"hi"}\n',
      "user_data/train/1.wav": buildPcmWav({ seconds: 60 }),
      "user_data/speakers.jsonl": SPEAKERS_OK,
    };
    const qwen = await ttsZip("tts-gate-qwen.zip", files, {
      model: "qwen-audio-3.0-tts-flash",
    });
    expect(qwen.valid).toBe(false);
    expect(codes(qwen).errors).toContain("TTS_AUDIO_DURATION_BELOW_30MIN");

    const cosy = await ttsZip("tts-gate-cosy.zip", files, { model: "cosyvoice-v2" });
    expect(cosy.valid).toBe(true);
    expect(codes(cosy).warnings).toContain("TTS_AUDIO_DURATION_BELOW_30MIN");

    const unknown = await ttsZip("tts-gate-unknown.zip", files);
    expect(unknown.valid).toBe(true);
    expect(codes(unknown).warnings).toContain("TTS_AUDIO_DURATION_BELOW_30MIN");
  });

  test("duration above 30 minutes raises no gate issue", async () => {
    const r = await ttsZip("tts-gate-pass.zip", {
      "user_data/data.jsonl": '{"speaker":"alice","wav_fn":"train/1.wav","text":"hi"}\n',
      "user_data/train/1.wav": buildPcmWav({ seconds: 1801 }),
      "user_data/speakers.jsonl": SPEAKERS_OK,
    });
    expect(r.valid).toBe(true);
    expect(codes(r).errors).not.toContain("TTS_AUDIO_DURATION_BELOW_30MIN");
    expect(codes(r).warnings).not.toContain("TTS_AUDIO_DURATION_BELOW_30MIN");
  });

  test("unparseable WAVs skip the gate and report a single aggregate warning", async () => {
    const r = await ttsZip("tts-wav-unparsed.zip", {
      "user_data/data.jsonl": '{"speaker":"alice","wav_fn":"train/1.wav","text":"hi"}\n',
      // Both files cannot be duration-parsed (corrupt RIFF / compressed fmt).
      "user_data/train/1.wav": buildPcmWav({ seconds: 60, corruptMagic: true }),
      "user_data/train/2.wav": buildPcmWav({ seconds: 60, format: 6 }),
      "user_data/speakers.jsonl": SPEAKERS_OK,
    });
    expect(r.valid).toBe(true);
    expect(codes(r).errors).not.toContain("TTS_AUDIO_DURATION_BELOW_30MIN");
    expect(codes(r).warnings).toContain("WAV_DURATION_UNPARSED");
    expect(r.stats.audioSeconds).toBe(0);
    expect(r.stats.wavCount).toBe(2);
  });

  test("stats report audioSeconds / wavCount; sub-second and few-clip advice for unknown models", async () => {
    const r = await ttsZip("tts-soft-advice.zip", {
      "user_data/data.jsonl":
        '{"speaker":"alice","wav_fn":"train/1.wav","text":"hi"}\n' +
        '{"speaker":"alice","wav_fn":"train/2.wav","text":"ho"}\n',
      "user_data/train/1.wav": buildPcmWav({ seconds: 0.5 }),
      "user_data/train/2.wav": buildPcmWav({ seconds: 0.5 }),
      "user_data/speakers.jsonl": SPEAKERS_OK,
    });
    expect(r.stats.audioSeconds).toBeCloseTo(1, 6);
    expect(r.stats.wavCount).toBe(2);
    expect(codes(r).warnings).toContain("TTS_SHORT_CLIPS");
    expect(codes(r).warnings).toContain("TTS_FEW_CLIPS");
  });

  test("CosyVoice validation output stays clean (no soft advice, gate is a warning)", async () => {
    const r = await ttsZip(
      "tts-cosy-soft.zip",
      {
        "user_data/data.jsonl": '{"wav_fn":"train/1.wav","text":"hi"}\n',
        "user_data/train/1.wav": buildPcmWav({ seconds: 0.5 }),
      },
      { model: "cosyvoice-v2" },
    );
    expect(codes(r).warnings).not.toContain("TTS_SHORT_CLIPS");
    expect(codes(r).warnings).not.toContain("TTS_FEW_CLIPS");
  });
});

describe("validateDataset — tts-eval schema", () => {
  test("parseDatasetSchemaFlag accepts tts-eval", () => {
    expect(parseDatasetSchemaFlag("tts-eval")).toBe("tts-eval");
  });

  function evalFile(name: string, lines: string[]): string {
    return file(name, lines);
  }

  test("{text, language} records pass with an explicit --schema tts-eval", async () => {
    const p = evalFile("tts_eval_ok.jsonl", [
      '{"text":"你好，欢迎回来。","language":"zh"}',
      '{"text":"Nice to meet you."}',
    ]);
    const r = await validateDataset(p, { fullValidate: true, schema: "tts-eval" });
    expect(r.valid).toBe(true);
    expect(codes(r).errors).toEqual([]);
  });

  test("missing text → MISSING_TEXT error", async () => {
    const p = evalFile("tts_eval_no_text.jsonl", ['{"language":"zh"}']);
    const r = await validateDataset(p, { fullValidate: true, schema: "tts-eval" });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("MISSING_TEXT");
  });

  test("more than 100 records → RECORD_LIMIT_EXCEEDED error", async () => {
    const lines: string[] = [];
    for (let index = 0; index < 101; index++) {
      lines.push(`{"text":"clip ${index}"}`);
    }
    const p = evalFile("tts_eval_overflow.jsonl", lines);
    const r = await validateDataset(p, { fullValidate: true, schema: "tts-eval" });
    expect(r.valid).toBe(false);
    expect(codes(r).errors).toContain("RECORD_LIMIT_EXCEEDED");
  });

  test("text over 500 chars → TTS_EVAL_TEXT_TRUNCATED warning", async () => {
    const p = evalFile("tts_eval_long.jsonl", [`{"text":"${"x".repeat(501)}"}`]);
    const r = await validateDataset(p, { fullValidate: true, schema: "tts-eval" });
    expect(r.valid).toBe(true);
    expect(codes(r).warnings).toContain("TTS_EVAL_TEXT_TRUNCATED");
  });

  test("auto-detect never routes {text} to tts-eval (CPT still wins)", async () => {
    const p = evalFile("tts_eval_implicit.jsonl", ['{"text":"plain cpt record"}']);
    const r = await validateDataset(p, { fullValidate: true });
    expect(r.valid).toBe(true);
    expect(codes(r).errors).toEqual([]);
    // No tts-eval specific warnings should fire under auto-detect.
    expect(codes(r).warnings).not.toContain("TTS_EVAL_TEXT_TRUNCATED");
  });
});
