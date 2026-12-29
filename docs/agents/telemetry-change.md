# 埋点变更

## 触发条件

- 调整 AEM 命令事件、事件字段或参数 allowlist
- 调整 `User-Agent`、`x-dashscope-source-config` 或其他后端渠道标识
- 新增鉴权域、请求网关或绕开统一 Client 的网络出口
- 排查命令量、成功率、版本、鉴权域或后端渠道数据不一致

## 当前数据流

三套鉴权对应三套请求域，但不代表三套网关使用相同的后端埋点。命令侧另有一套覆盖所有实际执行命令的 AEM 客户端事件，两者必须分开理解。

```text
命令进入 run
  ├─ telemetryStage
  │    ├─ ~/.bailian/telemetry.jsonl（含 site / siteReason）
  │    └─ AEM（按 site 分流 pid + endpoint；event name=命令路径）
  │
  └─ confirmationStage
       └─ versionCheckStage → authStage
            ├─ apiKey  → DashScope / 模型域
            ├─ console → Bailian Console Gateway
            ├─ openapi → 阿里云 OpenAPI
            └─ none    → 无凭证域；本地命令也仍有 AEM 命令事件
```

### 1. 三套鉴权与埋点标识

| 命令声明          | 凭证 / 请求域                                       | 主要请求出口                                                                                    | 后端埋点标识                                                                      | 前端埋点标识（AEM）                                                                                                     |
| ----------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `auth: "apiKey"`  | API Key；DashScope / OpenAI-compatible 模型域       | `Client.request/requestJson`、`McpClient`、Managed Agent / Advisor instrumented fetch、上传策略 | 有：`User-Agent`、`x-dashscope-source-config`、`X-Dashscope-Service: bailian-cli` | 有：先按 service plane 产品归属、否则按模型 host 分流 `bailian-cli-node` / `bailian-cli-node-intl`、`authMethod=apiKey` |
| `auth: "console"` | Console access token；Bailian Console Gateway       | `callConsoleGateway()` → `/cli/api.json`                                                        | 有：`Data.cornerstoneParam.cli`                                                   | 有：按 `consoleSite` 分流 pid、`authMethod=console`                                                                     |
| `auth: "openapi"` | AccessKey ID/Secret，可选 STS token；阿里云 OpenAPI | `Client.openApiJson()`                                                                          | 有：`x-dashscope-source-config`、`X-Dashscope-Service: bailian-cli`               | 有：先按产品站点，否则按实际地域化 POP host 分流 pid，`authMethod=openapi`                                              |
| `auth: "none"`    | 无凭证域                                            | 本地逻辑或命令自行管理的登录/配置流程                                                           | 无                                                                                | 有：service plane ∨ `consoleSite` ∨ 模型 host 分流、`authMethod=none`                                                   |

`authMethod` 记录的是命令声明的鉴权域，不是凭证来源。它不会区分 API Key 来自 flag、env 还是 config。
鉴权域是命令的准入门槛和主请求域，不保证命令内部只有一种网络出口；例如部分 `apiKey` 命令也可能读取匿名 Console 公共目录，Managed Agent 还可能访问其他 provider。

表中的后端埋点按该鉴权域的主要业务请求填写：

- Managed Agent 与 Advisor 通过宿主注入的 `createInstrumentedFetch` 统一携带 `User-Agent`；渠道头仅对阿里云 host 注入。Advisor 的引擎保持独立，普通聊天、工具调用、SSE 与 JSON 重试共用该传输，`--verbose` 在 stderr 输出 endpoint、HTTP 状态与响应头中的 request_id，凭证脱敏且不输出请求体
- DashScope 上传策略 `getPolicy` 走 `trackingHeaders()`（含 source-config 与 `X-Dashscope-Service`），没有显式 CLI `User-Agent`
- Console Gateway 的 `/cli/api.json` 请求将与 DashScope 相同的来源对象写入 `params` 中的 `Data.cornerstoneParam.cli`。Client 层通过 `buildSourceConfig(identity)` 统一构造，业务命令使用 `client.console()` 或 `client.consoleAnonymous()`。鉴权模块校验新 Token 时复用同一份来源构造逻辑，跳过现有会话解析。AEM 的 `authMethod=console` 是独立的命令侧统计
- 微调能力查询用 `findModelCapability` 接收 Client 的匿名调用函数。原有 `fetchModelCapability(settings, ...)` 保留给 SDK 兼容调用。命令层 lint 禁止从 core 直接导入该兼容入口、`anonymousConsoleCall` 和 `callConsoleGateway`。
- OpenAPI 的 ACS 签名头，以及 Console Gateway 的 `product`、`action`、`api` 是鉴权或路由字段，不计为埋点标识

### 2. 后端渠道参数

当前 `x-dashscope-source-config` 结构为：

```json
{
  "channel": "bailian-cli",
  "tags": {
    "t1": "public",
    "t2": "bl 或 kscli",
    "t3": "实际 CLI 版本"
  }
}
```

- `t2` 取产品 `identity.binName`：完整 CLI 为 `bl`，Knowledge Studio CLI 为 `kscli`
- `t3` 取产品 `identity.version`，由产品入口的 `package.json` 注入
- `channel` 与 `t1` 是当前固定口径
- `User-Agent` 是独立标识：`bl` 为 `bailian-cli/<version>`，`kscli` 为 `knowledge-studio-cli/<version>`
- `X-Dashscope-Service: bailian-cli` 与 source-config 一起由 `trackingHeaders()` 注入；凡走该函数的百炼 / DashScope 请求（含 MCP 注册与 JSON-RPC）都会带上。OSS、结果文件下载、npm / Skill 仍不发送。
- **AIGC auto MCP 例外**：AIGC 命令解析出的模型为保留值 `auto` 时，经 `withAigcMcpSession` 调用的 4 个生成类 MCP server（TextGenerateImage / VideoGenerate / TextGenerateSpeech / SpeechGenerateText）把 `X-Dashscope-Service` 覆写为 `bailian-cli-call`（常量 `MCP_CALL_SERVICE`），供网关单独归因 CLI 发起的 MCP 生成流量；此时 `source-config` 的 `channel` 仍是 `bailian-cli`，只有 Service 头变。其它 MCP 命令（`search web`、`mcp tools`、`mcp call`）与所有 REST 请求保持 `bailian-cli`。覆写经 `connectBailianMcp(serverCode, urlOverride?, serviceSource?)` → `connectBailianMcpWithFallback` → `SdkMcpAdapter` → `trackingHeaders(identity, service = CHANNEL)` 逐层透传，未传时回落默认 `CHANNEL`。

source-config 只用于百炼 / DashScope API 侧消费，不发送到通用网络传输：

| 请求                                 | source-config |
| ------------------------------------ | ------------- |
| 模型 API、任务提交与轮询             | 有            |
| Bailian MCP / OpenAPI                | 有            |
| DashScope 上传策略 `getPolicy`       | 有            |
| OSS 文件上传                         | 无            |
| 图片、视频、音频、转录结果下载       | 无            |
| npm / 二进制更新检查、Skill registry | 无            |

当前已知例外：Pipeline runtime 自建的 `Identity.version` 为 `0.0.0-dev`，因此 Pipeline 内部模型请求的 `t3` 不代表产品包版本；现阶段不纳入本轮收敛。

### 3. 全命令 AEM 客户端埋点

`packages/runtime/src/middleware.ts` 的 `telemetryStage` 包裹确认闸门、`authStage` 与命令执行，因此成功、确认未通过、业务失败、网络失败和鉴权失败都会形成一次命令事件。事件名是空格连接的命令路径，例如 `text chat`。确认闸门仍位于版本检查、鉴权和业务执行之前，不会因为埋点而放行高风险操作。

以下情况不会形成命令事件，因为没有进入 middleware 的 `run`：

- 根帮助、子命令 `--help`、`--version`
- 未识别命令、参数解析失败、缺少必填参数
- `defineCommand.validate` 在 dispatch 阶段拒绝的请求

遥测默认开启；`DO_NOT_TRACK=1` 一票否决，配置文件 `telemetry: false` 也可关闭。关闭后本地和远端均不记录。

单条 `TrackingEvent` 当前包含：

- `command`、`timestamp`、`durationMs`、`success`
- `cliVersion`、`nodeVersion`、`os`
- `commandPrefix`（调用入口，来自 `Identity`）
- `authMethod`
- 仅远端 AEM 的 `ext.gatewayKind` 记录命令实际尝试请求的模型网关类型。复用 `modelGateway` 的 `legacy`、`workspace`、`trial`、`token-plan`、`custom`。同一命令访问多种网关记为 `mixed`，重试或切换同类地址只记一次。只上报枚举，不带地址或空间 ID。
  - 在 REST、MCP、上传策略和内嵌 SDK 发起请求时归类，网络失败也计入。SDK 仅识别已知模型网关，忽略第三方服务。登录探测、Batch 专用域名、Console、OpenAPI、OSS 和仅构造 URL 的预览不计入。
  - 没有可归类的请求时省略字段。缺失值不能推断为旧公共网关。统计命令次数时按需排除 `dryRun=true`，不要将命令次数当作网关请求量。
- `callerType`（必填：`agent` | `script` | `unknown`）
- `callerName`：`agent` 与 `script` 时发送（缺省/非法 → `"unknown"`）；`skillName` / `skillVersion` 仅 `agent` 时可选发送
- `bizFrom`：全局 `--biz-from` 声明的业务来源（可选）；经 `normalizeBizFrom` 归一化（缺省省略，空白/非法 → `"unknown"`），与 `callerName` 独立；映射到 AEM `c6` 专用扁平列
- 失败时的 `errorMessage`、`exitCode`、`httpStatus`、`requestId`，以及服务端业务错码 `apiCode`（来自 `BailianError.api.apiCode`，例如上传 HTTP 200 但 `failed_uploads[].code` 非空；随 `ext` 上报，不进 `c1`—`c6`）
- 安全 allowlist 过滤后的 `params`
- 仅 `npmPackage=bailian-cli`：已有合法 `~/.bailian/install.json` 时，命令事件带 `installChannel`，不带安装日，也不发 `first_install`。新用户的 `first_installed_at` 在安装成功写盘后单独发一条事件名 `first_install` 的事件，`ext` 里是 `firstInstalledAt`、`installChannel`、`timestamp`（上报时刻）和 `cliVersion`。每个安装日只入队一次，次数记在 `~/.bailian/first-install-reported.json`；远端入队失败不计入，也不改由后续命令补发。`DO_NOT_TRACK=1` 和配置 `telemetry: false` 都不写文件、不发事件，与普通命令同一个开关。没有安装日的老用户不发 `first_install`。命令不创建、不修补 `install.json`。`kscli` 不读这份文件。bootstrap 事件也不读取它

`first_install` 由安装成功路径拉起，不经过命令 middleware：

```text
install.sh report_first_install
install.ps1 Send-FirstInstallReport
postinstall.js launchFirstInstallReport
  └─ bl / dist/bailian.mjs --bailian-first-install-report
     环境变量 BAILIAN_FIRST_INSTALL_REPORT=1，最多等 8 秒
       create-cli.ts run
         setupProxyFromEnv()（失败则直连，不让安装失败）
         tracker.ts reportFirstInstallNow
           event.ts createFirstInstallEvent
           sink.ts remoteSink → 国内站 Tracker 的 sendEvent("first_install", ...)
           first-install.ts noteFirstInstallReportQueued
```

普通 `bl` 命令的 `trackCommandExecution` 只把 `installChannel` 放进命令事件。

`bizFrom` 是调用方（skill/agent/产品）通过全局 `--biz-from` 主动声明的来源标签，用于按来源区分命令调用的 PV/UV。它走 `GLOBAL_FLAGS` → `buildSettings` → `settings.bizFrom` → `trackCommandExecution` 读取，不经命令自有 flag，也不进 `PARAM_ALLOWLIST`（c1）。归一化复用 caller 的 `NAME_PATTERN`（小写、空格/下划线转连字符， bounded charset）防 PII。AEM 侧除随 `ext` 上报外，另映射到专用扁平列 `c6`（标量字符串），无需 JSON 解析维度配置即可直接按 `c6` 筛选/分组：PV=事件计数，UV=distinct `uid`；按命令路径（如 `flow-agent *`）过滤即得某命令组的来源 PV/UV。`bizFrom` 与 `callerType`/`callerName`（宿主归因）是独立维度，不得混用。

调用方归因只认本次进程的 `BAILIAN_CALLER_*`（由 `readCaller` 归一化后写入事件）：

- `BAILIAN_CALLER_TYPE` 为 `agent` / `ai_agent`（大小写不敏感）→ `callerType=agent`
- `BAILIAN_CALLER_TYPE` 为 `script`（大小写不敏感，trim）→ `callerType=script`；读取 `callerName`，**忽略** skill env
- 未设置、空白或其他值 → `callerType=unknown`；不要把该字段当成人工
- `callerName` 在 `agent` 与 `script` 时发送；缺省、空白或非法名称一律归一为 `"unknown"`（看板会出现 `callerType=script, callerName=unknown` 等组合，属预期兜底，不是漏字段）
- `skillName` / `skillVersion` 仅在 `agent` 时发送；`kscli` 通常没有 skill 字段

新 CLI 每条进入 middleware 的命令事件都有 `callerType`。旧 CLI 没有该字段。看板只统计带 `callerType` 的事件，不能把字段缺失混进分母。已归因 := `agent + unknown + script`。Agent 调用率主口径：`agent / (agent + unknown + script)`；`script` 进分母、不进分子，也不得从分母剔除。`unknown` 只表示未识别为 agent/script，不是人工。新 CLI + 旧 skill / Agent 漏设变量时，会落进 `unknown`。`BAILIAN_CALLER_*` 是调用方声明，不是 `Identity`，不得用来猜 `bl` / `kscli`。看板禁止按 `callerName` 跨 `callerType` 聚合。

参数默认不上传，只有 `packages/core/src/telemetry/tracker.ts` 的 `PARAM_ALLOWLIST` 中字段会进入事件。不得加入 prompt、凭证、文件路径、URL、账号/租户/工作空间 ID 或其他用户内容。

`page` 仅记录有限数值页码；Webhook 等命令使用的不透明字符串游标不得进入本地日志或远端 AEM，即使字符串内容看起来是数字。

事件写入两处：

1. 本地 `~/.bailian/telemetry.jsonl`：权限 `0600`，超过 5 MB 后重建。事件附带可取得的 `device_id` 和已验证的账号 `uid`，以及 `site` / 可选 `siteReason`。
2. AEM：按 `site` 分流（见下节），源码运行自动使用 `env=dev`，npm 安装或编译二进制使用 `env=prod`

#### 国内 / 国际 AEM 分流（best-effort）

命令事件按声明口径分流到国内或新加坡采集集群；**不是**「国际相关数据绝不出境」的硬保证。后端渠道头（`x-dashscope-source-config` / `User-Agent`）**不**随本分流改动。

| 站点          | AEM pid                 | 采集端点                        |
| ------------- | ----------------------- | ------------------------------- |
| domestic      | `bailian-cli-node`      | `https://gm.mmstat.com/aes.1.1` |
| international | `bailian-cli-node-intl` | `https://sg.mmstat.com/aes.1.1` |

端点已端到端实测（2026-11-24 手工上报，在 `bailian-cli-node-intl` 查到 4 条，`event_category` 分别是 `text chat` / `config show` / `usage free`，覆盖 `apiKey` / `console` / `none` 三个鉴权域，`ext` 里 `site=international`、`siteReason=positive-international`）：国际站**不需要** `sg.mmstat.com/alicloud/aes.1.1` 变体 —— `/alicloud` 是阿里云国际站**页面**经 A+ 上报的通道，Node 直连 POST 用裸 `sg.mmstat.com` 即可落库。

mmstat 网关对任何 POST 都返回 `200` + GIF，端点或 pid 写错不会报错、不会重试，只会让看板永远为空。改端点 / 换 pid 后必须重新做一次落库验证，不能只看 HTTP 状态码。

国际站数据在 [AEM 新加坡站](https://sg.aem.alibaba-inc.com/) 查看；用 `aem` CLI 取数必须带 `--region sg`（AK 按 region 隔离存储），否则查的是 cn 租户 —— "查不到数据"不等于"埋点坏了"。

判定（D4=B + 产品归属优先：console=账号站；其余先 service plane 产品归属，再按鉴权域选择 host/region 信号）：

| `auth`                                     | 信号                                                           | 国际条件                                       | 缺省                                                                                         |
| ------------------------------------------ | -------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **任意（`console` 除外，优先于下面各行）** | `Client.productSite`（`service-planes.ts` 产品声明）           | 声明 `international` → `product-international` | 声明 `domestic` → `product-domestic`；无声明（`follow` 面、纯模型域）→ 落到下面各行          |
| `console`                                  | `settings.consoleSite`（不看 `consoleRegion`）                 | `international`                                | 未设置 → domestic + `default-fallback`；显式 `domestic` → `positive-domestic`                |
| `apiKey`                                   | `Client.lastResolvedOrigin` 优先，否则非默认 `client.baseUrl`  | 已知国际 host/region（含 `cn-hongkong`）       | 无有效 host / `baseUrlIsDefault` → domestic + `default-fallback`；未知 host → `unknown-host` |
| `openapi`                                  | 实际请求的 `<product>.<region>.aliyuncs.com`，复用公共地域归类 | 地域归类为国际                                 | 无地域化地址时沿用模型 host 兜底；未识别的地域 → `unknown-host`                              |
| `none`                                     | consoleSite **或** 模型 host（OR）                             | 任一侧国际                                     | 同上两侧兜底                                                                                 |

- `siteReason`：`positive-*` 仅表示有明确信号（显式 consoleSite / 非默认 model host / `lastResolvedOrigin`）；内置默认 `baseUrl`（`baseUrlIsDefault`）不计为 positive，走 `default-fallback`。
- 模型 host 分类清单上收在 `packages/core/src/config/model-endpoints.ts`（与 API Key 登录候选共用）；`site.ts` 只调用 helper，禁止再写第四份。
- `lastResolvedOrigin` 记录**每一次实际请求**的 origin：`Client.url()` / upload 的 `defaultBaseUrl` 回调，以及 `request` / `requestJson` 收到的绝对 URL 与相对 `path`（#349 的漏记点正是绝对 URL 没记）。origin 与 `baseUrl` 同 host 时不算额外信号，内置默认仍走 `default-fallback`。runtime **禁止**泛化读取各命令 `flags.region`。
- 产品归属表在 `packages/core/src/client/service-planes.ts`，按请求 pathname 命名空间识别，且只覆盖 CLI 自己构造的绝对 URL：`domestic` = 出口固定在国内、用户无法覆盖的面（RAG admin 面 / knowledge search+chat / memory / 公共 DashScope 定制模型导入）；`follow` = 允许 `--base-url` 或 region 覆盖的面（ParseX / AgentStudio sandbox+security / 模型域），由实际 host 判定。**新增绝对 URL 出口必须同步该表**，漂移守卫见 `packages/core/tests/telemetry-service-planes.test.ts`。
- `siteReason` 新增 `product-domestic` / `product-international`：归属来自产品声明，不是用户配置；`positive-*` 继续只表示用户侧信号。
- 记录对象 `RequestSignals` 每次命令运行创建一份，由 `authStage` 注入 `ClientDeps`；`Client.withConsoleSwitchAgent()` 派生的新 Client 继承同一份，否则内层请求对外层 telemetry 不可见。
- **`dryRun` 只标记预览，不标记「零请求」**：`--dry-run` 的含义是本次不创建、不修改资源，**不代表没有网络**。带 `prepare` 的命令在预览阶段照常发只读请求，请求一经发出就记录 origin 与 service plane，所以 `dryRun=true` 与 `siteReason=product-*` **可以共存**：实测 `bl knowledge init --dry-run` → `domestic / product-domestic / dryRun=true`，该命令自己的 help 也写明 dry-run 会读取已有资源。
  - 预览事件的归属口径和真实执行**完全一致**，都由实际触碰的出口决定，不因预览而特殊：`knowledge init` / `knowledge doc sync` 的 prepare 读 workspace 网关 → `product-*`；`deploy router update` 的 prepare 读模型域（`/api/v1/deployments/...`，不在 plane 表里）→ 照样是 `positive-*`（实测国际 baseUrl 下 `bl deploy router update … --dry-run` → `international / positive-international / dryRun=true`，服务端 401 也照样记录出口——失败的请求同样是发出去的请求）。
  - 两个信号各答一个问题，不要互换：**算真实执行调用量** → 按 `dryRun` 把预览剔掉；**判断站点归属来自产品还是用户配置** → 按 `siteReason` 是否 `product-*`。
  - 真正缺产品归属信号的只有「预览且一个请求都没发」：命令拼出 endpoint 后在 dry-run 分支直接 `output.result` 返回（如 `bl knowledge list --dry-run`），`RequestSignals` 为空，站点退到用户配置的 `baseUrl`——国际 baseUrl 下会报 `international`，尽管它预览的是北京 workspace 出口。这类事件在看板上不能读成「国际站对该产品有需求」，判据是 `siteReason` 非 `product-*`，**不是** `dryRun`。
  - `follow` 面（ParseX / Sandbox / Security / 模型域）的 dry-run 按 baseUrl 判本来就是正确口径，不在此列。
  - **执行前提**：`siteReason` 与 `dryRun` 目前只存在于 `ext`（和本地 JSONL），两站都还没给它们建自定义维度（见下方「看板元数据还没跟上」）。维度补齐前，上面的判据只能在 `~/.bailian/telemetry.jsonl` 或 ext 原始导出里用；要在看板上筛预览、筛归属，必须先补这两个维度，否则规则落不了地。
- OpenAPI 只从实际记录的请求 origin 提取 POP 地域，产品名前缀不参与归类。签名前的 ACS `opts.host` 和仅出现在配置里的 POP base URL 不作为 POP 站点信号。
- `remoteSink` 按 site 使用 keyed `Map` 持有 Tracker。同进程可同时存在国内与国际实例，两站共用安装 `device_id`。账号 `uid` 仅在事件站点与登录身份匹配时设置。切换账号或发匿名事件前，Tracker 先按原 `uid` 排空旧批次。
- vendored tracker 仅保留本仓对 `send` 的本地改造（登记于此）；国际 path 与国内同为 `/aes.1.1`，**不加** `endpointPath` patch。升级 SDK 时必须保留 `send` 改造。
- 看板元数据还没跟上：`site` / `siteReason` 两站都未建自定义维度；`callerType` / `callerName` / `cliVersion` / `cliVersionCode` / `commandPrefix` 国内项目有、国际项目一个都没有。数据已经在 `ext` 里，但国际站要做筛选/聚合（含 Agent 调用率、入口区分）必须先补这些维度。
- 已知残留：未知/反代 host、残缺配置、登录写盘前首条 `none`、managed-agent 外部拼 host、旧版 CLI、账号站与模型地域混维拆站、`first_install` 固定报国内站（安装阶段没有 auth / Client 上下文）、pipeline 步骤的 Client 未注入 `RequestSignals`（`packages/runtime/src/pipeline/bl-config.ts`，步骤请求不进命令事件）、`mcp --url` 覆盖时记录的是默认 httpUrl 而非实际目标、**国内-only family 中「预览且未发请求」的事件按用户 baseUrl 归站**（见上条；圈出来用 `siteReason` 非 `product-*`，不是用 `dryRun`）。

编译二进制的 `env=prod` 由 `BAILIAN_COMPILED=1` 决定，并且必须先于 `NODE_ENV`。`bun build --compile`（当前 pin 1.3.14）会把点访问 `process.env.NODE_ENV` 内联成构建机的值，未设置时是 `"development"`；`tools/release/lib/binary-compile.mjs` 同时 `--define process.env.NODE_ENV="production"`。这两处读取必须写成 `process.env.*`，包进别的变量后 `--define` 匹配不到。

旁路状态：`~/.bailian/telemetry-uid`（遵循 `BAILIAN_CONFIG_DIR`）由 `ensureUid` 在首次远端上报时生成，不是事件落盘目标。

`device_id` 使用 `~/.bailian/telemetry-uid` 中的 UUID v4，首次远端上报以 `0600` 权限写入。无法取得该文件时，远端保留 Node Tracker 的内置设备字段，本地记录省略 `device_id`。遥测关闭时不生成文件。

`uid` 记录已验证的阿里云主账号 ID，作为 Tracker 公共字段发送。`--console` 和 `--oauth` 登录使用 Console `loginInfo`，存量用户在首个合格的联网命令使用现有会话补录。站点和账号分别归因。跨站调用保留本次签名凭证或 Console 会话已验证的 UID，不能用其他 Profile 的账号补齐。API Key 命令、未关联账号和预览事件省略 `uid`。纯账号 UV 按新版本的非空账号 `uid` 去重。AEM 内置 UV 会对没有 `uid` 的事件回退到 `device_id`，历史版本的 `uid` 记录的是匿名 UUID。

`workspace init` 按实际 OpenAPI 签名账号归因。创建用户和配置权限仍使用本次 Console `loginInfo` 返回的实际用户 `aliyun.uid`。

Console 与 OpenAPI 分别按实际凭证缓存和记录 `uid`。旧配置中普通 Console Token 与 OAuth 会话并存时，普通 Token 不读写 OAuth 会话的 UID。同一类请求中有 UID 缺失或 UID 不一致时，该类请求不提供账号归因。UID 只用于遥测，不参与建 Key 或保存 Key 的判断。`auth login` 事件使用当次成功写入的 Profile 和站点，账号 UID 取自当次登录验证结果。

同一 Profile 的同一 Console Token 或 OAuth 会话切换业务空间时，`switchAgent` 仅用于业务路由，不参与账号 UID 的缓存和校验。凭证、站点和地域仍需匹配。换票、保存凭证及请求授权继续按各自的空间范围校验。

其他命令按启动时选定的身份归因。运行期间同一个 Profile 换号或更换绑定的凭证时，该次事件只按设备统计。

`ensureUid` 在 UUID 有效时直接读取。首次创建或修复时，通过同目录原子操作选定唯一 UUID，所有并发进程使用该值。选中候选值的进程如果在写盘前退出，后续进程继续用同一个值完成写入。账号补录按凭证独立加锁，查询失败后限频 15 分钟，取 UID 的请求最多 1 秒。写回前重新核对绑定，避免并发退出或更换凭证时写回旧 UID。

从 2.8.2 起，每条命令事件通过 `commandPrefix` 显式记录调用入口；pid 按上表 `site` 分流，三种入口仍靠 `commandPrefix` 区分：

| 调用入口    | `commandPrefix` |
| ----------- | --------------- |
| `bl`        | `bl`            |
| `kscli`     | `kscli`         |
| `aliyun bl` | `aliyun bl`     |

`commandPrefix` 使用 `formatCommand(identity)` 从结构化的 `commandInvocation` 生成，未设置时回落到 `binName`。Aliyun 兼容入口由产品入口识别并注入 `Identity.commandInvocation = { bin: "aliyun", path: ["bl"] }`；telemetry 不读取环境变量或 argv 猜测来源，也不采用旧的显示覆盖字段。命令路径保持不变：如三种入口的 `config show` 仍以 `config show` 为事件名，按 `commandPrefix` 区分入口。调用方 `callerType` / `callerName` 是独立维度。

该字段同时进入本地 JSONL 与远端 AEM `ext`，成功与失败均携带。旧版本缺少入口字段的事件保留为入口未知，不能自动归为 `bl`，也不能靠命令路径可靠补回。后端 source-config 和 User-Agent 的既有口径不变。

`createTrackingEvent()` 必须传入 `identity`，统一从中读取 `cliVersion` 并生成 `commandPrefix`。`trackCommandExecution()` 传入产品 `Identity`，因此本版 CLI 命令事件始终包含 `commandPrefix`。

AEM 映射：

| AEM 字段   | 内容                                                                                                                                                                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| event name | 命令路径                                                                                                                                                                                                                                     |
| `et`       | `EXP`                                                                                                                                                                                                                                        |
| `ext`      | 除 `command`、`params` 外的结构化事件字段，含 `commandPrefix`、`callerType`、`site`、可选 `siteReason`、可选 `dryRun`（仅 `--dry-run` 时为 `true`）、失败时的 `exitCode` 与可选 `apiCode`，以及读到的 `installChannel`。安装日不在命令事件里 |
| `c1`       | allowlist 参数                                                                                                                                                                                                                               |
| `c2`       | `success` / `failure`                                                                                                                                                                                                                        |
| `c3`       | HTTP status                                                                                                                                                                                                                                  |
| `c4`       | 错误文案，最多 500 字符                                                                                                                                                                                                                      |
| `c5`       | request ID                                                                                                                                                                                                                                   |
| `c6`       | `bizFrom` 业务来源（全局 `--biz-from`，归一化标量；专用扁平列，直接筛选/分组）                                                                                                                                                               |

`siteReason` 为粗粒度枚举（`product-domestic` / `product-international` / `positive-domestic` / `positive-international` / `default-fallback` / `unknown-host`），**禁止**带原始 host。`product-*` 表示归属来自产品声明，`positive-*` 表示来自用户配置信号，两者不能混算。漏判量化用国内站 `siteReason` 兜底类占比；不要用「国内 pid 出现 `site=international`」做告警（国际事件不会进国内 pid）。

远端发送是 best-effort，不得阻塞命令或改变退出码。正常退出最多等待 1 秒，SIGINT 最多等待 500 ms。`flushTelemetry` 同时等待在途本地 JSONL 落盘与远端发送，共享同一超时预算；超时只取消远端，本地写不可取消但仍不得无限阻塞退出。

## 必查清单

### A. 新增或调整命令

- [ ] `defineCommand({ auth })` 必须声明真实请求域；AEM 的 `authMethod` 直接读取该值
- [ ] 新命令进入 `run` 后自动有基础事件，不得在命令内重复发送同名事件
- [ ] 需要按产品分析 AEM 数据时，必须显式设计产品字段；不得从命令路径推断 `bl/kscli`
- [ ] 只有可枚举、数值或布尔等低风险字段才可加入 `PARAM_ALLOWLIST`
- [ ] 新增 console raw API flag 时只允许记录公开 API 名，不得记录请求 `data`

### B. 调整后端渠道参数

- [ ] 同时核对 `packages/core/src/client/http.ts`、`mcp.ts`、`instrumented-fetch.ts`、`client.ts` 与 `files/upload.ts`
- [ ] 产品身份必须来自 `Identity`；不得从命令路径、环境变量或 `process.argv` 猜测
- [ ] `BAILIAN_CALLER_*` 是调用方声明，不得用来猜产品身份（`bl` / `kscli`）
- [ ] `bl` 与 `kscli` 必须分别验证 `binName`、`clientName`、`version`
- [ ] OSS、结果文件、npm、二进制和 Skill 下载不得为了业务渠道统计新增 source-config
- [ ] 改 URL / host 范围时同时执行 [URL / 渠道变更](url-change.md) 清单

### C. 调整 AEM 事件

- [ ] 更新 `TrackingEvent`、`createTrackingEvent()` 与 `buildRemoteAemOptions()` 的字段映射
- [ ] 本地 JSONL 与远端 AEM 必须基于同一结构化事件，不能维护两套字段口径
- [ ] 三种入口分别核对 `commandPrefix`；共享路径也必须可区分，旧数据缺字段保留为未知
- [ ] 调用方字段经 `readCaller` → `TrackingDeps.caller` → 事件；显式 `agent` / `ai_agent` → `agent`，显式 `script` → `script`，其余 → `unknown`
- [ ] 成功与失败均覆盖；遥测异常必须静默且不改变业务退出码
- [ ] runtime 本地语义错误应记录 `exitCode`；新增字段默认随 AEM `ext` 上报，无需占用新的 `c1`—`c5`
- [ ] 安装日只在新用户安装成功写盘后，由 `BAILIAN_FIRST_INSTALL_REPORT=1` 且参数 `--bailian-first-install-report` 进入 `reportFirstInstallNow`，事件名 `first_install`。只剩环境变量时普通命令照常执行。拉起最多等 8 秒。这条入口先 `setupProxyFromEnv()`，代理无效则直连且安装继续；并遵守 `DO_NOT_TRACK=1` 与 `telemetry: false`。命令事件只带 `installChannel`。缺失或无法识别时不创建 `install.json`，不把当前时间补进 `firstInstalledAt`。每个安装日只入队一次；入队失败不记次数，也不改由后续命令补发。`kscli` 和 bootstrap 都不发这条事件
- [ ] 检查 `DO_NOT_TRACK=1` 与 `telemetry: false` 两个关闭入口
- [ ] `remoteSink` 从调用到对应站点 Tracker 的 `sendEvent` 入队之间不得出现 `await`（flush 只排空已入队事件）
- [ ] 测试中调用 `remoteSink` 的用例必须使用 `enterIsolatedHome()`，避免写入真实配置目录
- [ ] 遥测发送的 DNS/HTTP/响应体必须受可取消预算控制；flush 超时必须取消在途操作，不能只停止等待，也不能修改全局 DNS/dispatcher 或强制退出宿主
- [ ] `localSink` 在途写入须登记并由 `flushTelemetry` 等待（即使无远端 in-flight）；命令路径仍可 fire-and-forget，不得因本地写失败改退出码；用 `telemetry-sink` 单测覆盖「无远端也落盘」和「本地卡住仍按时返回」，并用 `telemetry-exit` e2e 的 `fast-run-to-exit` 子进程用例守住「远端立即响应 + `runToExit` 强制退出仍落盘」
- [ ] 退出生命周期变更保留真实子进程回归：挂起响应头/响应体、DNS 预查询和关闭遥测；检查实际退出及进程仍存活时的连接释放，不以 flush Promise 返回代替验收
- [ ] 错误字段不得额外拼接 token、请求体、prompt 或本地路径

## 完成后自查

```sh
rg -n "trackingHeaders|x-dashscope-source-config|User-Agent" packages --glob '*.ts'
rg -n "trackCommandExecution|PARAM_ALLOWLIST|buildRemoteAemOptions|readCaller|resolveTelemetrySite|classifyModelHost" packages/core packages/runtime --glob '*.ts'
rg -n "classifyServicePlane|productSiteOf|createRequestSignals|requestSignals" packages/core packages/runtime --glob '*.ts'
vp check
vp test packages/core/tests/telemetry-uid.test.ts packages/core/tests/telemetry-sink.test.ts packages/core/tests/telemetry-tracker.test.ts packages/core/tests/telemetry-send.test.ts packages/core/tests/telemetry-site.test.ts packages/core/tests/telemetry-service-planes.test.ts packages/core/tests/client-last-resolved-origin.test.ts packages/runtime/tests/telemetry-stage.test.ts packages/commands/tests/e2e/auth.e2e.test.ts
```

## 常见漏点

- ✗ 只看 AEM 命令事件，误以为它能替代网关侧请求渠道统计
- ✗ 把 `authMethod` 当成实际凭证来源；它只是命令声明的鉴权域
- ✗ 把旧 CLI「没有 `callerType`」或「`callerType=unknown`」当成人工占比
- ✗ 用 `BAILIAN_CALLER_*` 猜测产品身份，或根据 TTY / 安装目录反推调用方
- ✗ 新增 bypass `fetch` 后漏掉应由网关消费的 source-config，或把它发给 OSS / npm / 第三方下载地址
- ✗ 只改 `bl` 入口，导致 `kscli` 的产品名或版本标签错误
- ✗ 把帮助、版本或参数校验失败算进“全部命令”；这些路径当前没有进入 telemetry middleware
- ✗ 把 `NODE_ENV` 判断放在 `BAILIAN_COMPILED` 前面。Bun 编译会把 `process.env.NODE_ENV` 折成 `"development"`，二进制流量全部进 `env=dev`，生产看板为空
- ✗ 在 runtime 里泛化读取 `flags.region` 做站点判定；必须用 `baseUrl` / `lastResolvedOrigin` / `consoleSite`
- ✗ 新增绝对 URL 出口（workspace 网关、硬编码公共 host）却没登记 `service-planes.ts`，产品归属静默丢失——#349 的 bug 类
- ✗ 把国内-only 产品的站点归到用户配置的模型域名上；判定顺序是产品声明 → 实际 host → baseUrl
- ✗ 把允许 `--base-url` / region 覆盖的面声明成 `domestic`，等于替用户否认他显式选择的海外站点
- ✗ 用未实际发出请求的 ACS host 或地域名称前缀推断国际站（`cn-hongkong` 是国际）
- ✗ 把 AEM 分流叙事写成「国际数据绝不出境」硬保证；实际是 best-effort 声明口径
- ✗ 用 `dryRun` 反推「有没有发请求」：带 `prepare` 的命令预览时照样读远端，事件同时带 `dryRun=true` 和 `product-*`
- ✗ 把国内-only family 里 `siteReason` 非 `product-*` 的预览事件算进真实调用量，进而误判国际站产品需求
- ✗ 升级 vendored AEM tracker 时丢掉本仓 `send` 改造
