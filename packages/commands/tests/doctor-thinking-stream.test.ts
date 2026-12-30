/**
 * Doctor thinking stream: live reasoning rendering contract — TTY rolling
 * window with in-place redraw and erase-on-finish, verbatim streaming for
 * non-TTY, and the text/not-quiet gate.
 */
import { describe, expect, test } from "vite-plus/test";
import { createThinkingStream } from "../src/commands/doctor/thinking-stream.ts";

function makeStream(overrides: Partial<Parameters<typeof createThinkingStream>[0]> = {}) {
  const chunks: string[] = [];
  const stream = createThinkingStream({
    locale: "zh-CN",
    enabled: true,
    isTTY: true,
    columns: 40,
    rows: 24,
    write: (chunk) => chunks.push(chunk),
    ...overrides,
  });
  return { stream, chunks, text: () => chunks.join("") };
}

describe("doctor thinking stream (TTY)", () => {
  test("first chunk renders the stage header plus the reasoning line", () => {
    const { stream, text } = makeStream();
    stream.push("doctor-plan", "先看凭证");
    expect(text()).toBe("思考过程（规划）：\n先看凭证\n");
  });

  test("each redraw erases exactly the lines it wrote before", () => {
    const { stream, text } = makeStream();
    stream.push("doctor-plan", "第一行");
    stream.push("doctor-plan", "\n第二行");
    // header + 1 line were on screen; the redraw moves up 2 and clears down.
    expect(text()).toContain("\x1b[2A\x1b[0J");
    expect(text().endsWith("思考过程（规划）：\n第一行\n第二行\n")).toBe(true);
  });

  test("the window keeps only the last lines and finish erases all of them", () => {
    const { stream, chunks } = makeStream();
    const reasoning = Array.from({ length: 20 }, (_, index) => `line-${index}`).join("\n");
    stream.push("doctor-synthesize", reasoning);
    const lastRender = chunks[chunks.length - 1]!;
    expect(lastRender).toContain("line-19");
    expect(lastRender).toContain("line-12");
    expect(lastRender).not.toContain("line-11");
    stream.finish("doctor-synthesize");
    // header + 8 window lines erased; nothing is re-rendered after the erase.
    expect(chunks[chunks.length - 1]).toBe("\x1b[9A\x1b[0J");
  });

  test("long lines are clamped to one visual line, CJK counted double", () => {
    const { stream, text } = makeStream({ columns: 12 });
    stream.push("doctor-plan", "这是一段非常长的中文思考内容需要被截断");
    const line = text().split("\n")[1]!;
    expect(line.endsWith("…")).toBe(true);
    expect(line.length).toBeLessThan(12);
    const ascii = makeStream({ columns: 12 });
    ascii.stream.push("doctor-plan", "abcdefghijklmnopqrstuvwxyz");
    expect(ascii.text().split("\n")[1]).toBe("abcdefghijk…");
  });

  test("finish without any reasoning writes nothing", () => {
    const { stream, text } = makeStream();
    stream.finish("doctor-plan");
    stream.push("doctor-plan", "");
    expect(text()).toBe("");
  });
});

describe("doctor thinking stream (non-TTY)", () => {
  test("streams the full reasoning verbatim without ANSI controls", () => {
    const { stream, text } = makeStream({ isTTY: false });
    stream.push("doctor-plan", "first ");
    stream.push("doctor-plan", "second\nthird");
    stream.finish("doctor-plan");
    expect(text()).toBe("思考过程（规划）：\nfirst second\nthird\n");
    expect(text()).not.toContain("\x1b");
  });

  test("finish closes a dangling line", () => {
    const { stream, text } = makeStream({ isTTY: false });
    stream.push("doctor-synthesize", "tail");
    stream.finish("doctor-synthesize");
    expect(text().endsWith("tail\n")).toBe(true);
  });
});

describe("doctor thinking stream gate", () => {
  test("disabled (JSON output or quiet) writes nothing at all", () => {
    const { stream, text } = makeStream({ enabled: false });
    stream.push("doctor-plan", "reasoning");
    stream.finish("doctor-plan");
    expect(text()).toBe("");
  });

  test("unknown stages fall back to a generic bilingual label", () => {
    const chinese = makeStream({ isTTY: false });
    chinese.stream.push("other-stage", "x");
    expect(chinese.text().startsWith("思考过程：\n")).toBe(true);
    const english = makeStream({ isTTY: false, locale: "en-US" });
    english.stream.push("doctor-plan", "x");
    expect(english.text().startsWith("Thinking (planning):\n")).toBe(true);
  });
});
