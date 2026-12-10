import { BailianError } from "./base.ts";

/** Only explicit clock-window errors from a signed request warrant this hint. */
export function openApiTimestampHint(error: unknown) {
  if (!(error instanceof BailianError) || error.api?.source !== "openapi") return undefined;
  const code = error.api.apiCode;
  switch (typeof code === "string" ? code.toLowerCase() : undefined) {
    case "invalidtimestamp.expired":
    case "requesttimetooskewed":
      return {
        "en-US":
          "Check that automatic time synchronization is enabled on this machine, then retry the request.",
        "zh-CN": "请检查本机是否已开启自动校时，待时间同步后重试请求。",
      };
    default:
      return undefined;
  }
}
