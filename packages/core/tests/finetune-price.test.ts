import { describe, expect, test, vi } from "vite-plus/test";
import {
  CALC_DATASETS_TOKENS_API,
  ESTIMATE_FINETUNE_TOKENS_API,
  estimateCptTokens,
  estimateSftDpoTokens,
  type Client,
} from "../src/index.ts";

const hyperParams = { nEpochs: 2, batchSize: 32, maxLength: 4096 };

describe("training token estimation parameters", () => {
  test("SFT/DPO forwards all cost-driving values", async () => {
    const consoleCall = vi.fn(async () => ({}));
    const client = { console: consoleCall } as unknown as Client;

    await estimateSftDpoTokens(client, ["file-a", "file-b"], hyperParams);

    expect(consoleCall).toHaveBeenCalledWith(CALC_DATASETS_TOKENS_API, {
      input: { trainDatasetIds: ["file-a", "file-b"], hyperParams },
    });
  });

  test("CPT writes the same values into userDefinedObj", async () => {
    const consoleCall = vi.fn(async () => ({}));
    const client = { console: consoleCall } as unknown as Client;

    await estimateCptTokens(client, "qwen-test", "file-a,file-b", hyperParams);

    const [api, request] = consoleCall.mock.calls[0] as unknown as [
      string,
      { input: { hyperParams: string } },
    ];
    expect(api).toBe(ESTIMATE_FINETUNE_TOKENS_API);
    expect(JSON.parse(request.input.hyperParams).userDefinedObj).toMatchObject({
      n_epochs: 2,
      batch_size: 32,
      max_length: 4096,
    });
  });
});
