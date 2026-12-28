# PDF 阅读、抽取与版面解析

先确认百炼已获授权处理该文件，再看输入形式和交付要求。翻译交 `bailian-gen`，单次阅读无需建库。

| 用户需要                                            | 选择                                                  | 前提                                                      |
| --------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------- |
| 理解原件、回答问题、按指定结构提取信息              | [Chat 原生文件输入](../commands/text.md#bl-text-chat) | 模型和接入点支持 PDF，文件符合大小和页数限制              |
| 指定 ParseX、可回查的解析任务、精确版面或服务端引用 | [ParseX](../commands/parsex.md)                       | 本地文件、可访问的 HTTP(S) 地址，或抽取时可复用的解析任务 |

## 原生 PDF 输入

使用 `--messages-file` 传入消息数组。在同一条用户消息的 `content` 中放入原始文件和任务说明。下面只展示 Chat 的消息格式，构造时用 JSON 序列化处理动态内容。

```json
[
  {
    "role": "user",
    "content": [
      { "type": "file", "file": { "file_url": "data:application/pdf;base64,<原件字节的 Base64>" } },
      { "type": "text", "text": "<当前任务、范围、输出要求和缺失信息处理规则>" }
    ]
  }
]
```

直接对原件字节编码。要求保留原件时，不转图、不用转写文本代替文件。消息文件与原件同等保密，避免在日志或对话中输出编码内容。

```bash
bl text chat --model "$MODEL" --messages-file "$MESSAGES" --enable-search false --no-stream --output json
```

优先沿用用户指定且支持原生 PDF 的模型。未指定时可参考已验证的 `qwen3.8-max`，仍需核对当前接入点。示例只依据输入材料，显式关闭联网搜索。需要且获准检索外部信息时再开启。检查回执是否完整、内容是否覆盖指定范围、提取值是否有原文依据。需要 JSON 时按[结构化输出指南](structured-output.md)选择约束方式，区分 CLI 回执和用户要的结果。生成的版面描述不能充当精确坐标或服务端引用。

## ParseX 解析与抽取

确认工作空间已开通 ParseX 并使用普通 API Key。解析和抽取都可用 `--file-url` 提交原件。

- **本地文件**用 `--file-url "$PDF"` 直接传路径。确认允许上传并留存文件，且已有控制台凭证（可用 `bl auth login --oauth` 登录）。CLI 会将文件上传到控制台 OSS，将下载地址提交给指定的 ParseX 服务，提交后不会自动删除 OSS 对象。`--dry-run` 仅预览请求，不上传文件或提交任务。
- **已有地址**可直接传 ParseX 能访问的 HTTP(S) URL，包括已授权的 OSS 签名 URL，无需控制台凭证。不支持 `file://` 或 `oss://`，不要为获取 URL 公开文件。
- **复用解析结果**时，抽取命令用 `--parsed-file-biz-id` 指定已完成且仍保留的解析任务。它与 `--file-url` 互斥，无需再次上传或提供控制台凭证。

按交付要求选择命令。

- **版面或全文**。用 [parse submit](../commands/parsex.md#bl-parsex-parse-submit) 提交，再用 [parse result](../commands/parsex.md#bl-parsex-parse-result) 查询。`--follow` 只等待所请求的分片。需要全文时，按返回范围推进 `--step-start`，按需设置 `--step-size`，核对是否覆盖全部目标页。
- **按字段抽取或需要服务端引用**。用 [extract submit](../commands/parsex.md#bl-parsex-extract-submit) 提交抽取任务。用 `--schema-file` 指定 JSON Schema，需要引用时加 `--citation-required true`。已有处理配置可改用 `--processing-file` 或 `--config-id`。用新返回的抽取任务 ID 查询 [extract result](../commands/parsex.md#bl-parsex-extract-result)，核对字段及引用。

每次提交都保存 `data.biz_id`，查询时将它传给对应命令的 `--biz-id`，按需加 `--follow`。超时后复用该 ID。单次查询退出码为 0 时任务也可能失败，以服务端状态为准。

输入不兼容或服务未开通时，仅在授权范围和交付要求均允许的情况下改用原生文件输入，说明路径变化。指定服务或精确版面要求无法满足时，保留原始错误，指出缺少的条件。
