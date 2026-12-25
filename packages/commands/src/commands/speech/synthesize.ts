import { readFileSync } from "fs";
import { Readable } from "node:stream";
import {
  BailianError,
  defineCommand,
  ExitCode,
  type CommandOutput,
  type LocalizedText,
  type Client,
  type Settings,
  type DashScopeTTSRequest,
  type DashScopeTTSResponse,
  type DashScopeTTSStreamChunk,
  stripUndefined,
  speechSynthesizePath,
  parseSSE,
  DOCS_HOSTS,
  type FlagsDef,
  type ParsedFlags,
  CONCURRENT_FLAG,
  bailianMcpPath,
  AIGC_MCP_SERVER,
  AIGC_MCP_TOOL,
  buildTtsArgs,
  parseAigcTtsResult,
} from "bailian-cli-core";

import {
  abortable,
  createAsyncLimiter,
  getConcurrency,
  PublishFileError,
  throwAsPublishDownloadError,
} from "bailian-cli-runtime";
import { VOICE_TTS_PAGE } from "bailian-cli-runtime";
import {
  isAutoModel,
  assertAutoMcpAvailable,
  assertMcpCompatible,
  assertMcpTtsVoice,
  withAigcMcpSession,
  type Localize,
} from "../shared/aigc-mcp.ts";
import { modelStreamEventFailure } from "../shared/model-stream.ts";
import {
  FORCE_FLAG,
  NO_DOWNLOAD_FLAG,
  OUT_DIR_FLAG,
  allocateDestPaths,
  assertDeliveryFlags,
  deliverArtifacts,
  createDestinationLedger,
  preflightDeliveryDirectory,
  preflightDestPaths,
  priorOutcomeFromError,
  reportDeliveryResult,
  reportUrlOnlyResult,
  startPipelinedSubmits,
  throwIfNoneSubmitted,
  urlArtifactSpec,
  validateDeliveryFlags,
  withDeliveryBudget,
  type DeliveryBudget,
  type DestinationLedger,
  type DeliveryFlagInput,
  type Settled,
} from "../shared/delivery.ts";
import { decodeStrictBase64 } from "../shared/strict-base64.ts";
import {
  artifactErrorFromUnknown,
  saveArtifacts,
  type ArtifactRecord,
  type ArtifactSpec,
} from "../shared/save-artifacts.ts";

const COSYVOICE_CLONE_DESIGN_DOC = `${DOCS_HOSTS.cn}/cosyvoice-clone-design-api`;
const QWEN_AUDIO_TTS_VOICE_DOC = `${DOCS_HOSTS.cn}/qwen-audio-tts-voice-list`;

/** Timeout hint for sync / MCP TTS, which have no task_id to fetch later. */
const SYNTHESIZE_NO_TASK_TIMEOUT_HINT: LocalizedText = {
  "en-US":
    "Increase --timeout. The request may still complete on the server and be billed; the result cannot be fetched later.",
  "zh-CN": "请加大 --timeout。服务端可能仍会完成请求并计费，且结果无法稍后获取。",
};

interface VoiceEntry {
  voice: string;
  name: string;
  desc: string;
  lang: string;
}

// qwen-audio-3.1-tts-plus system voices (official docs list only these four)
const QWEN_AUDIO_31_TTS_PLUS_VOICES: VoiceEntry[] = [
  { voice: "longanlingxin_v3.1", name: "龙安灵心", desc: "知心温暖音", lang: "中文/英文" },
  { voice: "xunanchuan_v3.1", name: "许南川", desc: "沉稳男声", lang: "中文/英文" },
  { voice: "longanhuan_v3.1", name: "龙安欢", desc: "欢脱元气女", lang: "中文/英文" },
  { voice: "longanfengyue_v3.1", name: "龙安风悦", desc: "自然亲切音", lang: "中文/英文" },
];

// qwen-audio-3.1-tts-flash system voices (curated; full list via docs URL)
const QWEN_AUDIO_31_TTS_FLASH_VOICES: VoiceEntry[] = [
  // Multilingual / dialect
  { voice: "longanlingxin_v3.1", name: "龙安灵心", desc: "知心温暖音", lang: "中文/英文" },
  { voice: "xunanchuan_v3.1", name: "许南川", desc: "沉稳男声", lang: "中文/英文" },
  { voice: "longanhuan_v3.1", name: "龙安欢", desc: "欢脱元气女", lang: "中文/英文" },
  { voice: "longanfengyue_v3.1", name: "龙安风悦", desc: "自然亲切音", lang: "中文/英文" },
  // Social companion (premium Chinese)
  { voice: "longanyuanfei_v3.1", name: "龙安元妃", desc: "高傲妃子音", lang: "中文" },
  { voice: "longanlingxi_v3.1", name: "龙安灵希", desc: "可爱甜美音", lang: "中文" },
  { voice: "longanyang_v3.1", name: "龙安洋", desc: "阳光大男孩", lang: "中文" },
  { voice: "longfeifei_v3.1", name: "龙菲菲", desc: "甜美娇气女", lang: "中文" },
  { voice: "longyan_v3.1", name: "龙颜", desc: "温暖春风女", lang: "中文" },
  { voice: "longcheng_v3.1", name: "龙橙", desc: "智慧青年男", lang: "中文" },
  { voice: "longze_v3.1", name: "龙泽", desc: "温暖元气男", lang: "中文" },
  // Kids / toys
  { voice: "longjielidou_v3.1", name: "龙杰力豆", desc: "天真男童", lang: "中文" },
  { voice: "longpaopao_v3.1", name: "龙泡泡", desc: "软糯可爱音", lang: "中文" },
  { voice: "longke_v3.1", name: "龙可", desc: "懵懂童声", lang: "中文" },
  // Character / game
  { voice: "longhuohuo_v3.1", name: "龙火火", desc: "顽皮少年音", lang: "中文" },
  // English
  { voice: "loongbella_v3.1", name: "Bella", desc: "干练知性女", lang: "中文/英文" },
  { voice: "Emily_v3.1", name: "Emily", desc: "英式女声", lang: "英文" },
  { voice: "Eric_v3.1", name: "Eric", desc: "英式男声", lang: "英文" },
  { voice: "Abby_v3.1", name: "Abby", desc: "美式女声", lang: "英文" },
  { voice: "Andy_v3.1", name: "Andy", desc: "美式男声", lang: "英文" },
];

// qwen-audio-3.0-tts-plus system voices (official docs list only these two)
const QWEN_AUDIO_30_TTS_PLUS_VOICES: VoiceEntry[] = [
  { voice: "longanlingxin", name: "龙安灵心", desc: "知心温暖音", lang: "中文/英文" },
  { voice: "longanlufeng", name: "龙安鲁风", desc: "明亮开朗音", lang: "中文/英文" },
];

// qwen-audio-3.0-tts-flash system voices
const QWEN_AUDIO_30_TTS_FLASH_VOICES: VoiceEntry[] = [
  // Social companion (premium Chinese)
  { voice: "longanfengyue", name: "龙安风悦", desc: "自然亲切音", lang: "中文/英文" },
  { voice: "longanyuanfei", name: "龙安元妃", desc: "高傲妃子音", lang: "中文/英文" },
  { voice: "longanlingxi", name: "龙安灵希", desc: "可爱甜美音", lang: "中文/英文" },
  { voice: "longanxiaoxin", name: "龙安小昕", desc: "亲切活泼音", lang: "中文/英文" },
  { voice: "longanhuan_v3.6", name: "龙安欢", desc: "欢脱元气女", lang: "中文/英文" },
  // Kids / toys (premium children)
  { voice: "longjielidou_v3.6", name: "龙杰力豆", desc: "天真男童", lang: "中文/英文" },
  { voice: "longpaopao_v3.6", name: "龙泡泡", desc: "软糯可爱音", lang: "中文/英文" },
  // Character / game (premium Chinese)
  { voice: "longhuohuo_v3.6", name: "龙火火", desc: "顽皮少年音", lang: "中文/英文" },
  { voice: "longchuanshu_v3.6", name: "龙川叔", desc: "川普大叔音", lang: "中文/英文" },
  // Social companion / assistant (premium English)
  { voice: "loongmary", name: "loongmary", desc: "温暖英音", lang: "英文" },
  { voice: "loongeva_v3.6", name: "loongeva", desc: "高智美音", lang: "英文" },
  { voice: "loongjohn", name: "loongJohn", desc: "沉稳亲切美音", lang: "英文" },
];

// cosyvoice-v3-flash system voices
const COSYVOICE_V3_FLASH_VOICES: VoiceEntry[] = [
  // 社交陪伴
  { voice: "longanyang", name: "龙安洋", desc: "阳光大男孩", lang: "中文/英文" },
  { voice: "longanhuan_v3", name: "龙安欢", desc: "欢脱元气女", lang: "中文/英文" },
  { voice: "longantai_v3", name: "龙安台", desc: "嗲甜台湾女", lang: "中文/英文" },
  { voice: "longhua_v3", name: "龙华", desc: "元气甜美女", lang: "中文/英文" },
  { voice: "longcheng_v3", name: "龙橙", desc: "智慧青年男", lang: "中文/英文" },
  { voice: "longze_v3", name: "龙泽", desc: "温暖元气男", lang: "中文/英文" },
  { voice: "longzhe_v3", name: "龙哲", desc: "呆板大暖男", lang: "中文/英文" },
  { voice: "longyan_v3", name: "龙颜", desc: "温暖春风女", lang: "中文/英文" },
  { voice: "longxing_v3", name: "龙星", desc: "温婉邻家女", lang: "中文/英文" },
  { voice: "longtian_v3", name: "龙天", desc: "磁性理智男", lang: "中文/英文" },
  { voice: "longwan_v3", name: "龙婉", desc: "细腻柔声女", lang: "中文/英文" },
  { voice: "longqiang_v3", name: "龙嫱", desc: "浪漫风情女", lang: "中文/英文" },
  { voice: "longfeifei_v3", name: "龙菲菲", desc: "甜美娇气女", lang: "中文/英文" },
  { voice: "longhao_v3", name: "龙浩", desc: "多情忧郁男", lang: "中文/英文" },
  { voice: "longanrou_v3", name: "龙安柔", desc: "温柔娴静女", lang: "中文/英文" },
  // 语音助手
  { voice: "longxiaochun_v3", name: "龙小淳", desc: "知性积极女", lang: "中文/英文" },
  { voice: "longxiaoxia_v3", name: "龙小夏", desc: "沉稳权威女", lang: "中文/英文" },
  { voice: "longyumi_v3", name: "YUMI", desc: "正经青年女", lang: "中文/英文" },
  { voice: "longanyun_v3", name: "龙安昀", desc: "居家暖男", lang: "中文/英文" },
  { voice: "longanwen_v3", name: "龙安温", desc: "优雅知性女", lang: "中文/英文" },
  { voice: "longanli_v3", name: "龙安莉", desc: "利落从容女", lang: "中文/英文" },
  { voice: "longanlang_v3", name: "龙安朗", desc: "清爽利落男", lang: "中文/英文" },
  { voice: "longyingmu_v3", name: "龙应沐", desc: "优雅知性女", lang: "中文/英文" },
  // 客服
  { voice: "longyingxun_v3", name: "龙应询", desc: "年轻青涩男", lang: "中文/英文" },
  { voice: "longyingjing_v3", name: "龙应静", desc: "低调冷静女", lang: "中文/英文" },
  { voice: "longyingling_v3", name: "龙应聆", desc: "温和共情女", lang: "中文/英文" },
  { voice: "longyingtao_v3", name: "龙应桃", desc: "温柔淡定女", lang: "中文/英文" },
  // 电话销售
  { voice: "longyingxiao_v3", name: "龙应笑", desc: "清甜推销女", lang: "中文/英文" },
  // 诗词朗诵
  { voice: "longfei_v3", name: "龙飞", desc: "热血磁性男", lang: "中文/英文" },
  // 童声
  { voice: "longhuhu_v3", name: "龙呼呼", desc: "天真烂漫女童", lang: "中文/英文" },
  { voice: "longpaopao_v3", name: "龙泡泡", desc: "飞天泡泡音", lang: "中文/英文" },
  { voice: "longjielidou_v3", name: "龙杰力豆", desc: "阳光顽皮男", lang: "中文/英文" },
  { voice: "longxian_v3", name: "龙仙", desc: "豪放可爱女", lang: "中文/英文" },
  { voice: "longling_v3", name: "龙铃", desc: "稚气呆板女", lang: "中文/英文" },
  { voice: "longshanshan_v3", name: "龙闪闪", desc: "戏剧化童声", lang: "中文/英文" },
  { voice: "longniuniu_v3", name: "龙牛牛", desc: "阳光男童声", lang: "中文/英文" },
  // 方言
  { voice: "longjiaxin_v3", name: "龙嘉欣", desc: "优雅粤语女", lang: "粤语/英文" },
  { voice: "longjiayi_v3", name: "龙嘉怡", desc: "知性粤语女", lang: "粤语/英文" },
  { voice: "longanyue_v3", name: "龙安粤", desc: "欢脱粤语男", lang: "粤语/英文" },
  { voice: "longlaotie_v3", name: "龙老铁", desc: "东北直率男", lang: "东北话/英文" },
  { voice: "longshange_v3", name: "龙陕哥", desc: "原味陕北男", lang: "陕西话/英文" },
  { voice: "longanmin_v3", name: "龙安闽", desc: "清纯萝莉女", lang: "闽南话/英文" },
  // 出海营销（仅北京地域）
  { voice: "loongabby_v3", name: "loongabby", desc: "美式英文女", lang: "美式英语" },
  { voice: "loongandy_v3", name: "loongandy", desc: "美式英文男", lang: "美式英语" },
  { voice: "loongannie_v3", name: "loongannie", desc: "美式英文女", lang: "美式英语" },
  { voice: "loongava_v3", name: "loongava", desc: "美式英文女", lang: "美式英语" },
  { voice: "loongbeth_v3", name: "loongbeth", desc: "美式英文女", lang: "美式英语" },
  { voice: "loongbetty_v3", name: "loongbetty", desc: "美式英文女", lang: "美式英语" },
  { voice: "loongcally_v3", name: "loongcally", desc: "美式英文女", lang: "美式英语" },
  { voice: "loongcindy_v3", name: "loongcindy", desc: "美式英文女", lang: "美式英语" },
  { voice: "loongdavid_v3", name: "loongdavid", desc: "美式英文男", lang: "美式英语" },
  { voice: "loongdonna_v3", name: "loongdonna", desc: "美式英文女", lang: "美式英语" },
  { voice: "loongemily_v3", name: "loongemily", desc: "英式英文女", lang: "英式英语" },
  { voice: "loongeric_v3", name: "loongeric", desc: "英式英文男", lang: "英式英语" },
  { voice: "loongluna_v3", name: "loongluna", desc: "英式英文女", lang: "英式英语" },
  { voice: "loongluca_v3", name: "loongluca", desc: "英式英文男", lang: "英式英语" },
  { voice: "loongriko_v3", name: "Riko", desc: "二次元霓虹女", lang: "日语" },
  { voice: "loongtomoka_v3", name: "loongtomoka", desc: "日语女", lang: "日语" },
  { voice: "loongtomoya_v3", name: "loongtomoya", desc: "日语男", lang: "日语" },
  { voice: "loongyuuna_v3", name: "Yuuna", desc: "日语女", lang: "日语" },
  { voice: "loongyuuma_v3", name: "Yuuma", desc: "日语男", lang: "日语" },
  { voice: "loongkyong_v3", name: "loongkyong", desc: "韩语女", lang: "韩语" },
  { voice: "loongjihun_v3", name: "Jihun", desc: "韩语男", lang: "韩语" },
  { voice: "loongindah_v3", name: "loongindah", desc: "印尼女", lang: "印尼语" },
];

const MODEL_VOICES: Record<string, VoiceEntry[]> = {
  "qwen-audio-3.1-tts-flash": QWEN_AUDIO_31_TTS_FLASH_VOICES,
  "qwen-audio-3.1-tts-plus": QWEN_AUDIO_31_TTS_PLUS_VOICES,
  "qwen-audio-3.0-tts-plus": QWEN_AUDIO_30_TTS_PLUS_VOICES,
  "qwen-audio-3.0-tts-flash": QWEN_AUDIO_30_TTS_FLASH_VOICES,
  "cosyvoice-v3-flash": COSYVOICE_V3_FLASH_VOICES,
  "cosyvoice-v3-plus": COSYVOICE_V3_FLASH_VOICES,
  "cosyvoice-v3.5-flash": [],
  "cosyvoice-v3.5-plus": [],
  "cosyvoice-v2": [],
};

/** Official voice-list docs URL for the model family. */
function voiceDocsUrl(model: string): string {
  if (model.startsWith("qwen-audio-")) return QWEN_AUDIO_TTS_VOICE_DOC;
  return VOICE_TTS_PAGE;
}

function outputVoiceList(
  model: string,
  output: CommandOutput,
  localize: (text: LocalizedText) => string,
): void {
  const voices = MODEL_VOICES[model];
  const docsUrl = voiceDocsUrl(model);
  const data = {
    model,
    voices: voices ?? null,
    total: voices?.length ?? null,
    voice_list_url: docsUrl,
    ...(voices?.length === 0
      ? { clone_design_docs_url: COSYVOICE_CLONE_DESIGN_DOC, console_url: VOICE_TTS_PAGE }
      : {}),
  };
  if (!voices) {
    output.result(data, {
      text: [
        localize({
          "en-US": `No built-in voice list available for model: ${model}`,
          "zh-CN": `模型 ${model} 未提供内置音色列表`,
        }),
        localize({
          "en-US": `See official voice list: ${docsUrl}`,
          "zh-CN": `请查看官方音色列表：${docsUrl}`,
        }),
      ].join("\n"),
    });
    return;
  }
  if (voices.length === 0) {
    output.result(data, {
      text: [
        localize({
          "en-US": `Model ${model} has no system voices.`,
          "zh-CN": `模型 ${model} 没有系统音色。`,
        }),
        localize({
          "en-US": "Use clone or design voices created via the CosyVoice API.",
          "zh-CN": "请使用通过 CosyVoice API 创建的复刻或设计音色。",
        }),
        localize({
          "en-US": `See: ${COSYVOICE_CLONE_DESIGN_DOC}`,
          "zh-CN": `参考文档：${COSYVOICE_CLONE_DESIGN_DOC}`,
        }),
        localize({
          "en-US": `Browse voices in the console: ${VOICE_TTS_PAGE}`,
          "zh-CN": `在控制台浏览音色：${VOICE_TTS_PAGE}`,
        }),
      ].join("\n"),
    });
    return;
  }
  const col = (value: string, width: number) => value.padEnd(width);
  const lines = [
    "",
    localize({ "en-US": `System voices for ${model}:`, "zh-CN": `${model} 的系统音色：` }),
    `${col(localize({ "en-US": "VOICE ID", "zh-CN": "音色 ID" }), 26)} ${col(localize({ "en-US": "NAME", "zh-CN": "名称" }), 10)} ${col(localize({ "en-US": "DESCRIPTION", "zh-CN": "描述" }), 16)} ${localize({ "en-US": "LANGUAGE", "zh-CN": "语言" })}`,
    `${"-".repeat(26)} ${"-".repeat(10)} ${"-".repeat(16)} ${"-".repeat(12)}`,
    ...voices.map(
      (entry) =>
        `${col(entry.voice, 26)} ${col(entry.name, 10)} ${col(entry.desc, 16)} ${entry.lang}`,
    ),
    "",
    localize({ "en-US": `Total: ${voices.length} voices`, "zh-CN": `共 ${voices.length} 个音色` }),
    localize({
      "en-US": `Preview and browse more voices: \n${docsUrl}`,
      "zh-CN": `试听并浏览更多音色：\n${docsUrl}`,
    }),
  ];
  output.result(data, { text: lines.join("\n") });
}

const SYNTHESIZE_FLAGS = {
  text: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "Text to synthesize into speech (or use --text-file)",
      "zh-CN": "要合成为语音的文本（也可使用 --text-file）",
    },
  },
  textFile: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Read text from a file instead of --text",
      "zh-CN": "从文件读取文本，而非使用 --text",
    },
  },
  model: {
    type: "string",
    valueHint: "<model>",
    description: {
      "en-US":
        "Model ID (default: configured Profile TTS model, otherwise qwen-audio-3.1-tts-flash). System voices vary by model",
      "zh-CN":
        "模型 ID（默认：Profile 配置的 TTS 模型，否则为 qwen-audio-3.1-tts-flash）。系统音色因模型而异",
    },
  },
  voice: {
    type: "string",
    valueHint: "<voice>",
    description: {
      "en-US":
        "Voice ID. Use --list-voices for the selected model (e.g. qwen-audio-3.1-tts-flash/plus, qwen-audio-3.0-tts-plus/flash, cosyvoice-v3-flash); for v3.5-flash provide a clone/design voice ID",
      "zh-CN":
        "音色 ID。使用 --list-voices 查看所选模型的内置音色（如 qwen-audio-3.1-tts-flash/plus、qwen-audio-3.0-tts-plus/flash、cosyvoice-v3-flash）；使用 v3.5-flash 时需提供复刻/设计音色 ID",
    },
  },
  listVoices: {
    type: "switch",
    description: {
      "en-US":
        "List built-in system voices for the selected model and exit (console link shown in output)",
      "zh-CN": "列出所选模型的内置系统音色并退出（输出中会显示控制台链接）",
    },
  },
  format: {
    type: "string",
    valueHint: "<format>",
    description: {
      "en-US": "Audio format: mp3, pcm, wav, opus (default: mp3; streaming default: pcm)",
      "zh-CN": "音频格式：mp3、pcm、wav、opus（默认：mp3；流式模式默认：pcm）",
    },
    choices: ["mp3", "pcm", "wav", "opus"] as const,
  },
  sampleRate: {
    type: "string",
    valueHint: "<rate>",
    description: {
      "en-US": "Audio sample rate in Hz (e.g. 24000)",
      "zh-CN": "音频采样率，单位为 Hz（例如 24000）",
    },
  },
  volume: {
    type: "string",
    valueHint: "<volume>",
    description: {
      "en-US": "Volume 0-100 (default: 50)",
      "zh-CN": "音量 0–100（默认：50）",
    },
  },
  rate: {
    type: "string",
    valueHint: "<rate>",
    description: {
      "en-US": "Speech rate 0.5-2.0 (default: 1.0)",
      "zh-CN": "语速 0.5–2.0（默认：1.0）",
    },
  },
  pitch: {
    type: "string",
    valueHint: "<pitch>",
    description: {
      "en-US": "Pitch multiplier 0.5-2.0 (default: 1.0)",
      "zh-CN": "音高倍数 0.5–2.0（默认：1.0）",
    },
  },
  seed: {
    type: "string",
    valueHint: "<seed>",
    description: {
      "en-US": "Random seed 0-65535 for reproducible synthesis",
      "zh-CN": "用于复现合成结果的随机种子 0–65535",
    },
  },
  language: {
    type: "string",
    valueHint: "<lang>",
    description: {
      "en-US": "Language hint (e.g. zh, en, ja, ko, fr, de)",
      "zh-CN": "语言提示（例如 zh、en、ja、ko、fr、de）",
    },
  },
  instruction: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": 'Natural language instruction to control speech style (e.g. "Use a gentle tone"）',
      "zh-CN": "用于控制语音风格的自然语言指令（例如“使用温柔的语气”）",
    },
  },
  enableSsml: {
    type: "switch",
    description: {
      "en-US": "Enable SSML markup parsing in input text",
      "zh-CN": "解析输入文本中的 SSML 标记",
    },
  },
  out: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US":
        "Save audio to this file (single output only; default: auto-named under the output directory)",
      "zh-CN": "将音频保存到该文件（仅限单个产物；默认：在输出目录中自动命名）",
    },
  },
  ...OUT_DIR_FLAG,
  ...FORCE_FLAG,
  ...NO_DOWNLOAD_FLAG,
  stream: {
    type: "switch",
    description: {
      "en-US":
        "Stream raw PCM audio to stdout (pipe to player); JSON output requires --out or --out-dir",
      "zh-CN":
        "将原始 PCM 音频流式输出到 stdout（可通过管道传给播放器）；JSON 输出需要 --out 或 --out-dir",
    },
  },
  ...CONCURRENT_FLAG,
} satisfies FlagsDef;
type SynthesizeFlags = ParsedFlags<typeof SYNTHESIZE_FLAGS>;

export default defineCommand({
  description: {
    "en-US": "Synthesize speech from text",
    "zh-CN": "将文本合成为语音",
  },
  auth: "apiKey",
  usageArgs: "--text <text> [flags]",
  flags: SYNTHESIZE_FLAGS,
  exampleArgs: [
    {
      "en-US": "# Ordinary API Key",
      "zh-CN": "# 普通 API Key",
    },
    "--list-voices --model qwen-audio-3.1-tts-flash",
    "--list-voices --model cosyvoice-v3-flash",
    {
      "en-US":
        '--text "Hello, I am Qwen" --model qwen-audio-3.1-tts-flash --voice longanlingxin_v3.1',
      "zh-CN":
        '--text "你好，我是通义千问" --model qwen-audio-3.1-tts-flash --voice longanlingxin_v3.1',
    },
    {
      "en-US": "# Token Plan (omit --model to use Profile default qwen-audio-3.0-tts-plus)",
      "zh-CN": "# Token Plan（省略 --model，使用 Profile 默认 qwen-audio-3.0-tts-plus）",
    },
    {
      "en-US": '--text "Hello, I am Qwen" --voice longanlingxin',
      "zh-CN": '--text "你好，我是通义千问" --voice longanlingxin',
    },
    {
      "en-US": '--text "Hello world" --voice <voice_id> --language en',
      "zh-CN": '--text "你好，世界" --voice <voice_id> --language zh',
    },
    "--text-file script.txt --out speech.wav --voice <voice_id>",
    {
      "en-US": '--text "Today is a good day" --voice <voice_id> --instruction "Use a gentle tone"',
      "zh-CN": '--text "今天天气很好" --voice <voice_id> --instruction "使用温柔的语气"',
    },
    {
      "en-US": '--text "Hello" --voice <voice_id> --format wav --sample-rate 24000',
      "zh-CN": '--text "你好" --voice <voice_id> --format wav --sample-rate 24000',
    },
    {
      "en-US": "# Stream to audio player (macOS)",
      "zh-CN": "# 流式传输到音频播放器（macOS）",
    },
    {
      "en-US": '--text "Hello" --voice <voice_id> --stream | afplay -',
      "zh-CN": '--text "你好" --voice <voice_id> --stream | afplay -',
    },
    {
      "en-US": "# Pipe to ffplay",
      "zh-CN": "# 通过管道传输到 ffplay",
    },
    {
      "en-US":
        '--text "Hello" --voice <voice_id> --stream | ffplay -nodisp -autoexit -f s16le -ar 24000 -ac 1 -',
      "zh-CN":
        '--text "你好" --voice <voice_id> --stream | ffplay -nodisp -autoexit -f s16le -ar 24000 -ac 1 -',
    },
  ],
  notes: [
    {
      "en-US":
        "Built-in default (when --model and Profile default_speech_model are both unset) is qwen-audio-3.1-tts-flash. Voice IDs are model-specific: keep CosyVoice voices such as longanyang only with --model cosyvoice-v3-flash; for the new default use matching IDs (e.g. longanlingxin_v3.1) via --list-voices.",
      "zh-CN":
        "未传 --model 且 Profile 未配置 default_speech_model 时，内置默认为 qwen-audio-3.1-tts-flash。音色 ID 与模型绑定：继续使用 CosyVoice 旧音色（如 longanyang）时请显式加 --model cosyvoice-v3-flash；使用新默认时请用匹配音色（如 longanlingxin_v3.1，可用 --list-voices 查看）。",
    },
    {
      "en-US":
        'Model "auto" (via --model auto or a config default model of "auto") routes to the official Bailian MCP with a reduced parameter set; MCP-incompatible flags fail fast with a usage error instead of falling back to REST.',
      "zh-CN":
        '模型 "auto"（通过 --model auto 或将配置默认模型设为 "auto"）改走百炼官方 MCP，参数面更小；MCP 不支持的参数会直接报用法错误，而不回退 REST。',
    },
    {
      "en-US":
        "An existing --out file is no longer overwritten silently: the command exits with a usage error before synthesizing (including repeated runs with the same --out). Scripts that relied on overwriting must add --force. --out and --out-dir are mutually exclusive, and --out cannot be combined with --concurrent > 1.",
      "zh-CN":
        "--out 指向的文件已存在时不再静默覆盖：命令会在合成前以用法错误退出（包括重复使用同一 --out）。依赖覆盖行为的脚本需加 --force。--out 与 --out-dir 互斥，且不能与 --concurrent > 1 同时使用。",
    },
    {
      "en-US":
        "--timeout is the total budget for synthesis and saving. Saved results add artifacts[] (index, status, path/url, stage, error, recovery) next to the existing fields; failed items are reported before the command exits non-zero. Raw --stream to stdout is best-effort and has no artifacts report.",
      "zh-CN":
        "--timeout 是合成与保存的总预算。保存类结果在原有字段之外新增 artifacts[]（index、status、path/url、stage、error、recovery）；失败项会先报告，再以非零退出。--stream 直接输出到 stdout 为尽力而为，不提供 artifacts 报告。",
    },
  ],
  validate: (flags) => {
    if (flags.listVoices) return undefined;
    if (!flags.text && !flags.textFile) return "Provide --text or --text-file.";
    if (!flags.voice)
      return `Missing required flag: --voice (use --list-voices; browse more voices: ${VOICE_TTS_PAGE})`;
    if (flags.stream === true && getConcurrency(flags) > 1) {
      return {
        "en-US": "--stream cannot be combined with --concurrent > 1.",
        "zh-CN": "--stream 不能与 --concurrent > 1 同时使用。",
      };
    }
    if (flags.stream === true && flags.noDownload) {
      return {
        "en-US": "--no-download cannot be combined with --stream.",
        "zh-CN": "--no-download 不能与 --stream 同时使用。",
      };
    }
    return validateDeliveryFlags(speechDeliveryInput(flags));
  },
  async run(ctx) {
    const { settings, flags } = ctx;

    const resolvedModel = flags.model || settings.defaultSpeechModel;
    if (isAutoModel(resolvedModel)) {
      await handleAutoMcpMode(ctx.client, ctx.output, ctx.localize, settings, flags);
      return;
    }

    const model = resolvedModel || "qwen-audio-3.1-tts-flash";

    // --list-voices: print voice list for the model and exit
    if (flags.listVoices) {
      outputVoiceList(model, ctx.output, (text) => ctx.localize(text));
      return;
    }

    const useStream = flags.stream === true;
    if (
      useStream &&
      settings.output === "json" &&
      !flags.out &&
      !flags.outDir &&
      !settings.dryRun
    ) {
      throw new BailianError(
        ctx.localize({
          "en-US": "--stream with --output json requires --out <path> or --out-dir <dir>.",
          "zh-CN": "--stream 与 --output json 同用时需要指定 --out <path> 或 --out-dir <dir>。",
        }),
        ExitCode.USAGE,
        ctx.localize({
          "en-US":
            "Use --out/--out-dir to save audio and return JSON metadata, or --output text to stream audio to stdout.",
          "zh-CN":
            "使用 --out/--out-dir 保存音频并返回 JSON 元数据，或使用 --output text 将音频流输出到 stdout。",
        }),
      );
    }

    // --text / --text-file presence enforced by validate; empty file content → API rejects.
    let text = flags.text || "";
    if (!text && flags.textFile) {
      const filePath = flags.textFile;
      try {
        text = readFileSync(filePath, "utf-8").trim();
      } catch {
        throw new BailianError(`Cannot read text file: ${filePath}`, ExitCode.USAGE);
      }
    }
    const voice = flags.voice as string;

    const language = flags.language || undefined;
    const instruction = flags.instruction || undefined;
    const audioFormat = flags.format || (useStream ? "pcm" : "mp3");
    const sampleRate = flags.sampleRate !== undefined ? Number(flags.sampleRate) : undefined;
    const volume = flags.volume !== undefined ? Number(flags.volume) : undefined;
    const rate = flags.rate !== undefined ? Number(flags.rate) : undefined;
    const pitch = flags.pitch !== undefined ? Number(flags.pitch) : undefined;
    const seed = flags.seed !== undefined ? Number(flags.seed) : undefined;
    const enableSsml = flags.enableSsml === true ? true : undefined;

    const body: DashScopeTTSRequest = {
      model,
      input: {
        text: text!,
        voice,
        format: audioFormat,
        sample_rate: sampleRate,
        volume,
        rate,
        pitch,
        seed,
        language_hints: language ? [language] : undefined,
        instruction,
        enable_ssml: enableSsml,
      },
    };

    // Remove undefined fields from input
    stripUndefined(body.input as Record<string, unknown>);

    if (settings.dryRun) {
      ctx.output.result({ request: body });
      return;
    }

    assertDeliveryFlags(speechDeliveryInput(flags), ctx.localize);
    const ledger = createDestinationLedger();
    if (!flags.noDownload) {
      if (flags.out) {
        preflightDestPaths([flags.out], {
          force: flags.force === true,
          localize: ctx.localize,
          ledger,
        });
      } else if (!useStream || flags.outDir) {
        preflightDeliveryDirectory(settings, {
          outDir: flags.outDir,
          subDir: "speech",
          localize: ctx.localize,
          ledger,
        });
      }
    }

    ctx.output.info({
      "en-US": `[Model: ${model}] [Voice: ${voice}]`,
      "zh-CN": `[模型：${model}] [音色：${voice}]`,
    });

    const delivery: SpeechDeliveryContext = {
      client: ctx.client,
      output: ctx.output,
      settings,
      flags,
      localize: ctx.localize,
      ledger,
    };
    if (useStream) {
      await handleStreamMode(delivery, body);
    } else {
      await handleNonStreamMode(delivery, body);
    }
  },
});

interface SpeechDeliveryContext {
  client: Client;
  output: CommandOutput;
  settings: Settings;
  flags: SynthesizeFlags;
  localize: Localize;
  ledger: DestinationLedger;
}

function speechDeliveryInput(flags: {
  out?: string;
  outDir?: string;
  stream?: boolean;
  concurrent?: number;
  force?: boolean;
  noDownload?: boolean;
}): DeliveryFlagInput {
  return {
    out: flags.out,
    outDir: flags.outDir,
    force: flags.force,
    noDownload: flags.noDownload,
    knownItemCount: flags.stream ? 1 : getConcurrency(flags),
  };
}

function quietDownloads(settings: Settings): boolean {
  return settings.quiet || settings.output === "json";
}

async function handleAutoMcpMode(
  client: Client,
  commandOutput: CommandOutput,
  localize: Localize,
  settings: Settings,
  flags: SynthesizeFlags,
): Promise<void> {
  assertAutoMcpAvailable(client, localize);
  assertMcpCompatible("tts", flags, localize);

  // Same text precedence as REST: --text, else --text-file.
  let text = flags.text || "";
  if (!text && flags.textFile) {
    const filePath = flags.textFile;
    try {
      text = readFileSync(filePath, "utf-8").trim();
    } catch {
      throw new BailianError(`Cannot read text file: ${filePath}`, ExitCode.USAGE);
    }
  }
  // Voice must be one of the MCP enum values; REST voice IDs are rejected up
  // front so dry-run never previews a request the server cannot accept.
  const voice = flags.voice as string;
  assertMcpTtsVoice(voice, localize);
  const args = buildTtsArgs({ text, voice });

  if (settings.dryRun) {
    commandOutput.result({
      server: AIGC_MCP_SERVER.speech,
      url: client.url(bailianMcpPath(AIGC_MCP_SERVER.speech)),
      tool: AIGC_MCP_TOOL.tts,
      arguments: args,
      mode: "mcp",
    });
    return;
  }

  assertDeliveryFlags(speechDeliveryInput(flags), localize);
  const ledger = createDestinationLedger();
  if (!flags.noDownload) {
    if (flags.out) {
      preflightDestPaths([flags.out], { force: flags.force === true, localize, ledger });
    } else {
      preflightDeliveryDirectory(settings, {
        outDir: flags.outDir,
        subDir: "speech",
        localize,
        ledger,
      });
    }
  }

  commandOutput.info({
    "en-US": `[Model: auto] [Mode: mcp] [Voice: ${voice}]`,
    "zh-CN": `[模型：auto] [模式：mcp] [音色：${voice}]`,
  });

  const concurrent = getConcurrency(flags);
  const budget = withDeliveryBudget({
    timeoutSec: settings.timeout,
    localize,
    timeoutHint: SYNTHESIZE_NO_TASK_TIMEOUT_HINT,
  });
  try {
    // One shared MCP session; --concurrent fans out parallel tools/call on it.
    await withAigcMcpSession(
      client,
      AIGC_MCP_SERVER.speech,
      localize,
      async (callTool) => {
        const pipeline = startPipelinedSubmits(
          concurrent,
          commandOutput,
          async (): Promise<SpeechAudio> => {
            const inner = await abortable(callTool(AIGC_MCP_TOOL.tts, args), budget.signal);
            return { url: parseAigcTtsResult(inner).audioUrl };
          },
          async (audio): Promise<Settled<SpeechAudio>> => ({ ok: true, value: audio }),
          (error): Settled<SpeechAudio> => ({ ok: false, error }),
        );
        // auto output intentionally omits `model` (there is no specific REST model).
        await deliverSpeech({
          delivery: { client, output: commandOutput, settings, flags, localize, ledger },
          submissions: pipeline.outcomes,
          format: "wav",
          budget,
          beforeReport: async () => {
            throwIfNoneSubmitted(await pipeline.submissions, budget);
          },
          legacy: (rows) =>
            rows.length === 1
              ? {
                  ...(flags.noDownload ? {} : { saved: rows[0]!.destPath }),
                  audio_url: rows[0]!.url,
                  voice,
                }
              : {
                  ...(flags.noDownload ? {} : { saved: rows.map((row) => row.destPath) }),
                  audio_urls: rows.map((row) => row.url),
                  total: rows.length,
                  voice,
                },
        });
      },
      { signal: budget.signal },
    );
  } finally {
    budget.release();
  }
}

interface SpeechAudio {
  url: string | undefined;
  expiresAt?: string;
}

interface SpeechRow {
  index: number;
  destPath: string;
  url: string;
  expiresAt?: string;
}

function missingSpeechUrl(localize: Localize) {
  return {
    stage: "generate" as const,
    error: {
      message: localize({
        "en-US": "API returned no audio URL.",
        "zh-CN": "接口未返回音频 URL。",
      }),
      code: ExitCode.GENERAL,
    },
    recovery: { kind: "none" as const },
  };
}

function speechDestName(
  timestamp: number,
  format: string,
  submissionIndex: number,
  submissionCount: number,
): string {
  const suffix = submissionCount > 1 ? `_${String(submissionIndex + 1).padStart(3, "0")}` : "";
  return `tts_${timestamp}${suffix}.${format}`;
}

/** Save every synthesized audio URL through saveArtifacts and report (O3 / O4). */
async function deliverSpeech(options: {
  delivery: SpeechDeliveryContext;
  submissions: Promise<Settled<SpeechAudio>>[];
  format: string;
  budget: DeliveryBudget;
  beforeReport?: () => void | Promise<void>;
  legacy: (rows: SpeechRow[]) => Record<string, unknown>;
}): Promise<void> {
  const { delivery, budget } = options;
  const { flags, settings, localize } = delivery;
  const timestamp = Date.now();
  if (flags.noDownload) {
    const submissions = await Promise.all(
      options.submissions.map((pending) =>
        pending.catch((error: unknown): Settled<SpeechAudio> => ({ ok: false, error })),
      ),
    );
    await options.beforeReport?.();
    const items = submissions.map((submission, index) => {
      if (!submission.ok) {
        const prior = priorOutcomeFromError(submission.error, "generate", budget.signal);
        return {
          index,
          priorFailure: prior.priorFailure,
          priorInterrupted: prior.priorInterrupted,
          interruptedStage: prior.interruptedStage,
        };
      }
      const url = submission.value.url;
      if (!url) {
        return { index, priorFailure: missingSpeechUrl(localize) };
      }
      return { index, url, format: options.format };
    });
    const rows: SpeechRow[] = submissions.flatMap((submission, index) =>
      submission.ok && submission.value.url
        ? [
            {
              index,
              destPath: "",
              url: submission.value.url,
              expiresAt: submission.value.expiresAt,
            },
          ]
        : [],
    );
    reportUrlOnlyResult({
      items,
      output: delivery.output,
      budget,
      legacy: () => options.legacy(rows),
    });
    return;
  }

  const limit = createAsyncLimiter(4);
  const parts = await Promise.all(
    options.submissions.map(async (pending, index) => {
      const submission = await pending.catch((error: unknown): Settled<SpeechAudio> => ({
        ok: false,
        error,
      }));
      const items: ArtifactSpec[] = [];
      const rows: SpeechRow[] = [];
      if (!submission.ok) {
        items.push({
          index: 0,
          destPath: "",
          ...priorOutcomeFromError(submission.error, "generate", budget.signal),
        });
      } else if (!submission.value.url) {
        items.push({
          index: 0,
          destPath: "",
          priorFailure: missingSpeechUrl(localize),
        });
      } else {
        const url = submission.value.url;
        let destPath: string;
        try {
          destPath = allocateDestPaths({
            count: 1,
            explicitOut: flags.out || undefined,
            outDir: flags.outDir,
            settings,
            subDir: "speech",
            nameForIndex: () =>
              speechDestName(timestamp, options.format, index, options.submissions.length),
          })[0]!;
        } catch (error) {
          // Keep the sibling submissions' report instead of aborting Promise.all.
          return {
            artifacts: [
              {
                index: 0,
                status: "failed" as const,
                stage: "publish" as const,
                url,
                format: options.format,
                error: artifactErrorFromUnknown(error, ExitCode.GENERAL),
                recovery: { kind: "url" as const },
              },
            ],
            rows: [] as SpeechRow[],
          };
        }
        items.push(
          urlArtifactSpec({
            index: 0,
            destPath,
            url,
            force: Boolean(flags.out) && flags.force === true,
            format: options.format,
          }),
        );
        rows.push({ index, destPath, url, expiresAt: submission.value.expiresAt });
      }
      const saved = await saveArtifacts({
        items,
        ledger: delivery.ledger,
        limiter: limit,
        quiet: quietDownloads(settings),
        signal: budget.signal,
      });
      return { artifacts: saved.artifacts, rows };
    }),
  );

  await options.beforeReport?.();
  const artifacts: ArtifactRecord[] = [];
  const rows: SpeechRow[] = [];
  let nextIndex = 0;
  for (const part of parts) {
    for (const artifact of part.artifacts) {
      artifacts.push({ ...artifact, index: nextIndex });
      nextIndex += 1;
    }
    rows.push(...part.rows);
  }
  reportDeliveryResult({
    artifacts,
    output: delivery.output,
    budget,
    legacy: () => options.legacy(rows),
  });
}

async function handleNonStreamMode(
  delivery: SpeechDeliveryContext,
  body: DashScopeTTSRequest,
): Promise<void> {
  const { client, output, settings, flags, localize } = delivery;
  const budget = withDeliveryBudget({
    timeoutSec: settings.timeout,
    localize,
    timeoutHint: SYNTHESIZE_NO_TASK_TIMEOUT_HINT,
  });
  try {
    const pipeline = startPipelinedSubmits(
      getConcurrency(flags),
      output,
      async (): Promise<SpeechAudio> => {
        const response = await client.requestJson<DashScopeTTSResponse>({
          path: speechSynthesizePath(),
          method: "POST",
          body,
          signal: budget.signal,
        });
        return { url: response.output?.audio?.url, expiresAt: response.output?.audio?.expires_at };
      },
      async (audio): Promise<Settled<SpeechAudio>> => ({ ok: true, value: audio }),
      (error): Settled<SpeechAudio> => ({ ok: false, error }),
    );
    await deliverSpeech({
      delivery,
      submissions: pipeline.outcomes,
      format: body.input.format ?? "mp3",
      budget,
      beforeReport: async () => {
        throwIfNoneSubmitted(await pipeline.submissions, budget);
      },
      legacy: (rows) => {
        if (rows.length === 1) {
          const row = rows[0]!;
          return {
            ...(flags.noDownload ? {} : { saved: row.destPath }),
            audio_url: row.url,
            model: body.model,
            voice: body.input.voice,
            ...(row.expiresAt ? { url_expires_at: row.expiresAt } : {}),
          };
        }
        return {
          ...(flags.noDownload ? {} : { saved: rows.map((row) => row.destPath) }),
          audio_urls: rows.map((row) => row.url),
          total: rows.length,
          model: body.model,
          voice: body.input.voice,
        };
      },
    });
  } finally {
    budget.release();
  }
}

function streamPayloadHasAudio(payload: Record<string, unknown>): boolean {
  const output = payload.output;
  const audio =
    output && typeof output === "object" ? (output as { audio?: unknown }).audio : undefined;
  const audioRecord = audio && typeof audio === "object" ? (audio as Record<string, unknown>) : {};
  return (
    (typeof audioRecord.data === "string" && audioRecord.data.length > 0) ||
    (typeof audioRecord.url === "string" && audioRecord.url.trim().length > 0)
  );
}

/** Extract TTS stream failures, including nested error objects and non-success codes. */
function streamEventFailure(
  event: { event?: string; data: string },
  payload?: Record<string, unknown>,
) {
  const shared = modelStreamEventFailure(event, payload);
  if (shared) {
    if (!shared.message || shared.message === "Stream reported an error event.") {
      return {
        ...shared,
        message: event.data || "Audio stream reported an error event.",
      };
    }
    return shared;
  }
  if (!payload) return undefined;
  const messageValue = payload.message;
  const message = typeof messageValue === "string" ? messageValue.trim() : "";
  if (message.length > 0 && !streamPayloadHasAudio(payload)) {
    const requestId = typeof payload.request_id === "string" ? payload.request_id : undefined;
    return {
      message,
      ...(requestId ? { requestId } : {}),
      rawResponse: event.data,
    };
  }
  return undefined;
}

/** Write raw audio bytes and wait for the write callback / drain / write errors. */
export function writeStdoutBytes(buffer: Buffer, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let failed = false;
    let callbackDone = false;
    let drained = false;
    const cleanup = () => {
      process.stdout.off("drain", onDrain);
      process.stdout.off("error", onError);
      process.stdout.off("close", onClose);
      signal?.removeEventListener("abort", onAbort);
    };
    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      failed = true;
      reject(error);
    };
    const maybeSucceed = () => {
      if (callbackDone && drained) succeed();
    };
    const onDrain = () => {
      drained = true;
      maybeSucceed();
    };
    const onError = (error: Error) => {
      fail(error);
      cleanup();
    };
    const onClose = () => {
      fail(new Error("stdout closed during audio write"));
      cleanup();
    };
    const onAbort = () => {
      fail(signal?.reason ?? new Error("The operation was aborted."));
      process.stdout.off("drain", onDrain);
    };
    if (signal?.aborted) {
      fail(signal.reason ?? new Error("The operation was aborted."));
      return;
    }
    process.stdout.on("error", onError);
    process.stdout.on("close", onClose);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const flushed = process.stdout.write(buffer, (error) => {
        if (error) {
          // Keep error/close listeners: Writable may invoke the callback before emitting error.
          fail(error);
          return;
        }
        if (failed) {
          cleanup();
          return;
        }
        callbackDone = true;
        maybeSucceed();
      });
      if (flushed) drained = true;
      else process.stdout.once("drain", onDrain);
      maybeSucceed();
    } catch (error) {
      fail(error);
      cleanup();
    }
  });
}

/** Decoded audio chunks from the SSE stream; reports the full URL on `stop`. */
async function* streamAudioChunks(
  response: Response,
  onStop: (audioUrl: string | undefined) => void,
): AsyncGenerator<Buffer> {
  let stopped = false;
  for await (const event of parseSSE(response)) {
    if (!event.data && event.event !== "error") continue;

    let payload: Record<string, unknown> | undefined;
    if (event.data && event.data !== "[DONE]") {
      try {
        const parsed = JSON.parse(event.data) as unknown;
        payload =
          parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : undefined;
        if (!payload) {
          throw new PublishFileError(
            "Audio stream contained a malformed data frame. / 音频流包含损坏的数据帧。",
            ExitCode.GENERAL,
            "download",
          );
        }
      } catch (error) {
        if (error instanceof PublishFileError) throw error;
        if (event.event === "error") {
          throw new PublishFileError(
            event.data || "Audio stream reported an error event. / 音频流报告了错误事件。",
            ExitCode.GENERAL,
            "download",
            undefined,
            { cause: error, rawResponse: event.data },
          );
        }
        throw new PublishFileError(
          "Audio stream contained a malformed data frame. / 音频流包含损坏的数据帧。",
          ExitCode.GENERAL,
          "download",
          undefined,
          { cause: error },
        );
      }
    }

    const businessError = streamEventFailure(event, payload);
    if (businessError) {
      throw new PublishFileError(businessError.message, ExitCode.GENERAL, "download", undefined, {
        api: {
          ...(businessError.apiCode ? { apiCode: businessError.apiCode } : {}),
          ...(businessError.requestId ? { requestId: businessError.requestId } : {}),
        },
        rawResponse: businessError.rawResponse,
      });
    }
    if (event.data === "[DONE]") {
      if (!stopped) {
        throw new PublishFileError(
          "Audio stream ended before completion. / 音频流在完成前结束。",
          ExitCode.GENERAL,
          "download",
        );
      }
      return;
    }
    if (!payload) continue;
    const chunk = payload as unknown as DashScopeTTSStreamChunk;

    const audioData = chunk.output?.audio?.data;
    const stoppedNow = chunk.output?.finish_reason === "stop";
    if (stoppedNow) {
      stopped = true;
      onStop(chunk.output?.audio?.url);
    }
    if (audioData) yield decodeStrictBase64(audioData);
    if (stoppedNow) return;
  }
}

/** File-bound stream: publish only after `stop` with at least one byte (W4). */
async function* completeAudioStream(
  chunks: AsyncGenerator<Buffer>,
  isStopped: () => boolean,
): AsyncGenerator<Buffer> {
  let received = 0;
  try {
    for await (const chunk of chunks) {
      received += chunk.byteLength;
      yield chunk;
    }
  } catch (error) {
    throwAsPublishDownloadError(error);
  }
  if (!isStopped() || received === 0) {
    throw new PublishFileError(
      "Audio stream ended before completion. / 音频流在完成前结束。",
      ExitCode.GENERAL,
      "download",
    );
  }
}

function streamDestination(delivery: SpeechDeliveryContext, format: string): string | undefined {
  const { flags, settings } = delivery;
  if (flags.out) return flags.out;
  if (!flags.outDir) return undefined;
  return allocateDestPaths({
    count: 1,
    outDir: flags.outDir,
    settings,
    subDir: "speech",
    nameForIndex: () => `tts_${Date.now()}.${format}`,
  })[0];
}

async function handleStreamMode(
  delivery: SpeechDeliveryContext,
  body: DashScopeTTSRequest,
): Promise<void> {
  const { client, output: commandOutput, settings, flags, localize } = delivery;
  const format = body.input.format ?? "pcm";
  const outPath = streamDestination(delivery, format);
  const budget = withDeliveryBudget({
    timeoutSec: settings.timeout,
    localize,
    timeoutHint: SYNTHESIZE_NO_TASK_TIMEOUT_HINT,
  });
  try {
    const streamAbort = new AbortController();
    const onBudgetAbort = () => streamAbort.abort(budget.signal.reason);
    if (budget.signal.aborted) onBudgetAbort();
    else budget.signal.addEventListener("abort", onBudgetAbort, { once: true });
    const res = await client.request({
      path: speechSynthesizePath(),
      method: "POST",
      body,
      stream: true,
      signal: streamAbort.signal,
      headers: {
        Accept: "text/event-stream",
        "X-DashScope-SSE": "enable",
      },
    });

    let stopped = false;
    let lastAudioUrl: string | undefined;
    let received = 0;
    let bodyConsumed = false;
    const artifact: ArtifactSpec = {
      index: 0,
      destPath: outPath ?? "",
      clobber: Boolean(flags.out) && flags.force === true,
      format,
    };
    const chunks = streamAudioChunks(res, (audioUrl) => {
      stopped = true;
      lastAudioUrl = audioUrl;
      if (audioUrl) {
        artifact.url = audioUrl;
        artifact.recovery = { kind: "url" };
      }
    });

    try {
      if (!outPath) {
        // Bytes already written cannot be withdrawn (W5); incomplete / empty still fails.
        try {
          for await (const buffer of chunks) {
            received += buffer.byteLength;
            await writeStdoutBytes(buffer, streamAbort.signal);
          }
        } catch (error) {
          if (!streamAbort.signal.aborted) streamAbort.abort();
          if (budget.signal.aborted) throw budget.signal.reason;
          throwAsPublishDownloadError(error);
        }
        if (!stopped || received === 0) {
          throw new BailianError(
            localize({
              "en-US": "Audio stream ended before completion.",
              "zh-CN": "音频流在完成前结束。",
            }),
            ExitCode.GENERAL,
            lastAudioUrl
              ? localize({
                  "en-US": `Full audio URL: ${lastAudioUrl}`,
                  "zh-CN": `完整音频 URL：${lastAudioUrl}`,
                })
              : undefined,
          );
        }
        bodyConsumed = true;
        return;
      }

      artifact.source = {
        kind: "stream",
        stream: Readable.from(completeAudioStream(chunks, () => stopped)),
      };
      try {
        await deliverArtifacts({
          items: [artifact],
          ledger: delivery.ledger,
          output: commandOutput,
          quiet: quietDownloads(settings),
          budget,
          legacy: () => ({
            saved: outPath,
            ...(lastAudioUrl ? { audio_url: lastAudioUrl } : {}),
            model: body.model,
            voice: body.input.voice,
          }),
        });
      } catch (error) {
        if (!streamAbort.signal.aborted) streamAbort.abort();
        throw error;
      }
      bodyConsumed = true;
      commandOutput.info({ "en-US": `Saved: ${outPath}`, "zh-CN": `已保存：${outPath}` });
    } finally {
      budget.signal.removeEventListener("abort", onBudgetAbort);
      // Abort the request so a locked SSE reader cannot keep the connection open.
      if (!bodyConsumed) {
        if (!streamAbort.signal.aborted) streamAbort.abort();
        void res.body?.cancel().catch(() => {});
      }
    }
  } finally {
    budget.release();
  }
}
