import { expect, it, vi } from "vitest";
import { FetchBailianTransport } from "../src/adapters/bailian/client.ts";
import { createModelSender } from "../src/v3/ports.ts";
import { generation, validateSplit } from "../src/v3/routing.ts";

it("separates truncation, malformed output and complete replies at 512 tokens", async () => {
  const fragment = "synthetic";
  const valid = JSON.stringify([[fragment, fragment]]);
  for (const [reason, content] of [
    ["stop", valid],
    ["length", valid],
    ["stop", "{"],
  ]) {
    const sender = createModelSender(
      {
        async requestJson<Result>() {
          return {
            choices: [{ finish_reason: reason, message: { content } }],
            usage: { completion_tokens: 512 },
          } as Result;
        },
        async putRaw() {
          throw Error("unexpected");
        },
      },
      "synthetic",
    );
    const reply = await sender("split", generation("split", fragment));
    expect(reply.finish).toBe(reason);
    expect(reply.tokens?.output).toBe(512);
    if (reason === "length") expect(reply.result).toBeUndefined();
    else if (content === valid) expect(validateSplit(fragment, reply.result)).toHaveLength(1);
    else expect(() => validateSplit(fragment, reply.result)).toThrow();
  }
});

it("blocks nested credentials before the send observer and permits ordinary content", async () => {
  const observe = vi.fn(async () => Response.json({ success: true }));
  const transport = new FetchBailianTransport("synthetic", { observe });
  const url = "https://example.invalid/";
  for (const sample of [
    "ghp_" + "z".repeat(36),
    JSON.stringify({ password: "synthetic" }),
    "ＡＰＩ＿ＫＥＹ：synthetic",
    "sk-\u200b" + "x".repeat(24),
  ]) {
    await expect(
      transport.requestJson({ url: url + "?query=" + encodeURIComponent(sample), method: "GET" }),
    ).rejects.toThrow("Credential risk");
    await expect(
      transport.requestJson({ url, method: "POST", body: { query: sample } }),
    ).rejects.toThrow("Credential risk");
    await expect(transport.putRaw(url, Buffer.from(sample))).rejects.toThrow("Credential risk");
  }
  expect(observe).not.toHaveBeenCalled();
  await transport.requestJson({
    url,
    method: "POST",
    body: { query: "API key management", max_tokens: 512 },
  });
  expect(observe).toHaveBeenCalledTimes(1);
});
