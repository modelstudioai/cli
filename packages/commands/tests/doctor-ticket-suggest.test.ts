/**
 * Ticket prefill unit contracts: the category decision and the fast-model
 * title summary run in parallel, and every failure path falls back (default
 * category / truncated question) without rejecting or leaking diagnosis words.
 */
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  DEFAULT_DECISION_MODEL,
  httpTransport,
  type DoctorReport,
  type DoctorRequest,
} from "bailian-cli-core";
import type { DoctorContext } from "../src/commands/doctor/shared.ts";
import {
  attachTicketSuggestion,
  DEFAULT_TICKET_CATEGORY_ID,
  startTicketPrefill,
} from "../src/commands/doctor/ticket-suggest.ts";

const QUESTION = '百炼WAN3.0 控制台生成的视频是不是都会有 "AI生成"的水印，这是不能去除的吗';
const LONG_QUESTION = `${QUESTION}另外这个水印在不同分辨率下表现是否一致，有没有官方说明文档可以参考`;

function makeContext(overrides: { token?: string; requestJson?: () => Promise<unknown> } = {}) {
  return {
    settings: { workspaceId: "ws-test" },
    identity: { binName: "bl", clientName: "bailian-cli", version: "0.0.0" },
    output: { debug: () => {} },
    localize: (text: Record<string, string>) => text["zh-CN"],
    client: {
      baseUrl: "https://ws-test.cn-beijing.maas.aliyuncs.com",
      url: (path: string) => new URL(path, "https://ws-test.cn-beijing.maas.aliyuncs.com").href,
      exportApiCredential: () => ({ token: overrides.token ?? "sk-unit-test" }),
      requestJson:
        overrides.requestJson ??
        (async () => ({ answers: { category: { type: "choice", choice: "581509" } } })),
    },
  } as unknown as DoctorContext;
}

function makeRequest(question: string): DoctorRequest {
  return {
    command: "doctor",
    evidence: { message: question },
    target: {},
    question,
    deep: false,
    dryRun: false,
  };
}

function mockTitleResponse(title: unknown) {
  const bodies: Record<string, unknown>[] = [];
  const spy = vi.spyOn(httpTransport, "fetch").mockImplementation(async (_input, init) => {
    bodies.push(JSON.parse(init?.body as string));
    return Response.json({
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ title }) } }],
    });
  });
  return { spy, bodies };
}

function attach(ctx: DoctorContext, question: string): Promise<DoctorReport> {
  const report = { handoff: {} } as DoctorReport;
  return attachTicketSuggestion(
    ctx,
    report,
    makeRequest(question),
    startTicketPrefill(ctx, question),
  ).then(() => report);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("doctor ticket prefill: summarized title", () => {
  test("the online title is a summary; the description keeps the question verbatim", async () => {
    const { spy, bodies } = mockTitleResponse("WAN3.0 控制台视频水印能否去除");
    const ctx = makeContext();
    const classify = vi.spyOn(ctx.client, "requestJson");
    const report = await attach(ctx, QUESTION);
    expect(classify).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.objectContaining({ model: DEFAULT_DECISION_MODEL }) }),
    );
    const command = report.handoff.ticketCommand!;
    expect(command).toContain("--category 581509");
    expect(command).toContain('--title "WAN3.0 控制台视频水印能否去除"');
    expect(command).toContain(`--description "${QUESTION.replace(/"/g, '\\"')}"`);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(bodies[0]!.model).toBe("qwen-flash-2025-07-28");
    expect((bodies[0]!.messages as { content: string }[])[1]!.content).toBe(QUESTION);
  });

  test("a failed title call falls back to the truncated question", async () => {
    vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("network down"));
    const report = await attach(makeContext(), LONG_QUESTION);
    const command = report.handoff.ticketCommand!;
    expect(command).toContain("--category 581509");
    expect(command).toContain(`--title "${LONG_QUESTION.slice(0, 60).replace(/"/g, '\\"')}…"`);
    expect(command).toContain(`--description "${LONG_QUESTION.replace(/"/g, '\\"')}"`);
  });

  test("without a credential the title call is skipped entirely", async () => {
    const { spy } = mockTitleResponse("不应被使用");
    const report = await attach(makeContext({ token: "  " }), QUESTION);
    expect(spy).not.toHaveBeenCalled();
    expect(report.handoff.ticketCommand).toContain(`--title "${QUESTION.replace(/"/g, '\\"')}"`);
  });

  test.each([
    { title: "doctor 诊断：水印问题", reason: "diagnosis wording" },
    { title: 42, reason: "non-string" },
    { title: "  ", reason: "blank" },
  ])("an unusable summary ($reason) falls back to the question", async ({ title }) => {
    mockTitleResponse(title);
    const report = await attach(makeContext(), QUESTION);
    expect(report.handoff.ticketCommand).toContain(`--title "${QUESTION.replace(/"/g, '\\"')}"`);
  });

  test("an overlong summary is capped at the title limit", async () => {
    mockTitleResponse("长".repeat(80));
    const report = await attach(makeContext(), QUESTION);
    expect(report.handoff.ticketCommand).toContain(`--title "${"长".repeat(60)}…"`);
  });
});

describe("doctor ticket prefill: category fallback", () => {
  test("a failed decision keeps the default category but still summarizes", async () => {
    mockTitleResponse("WAN3.0 控制台视频水印能否去除");
    const ctx = makeContext({
      requestJson: async () => {
        throw new Error("Model not exist.");
      },
    });
    const report = await attach(ctx, QUESTION);
    expect(report.handoff.ticketCommand).toContain(`--category ${DEFAULT_TICKET_CATEGORY_ID}`);
    expect(report.handoff.ticketCommand).toContain('--title "WAN3.0 控制台视频水印能否去除"');
  });

  test("an empty question attaches nothing and calls nothing", async () => {
    const { spy } = mockTitleResponse("不应被使用");
    const report = await attach(makeContext(), "");
    expect(report.handoff.ticketCommand).toBeUndefined();
    expect(spy).not.toHaveBeenCalled();
  });
});
