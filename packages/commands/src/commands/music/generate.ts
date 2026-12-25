import { defineCommand } from "bailian-cli-core";
import { musicSubmission } from "./submission.ts";

export default defineCommand({
  ...musicSubmission,
  description: {
    "en-US": "Generate music from text with HappyShrimp 2.0",
    "zh-CN": "使用 HappyShrimp 2.0 根据文字生成音乐",
  },
  usageArgs: "--prompt <text> [--lyrics <text>] [flags]",
  notes: [
    ...musicSubmission.notes,
    {
      "en-US":
        "Use music ref to create from reference audio or music edit to change an existing track.",
      "zh-CN": "参考音频创作请使用 music ref，编辑已有音乐请使用 music edit。",
    },
  ],
  exampleArgs: [
    {
      "en-US": '--base-url <url> --prompt "Quiet instrumental music" --timeout 900',
      "zh-CN": '--base-url <url> --prompt "安静的纯音乐" --timeout 900',
    },
  ],
});
