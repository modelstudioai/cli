import { describe, expect, test } from "vite-plus/test";
import { resolveVideoModel } from "../src/commands/video/model-defaults.ts";

const localize = (text: { "en-US": string; "zh-CN": string } | string) =>
  typeof text === "string" ? text : text["en-US"];

describe("resolveVideoModel", () => {
  test("blank Profile defaults are unset for both legacy and non-legacy paths", () => {
    expect(resolveVideoModel(undefined, "", { seed: 42 }, false, localize)).toBe("wan3.0-video");
    expect(resolveVideoModel(undefined, "   ", { seed: 42 }, false, localize)).toBe("wan3.0-video");
    expect(resolveVideoModel(undefined, "", {}, false, localize)).toBe("happywan");
    expect(resolveVideoModel(undefined, "", {}, true, localize)).toBe("wan3.0-video");
  });

  test("HappyWan Profile with legacy flags falls back; custom Profile keeps priority", () => {
    expect(resolveVideoModel(undefined, "happywan", { seed: 1 }, true, localize)).toBe(
      "wan3.0-video",
    );
    expect(resolveVideoModel(undefined, "happyhorse-1.1-t2v", { seed: 1 }, true, localize)).toBe(
      "happyhorse-1.1-t2v",
    );
  });
});
