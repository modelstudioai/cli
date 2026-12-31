import type { LocalizedText } from "../types/command.ts";
import type { DashScopeTTSRequest } from "../types/api.ts";
import type { Client } from "../client/client.ts";
import { isLegacyTtsVoice } from "./legacy-tts-voices.ts";

export const QWEN_AUDIO_4_TTS = "qwen-audio-4-tts";
export const QWEN_AUDIO_4_ASR = "qwen-audio-4-asr";

/** System voice IDs are case-sensitive. All V4 voices support the same languages. */
export const QWEN_AUDIO_4_VOICES = [
  { voice: "longanlingxin_v4", name: "龙安灵心", gender: "female" },
  { voice: "longanlingxi_v4", name: "龙安灵希", gender: "female" },
  { voice: "longanfengyue_v4", name: "龙安风悦", gender: "female" },
  { voice: "tangxiaoning_v4", name: "唐小柠", gender: "female" },
  { voice: "longanhuan_v4", name: "龙安欢", gender: "female" },
  { voice: "xunanchuan_v4", name: "许南川", gender: "male" },
  { voice: "fangqingyue_v4", name: "方清越", gender: "female" },
  { voice: "hanjinzhou_v4", name: "韩劲舟", gender: "male" },
  { voice: "heyaochen_v4", name: "贺曜辰", gender: "male" },
  { voice: "zhouzhiheng_v4", name: "周知衡", gender: "male" },
  { voice: "chenganhe_v4", name: "程安和", gender: "female" },
  { voice: "linyujia_v4", name: "林语嘉", gender: "female" },
  { voice: "qiaoqingyou_v4", name: "乔晴悠", gender: "female" },
  { voice: "suyuan_v4", name: "苏予安", gender: "female" },
  { voice: "fangtinglan_v4", name: "方庭岚", gender: "female" },
  { voice: "chenzhaoyang_v4", name: "陈昭阳", gender: "male" },
  { voice: "liangmoheng_v4", name: "梁墨衡", gender: "male" },
  { voice: "suhuaining_v4", name: "苏怀宁", gender: "female" },
  { voice: "chengshuyan_v4", name: "程书晏", gender: "male" },
  { voice: "Ethan_v4", name: "Ethan", gender: "male" },
  { voice: "Claire_v4", name: "Claire", gender: "female" },
  { voice: "Beth_v4", name: "Beth", gender: "female" },
  { voice: "Cally_v4", name: "Cally", gender: "female" },
  { voice: "Abby_v4", name: "Abby", gender: "female" },
  { voice: "xuyanchu_v4", name: "许言初", gender: "female" },
  { voice: "wenhuaizhi_v4", name: "闻怀之", gender: "female" },
  { voice: "huozhuoshi_v4", name: "霍拙石", gender: "male" },
  { voice: "longxiaoxia_v4", name: "龙小夏", gender: "female" },
  { voice: "yuxiaoyun_v4", name: "于小云", gender: "female" },
  { voice: "anmingyuan_v4", name: "安明远", gender: "male" },
  { voice: "longling_v4", name: "龙铃", gender: "female" },
  { voice: "longniuniu_v4", name: "龙牛牛", gender: "male" },
  { voice: "longxiu_v4", name: "龙修", gender: "male" },
] as const;

type SpeechIssue = Exclude<LocalizedText, string>;

/** Check the resolved model and credential before reading or uploading audio. */
export function validateQwenAudioModel(
  model: string,
  operation: "asr" | "tts",
  client: Pick<Client, "usesTokenPlanConnection">,
): SpeechIssue | undefined {
  if (model !== QWEN_AUDIO_4_ASR && model !== QWEN_AUDIO_4_TTS) return;
  if (operation === "asr" && model === QWEN_AUDIO_4_TTS) {
    return {
      "en-US": "For recognition use qwen-audio-4-asr.",
      "zh-CN": "语音识别请使用 qwen-audio-4-asr。",
    };
  }
  if (operation === "tts" && model === QWEN_AUDIO_4_ASR) {
    return {
      "en-US": "For synthesis use qwen-audio-4-tts.",
      "zh-CN": "语音合成请使用 qwen-audio-4-tts。",
    };
  }
  if (client.usesTokenPlanConnection()) {
    const alternative =
      model === QWEN_AUDIO_4_TTS ? "qwen-audio-3.0-tts-plus" : "qwen-audio-3.0-asr-flash";
    return {
      "en-US": `${model} requires a regular API key and endpoint. For Token Plan use ${alternative}.`,
      "zh-CN": `${model} 需要普通 API Key 和对应端点。Token Plan 请使用 ${alternative}。`,
    };
  }
}

/** Validate the resolved model, including when it came from a Profile. */
export function validateTtsOptions({ model, input }: DashScopeTTSRequest): SpeechIssue | undefined {
  const {
    voice,
    duration,
    speaker_timbre: timbre,
    speaker_prosody: prosody,
    speech_mode: mode,
  } = input;
  const systemVoice = (id?: string) => QWEN_AUDIO_4_VOICES.some((entry) => entry.voice === id);
  if (model !== QWEN_AUDIO_4_TTS) {
    if (
      duration !== undefined ||
      timbre !== undefined ||
      prosody !== undefined ||
      mode !== undefined ||
      systemVoice(voice)
    ) {
      return {
        "en-US":
          "V4 system voices, --duration, --speaker-timbre, --speaker-prosody and --speech-mode require qwen-audio-4-tts.",
        "zh-CN":
          "V4 系统音色、--duration、--speaker-timbre、--speaker-prosody 和 --speech-mode 仅适用于 qwen-audio-4-tts。",
      };
    }
    return;
  }
  if (typeof voice !== "string" || !voice.trim())
    return {
      "en-US": "Provide --voice for qwen-audio-4-tts.",
      "zh-CN": "qwen-audio-4-tts 需要指定 --voice。",
    };
  if ([voice, timbre, prosody].some((id) => id !== undefined && isLegacyTtsVoice(id))) {
    return {
      "en-US":
        "This system voice belongs to an earlier model. Choose a V4 voice with --list-voices --model qwen-audio-4-tts.",
      "zh-CN": "该系统音色属于旧模型。请用 --list-voices --model qwen-audio-4-tts 选择 V4 音色。",
    };
  }
  if (duration !== undefined && (!Number.isFinite(duration) || duration < 0 || duration > 60)) {
    return {
      "en-US": "--duration must be between 0 and 60 seconds.",
      "zh-CN": "--duration 的范围为 0 到 60 秒。",
    };
  }
  if (mode !== undefined && mode !== "prosody" && mode !== "similarity") {
    return {
      "en-US": "--speech-mode must be prosody or similarity.",
      "zh-CN": "--speech-mode 只支持 prosody 或 similarity。",
    };
  }
  if (
    (systemVoice(voice) &&
      (mode === "similarity" || timbre !== undefined || prosody !== undefined)) ||
    [timbre, prosody].some(
      (id) => id !== undefined && (typeof id !== "string" || !id.trim() || systemVoice(id)),
    )
  ) {
    return {
      "en-US":
        "--speaker-timbre, --speaker-prosody and similarity mode require cloned qwen-audio-4-tts voices throughout.",
      "zh-CN":
        "使用 --speaker-timbre、--speaker-prosody 或 similarity 模式时，所有音色均须为 qwen-audio-4-tts 的复刻音色。",
    };
  }
}
