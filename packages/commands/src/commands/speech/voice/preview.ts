import {
  BailianError,
  buildVoiceRequest,
  defineCommand,
  ExitCode,
  queryVoice,
  speechVoiceCustomizationPath,
  type FlagsDef,
  type LocalizedText,
  type ParsedFlags,
} from "bailian-cli-core";
import {
  deliverArtifacts,
  FORCE_FLAG,
  preflightDestPaths,
  priorOutcomeFromError,
  urlArtifactSpec,
  withDeliveryBudget,
} from "../../shared/delivery.ts";
import {
  isOmniManagedVoiceId,
  OMNI_VOICE_UNSUPPORTED_OP,
  validateVoiceId,
  VOICE_ID_FLAG,
} from "./shared.ts";

/** Next-step text when recovery has a kind but no hint and must not print a signed URL. */
function previewRecoveryAction(
  kind: "task_get" | "url" | "none" | undefined,
  localize: (text: LocalizedText) => string,
): string | undefined {
  switch (kind) {
    case "url":
      return localize({
        "en-US":
          "Copy the URL from the JSON result, then run task download --url while the link is still valid.",
        "zh-CN": "请从 JSON 结果中取出地址，并在链接仍有效时执行 task download --url。",
      });
    case "task_get":
      return localize({
        "en-US": "Retry with the same Profile, region, and endpoint.",
        "zh-CN": "请使用相同的 Profile、地域和接入点重试。",
      });
    case "none":
    case undefined:
      return undefined;
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

/** Timeout hint for preview --out, which has no task_id to fetch later. */
const PREVIEW_TIMEOUT_HINT: LocalizedText = {
  "en-US":
    "Increase --timeout and retry preview. The query may still complete on the server; there is no task_id to fetch later.",
  "zh-CN":
    "请加大 --timeout 后重新执行 preview。查询可能仍会在服务端完成，且没有 task_id 可稍后获取。",
};

const PREVIEW_FLAGS = {
  ...VOICE_ID_FLAG,
  out: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Download the reference audio to this path",
      "zh-CN": "将参考音频下载到此路径",
    },
  },
  ...FORCE_FLAG,
} satisfies FlagsDef;
type PreviewFlags = ParsedFlags<typeof PREVIEW_FLAGS>;

export default defineCommand({
  description: {
    "en-US": "Fetch the reference audio URL for a cloned voice",
    "zh-CN": "获取复刻音色的参考音频地址",
  },
  auth: "apiKey",
  usageArgs: "--id <voice-id> [--out <path>] [--force]",
  flags: PREVIEW_FLAGS,
  notes: [
    {
      "en-US":
        "Returns resource_link from query_voice. This is the enrollment reference audio, not a synthesized preview. Use `speech synthesize` to hear the voice. Design voices may not include resource_link.",
      "zh-CN":
        "返回 query_voice 的 resource_link。这是复刻时的参考音频，不是合成试听。试听请用 `speech synthesize`。设计音色可能不含 resource_link。",
    },
    {
      "en-US":
        "Without --out this is a pure URL query: nothing is written to disk and no artifacts[] is returned. With --out, query and download share the --timeout budget; the audio is saved without overwriting an existing file unless --force is passed, and artifacts[] is added next to the existing fields. If the query succeeds but resource_link is missing, the command still throws and returns no artifacts[].",
      "zh-CN":
        "不带 --out 时仅查询并返回 URL：不写磁盘，也不返回 artifacts[]。带 --out 时查询与下载共用 --timeout 总预算；保存音频时已存在的文件除非加 --force 否则不会被覆盖，并在原有字段之外新增 artifacts[]。若查询成功但缺少 resource_link，命令仍直接抛错，不返回 artifacts[]。",
    },
  ],
  exampleArgs: ["--id <voice-id> --output json", "--id <voice-id> --out reference.wav"],
  validate: (flags: PreviewFlags) => {
    const idError = validateVoiceId(flags.id);
    if (idError) return idError;
    if (isOmniManagedVoiceId(flags.id)) return OMNI_VOICE_UNSUPPORTED_OP;
    return undefined;
  },
  async run(ctx) {
    const { settings, flags } = ctx;
    const voiceId = flags.id;

    if (settings.dryRun) {
      ctx.output.result({
        endpoint: ctx.client.url(speechVoiceCustomizationPath()),
        request: buildVoiceRequest("query_voice", { voice_id: voiceId }),
      });
      return;
    }

    const missingLinkError = () =>
      new BailianError(
        ctx.localize({
          "en-US": "No reference audio URL (resource_link) is available for this voice.",
          "zh-CN": "该音色没有可用的参考音频地址（resource_link）。",
        }),
        ExitCode.GENERAL,
        ctx.localize({
          "en-US":
            "Design voices may omit resource_link. Use `speech synthesize --voice <id>` for a synthesized preview.",
          "zh-CN":
            "设计音色可能不返回 resource_link。请使用 `speech synthesize --voice <id>` 做合成试听。",
        }),
      );

    // Pure URL query: no disk access, no budget, and no artifacts[].
    if (!flags.out) {
      const response = await queryVoice(ctx.client, voiceId);
      const resourceLink = response.output?.resource_link?.trim();
      if (!resourceLink) throw missingLinkError();
      const resolvedVoiceId = response.output?.voice_id ?? voiceId;
      ctx.output.result(
        {
          voice_id: resolvedVoiceId,
          resource_link: resourceLink,
          request_id: response.request_id,
        },
        {
          text:
            settings.output === "text"
              ? `voice_id: ${resolvedVoiceId}\nresource_link: ${resourceLink}`
              : undefined,
        },
      );
      return;
    }

    // Explicit destination is checked before any request so a bad path fails early.
    const ledger = preflightDestPaths([flags.out], {
      force: flags.force === true,
      localize: ctx.localize,
    });

    const savedPath = flags.out;
    const budget = withDeliveryBudget({
      timeoutSec: settings.timeout,
      localize: ctx.localize,
      timeoutHint: PREVIEW_TIMEOUT_HINT,
    });
    try {
      let response;
      try {
        response = await queryVoice(ctx.client, voiceId, budget.signal);
      } catch (error) {
        await deliverArtifacts({
          ledger,
          items: [
            {
              index: 0,
              destPath: savedPath,
              ...priorOutcomeFromError(error, "poll", budget.signal),
            },
          ],
          output: ctx.output,
          quiet: settings.quiet || settings.output === "json",
          budget,
        });
        return;
      }

      const resourceLink = response.output?.resource_link?.trim();
      // Design voices may omit resource_link; there is no downloadable artifact to report.
      if (!resourceLink) throw missingLinkError();

      const resolvedVoiceId = response.output?.voice_id ?? voiceId;
      await deliverArtifacts({
        ledger,
        items: [
          urlArtifactSpec({
            index: 0,
            destPath: savedPath,
            url: resourceLink,
            force: flags.force === true,
          }),
        ],
        output: {
          result: (data) => {
            const artifacts = (
              data as {
                artifacts?: Array<{
                  status?: string;
                  stage?: string;
                  error?: { message?: string; hint?: string };
                  recovery?: { kind?: "task_get" | "url" | "none"; hint?: string };
                }>;
              }
            ).artifacts;
            const savedOk = artifacts?.every((artifact) => artifact.status === "saved") === true;
            const failed = artifacts?.find((artifact) => artifact.status !== "saved");
            const recoveryHint =
              failed?.error?.hint ??
              failed?.recovery?.hint ??
              previewRecoveryAction(failed?.recovery?.kind, ctx.localize);
            const failureText = [
              `voice_id: ${resolvedVoiceId}`,
              failed?.stage ? `stage: ${failed.stage}` : undefined,
              failed?.error?.message,
              recoveryHint,
            ]
              .filter((line): line is string => Boolean(line))
              .join("\n");
            ctx.output.result(data, {
              text:
                settings.output === "text"
                  ? savedOk
                    ? `voice_id: ${resolvedVoiceId}\nsaved: ${savedPath}`
                    : failureText
                  : undefined,
            });
          },
        },
        quiet: settings.quiet || settings.output === "json",
        budget,
        legacy: () => ({
          voice_id: resolvedVoiceId,
          resource_link: resourceLink,
          saved: savedPath,
          request_id: response.request_id,
        }),
      });
    } finally {
      budget.release();
    }
  },
});
