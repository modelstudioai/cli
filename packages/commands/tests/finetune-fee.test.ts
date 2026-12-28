import {
  Client,
  httpTransport,
  TRAINING_MODEL_PRICE_API,
  type ConsoleCall,
  type HttpDeps,
  type Settings,
} from "bailian-cli-core";
import { expect, test, vi } from "vite-plus/test";
import { computeActualFee } from "../src/commands/finetune/fee.ts";

const SETTINGS: Settings = {
  output: "json",
  outputExplicit: true,
  timeout: 30,
  watermark: true,
  verbose: false,
  quiet: true,
  dryRun: false,
  telemetry: false,
};

function createClient(debug?: HttpDeps["debug"]) {
  return new Client({
    settings: SETTINGS,
    identity: { binName: "bl", version: "test", clientName: "test", npmPackage: "test" },
    baseUrl: "https://fixture.invalid",
    debug,
  });
}

test("computeActualFee forwards diagnostics to the gateway", async () => {
  const originalFetch = httpTransport.fetch;
  const diagnostics: unknown[] = [];
  const responseBody = {
    data: {
      success: true,
      DataV2: {
        data: {
          data: {
            list: [
              {
                items: [
                  {
                    model: "qwen3-8b",
                    prices: [{ type: "ft", price: 2, priceUnit: "每百万tokens" }],
                  },
                ],
              },
            ],
          },
        },
      },
    },
  };

  httpTransport.fetch = async () =>
    new Response(JSON.stringify(responseBody), {
      status: 200,
      statusText: "OK",
      headers: { "Content-Type": "application/json" },
    });

  try {
    const fee = await computeActualFee(
      createClient((diagnostic) => diagnostics.push(diagnostic)),
      "qwen3-8b",
      1_000_000,
    );
    expect(fee).toEqual({ cost: 2, unitPrice: 2, priceUnit: "每百万tokens" });
  } finally {
    httpTransport.fetch = originalFetch;
  }

  expect(diagnostics).toHaveLength(2);
  expect(diagnostics).toMatchObject([
    {
      details: {
        method: "POST",
        api: "zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/listFoundationModels",
      },
    },
    { details: { status: 200 } },
  ]);
  expect(JSON.stringify(diagnostics)).not.toContain("responseBody");
});

test("computeActualFee omits gateway diagnostics when none are injected", async () => {
  const originalFetch = httpTransport.fetch;
  const originalWrite = process.stderr.write.bind(process.stderr);
  let stderr = "";

  httpTransport.fetch = async () =>
    new Response(JSON.stringify({ data: { success: true, DataV2: { data: { data: {} } } } }), {
      status: 200,
      statusText: "OK",
    });
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;

  try {
    await computeActualFee(createClient(), "qwen3-8b", 1_000_000);
  } finally {
    httpTransport.fetch = originalFetch;
    process.stderr.write = originalWrite;
  }

  expect(stderr).toBe("");
});

test("computeActualFee falls back to console getModelPrice when the catalog has no ft entry", async () => {
  const originalFetch = httpTransport.fetch;
  const consoleCall = vi.fn(async () => ({
    data: {
      success: true,
      DataV2: { data: { data: { price: "0.0012", priceUnit: "元/千Token" } } },
    },
  })) satisfies ConsoleCall;

  httpTransport.fetch = async () =>
    new Response(JSON.stringify({ data: { success: true, DataV2: { data: { data: {} } } } }), {
      status: 200,
      statusText: "OK",
    });

  try {
    const fee = await computeActualFee(
      { consoleAnonymous: createClient().consoleAnonymous, console: consoleCall },
      "cosyvoice-v1",
      1_000_000,
    );
    // 0.0012 yuan per 1000 tokens → 1.2 yuan per million tokens.
    expect(fee).toEqual({ cost: 1.2, unitPrice: 1.2, priceUnit: "每百万tokens" });
    expect(consoleCall).toHaveBeenCalledWith(TRAINING_MODEL_PRICE_API, {
      query: { type: 0, modelId: "cosyvoice-v1" },
    });
  } finally {
    httpTransport.fetch = originalFetch;
  }
});

test("computeActualFee omits the fallback without a console caller", async () => {
  const originalFetch = httpTransport.fetch;

  httpTransport.fetch = async () =>
    new Response(JSON.stringify({ data: { success: true, DataV2: { data: { data: {} } } } }), {
      status: 200,
      statusText: "OK",
    });

  try {
    const fee = await computeActualFee(
      { consoleAnonymous: createClient().consoleAnonymous },
      "cosyvoice-v1",
      1_000_000,
    );
    expect(fee).toBeNull();
  } finally {
    httpTransport.fetch = originalFetch;
  }
});
