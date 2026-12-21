/**
 * Doctor plan board: inline-ticked checklist contract — TTY in-place redraw
 * and erase-on-finish, append-only log lines for non-TTY, text/not-quiet gate.
 */
import { describe, expect, test } from "vite-plus/test";
import { createPlanBoard } from "../src/commands/doctor/plan-board.ts";

const STEPS = [
  { index: 1, command: "auth status" },
  { index: 2, command: "monitor errors" },
];

function makeBoard(overrides: Partial<Parameters<typeof createPlanBoard>[0]> = {}) {
  const chunks: string[] = [];
  const board = createPlanBoard({
    locale: "zh-CN",
    enabled: true,
    isTTY: true,
    columns: 80,
    write: (chunk) => chunks.push(chunk),
    ...overrides,
  });
  return { board, chunks, text: () => chunks.join("") };
}

describe("doctor plan board (TTY)", () => {
  test("show renders the numbered checklist with pending items", () => {
    const { board, text } = makeBoard();
    board.show(STEPS);
    expect(text()).toBe(
      "诊断计划（2 步）：\n  1. 检查 API Key 与控制台凭证\n  2. 统计时间窗内的错误分布\n",
    );
  });

  test("steps sharing one finding label still read as distinct actions", () => {
    const { board, text } = makeBoard();
    board.show([
      { index: 1, label: "credentials", command: "auth status" },
      { index: 2, label: "credentials", command: "config show" },
    ]);
    expect(text()).toBe(
      "诊断计划（2 步）：\n  1. 检查 API Key 与控制台凭证\n  2. 查看当前生效配置\n",
    );
  });

  test("unknown commands fall back to the finding label, then the command", () => {
    const { board, text } = makeBoard();
    board.show([
      { index: 1, label: "credentials", command: "future check" },
      { index: 2, command: "future probe" },
    ]);
    expect(text()).toBe("诊断计划（2 步）：\n  1. 凭证状态\n  2. future probe\n");
  });

  test("start and done tick items inline, erasing exactly the previous render", () => {
    const { board, chunks } = makeBoard();
    board.show(STEPS);
    board.start(2);
    // header + 2 lines were on screen before the redraw.
    expect(chunks[1]).toBe("\x1b[3A\x1b[0J");
    expect(chunks[2]).toContain("▸ 2. 统计时间窗内的错误分布 …");
    board.done(2, "ok");
    expect(chunks[3]).toBe("\x1b[3A\x1b[0J");
    expect(chunks[4]).toContain("✓ 2. 统计时间窗内的错误分布");
    expect(chunks[4]).not.toContain("▸");
    // No separate per-step narration lines exist: every chunk is a full board.
    for (const chunk of chunks.filter((chunk) => !chunk.startsWith("\x1b"))) {
      expect(chunk.startsWith("诊断计划（2 步）：\n")).toBe(true);
    }
  });

  test("abnormal status ticks ✗ with a bilingual note", () => {
    const { board, chunks } = makeBoard();
    board.show(STEPS);
    board.done(1, "no_permission");
    expect(chunks[chunks.length - 1]).toContain("✗ 1. 检查 API Key 与控制台凭证（无权限）");
    const english = makeBoard({ locale: "en-US" });
    english.board.show(STEPS);
    english.board.done(1, "timeout");
    expect(english.chunks[english.chunks.length - 1]).toContain(
      "✗ 1. Check API key and console credentials (timed out)",
    );
  });

  test("finish erases the whole board so only the result remains", () => {
    const { board, chunks } = makeBoard();
    board.show(STEPS);
    board.done(1, "ok");
    board.done(2, "ok");
    board.finish();
    expect(chunks[chunks.length - 1]).toBe("\x1b[3A\x1b[0J");
  });
});

describe("doctor plan board (non-TTY)", () => {
  test("checklist printed once; completions append log lines; nothing erased", () => {
    const { board, text } = makeBoard({ isTTY: false, locale: "en-US" });
    board.show(STEPS);
    board.start(1);
    board.done(1, "ok");
    board.done(2, "no_data");
    board.finish();
    expect(text()).toBe(
      "Diagnosis plan (2 steps):\n  1. Check API key and console credentials\n  2. Count errors in the time window\n" +
        "✓ [1/2] Check API key and console credentials\n✓ [2/2] Count errors in the time window\n✓ Synthesis complete\n",
    );
    expect(text()).not.toContain("\x1b");
  });
});

describe("doctor plan board gate", () => {
  test("disabled (JSON output or quiet) writes nothing at all", () => {
    const { board, text } = makeBoard({ enabled: false });
    board.show(STEPS);
    board.start(1);
    board.done(1, "ok");
    board.finish();
    expect(text()).toBe("");
  });
});
