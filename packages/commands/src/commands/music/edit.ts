import { defineCommand } from "bailian-cli-core";
import { audioSubmission } from "./submission.ts";

export default defineCommand({
  ...audioSubmission,
  description: {
    "en-US": "Edit existing music with HappyShrimp 2.0",
    "zh-CN": "使用 HappyShrimp 2.0 编辑已有音乐",
  },
  exampleArgs: [
    {
      "en-US": '--audio ./demo.wav --prompt "Rearrange audio 1 for piano and strings" --async',
      "zh-CN": '--audio ./demo.wav --prompt "把音频1改编为钢琴与弦乐合奏" --async',
    },
  ],
});
