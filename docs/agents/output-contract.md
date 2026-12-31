# 输出契约

## 触发条件

- 新增结果、进度、提示、警告或诊断输出
- 修改 output / quiet / verbose 行为
- 修改错误出口、流式或二进制输出

## 输出约定

普通业务命令及其 SDK、传输、轮询、更新和 Command Pack 调用链统一使用本次调用的 `ctx.output`。不再使用全局 `emitResult/emitBare`，不自行创建 reporter。原始流和原生交互仅限下面列出的边界。

```ts
ctx.output.result(data, { text }); // 最终业务结果；text 可选，只控制文本呈现
ctx.output.progress(message); // 进度
ctx.output.info(message); // 过程提示
ctx.output.warning(warning); // 需要关注的问题
ctx.output.debug(details); // verbose 诊断
```

终止失败直接抛出，由 runtime 统一渲染；`CommandOutput` 不提供 `error()`。包含失败项的最终报告先 result，再按原有契约抛错。

| 信息                | text 默认       | text + quiet | text + verbose  | text + quiet + verbose |
| ------------------- | --------------- | ------------ | --------------- | ---------------------- |
| result              | stdout 文本结果 | 相同结果     | 相同结果        | 相同结果               |
| progress / info     | stderr 文本     | 隐藏         | stderr 文本     | 隐藏                   |
| warning             | stderr 文本警告 | 保留         | 保留            | 保留                   |
| debug               | 隐藏            | 隐藏         | stderr 文本诊断 | stderr 文本诊断        |
| 终止错误（runtime） | stderr 文本错误 | 保留         | 保留            | 保留                   |

| 信息                | JSON 默认             | JSON + quiet | JSON + verbose   | JSON + quiet + verbose |
| ------------------- | --------------------- | ------------ | ---------------- | ---------------------- |
| result              | stdout 完整 JSON 文档 | 相同 JSON    | 相同 JSON        | 相同 JSON              |
| progress / info     | 隐藏                  | 隐藏         | 隐藏             | 隐藏                   |
| warning             | stderr 单行 JSON      | 保留         | 保留             | 保留                   |
| debug               | 隐藏                  | 隐藏         | stderr 单行 JSON | stderr 单行 JSON       |
| 终止错误（runtime） | stderr 单行 JSON      | 保留         | 保留             | 保留                   |

stdout 与 stderr 分别解析：stdout 是一个 JSON 文档；stderr 的每个非空行是一条独立 JSON 记录（JSONL）。不要把两个通道拼成一个 JSON 文档。quiet 只减少过程提示，不选择数据字段、不隐藏警告或错误、不关闭 verbose。

### 配置与默认值

- 沿用现有 output / verbose 配置；quiet 增加 `DASHSCOPE_QUIET=1`，不增加持久化字段或反向 switch。未传 `--quiet` 的解析值 false 不是显式关闭；按开启型 switch 与环境变量共同决定。
- 命令 `defaultOutput` 仅在 flag / 环境变量 / Profile 都未选择格式时生效；既有 telemetry 的格式强制规则由 `defaultOutputOverridesProfile` 单独声明。
- 原生 TTY 专用默认值通过 `defaultInteractiveOutput` 声明；已有 `--trace` 等诊断开关通过 `verboseFlags` 在同一个 reporter 创建前解析，不能另建 reporter。

### 明确边界

| 入口                                                                   | 保留的行为                                                                                           | JSON 约束                                                                                                                           |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| text chat / app call / text omni / knowledge chat / Managed Agent 会话 | text 回答流可逐段写 stdout；最终仍提交一次 result；过程提示受 quiet 控制                             | 收集并提交一次完整结果，不写文本 token；会话原有事件脱敏投影保留                                                                    |
| speech synthesize                                                      | text 且没有 `--out` 时允许原始音频 stdout                                                            | 流式 JSON 要求 `--out` 或 `--out-dir`，副作用前校验；dry-run 保留预览                                                               |
| pipeline run `--events jsonl`                                          | 显式 `--output text` 保留既有生命周期 JSONL 流                                                       | 与有效 JSON 格式冲突时，在读取/执行工作流前报用法错误                                                                               |
| 浏览器登录 / 终端问答 / 本地 UI / Workbench                            | text 原生交互；登录 URL、问题和 Workbench 子进程使用其原生通道；Workbench ready/reuse URL 是最终结果 | 无法满足普通结果契约的原生模式在浏览器、服务器、子进程或远程副作用前拒绝，提示 text 或既有非交互方式；dry-run 保留结构预览          |
| 阿里云 OAuth 登录（浏览器回调及手动粘贴）                              | 登录链接及交互提示写原生 stderr，不受 quiet 影响                                                     | 登录链接和提示通过 reporter 以 JSONL warning 写 stderr；授权码、PKCE verifier 和令牌不输出；dry-run 不启动登录                      |
| Codex provider 鉴权脚本                                                | Codex 调用独立脚本，校验凭据后向 stdout 输出原始 API Key；失败时向 stderr 输出错误并退出             | 独立的凭据传输协议，不输出 JSON；错误信息不包含密钥；`config agent` 本身不执行该脚本                                                |
| help / version / introspect                                            | runtime 负责的产品入口及协议输出                                                                     | 沿用各入口专属协议，不当成普通业务结果                                                                                              |
| Command Pack API 1                                                     | 兼容已有 result/line/write 表面；按调用缓存并最终提交一次 result                                     | 显式 result 保留数据；只有 raw write 时返回累计字符串；重复 result 报协议错误。用户扩展自行调用 process/console 不属于宿主 API 保证 |

### 产物交付报告 `artifacts[]`

落盘类命令通过 `commands/shared/delivery.ts` + `save-artifacts.ts` 统一交付，结果在既有字段旁追加 `artifacts[]`。

**P0 / P1 已迁移命令（走 `withDeliveryBudget` + `saveArtifacts`）：**

| 命令                                                        | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `video generate` / `video download` / `speech synthesize`   | P0                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `image generate` / `image edit`                             | P1；`--out-dir` / `--out-prefix` / `--force` / `--no-download`；除 `qwen-image-3.5` 外，同步图片模型收到 `--async` 时在上传或请求前报 USAGE（含 dry-run）；`qwen-image-3.5 --async` 与其它异步模型一样只返回 task ID，**忽略**交付路径 flag（不报 USAGE），但 `--async --no-download` 报 USAGE；请求成功但未返回图片 URL 时仍报告 `artifacts[]`，异步保留 `task_id`。查询与补下载走 `task get` / `task download`；`image task` 仅保留为即将废弃的查询别名 |
| `video edit` / `video ref` / `video retalk` / `video style` | P1；`--out` / `--download` / `--out-dir` / `--force`；`--async` 与 `--out` / `--download` / `--out-dir` 同用报 USAGE；等待模式总预算保留 600s 下限                                                                                                                                                                                                                                                                                                        |
| `speech generate`                                           | P1；`--out-dir` / `--out-prefix` / `--force`；保存失败保留签名 URL 与 request_id；响应缺 URL 时仍报告 `artifacts[]` 与 request_id                                                                                                                                                                                                                                                                                                                         |
| `speech voice preview`                                      | P1；仅带 `--out` 时落盘并返回 `artifacts[]`，查询与下载共用总预算；查询成功但缺 `resource_link` 时直接抛错、不出 `artifacts[]`；不带 `--out` 是纯 URL 查询，无预算无 `artifacts[]`                                                                                                                                                                                                                                                                        |
| `omni chat --audio-out`                                     | P1；**不返回 `artifacts[]`**：文本 `content` 始终返回，音频默认不覆盖（`--force` 才替换），保存失败不吞文本；非 `--text-only` 时音频缺失、未完成、解码失败或流中断仍输出文本，不保存音频，再以原错误分类失败                                                                                                                                                                                                                                              |
| `speech voice design --out`                                 | P1；预览路径在创建音色前预检，已存在需 `--force`；用 `publishFile` 写盘，**不返回 `artifacts[]`**，保存失败时报告 `voice_id`                                                                                                                                                                                                                                                                                                                              |
| `image translate` / `omni translate`                        | P1；等待模式走总预算 + no-clobber + `--force` + `artifacts[]`；`--async` 只返回 task ID，仍忽略 `--out` / `--out-dir` / `--force`，但与 `--no-download` 同用报 USAGE；`omni translate` 仍要求 `output.Success=true`                                                                                                                                                                                                                                       |
| `task download`                                             | P1；`--task-id` 重查原任务或 `--url` 直下；`--index` 按任务原始序号只取一项，过滤失败译文后仍用原序号；选中失败译文返回业务失败；查询失败 / 未完成 / 无 URL / 序号越界先报告失败 `artifacts[]`；收集并下载 HappyShrimp `audio_url` / `raw_audio_url`。未指定路径时，音乐来源落到 `music/`，其他 mp3/wav/pcm 与 `--url` 直下的音频落到 `speech/`                                                                                                           |
| `music generate` / `music ref` / `music edit`               | P1；`--out` / `--download` / `--out-dir` / `--force` / `--no-download`；等待模式默认保存 MP3 到 `music/`，目标路径以 `.wav` 结尾时保存 WAV；`--async` 与交付路径 flag 同用报 USAGE；查询改走 `task get`，`music task get` / `video task get` 仅保留为即将废弃的查询别名。`music task get` 仍接受兼容用的 `--download` / `--force`                                                                                                                         |

**仍走旧 `downloadFile`（默认可覆盖，W9b）：** `billing export-task`、`eval` 报告、`app workflow export`。没有显式预检身份时，旧 `downloadFile` 默认仍可覆盖，包括传输期间才出现的目标。迁移时须单独评估兼容性，并补 `--force` 说明。

**`--no-download`：** 等待完成并返回远端 URL，不写盘。与 `--async`、`--out` / `--out-dir` / `--download`、`--force` 互斥。URL-only 成功项使用 `status: "saved"`，带 `url`，不带 `path`。除 `qwen-image-3.5` 外，同步图片模型的 `--async` 在上传或请求前报 USAGE；`qwen-image-3.5 --async` 与其它异步图片模型一样忽略交付路径 flag，但 `--async --no-download` 报 USAGE。`speech synthesize --stream` 不能与 `--no-download` 同用。

**ASR `--out`：** `speech recognize --out` 用 `publishFile` 写 JSON，已存在需 `--force`；转写文本仍输出到 stdout，不返回 `artifacts[]`。

**预算范围：** `--timeout` 是整次 run 的总预算，覆盖提交、轮询、下载/发布，共用一个 `AbortSignal`；`video edit` / `ref` / `retalk` / `style` **等待模式**取 `max(--timeout, 600)`，`--async` 与其余命令（含 `video generate`）无隐藏下限。预算耗尽 → 在途与排队项 `failed` + exit 5；首次 Ctrl-C → `interrupted` + exit 130，第二次 Ctrl-C 由 runtime 立即 `process.exit(130)`。

**no-clobber：** 显式路径已存在且无 `--force` → 请求前 `USAGE`(2)；自动命名追加 `_1`、`_2`；`image` / `speech generate` 仅在显式 `--out-prefix` + `--force` 时使用确定名并替换。发布阶段仍以 `link` 防竞态，撞车则该项 `failed`（`stage: publish`，exit 1）。`image edit` 已不再静默覆盖。

**`--force` 边界：** `--force` 只允许替换预检时已经存在的那个文件。预检时不存在的目标，最终仍用防覆盖发布。调用方不允许覆盖时，预检后出现或传输中出现的目标报告 `already exists`，可以提示 `--force`。调用方允许覆盖，但显式预检时目标不存在，或预检后目标身份变化时，报告目标已变化，不提示 `--force`。额外图片不沿用 `--force --out-prefix`，分配未占用的唯一名称并禁止覆盖。

**N1：** `reverifyPublishTarget()` 与最终 `rename` / `link` 之间的窗口仍是已接受残留。本轮不承诺抵御发布瞬间插入的竞争者，也不把条件替换或 `renameat2` 作为交付契约。

**`--dry-run`：** `image edit` 的 dry-run 不上传本地素材、不发远端请求。普通本地文件预览为 pending-upload 标记；Token Plan 本地文件预览为脱敏 Data URL。`omni chat` 的 dry-run 不上传本地素材、不把本地文件转成 data URI、不发远端请求。预览里本地路径保持原样；远程 URL 仍原样展示。远程 URL 的 Omni dry-run 仍构造 `input_audio`。本地参数校验继续执行。

**任务终态：** `FAILED`、`CANCELED`、`UNKNOWN` 不可恢复。这三种终态优先透传服务端 `Message` 或 `message`，并保留 `api_code` 和 `request_id`；服务端没有消息时才使用本地兜底文案。轮询对 `CANCELED` 和 `UNKNOWN` 同样优先透传服务端消息。HTTP 查询失败、网络错误、超时和中断不转换成任务终态。等待模式遇到这三种终态时，失败项 `recovery.kind` 固定为 `none`，不因带有 `task_id` 回落到 `task_get`。`PENDING` / `RUNNING` 上的超时或中断仍可按 `task_id` 恢复。

**视频序号：** 公开原始序号以混合收集顺序为准：视频字段、图片、译文、choices、`results`。同一任务同时含有不同的 `output_video_url` 和 `video_url` 时，`output_video_url` 排在 `video_url` 之前。`task get` 的 `artifacts[]` 顺序就是这个原始序号；`task get` 的 `artifacts[]` 只包含不重复的公开 `url` 和 `format`，不输出内部来源字段。`task download --index` 使用同一单任务原始序号。`video download` 和单任务视频等待交付仍只处理视频 URL，但每项 `index` 是该 URL 在混合列表中的原始序号，因此混合任务里可能不再是从 0 开始的紧凑序号。并发提交多个视频任务时，交付报告仍把 `index` 重排成批次内唯一序号；跨命令补取以 `task get` / `task download --index` 的单任务原始序号为准。

**任务下载默认目录与译文格式：** 未指定 `--out` / `--out-dir` 时，混合任务按产物来源和格式分别写入默认目录，文件名继续带原始序号。`audio_url` / `raw_audio_url` 写入 `music`；其他 `mp3` / `wav` / `pcm` 写入 `speech`；视频写入 `videos`；图片写入 `images`；其余写入 `translations`。直接 `--url` 下载没有任务来源，因此 `mp3` / `wav` 仍写入 `speech`。有 `--out` 或 `--out-dir` 时仍全部写入用户指定位置。译文格式优先取 URL 扩展名；没有扩展名时再用 `Data.FileType` 的安全映射；最后才是 `bin`。任务下载不伪造输入扩展名，也不假装有 `--format-hint`。

**下载重试：** URL 传输仅在 NETWORK 类失败时最多尝试 3 次（间隔 250ms / 500ms），HTTP 4xx/5xx、不完整、发布失败不重试；重试同样受 `AbortSignal` 约束。

| 字段                              | 说明                                                                                              |
| --------------------------------- | ------------------------------------------------------------------------------------------------- |
| `index`                           | 按输入顺序编号；多 URL 结果逐个列出                                                               |
| `status`                          | `saved` / `failed` / `interrupted`                                                                |
| `path`                            | 仅 `saved`；为发布后的 realpath（旧字段 `saved` 仍是用户请求路径）                                |
| `url` / `format` / `size`         | 远端地址、格式、字节数（有则给）                                                                  |
| `task_id` / `base_url` / `config` | 异步任务恢复所需上下文                                                                            |
| `stage`                           | 失败阶段：`generate` / `poll` / `download` / `publish`                                            |
| `error`                           | `{ message, code, api_code?, request_id?, hint? }`，服务端 message 原样透传；`code` 是 CLI 退出码 |
| `recovery`                        | `{ kind: "task_get" \| "url" \| "none", hint? }`，告诉调用方怎么补拿产物                          |

- [ ] 先 result 再抛摘要错误；退出码优先级 USAGE 2 > AUTH 3 > QUOTA 4 > TIMEOUT 5 > NETWORK 6 > 1，Ctrl-C 固定 130
- [ ] 只有任务/请求已创建才输出 `artifacts[]`；一个都没创建时原样抛出首个错误，stdout 为空
- [ ] 旧字段（`saved`、`size`、`videos` 等）只在全部 saved 时输出；失败时只有 `artifacts[]`
- [ ] 默认不覆盖：`--out` 已存在时在提交请求前报 USAGE，提示 `--force`；`--out` 与 `--out-dir` 互斥，`--out` 不能配多产物（`--concurrent > 1`）或 `--async`；自动命名遇到同名追加 `_1`、`_2`
- [ ] 显式 `--out` 意外收到多个产物时一个都不落盘，每项以 `stage: publish` 失败
- [ ] `--timeout` 是提交、轮询、下载共用的总预算；`video edit` / `ref` / `retalk` / `style` 仅等待模式取 `max(--timeout, 600)`，`--async` 与其余命令无隐藏下限；单项普通失败不取消其他项；首次 Ctrl-C 中止并报告 `interrupted`，第二次由 runtime 直接退出 130
- [ ] 不带 `--out` 的 speech 原始音频 stdout 流尽力而为，没有报告；带 `--out` 的流只在完整结束且字节数 > 0 时发布
- [ ] 仍用 `downloadFile` 的命令（见上方未迁移清单）保持旧的覆盖行为；迁移时需单独评估兼容性，不得假设 `image edit` 等已迁移命令仍会覆盖
- [ ] `--async`：video 系命令与交付 flag 同用报 USAGE；同步图片模型拒绝 `--async`；异步 image 系命令忽略交付路径 flag；`--async --no-download` 一律 USAGE；`omni chat` 不输出 `artifacts[]`
- [ ] `--force` 只替换预检时已存在的文件；预检时不存在的目标最终防覆盖；旧 `downloadFile` 无显式预检身份时保持默认覆盖
- [ ] 非 `--text-only` 的 Omni 音频缺失、未完成或解码失败时仍输出文本并失败，不保存音频
- [ ] 任务终态优先透传服务端消息；等待模式终态失败的 `recovery.kind` 为 `none`；视频字段顺序为 `output_video_url` 在 `video_url` 之前
- [ ] 混合任务公开序号以单任务混合收集顺序为准；单任务视频项使用该原始序号；并发批次报告可重排为批次内唯一序号
- [ ] 未指定输出路径的混合任务按格式分目录；无扩展名译文在 URL 之后回退 `Data.FileType`
- [ ] `image edit` / `omni chat` 的 `--dry-run` 不上传本地素材
- [ ] `--no-download` 等待完成后只返回 URL：成功项 `status: "saved"` 且无 `path`；不得落盘
- [ ] SIGINT 行为由真实子进程回归守护：`packages/commands/tests/e2e/delivery-sigint.e2e.test.ts`（长轮询 mock、Ctrl-C→130、连续 Ctrl-C→130、纯超时→5）；「先超时再 Ctrl-C」需可控 fixture，暂列 P2，目前仅有 `remapInterruptedArtifacts` 单测

OpenAgentPack SDK 没有 logger 注入接口：仅在 SDK 调用上下文内，以 AsyncLocalStorage 路由 transport 与 console；并发和延迟回调仍使用各自 output，外部 console 调用保持原行为。非结构化 SDK 日志仅保留安全摘要，禁止复制 `/files` 响应体或凭证；类型化 feedback 按 info/warning 输出。诊断写入失败不能改变 SDK 业务成功或失败。

## 必查清单

- [ ] 输出格式、字段或退出码变化时，按[功能开发时同步维护 Skill](skill-change.md#功能开发时同步维护)，核对结果读取与错误处理示例。

### A. 新接口

- [ ] 用 ctx.output.result(data, { text? }) 提交一次最终结果，text 只控制文本呈现；JSON 始终序列化 data，false/0/null/空列表都合法
- [ ] progress 与 info 写 stderr，仅 text 且非 quiet 时显示；progress 当前在非 TTY 下仍输出普通进度文本，不创建动画定时器；仅动画要求 TTY
- [ ] 并发请求提示通过 runConcurrent 的 output.info 输出，数量、请求顺序和失败传播不受 quiet/verbose 影响
- [ ] 下载进度沿用 TTY 原地刷新，非 TTY 不输出；quiet／JSON 时关闭，不把逐数据块更新转换为追加日志
- [ ] warning 始终保留；debug 仅 verbose 开启时显示；quiet 不关闭 verbose 明确请求的诊断
- [ ] 可升级通知使用 UPDATE_AVAILABLE warning，JSON／quiet 下保留；details 提供 current_version、latest_version、upgrade_command，业务结果和退出码不变，联网检查仍按既有间隔执行，命中版本缓存时仍生成可升级通知；自动更新阈值不变
- [ ] 消息支持 LocalizedText；warning/debug 可携带 code 与 details，details 的凭证键统一脱敏、循环/深层引用受控
- [ ] 结果自身的凭证与敏感字段继续由命令在提交前按现有业务规则脱敏；不要把真实凭证拼进诊断 message

### B. 错误与边界

- [ ] 业务不调用 error 或 process.exit；终止失败抛异常，由 runtime 统一处理
- [ ] report 包含失败项时，先保留业务报告；若契约要求失败退出，再抛一次失败摘要。查询 FAILED 资源不自动等价于查询失败
- [ ] text 错误保留 HTTP 状态、API 错误码、Request ID、cause 链及退出码；本地网络、超时、文件错误与旧出口共用分类，服务端错误原样透传
- [ ] 普通异常的调用栈通过 ERROR_STACK debug 记录输出，仅 verbose 开启时保留；quiet 不隐藏，JSON 模式仍逐条单行，终止 error 不重复输出
- [ ] reporter.error 是 runtime 内部渲染能力，只返回退出码；handleError 接收本次 reporter 并负责退出，不把 error 添加到 CommandOutput
- [ ] core 通过可选 debug 回调上报传输诊断，无回调时保持安静；runtime 注入 ctx.output.debug。请求体、认证头和查询参数值不直接打印
- [ ] 错误 cause 中的结构化对象复用安全序列化；服务端 message、api_code、request_id 不改写
- [ ] JSON 诊断每条一行；stdout 为单个业务 JSON 文档，stderr 单独解析
- [ ] speech synthesize 的原始音频仅在 text 流式模式下直接写 stdout；JSON 流式需 `--out` 或 `--out-dir` 并返回元数据，两者都未指定时在请求和文件操作前报用法错误；dry-run 仍允许 JSON 预览。--list-voices 的 JSON 返回音色条目与已有文档链接，内置列表未知时 voices/total 为 null
- [ ] speech recognize 的同步 JSON 返回完整服务响应；异步完成后返回原始任务响应并附加 transcriptions 数组，保留失败子任务和 request_id。text 保留转写、说话人和批量分隔；--out 仍保存原有转写文件结构，已存在需 --force，下载及写盘失败不提前输出最终结果；部分子任务失败不改变原有退出码
- [ ] usage freetier 的启用 JSON 保留原始响应数组（含零模型时的 `[]`）；停用 JSON 返回 `{ processed: [{ model, result }], skipped: [model] }`（含空对象），跳过项仍不发起停用请求。按模型串行修改：业务失败 / 超时 / 未在 successModels（或 successCount）确认成功时 fail-fast，不再请求后续模型；HTTP/网络异常先输出已确认进度并用 warning 记录进度，再原样抛出原始错误（不二次包装，保留 cause.code / ERROR_STACK）。失败与超时先用 warning 提示并保留业务结果，再抛摘要：仅轮询超时 → `TIMEOUT(5)`（文案用「超时未确认」）；服务端拒绝 / 未确认成功 → `GENERAL(1)`；成功文案（Enabled / Disabled）仅在该模型操作成功时输出
- [ ] Token Plan 的密钥与邀请链接仅交付到显式指定的新私有文件（0600），普通结果只含非秘密标识与状态。明文、掩码、令牌和签名链接不得进入文本、JSON 或诊断。
- [ ] 私密接口的响应结构校验也必须在脱敏边界内。私密 OpenAPI 调用用 `sensitiveResponseFields` 声明秘密字段路径，避免底层先抛出含秘密的错误。密钥交付前拒绝掩码或无效明文；远端可能已变更但交付失败时保留待核验结果，不自动重试。批量席位操作回读后仍须保留原始错误及请求编号。
- [ ] 商品配置参考额度与实时账户余额分别说明来源；固定配置保留核对日期，不标成实时接口上报。权限隐藏的分页信息不代表查询失败，成员的文本与 JSON 结果必须一致。
- [ ] 原始流与原生交互仅限上表；Command Pack API 1 由宿主缓存并提交一次结果，不再直接转发 stdout
- [ ] 每个调用使用独立 reporter，不共享结果状态、不替换全局 stdout/stderr；SDK console 桥接只能读取调用上下文，不缓存上一个 host
- [ ] 进程共用 SIGINT / stdout error 监听器，调用结束清理输出上下文；并发不触发 MaxListenersExceededWarning，单次中断只输出一条终止错误，EPIPE 保护覆盖 run 返回后的异步写入

### C. 新增与变更命令

- [ ] 按命令完整调用链迁移：业务、middleware、传输日志、轮询/下载、错误出口必须一起核对
- [ ] 移除 quiet 裁剪/吞结果分支；同步检查测试（含 live 门控用例）、脚本及示例中依赖 quiet 提取 ID/path 的调用方，改为显式 JSON 并读取对应字段
- [ ] 核对原始写入边界；普通命令不得恢复全局 emitter 或自行打印诊断。新增原始流例外需同时说明适用格式、通道和副作用前校验

### D. 回归测试隔离

- [ ] 本地假服务的子进程测试显式覆盖 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY / NO_PROXY 及小写变量，关闭 NODE_USE_ENV_PROXY；仅代理专项测试按场景注入代理，不继承开发机的代理设置

## 完成后自查

```sh
pnpm exec vp test packages/runtime/tests/output-reporter.test.ts packages/runtime/tests/output-reporter.e2e.test.ts
# 改动产物交付时追加
pnpm exec vp test packages/commands/tests/delivery.test.ts packages/commands/tests/save-artifacts.test.ts packages/commands/tests/task-artifacts.test.ts packages/commands/tests/output/video-output.test.ts packages/commands/tests/output/image-output.test.ts packages/commands/tests/output/inference-output.test.ts packages/commands/tests/output/speech-synthesize-output.test.ts packages/commands/tests/output/speech-recognize-output.test.ts packages/commands/tests/output/aigc-auto-output.test.ts packages/commands/tests/e2e/delivery-sigint.e2e.test.ts packages/commands/tests/e2e/task.e2e.test.ts packages/commands/tests/e2e/image-translate.e2e.test.ts packages/commands/tests/e2e/omni-translate.e2e.test.ts
pnpm exec vp check
```

本清单适用于仓内普通业务命令及其完整调用链；上表明确列出的协议与原生交互按各自边界验证。
