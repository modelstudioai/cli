import { describe, expect, test, vi } from "vite-plus/test";
import {
  httpTransport,
  type CommandContext,
  type LocalizedText,
  type ResolvedWindow,
} from "bailian-cli-core";
import { readModelLimits, readModelSamples } from "../src/commands/doctor/account-model.ts";

const localize = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);

/**
 * `readModelSamples` asks the telemetry gateway for one five-minute window and
 * turns the points into a verdict. Only the client is needed to drive that, so
 * these cases exercise the judgement directly instead of re-running the whole
 * `doctor account` pipeline through a mocked transport.
 */
const now = 1_800_000_000_000;
const window: ResolvedWindow = {
  start: now - 300_000,
  end: now,
  timezone: "UTC",
  source: "default",
};

function surfaceWithPoints(
  points: unknown[],
): CommandContext["settings"] extends never ? never : Parameters<typeof readModelSamples>[0] {
  const client = {
    console: async () => ({
      originData: [{ aggMethod: "sum_pm", metricName: "model_call_count", points }],
    }),
  } as unknown as Parameters<typeof readModelSamples>[0]["client"];
  return { client, settings: {}, localize } as Parameters<typeof readModelSamples>[0];
}

describe("model limit identity", () => {
  test("identical limits from different unknown workspaces are not collapsed", async () => {
    const client = {
      requestJson: async () => ({
        output: {
          quotas: [
            { model: "fixture", workspaceLimit: { requestLimit: 5, requestLimitPeriod: 60 } },
            { model: "fixture", workspaceLimit: { requestLimit: 5, requestLimitPeriod: 60 } },
          ],
        },
      }),
    } as unknown as Parameters<typeof readModelLimits>[0]["client"];
    const finding = await readModelLimits(
      { client, settings: {}, localize } as Parameters<typeof readModelLimits>[0],
      "fixture",
      "apiKey",
    );
    expect(finding.structured?.limits).toEqual([
      expect.objectContaining({ scope: "workspace", workspace: null, requests: 5 }),
      expect.objectContaining({ scope: "workspace", workspace: null, requests: 5 }),
    ]);
  });

  test("an unknown site never turns a planned source into an actual one", async () => {
    const finding = await readModelLimits(
      {
        client: { baseUrl: "https://example.invalid/v1" },
        settings: {},
        localize,
      } as unknown as Parameters<typeof readModelLimits>[0],
      "fixture",
      "openapi",
    );
    expect(finding).toMatchObject({
      status: "unknown",
      reason: "inconclusive",
      structured: { planned_source: "ListModelLimits", limits: [] },
    });
    expect(finding.structured).not.toHaveProperty("source");
  });

  test("workspace rows without identity stay distinct and inconclusive", async () => {
    const client = {
      requestJson: async () => ({
        output: {
          quotas: [
            {
              model: "fixture",
              workspaceLimit: { requestLimit: 5, requestLimitPeriod: 60 },
            },
            {
              model: "fixture",
              workspaceLimit: { requestLimit: 7, requestLimitPeriod: 60 },
            },
          ],
        },
      }),
    } as unknown as Parameters<typeof readModelLimits>[0]["client"];
    const finding = await readModelLimits(
      { client, settings: {}, localize } as Parameters<typeof readModelLimits>[0],
      "fixture",
      "apiKey",
    );
    expect(finding.status).toBe("unknown");
    expect(finding.reason).toBe("inconclusive");
    expect(finding.headline).toContain("workspace identity missing");
    expect(finding.structured?.limits).toEqual([
      expect.objectContaining({ scope: "workspace", workspace: null, requests: 5 }),
      expect.objectContaining({ scope: "workspace", workspace: null, requests: 7 }),
    ]);
  });
});

describe("minute sampling verdict", () => {
  test("a telemetry business error is not treated as an empty series", async () => {
    const surface = surfaceWithPoints([]);
    const client = {
      console: async () => ({
        data: {
          success: false,
          code: "Telemetry.InvalidParams",
          message: "illegal metricName and aggMethod",
        },
      }),
    } as unknown as typeof surface.client;
    await expect(
      readModelSamples({ ...surface, client }, "fixture-model", window),
    ).rejects.toMatchObject({
      message: "illegal metricName and aggMethod",
      api: { apiCode: "Telemetry.InvalidParams" },
    });
  });

  test("polls for the result and reads a minute sample from OSS", async () => {
    vi.useFakeTimers();
    const href = "https://fixture.invalid/metrics.json";
    const download = vi.spyOn(httpTransport, "fetch").mockResolvedValue(
      Response.json([
        {
          aggMethod: "sum_pm",
          metricName: "model_call_count",
          points: [{ timestamp: window.start, value: 0 }],
        },
      ]),
    );
    const call = vi
      .fn()
      .mockResolvedValueOnce({ data: { taskId: "fixture-task" } })
      .mockResolvedValueOnce({ data: { dataDownloadUrl: href } });
    const surface = surfaceWithPoints([]);
    try {
      const pending = readModelSamples(
        { ...surface, client: { console: call } as unknown as typeof surface.client },
        "fixture-model",
        window,
      );
      await vi.advanceTimersByTimeAsync(500);
      const finding = await pending;
      expect(call).toHaveBeenCalledTimes(2);
      expect(call.mock.calls[1]?.[1]).toMatchObject({ reqDTO: { asyncTaskId: "fixture-task" } });
      expect(download).toHaveBeenCalledExactlyOnceWith(href);
      expect(finding).toMatchObject({ status: "pass", structured: { points_returned: 1 } });
    } finally {
      download.mockRestore();
      vi.useRealTimers();
    }
  });

  test("a non-finite value is not a sample", async () => {
    // `typeof === "number"` admits Infinity and NaN, so an unparseable metric was
    // counted as a measurement and the row reported a healthy sample count.
    const finding = await readModelSamples(
      surfaceWithPoints([
        { timestamp: now, value: Number.POSITIVE_INFINITY },
        { timestamp: now, value: Number.NaN },
      ]),
      "fixture-model",
      window,
    );
    expect(finding.status).toBe("unknown");
    expect(finding.reason).toBe("no_data");
    expect(finding.headline).toContain("no readable minute sample");
    expect(finding.structured?.samples).toEqual([]);
    expect(finding.headline).not.toMatch(/2 minute sample/);
  });

  test("points outside the requested window do not answer for it", async () => {
    // The query asked for the last five minutes. Points that parse but sit hours
    // away came from somewhere else, and counting them turned a stale payload into
    // a confident claim about current traffic.
    const finding = await readModelSamples(
      surfaceWithPoints([{ timestamp: window.start - 1, value: 7 }]),
      "fixture-model",
      window,
    );
    expect(finding.status).toBe("unknown");
    expect(finding.reason).toBe("inconclusive");
    expect(finding.headline).toContain("none inside the 5-minute window");
    expect(finding.structured).toMatchObject({
      samples: [],
      points_returned: 1,
      points_outside_window: 1,
    });
  });

  test("a point inside the window still passes", async () => {
    // The filter must not turn a healthy row into a warning.
    const finding = await readModelSamples(
      surfaceWithPoints([{ timestamp: window.start + 60_000, value: 2 }]),
      "fixture-model",
      window,
    );
    expect(finding.status).toBe("pass");
    expect(finding.reason).toBeNull();
    expect(finding.headline).toContain("1 minute sample(s) in the last 5 minutes");
    expect(finding.structured).toMatchObject({
      points_returned: 1,
      points_outside_window: 0,
    });
  });

  test("the window includes its start and excludes its end", async () => {
    const finding = await readModelSamples(
      surfaceWithPoints([
        { timestamp: window.start, value: 1 },
        { timestamp: window.end, value: 9 },
        { timestamp: window.end - 1, value: 2 },
      ]),
      "fixture-model",
      window,
    );
    expect(finding.status).toBe("pass");
    expect(finding.structured).toMatchObject({
      points_returned: 3,
      points_outside_window: 1,
    });
    expect(finding.structured?.samples).toHaveLength(2);
  });

  test("a mixed payload keeps only the in-window readings", async () => {
    const finding = await readModelSamples(
      surfaceWithPoints([
        { timestamp: now - 30_000, value: 1 },
        { timestamp: now - 90 * 60_000, value: 4 },
        { timestamp: now - 10_000, value: 2 },
      ]),
      "fixture-model",
      window,
    );
    expect(finding.status).toBe("pass");
    expect(finding.structured).toMatchObject({
      points_returned: 3,
      points_outside_window: 1,
    });
    expect(finding.structured?.samples).toHaveLength(2);
  });

  test("a future timestamp is outside a window that ended now", async () => {
    // A clock-skewed or pre-registered point must not count as evidence of traffic
    // inside a window that has already closed.
    const finding = await readModelSamples(
      surfaceWithPoints([{ timestamp: now + 600_000, value: 5 }]),
      "fixture-model",
      window,
    );
    expect(finding.status).toBe("unknown");
    expect(finding.reason).toBe("inconclusive");
    expect(finding.structured?.samples).toEqual([]);
  });
});
