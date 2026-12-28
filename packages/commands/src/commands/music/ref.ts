import { defineCommand } from "bailian-cli-core";
import { audioSubmission } from "./submission.ts";

export default defineCommand({
  ...audioSubmission,
  description: {
    "en-US": "Create new music from reference audio with HappyShrimp 2.0",
    "zh-CN": "使用 HappyShrimp 2.0 参考音频创作新音乐",
  },
  exampleArgs: [
    {
      "en-US":
        '--audio ./demo.wav --prompt "Create a new piece with the rhythm of audio 1" --async',
      "zh-CN": '--audio ./demo.wav --prompt "参考音频1的节奏创作一首新曲" --async',
    },
  ],
});
