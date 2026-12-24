import { it, expect } from "vitest";
import { fixture } from "./v3-fixture.ts";
import { Archive, observeSend } from "../src/v3/index.ts";
import { splitWindows, validateSplit } from "../src/v3/routing.ts";
import { directSubject, originalTurn, templateKey } from "../src/v3/origin.ts";
import { identify } from "../src/plugins/dingtalk-dws/identity.ts";

it("accounts for 239 synthetic splits and 79 routes without converting unknown speakers to owners", async () => {
  const { home, clock, grant, seed, registry } = fixture();
  let splits = 0,
    routes = 0;
  const archive = new Archive({
    home,
    tenant: "local",
    principal: "owner",
    grant,
    now: () => clock.now,
    enabled: { split: true, route: true },
    modelSender: async (purpose, body) =>
      observeSend(async () => {
        if (purpose === "route") return { result: { choice: ++routes <= 2 ? "B" : "D" } };
        splits++;
        const content = (body.messages as { content: string }[])[1].content;
        if (splits <= 87)
          return { finish: "length" as const, result: undefined, tokens: { output: 512 } };
        return {
          finish: "stop" as const,
          result: splits <= 160 ? "[]" : JSON.stringify([content]),
          tokens: { output: 8 },
        };
      }),
  });
  try {
    for (let index = 0; index < 239; index++) {
      const text = "我长期使用合成格式" + index;
      const { revision } = seed(text);
      const proof = registry.evidence(revision, text, "untrusted", undefined, {
        speaker: index === 160 ? "assistant" : "peer",
        self: "unknown",
      });
      const [answer] = await archive.evaluate(proof, text);
      expect(answer.reason).toBe(
        index < 87
          ? "split_truncated"
          : index < 160
            ? "no_facts"
            : index < 162
              ? "identity_unknown"
              : "model",
      );
      expect(answer.gate).not.toBe("candidate");
    }
    expect([splits, routes]).toEqual([239, 79]);
    const events = [...archive.usage.history()].filter((event) => event.kind === "model");
    expect(events).toHaveLength(318);
    expect(
      events.filter(
        (event) =>
          event.attempts[0]?.finish === "length" && event.attempts[0].tokens?.output === 512,
      ),
    ).toHaveLength(87);
  } finally {
    archive.close();
  }
});
it("preserves Unicode offsets and rejects incomplete, fabricated and conditional spans", () => {
  const text = "🌲导出规则明确。".repeat(50);
  const windows = splitWindows(text);
  expect(windows.length).toBeGreaterThan(1);
  expect(windows.map((window) => window.text).join("")).toBe(text);
  for (const window of windows) {
    expect(window.tokens).toBeLessThanOrEqual(512);
    expect(Array.from(text).slice(window.start).join("").startsWith(window.text)).toBe(true);
  }
  expect(splitWindows("短句。")[0].tokens).toBe(128);
  expect(splitWindows("事实。".repeat(9))).toHaveLength(2);
  expect(() => splitWindows(text + "撤回授权。")).toThrow("lost_context");
  expect(() => validateSplit("不能发布", '["发布"]')).toThrow("lost_context");
  expect(() => validateSplit("不能发布", '["可以发布"]')).toThrow("unverified_span");
  expect(() => validateSplit("如果通过，允许发布", '["如果通过","允许发布"]')).toThrow(
    "lost_context",
  );
  expect(() => validateSplit("甲", "[")).toThrow("split_parse");
  expect(() => validateSplit("甲", "{}")).toThrow("split_structure");
});
it("strips bounded system envelopes without matching ordinary product discussion", () => {
  const text = "Orca 工单与 Worker 回报默认保留原文";
  expect(originalTurn("<task_notification>job 1</task_notification>\n" + text)).toBe(text);
  expect(
    originalTurn(
      "You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\n=== TASK ===\n" +
        text,
    ),
  ).toBe("");
  expect(templateKey("工单 221 进度 13:00")).toBe(templateKey("工单 222 进度 14:00"));
  expect(templateKey("默认使用 5 秒")).not.toBe(templateKey("默认使用 30 秒"));
});
it("matches directory-bound Open IDs and rejects forged sender, quote and relay", () => {
  expect(identify({ senderOpenDingTalkId: "open" }, "org:owner", "open").isSelf).toBe(true);
  expect(
    identify({ senderId: "peer", senderOpenDingTalkId: "open" }, "org:owner", "open").isSelf,
  ).toBe(false);
  expect(identify({ senderNick: "owner", isSelf: true }, "org:owner").isSelf).toBe(false);
  expect(identify({ senderId: "owner", isForwarded: true }, "org:owner").quoted).toBe(true);
  expect(directSubject("我转述同事说的偏好")).toBe(false);
  expect(directSubject("本人长期负责导出")).toBe(true);
});
