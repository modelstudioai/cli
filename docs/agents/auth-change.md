# 鉴权扩展

## 触发条件

- 新增模型请求、接入 SDK 或调整网关、工作空间参数时，先读[服务端能力与网关](#服务端能力与网关)
- 增加新的鉴权域或 token 来源(env / config / flag / 文件)
- 调整 API Key / Console token 解析优先级
- 改 `bl auth login` / `auth status` / `auth logout` 流程
- 改 runtime 对 command `auth` 的 gating 或 credential 注入

## 鉴权链路

```
argv flags ─┐
env var   ──┼─ buildSources(flags) ─┐
config    ──┘                       │
                                    ├─ buildSettings(sources) → ctx.settings
                                    │
                                    ├─ resolveApiKey(sources)     → model-domain Client
                                    ├─ resolveConsole(sources)    → console-domain Client
                                    └─ resolveOpenApi(sources)    → OpenAPI Client

defineCommand({ auth }) → runtime/authStage → ctx.client → command.run(ctx)
```

当前 command 鉴权域(`AuthRequirement`):

- `apiKey` — DashScope / OpenAI-compatible 模型域,用 API key 与 model base URL
- `console` — Bailian Console Gateway,用 console access token + region/site/switchAgent;`workspace_id` 是独立的 Settings 作用域,不属于 credential
- `openapi` — 阿里云 OpenAPI 签名域,用 AccessKey ID/Secret 调用 Token Plan 等 OpenAPI
- `none` — 本地命令、登录/配置类命令、无需 credential 的命令

同一命令同时支持公开来源和鉴权来源时，先确定来源，再通过 `requiresApiKey` 声明是否需要 API Key。Skill 命令遵循以下规则。

- 国内站的 `skill list` 默认合并云端和 OSS 目录，`skill search` 默认只使用云端目录。Skill OpenAPI 沿用全局解析的地址。
- 国内站的 `skill update` 和 `skill update --all` 先更新所选范围内已安装的云端 Skill，再更新 OSS Skill。所选范围内只有 OSS 安装记录时，无需 API Key。
- `skill list` 和 `skill update` 指定 `--name` 或 `--source oss` 时只访问 OSS，无需 API Key，包括 `skill update --name all`。指定 `--code` 或 `--source store` 时只访问 Skill OpenAPI。合并目录时保留不同来源的同名记录，按 Agent 和来源分别判断安装状态。
- 国际站的 `skill list`、`skill search`、`skill update` 和 `skill update --all` 默认匿名访问 OSS。显式指定 `--source store`、`--type private` 或用 `--code` 请求云端时，直接访问当前配置的网关。禁止将云端编码直接当作 OSS 名称，也不要在收到服务端错误后跨来源重试。
- `skill search` 可用 `--source oss` 访问公开目录。`skill get/add/remove` 的 `--name` 选择 OSS，`--code` 选择云端。移除仅筛选对应来源的本地记录，国际站也支持离线执行 `skill remove --code`。`skill add --all` 从 OSS 安装。
- 安装 OSS Skill 并检查包声明的 MCP 时，`requiresApiKey` 返回 `"optional"`。缺少 Key、配对地址或地址格式无效时，runtime 不注入模型凭证，也不改用其他网关。无依赖时照常安装。有依赖时默认安装并提示跳过 MCP，显式指定 `--with-mcp true` 才返回鉴权错误。`--with-mcp false` 跳过依赖检查。

### 服务端能力与网关

模型命令声明 `auth: "apiKey"`，通过 `ctx.client` 发请求。新接入优先用 Workspace 专属地址 `https://{workspace_id}.{region}.maas.aliyuncs.com`。

**保留 trial 是为了兼容只存了普通 Key 的旧配置。** 登录能列出模型，不保证具体接口可用。网关能力由服务端判断，拒绝后[透传错误](error-hint-change.md)，不换地址、地域或账号重发，避免泄露凭证或重复提交。

#### 环境和 Profile

- `bl` 在入口按 `BAILIAN_PRE` 选一次配置文件。常规环境读写 `config.json`，预发读写 `pre/control-pre.json`。API Key、OAuth、AK/SK、激活项和默认模型均限当前文件。旧版借用常规配置的用户需在预发重新配置，不自动复制。预发不自动建 Key。
- 两个环境都接受 `DASHSCOPE_API_KEY` 和 `DASHSCOPE_BASE_URL`。预发继续隔离通用 AK/SK、STS 和 `BAILIAN_WORKSPACE_ID` 环境变量。同一环境内允许各鉴权域属于不同账号。
- 登录校验和请求使用同一套预发域名规则，配置文件保留原始域名。`config show` 的 `effective_base_url` 和 `auth status` 展示实际生效的地址。域名映射不保证后端可用。
- 旧公共域名在预发共用同一主机。Skill、Batch、微调目录和 Doctor 用改写前的地址判断地域。Client 的 `routingBaseUrl` 仅用于判断地域，模型请求和预览都用 `baseUrl` 或 Client 生成的地址。
- 显式传空模型 Key 或地址时报错。全空白模型环境变量视为未设置。静态预览允许缺少 Key，临时普通 Key 需要同源地址，旧版空间命令可按下文规则补齐。公开 Skill 只更新 OSS 时不校验模型地址。
- 排查时在两份文件中放入不同的测试 Key，分别核对登录校验、请求、诊断和退出。确认另一份配置没有变化。见 [预发回归](../../packages/commands/tests/e2e/pre-profile.e2e.test.ts)。

#### 一次模型请求如何选址

先选 [Profile](config-profile-change.md#2-保持选择语义)，再由 [resolver.ts](../../packages/core/src/auth/resolver.ts) 按 `--api-key` > `DASHSCOPE_API_KEY` > Profile `api_key` 取 Key。

| 凭证来源                   | 地址规则                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 登录或通过参数传入普通 Key | `--api-key` 配 `--base-url`。仅旧版空间命令兼容脚本传入的同源空间 ID，登录仍需地址                                                   |
| 配置普通 Key               | `config set --key api_key --value <key> --base-url <url>` 一次写入两项，不继承旧地址。单独修改 `base_url` 仍允许。预览和保存都要脱敏 |
| 环境变量传入普通 Key       | 同时设置 `DASHSCOPE_API_KEY` 和 `DASHSCOPE_BASE_URL`。仅旧版空间命令兼容同源空间 ID                                                  |
| Profile 已存普通 Key       | `--base-url` > `DASHSCOPE_BASE_URL` > `base_url` > 同一 Key 的绑定端点或空间 > 地域 trial。旧空间命令有以下兼容规则，不查 Console    |
| 订阅 Key（`sk-sp-`）       | 地址可选。缺省时登录校验套餐候选地址，临时注入时使用套餐预设，不借用低优先级地址                                                     |
| 缺 Key                     | 只有地址时提示补 Key。两者都缺才可能[自动建 Key](#自动创建普通-key)                                                                  |

[缺省地址](../../packages/core/src/config/model-gateway.ts) 的地域依次取 Key 绑定、命令 `modelRegion`、OAuth 或 Profile 的地域与站点，最终默认北京。trial 格式为 `https://trial.{region}.maas.aliyuncs.com`。**地址无效时禁止回退 trial**，也不要阻断配置修复、离线操作或独立的控制面请求。

存量地域无法推导默认地址时，提示补充 Base URL，不自动切换地域。诊断和公开 Skill 仍可执行，正式模型请求保持严格校验。可选鉴权只放行已识别的模型连接问题和缺 Key，不能吞掉其他参数错误。

配置页面只提交改动字段。换普通 Key 时须填写或确认地址。无效地址在表单中标为异常，保存其他字段要保留原值，只有主动清空时才能删除。

在配置页或 `config set` 更换订阅 Key，显式地址优先。未指定时仅沿用同一 Profile 的官方 Token Plan 地址，其他情况使用套餐默认地址，避免意外切换地域或继承旧代理。

模型域的高风险确认展示实际 Profile、网关和废弃参数提示。静态确认只读本地配置，不换票或创建 Key，地址无法确定时返回 `target.base_url: null`。有 `prepare` 的命令沿用只读计划和已解析的客户端。只用 `confirmationResourceId` 声明可公开的资源 ID，禁止回显整组参数。

runtime 负责输出废弃参数和 Profile 回退提示。需要确认时合并到 `notices`，鉴权或预查失败时先输出尚未展示的提示，再透传原错误。业务命令不要重复输出。

#### 旧版空间命令的兼容范围

- 旧版按空间选址的命令可在 [公共鉴权层](../../packages/core/src/auth/resolver.ts) 复用同一 Profile 的普通 Key 和 `workspace_id`。仅限没有保存地址或保存了官方旧公共地址的情况。优先使用该 Key 的绑定地址或空间，旧公共地址保留原地域。显式传入地址、代理、trial、Token Plan 和独立服务地址不参与。Profile 回退后只读实际提供 Key 的配置。
- 旧脚本可用 `--api-key` 配 `--workspace-id` 或 `DASHSCOPE_API_KEY` 配 `BAILIAN_WORKSPACE_ID`。仅识别普通 Key，按命令地域生成地址，默认北京。预发仍隔离 `BAILIAN_WORKSPACE_ID`。不跨来源借用 ID、地域或代理，不影响登录和配置写入。
- 同源 Base URL 优先。知识库后续命令会附带 `--base-url`，仅当它和环境变量推导的专属地址完全相同时才复用该组合。其他地址仍要求同源配对。资源归属校验保持不变。
- `legacyWorkspace` 标记随历史空间参数声明，供知识库、记忆、连接器、MCP 管理、云端 Skill、安全中心、沙箱、ParseX、决策、语音生成及部分 Managed Agent 命令复用。音乐、Prime、HappyWan 和 `doctor ask`（预填工单分类）由命令声明适用范围。常规对话、训练、鉴权诊断和新命令不启用。业务只消费 Client，不拼地址。
- 首次请求前完成选址，确认、预览和执行使用同一地址。触发兼容时提示 `LEGACY_WORKSPACE_ENDPOINT`，不回写、不换网关重试。`config show` 展示通用地址。回归见[旧配置测试](../../packages/commands/tests/e2e/legacy-workspace.e2e.test.ts)。

#### 空间 ID 的三种用途

同一 Profile 的模型 Key、OAuth、AK/SK 可能属于不同账号。控制台选 B、模型地址指向 A 时，对话仍发往 A。

| 用途     | 代码及行为                                                                                                                                                                                                                                |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 模型选址 | 新命令只用 `--base-url`。历史命令的 [WORKSPACE_FLAG](../../packages/commands/src/commands/shared/workspace.ts) 由[解析器](../../packages/runtime/src/args.ts) 单独保存供旧脚本配对，不进入业务参数。`text chat --workspace-id B` 仍请求 A |
| 资源归属 | 读 `ctx.client.modelWorkspaceId`。知识库进度保留 `RESOURCE_WORKSPACE_FLAG`，`knowledge init --workspace-id B` 与 A 冲突时[报错](../../packages/runtime/src/middleware.ts)                                                                 |
| 控制面   | Console 读 `settings.workspaceId`，OpenAPI 按接口声明参数。`BAILIAN_WORKSPACE_ID` 和 Profile `workspace_id` 可参与首次建 Key 选空间。仅上述旧配置兼容会读取已有 Key 同一 Profile 的 `workspace_id`                                        |

保存 Base URL，因为代理地址无法从空间 ID 还原，专属域名前缀也可能与真实 ID 不同。core 在绑定端点或同地域旧公共、trial 上可复用当前 Key 的 `_model_key_origin`。业务代码不要拆域名或把 `trial`、`token-plan` 当作空间 ID。

#### 接入新业务时检查

- [ ] 上传策略、提交、轮询和回读沿用同一连接。Managed Agent SDK 直接接收 CLI 解析的 Key 和地址，项目 YAML 不得覆盖。
- [ ] 语音识别由 `Client.resolveAsrInput` 处理本地文件。Token Plan 同步识别内嵌音频，普通网关及异步转写沿用上传流程。预览不上传、不输出音频内容。`auto` 仅接收公网链接。
- [ ] 同步 Batch 由 [Client.batchChatUrl()](../../packages/core/src/client/client.ts) 选址。显式传入 `--base-url`、识别为国际网关或 Token Plan 时沿用当前地址。其余走 Batch 专用地址，优先于环境变量和 Profile 地址。
- [ ] Prime 沿用当前网关。自定义模型导入只在 [endpoints.ts](../../packages/core/src/client/endpoints.ts) 区分接口路径。
- [ ] 不从模型地址或控制台空间自动添加 `X-DashScope-WorkSpace`。文本微调建单忽略旧选址参数。`finetune list`、`finetune params`、预置数据集查询及 OPD 等仅在显式指定资源空间时发送该请求头。
- [ ] MCP 管理和未指定 `--url` 的原生调用沿用模型地址。`mcp tools`、`mcp call` 通过 `apiKeyEndpoint` 声明独立端点。指定可信 `--url` 时只使用已有 Key，选 Profile 前即忽略模型地址覆盖，保留端点校验，不自动建 Key。`mcp disconnect` 仅操作本地注册。

### Console 作用域与可选副凭证

- 必须使用 Console 的命令声明 `auth: "console"`。默认支持工作空间，账号级命令声明 `consoleScope: "account"`，不暴露 `--workspace-id`。共用参数由 `packages/core/src/types/command.ts` 的 `credentialFlagDefs` 提供。
- 以 `apiKey` 或 `openapi` 为主、仅在辅助步骤使用 Console 的命令可声明 `optionalConsole: true`。例如 `cmodel import` 用 Console 目录预检基础模型。副凭证不可用时按命令约定降级，不能因此阻断主流程。
- 若部分执行模式还必须使用 OpenAPI，通过 `requiresOpenApi` 明确条件。例如 `usage analyze` 和 `billing analyze` 从线上取数需要 OpenAPI，读取本地 `--input` 时跳过这项要求。

### 一次命令内的凭证与工作空间

- `authStage` 对必需和可选 Console 共用 `consoleDependencies`，按选定的控制面 Profile 确定站点、地域、凭证来源及续期方式。预发配置不可用时不回退到线上 Console。入口只做本地解析，真正发请求时才获取所需凭证。
- `commandCredential` 仅用于同一次命令、同一目标的凭证准备。并发调用共享一次尝试，最终失败后串行探测和批量处理复用原错误，不重新开始重试。下一条命令可按冷却规则重试。成功后仍由凭证提供方检查有效期。不得缓存业务响应、单条业务错误或 UID 查询结果来决定是否重试。
- 需要按空间切换 Console 身份的命令统一使用 `defineWorkspaceConsoleCommand`。非预览执行先检查适用地域，再解析空间，轮询和后续请求复用派生 Client。单纯用工作空间 ID 过滤数据的接口（例如 `usage stats`）不走身份切换。`workspace list` 也不依赖此步骤，避免重复查询。

### 多凭证并存

`~/.bailian/config.json` 可同时保存 `api_key`、`access_token` 与 `access_key_*`。登录任一种方式不得删除另一种:

- [API Key 登录](../../packages/commands/src/commands/auth/login-api-key.ts)只校验模型列表。Token Plan 或 `*.maas.aliyuncs.com` 走 `/compatible-mode/v1/models`，其余走 `/api/v1/models?page_no=1&page_size=1`。指定地址时仅校验该地址，成功后一起保存 Key 和地址。
- 登录优先写入并激活显式 `--config`。未指定时，`sk-sp-*` 选择 `token-plan`，普通 `sk-*` 仅在当前为 `token-plan` 时切回 `default`。其余沿用当前 Profile。失败和 dry-run 不写入、不切换。
- `bl auth login --console` 保存会话及控制台作用域。回调仅在同时带回普通 Key 和地址时更新模型连接，缺一项保留原配置并提示。

- 线上 `bl auth login --open-api` **不带** AK/SK：打开控制台 `/aksk-guide` 浏览器引导（不等浏览器回传、不启本地 callback；SecretKey 不会经页面回传）。URL 与粘贴命令必须在等待打开器之前打印（顺序规则与 `login-console.ts`「先注册回调再打开」一致），并且这条等待**由引导自己选择上限**：`openInBrowser(url, { timeoutMs: 5000 })`——Linux `xdg-open` 在部分桌面会挂到浏览器退出，不设上限就会占住终端、用户无法粘贴后续命令。被上限杀掉归类为「未确认」（`isOpenPathTimeout`），文案不得说成失败，也不得宣称「已打开」；结果文案不得与警告重复同一句「请手动打开上方地址」；exit 仍为 0。支持 `--no-browser` 只打印 URL，以及 `--console-site` 选择国内/国际站。粘贴命令**无条件回显**引导页实际使用的 `--console-site`（含显式 `domestic`）与按 `recoveryConfigName` 解析出的 `--config`，使粘贴回来等价于「引导页站点 + 目标 Profile」
- `shared/local-server.ts` 的 `openPath` / `openInBrowser`：**等待上限是 opt-in，默认不设 `timeout`**。这条是硬约束，不要改成全局默认——`config/ui.ts` 的 `/api/agent/open`、`/api/asset/open` 把 reject 映射成 HTTP 400，`config ui` 启动与 `login-console.ts` 把 reject 说成「无法打开默认浏览器」；给它们加默认上限会把「已经打开但慢」误报成失败。要上限的调用方显式传 `timeoutMs`，并**必须**用 `isOpenPathTimeout(error)` 分支出「未确认」。上限生效靠的是到点 `SIGTERM` 杀掉子进程：`child.unref()` 单独不够，`execFile` 的 stdout/stderr 管道句柄仍会 ref 住事件循环（实测仍等满）
- 线上 AK/SK 登录按所选站点签名调用 GetCallerIdentity，验证通过后保存凭据和地域，不覆盖独立的 Console Token。预发没有独立 STS 地址，保留预发控制面校验，禁止转发至线上。
- **命令自有 flag 与 `settings` 的同名字段**：`create-cli.ts` 只把全局 flag 与凭证域 flag（`GLOBAL_FLAGS` + `credentialFlagDefs(cmd)`）放进 `sources`，命令 `flags` map 里声明的键只进 `ctx.flags`。因此 `auth: "none"` 这类命令里，`settings.<field>` **读不到用户传的 flag**，而 `validate()` 收到的是 `ctx.flags`——于是出现「校验放行、执行时静默忽略」的窗口。凡是 run 里要用到命令自有 flag，必须显式 `flags.X || settings.X`，不得只读 `settings.X`；新增这类 flag 时补一条「flag 与 Profile 默认值不一致时以 flag 为准」的用例（`tests/auth-login-openapi-site.test.ts` 是模板）。`--dry-run` 提前 return 的分支不会覆盖这类缺陷，不能作为「flag 生效」的证据
- `auth status` 未配置 OpenAPI 时提示：先 `auth login --open-api` 按引导获取 AccessKey；若已有则用 `--access-key-id` / `--access-key-secret` 直接配置。缺凭证的 AUTH hint 同样指向 `auth login --open-api`，并保留成对 flag / env 说明
- `auth logout --console` 和 `--open-api` 清除对应凭证并停用 OAuth 对应域。`--aliyun` 和完整退出撤销 OAuth 会话。完整退出还清除当前环境中所选 Profile 的模型 Key、地址和绑定。详见 [AuthStore](../../packages/core/src/auth/store.ts)。

解析分工:

- `resolveConsole()` 读取已有 Console 凭证和控制面目标。请求前的凭证选择与按需兑换见 [Console token 签发与刷新](#console-token-签发与刷新)。
- `resolveOpenApi()` — AK/SK 统一解析链：显式参数 > `BAILIAN_ACCESS_KEY_ID` / `BAILIAN_ACCESS_KEY_SECRET` > 当前 config `access_key_*` > `ALIBABA_CLOUD_ACCESS_KEY_ID` / `ALIBABA_CLOUD_ACCESS_KEY_SECRET`。各层使用同组 `security_token` / `BAILIAN_SECURITY_TOKEN` / `ALIBABA_CLOUD_SECURITY_TOKEN`，缺少整组时继续查找，部分配置则报错，不跨来源拼接。兼容读取旧字段 `openapi_access_key_*`，新写入只写短字段。Aliyun 宿主凭证按标准环境变量处理，不读取或切换 Aliyun config。
- 上述 AK/SK 参数优先级仅适用于开放这些参数的入口（如 `auth: "openapi"` 命令）。Console 业务命令不开放临时 AK/SK 参数，只使用提前准备好的凭证：百炼环境变量 > 当前百炼配置 > 阿里云环境变量。
- `describeAuthState()` — `auth status` / banner / telemetry 使用的只读快照

命令不要直接解析 token、env 或 config。业务请求统一走 `ctx.client`;登录/配置命令通过 `ctx.authStore` / `ctx.configStore` 的窄接口操作落盘。

### Console 浏览器回调与人工导入

- 正式浏览器回调缺少站点或地域时，使用本次登录目标补齐。`loginInfo` 只补充账号 UID，遥测开关和查询结果都不改变保存的站点或地域。
- `--console` 登录按目标站点取 `loginInfo` 的 `data.DataV2.data.data.aliyun`，仅在业务 `loginStatus=ALIYUN_LOGINED` 时使用已验证的账号 ID。ID 按字符串保存，优先有效 `parentUid`。身份采集遵守遥测开关。只有正式浏览器回调需要额外请求，其余入口复用已有校验响应。账号字段缺失时，原登录验证规则继续生效。
- 账号 UID 绑定到对应环境的配置文件、Profile、Console 目标与凭证。自然过期或同一 OAuth 会话续期仍可沿用。退出对应登录或更换凭证移除旧归属。存量补录仅读取当前保存的 Console token 或 OAuth 缓存 token，无可用会话时继续按设备归因。API Key 鉴权命令统一按设备归因，模型 Key 或 Base URL 变更独立于 Console UID 绑定。

- 浏览器回调只监听 `127.0.0.1`，校验随机 `state`，只对本次控制台 Origin 返回 CORS 头；仅可信 Origin 明确请求 PNA 时返回 `Access-Control-Allow-Private-Network: true`。错误响应也必须可被可信页面读取，不能返回通配 Origin。
- 登录地址始终输出；`--no-browser` 只禁止自动打开浏览器，仍等待本机回调。必须在打开浏览器前注册完成事件，浏览器启动失败或挂起不阻止回调完成。无 token 的回调不能视为成功；15 分钟未收到凭证返回 `TIMEOUT`，保存失败返回错误，保存期间客户端断开也必须完成清理。
- `--console --token-stdin` 与 `--no-browser` 互斥，必须显式指定 `--console-region`；只接受非 TTY stdin 的单个原始 token（最多 64 KiB），拒绝空输入、JSON、Bearer 前缀及多 token 输入。此分支不启动浏览器或回调服务，经目标网关 `loginInfo` 验证成功才保存 token/site/region 并激活指定 Profile；保留其他凭证，失败和 dry-run 不写入、不激活，dry-run 不读取 stdin。
- PNA 响应头只是兼容措施，不能宣称绕过 Chrome LNA 权限或 Safari 混合内容限制。回归覆盖真实 loopback 请求、超时、浏览器启动竞态、stdin 失败不改配置及输出不泄漏 token。

### 阿里云 OAuth 登录与续期

- OAuth 入口是 `bl auth login --oauth [--console-site <domestic|international>] [--console-region <region>]`，与 `--api-key` / `--console` / `--open-api` 并列为第四种登录模式；7 个 OAuth 专属 flag（`--client-id` / `--scope` / `--oauth-base-url` / `--authorization-url` / `--modelstudio-host` / `--console-gateway` / `--bailiancontrol-host`）定义在 `auth/aliyun-flags.ts`，脱离 `--oauth` 报用法错误。旧 `bl auth --login aliyun` 根入口已移除（仅 beta 存在过，无 stable 兼容负担）；`aliyun.ts` 只保留 `runAliyunOAuthLogin` 与 loginPlan，不再是 defineCommand。
- 默认 OAuth 回调仅监听 `127.0.0.1` 随机端口的 `/oauth/callback` 路径，授权请求与换票使用同一 `redirect_uri`。IAM 登记 `http://127.0.0.1:12345/oauth/callback`；NativeApp 忽略回环端口，但协议、主机和路径必须一致，不保留根路径兼容。
- OAuth 的 `--no-browser` 显式选择跨设备手动授权：固定使用已登记的 `http://127.0.0.1:12345/oauth/callback`，不启服务器，在原进程粘贴完整回调 URL；校验地址、唯一且匹配的 state、唯一非空 code，拒绝 userinfo、fragment、非法查询编码、解码后包含控制字符的查询与其它登录会话。有可关闭回显的 TTY 时隐藏输入，非 TTY 提示上游终端可能回显；不保存输入历史。错误输入可重试但不重新生成 state/PKCE；有效 state 的授权拒绝、EOF、超长输入、Ctrl+C、Ctrl+Z 或超时结束登录。与默认流共用换票、落盘及取消处理，不自动降级、不提供设备码流程，不改变 `auth login --console --no-browser` 的本机回调语义。
- 线上登录的正式 IAM 应用 ID 与授权/换票端点已按站点内置（`aliyun-config.ts`：国内 `ALIYUN_CLI_CLIENT_ID` + signin.aliyun.com/oauth.aliyun.com，国际 `INTL_ALIYUN_CLI_CLIENT_ID` + signin.alibabacloud.com/oauth.alibabacloud.com），首次登录零端点参数即可走通；`--client-id` / `--authorization-url` 等为可选覆盖，端点优先级维持显式参数 > Profile > 按站点内置默认；已存 Profile 仅同 site 复用。`--console-region` 只决定写入 config.json 的 `console_region` 与控制台路由（REGION_GATEWAYS 四组合齐全），缺省按 site 推导（domestic→cn-beijing，international→ap-southeast-1），显式值自由覆盖、不做 site×region 配对拒绝；OAuth 前三跳（signin/token/exchange）端点仅由 site 决定。预发模式由 `bl` 入口解析 `BAILIAN_PRE` 后传入 core/runtime，使用独立配置路径和按 site 分组的端点常量（`control-plane.ts` 的 `PRE_DOMESTIC_GROUP` / `PRE_INTL_GROUP`），不读线上控制面凭据、不隐式回退、不改 hosts/代理。国际预发 IAM 应用已获批（client ID 内置 `PRE_INTL_ALIYUN_CLI_CLIENT_ID`），六端点已于 2026-11-30 全部确认填入 `PRE_INTL_GROUP`（两个 OpenAPI host 由服务端确认；OpenAPI 域名是 region 模板 `modelstudio.{region_id}.aliyuncs.com` / `bailiancontrol.{region_id}.aliyuncs.com`，不区分站点，只有控制台路由区分站点，`resolvePreOpenApiHost` 须同时接受线上区域域名与预发域名）。`intlPreEndpointsConfirmed()` 闸门保留：任一常量回退 undefined 时 live 抛 `unconfirmedIntlPreError()` 双语阻断、dry-run 计入 missing，零网络零写盘；**禁止猜测域名**，新端点仅服务端确认后填入。`BAILIAN_PRE_CONSOLE_ORIGIN/GATEWAY` 在 env 解析期只校验值属于某个已确认站点组，site×value 一致性由命令期 `requirePreEndpoint` 校验。国际 IAM 应用预发与线上均已获批，两段式共用同一 client ID（内置 `INTL_ALIYUN_CLI_CLIENT_ID`，`PRE_INTL_ALIYUN_CLI_CLIENT_ID` 是其别名），`international × online` 已放开并自动使用国际线上端点。Console 浏览器登录与 Bearer 网关须分别确认后显式配置。`BAILIAN_PRE` 下**不再做入口命令黑名单拦截**（已移除 `unsupportedPreGroups` / `hasUnverifiedPreControlPlaneRoute`）；改为按固定规则改写 host。**两套规则分开**：（1）Console/OpenAPI 预发端点遵守「禁止猜测域名、仅服务端确认后填入」（`intlPreEndpointsConfirmed` / `resolvePreOpenApiHost`）；（2）公共 DashScope / Batch / workspace MaaS 映射为 `pre-dashscope.aliyuncs.com`（intl/us 与国内共用）、`pre-batch.dashscope.aliyuncs.com`、`{ws}.{region}.pre-maas`，未就绪时原样暴露 DNS/4xx/5xx，不做逐业务忽略或回线上。改写收口在 `control-plane.ts`；endpoint builders 仍拼线上 host。RL/OPD 沙箱内 SDK 只收 token、自持线上管理面网关，预发下不另拦，请求仍可能打到线上。`kscli` 不受该产品入口开关影响。
- `aliyun_oauth` 仅保存端点、client_id/scope、会话引用、域激活状态及到期元数据；OAuth AT 不覆盖旧的 Console `access_token`。凭据存于配置目录下独立的 `oauth/<session_ref>.json` 明文文件，绑定会话引用，不写入主配置。Unix 校验目录 `0700` 和文件 `0600` 及所有者，Windows 校验私有 ACL；拒绝非普通文件及链接，使用同目录唯一临时文件、fsync 和原子替换。旧加密会话不迁移，需要重新登录。
- 同一个异步 OpenAPI provider 负责 OAuth AT/RT→STS，Console 换票与 OpenAPI 签名前复用。优先级保持 flag > 百炼 env > 所选 file（静态或 OAuth）> 阿里云 env；临时来源不落盘。`describe/stored` 只读元数据，不读取凭据文件；静态 dry-run 不调用 OAuth，框架更新/遥测仍遵循原设置。
- `/v1/exchange` 接受完整的 PascalCase 或 camelCase STS 字段，不跨两套字段拼接。两种格式均校验非空字符串凭据及未来到期时间，不输出原始响应体。
- RT 刷新开始前保存 pending 状态。运行时将 Ctrl+C 传给本次刷新，确认请求尚未发出时撤销 pending。网络中断或超时后，本次命令不重复提交同一 RT。下次命令在会话锁内重读最新凭证，优先使用其他进程已写入的新会话，仍只有旧 RT 时允许再试。服务端明确返回 `invalid_grant` 后停用被拒的 RT，保留原始错误并提示重新登录。
- 新 RT 必须安全持久化后才能继续 STS/业务请求，保存失败时在同一会话锁内用同一响应再写一次。若原子替换已完成，不得覆盖已写入的新 RT。刷新成功但没有返回新 RT 时保留旧值。会话锁跨进程协调，配置写入使用文件锁、唯一临时文件与原子替换。读取遇到原子替换时，重新打开并校验最新文件后再读取。
- 会话文件绑定端点/client/scope/**site** 指纹（`oauthConfigurationFingerprint` 含 `console_site ?? "domestic"`），公开元数据被改动时须重新登录，不能把旧 RT 发往新端点；存量 beta 会话因指纹加入 site 一次性失效需重登（CHANGELOG 已注明）。同一 OAuth 会话在相同 gateway、region、site 下复用一个 Console Token。`switchAgent` 仅选择本次请求的业务空间，兑换锁、冷却和失效记录也跨空间共享。旧缓存中存在多个不同 Token 时重新兑换一次，成功后只保存新 Token。
- `workspace init` 声明 `auth: "openapi"` 和高风险计费操作，执行需 `--yes`，`--dry-run` 可离线预览。Zelda 调用和 BailianControl 签名请求共用 `ctx.client`，绑定同一组 OpenAPI 凭证。执行前先校验 BailianControl 路由，OAuth 配置缺少 `bailiancontrol_host` 时在任何写操作前退出。显式 AK/SK 可带 STS Token。绑定 OpenAPI 身份的调用保留已有的独立 Console 登录。当前没有 Console 登录时，使用已保存的 OpenAPI 凭据成功换票后保存 Token，OAuth 在安全存储写入成功后恢复 Console 登录。显式传入的临时凭据不落盘。高风险 OpenAPI 命令禁止仅传 `--security-token` 时回退到其他凭证。兑换 Console Token 时需要可写的配置目录。纯 Console Gateway 命令仍声明 `auth: "console"`。`auth generate-access-token` 也复用所选 OpenAPI 凭据，不再要求手工重复输入已登录的凭据。
- 完整退出或 `--aliyun` 撤销 RT 并删除安全缓存；部分 `--console`/`--open-api` 仅停用对应域。删除有 OAuth 会话的 Profile 前必须先退出 OAuth，避免遗留无法撤销的安全缓存。重新登录替换本地引用，不把本地替换描述为服务端旧授权已撤销。

### 自动创建普通 Key

[ensureModelApiKey](../../packages/core/src/auth/model-api-key.ts) 只在模型 Key 和地址均缺失、`bl` 内置命令必须使用 Key 时尝试。控制台地域须为北京或新加坡，Profile 须有可用的 Console Token、OAuth 或长期 AK/SK。临时 AK/SK、独立 STS、临时连接覆盖、Token Plan、预发和 dry-run 均不触发创建。

1. 按 `total` 翻页查空间。指定空间须唯一匹配，未指定时选唯一的 `defaultAgent === true`。无法确定或专属端点、地域校验失败时停止。
2. 复用有效 Console Token，按 `tenantId` 仅为本次创建设置 `switchAgent`。调用 `createApiKey4AgentV4`（`Data.reqDTO`），核对返回的 `workspace_id` 后一次保存 Key、地址及绑定，不改控制台空间。

**并发保护**　在获取锁后、发请求前和写回时复核 Profile。目标或凭证变更时停止，保留用户手填的 Key。仅复用同一目标下并发创建且绑定匹配的 Key。

### Console token 签发与刷新

OAuth 与 AK/SK 分别登录，按需换票。切换来源可能使旧会话失效。排查时核对 Profile 和换票来源，再用只读查询验证续期。

- [ConsoleSession](../../packages/core/src/client/console-session.ts) 管理换票、重试和保存。Console 和 AK/SK 共用控制面空间与地域，缺地域时按站点取默认值，不从模型地址推导。
- 登录 OAuth 保留可用的独立 Console Token、目标和 UID，登录 Console 也保留 OAuth。业务请求和建 Key 优先复用有效 Console Token。需要兑换时尊重显式凭据，Profile 内优先 OAuth，其次静态 AK/SK。允许签发账号与旧 Token 不同，需要固定账号时用独立 Profile。
- 同一 Client 共享在途换票。跨进程在同一把兑换锁内回读、按需签发和保存，只复用签名身份、目标作用域一致且未被拒绝或过期的 Token。显式 `--console-switch-agent` 不修改 Profile 默认值。同一套静态 AK/SK 并发更新默认 Token 时，代理换票独立完成，不复用或覆盖新签发的默认 Token。环境变量和 flag 提供的临时签名凭证换得的 Token 不落盘。
- OAuth 登录保存授权码兑换所得的会话，首次业务调用再按需获取 STS 和 Console Token。新 Token 在业务请求前保存。标准错误流提示兑换来源（OAuth、AK/SK、STS 或 Console Token），不打印凭证内容。OAuth 退出或切换导致保存中止时，停止本次命令，不提示已保存。账号 UID 依照遥测开关单独查询，失败不影响业务。收到结构化 `NotLogined`（包括 HTTP 401/403）时记录本次被拒的 Token。显式声明 `readOnly` 的调用可使用同一 OAuth 会话换票后重试一次。免费额度的模型检索、额度查询及其轮询可声明只读。用完即停的设置及其轮询禁止自动重放。其他请求在下次命令准备凭证，不重放原请求。
- 兑换超时、断连或限流时最多补发一次。服务端要求等待超过命令超时时间时直接冷却。补发仍因上述原因失败时，按同一兑换范围冷却至少 5 分钟。只重试远端兑换，配置写入失败不会触发再次签发。
- `auth status` / AuthStore 快照仅展示当前凭证，不换票、不在线验证、不增加“可换票”等推断状态。静态 dry-run 不换票；需要 Console 只读请求的 prepare/dry-run 按原规则鉴权。登录/退出、根帮助与配置 UI 不随此次换票接入改写。
- `refreshAccessToken()` 独立调用时默认用只读 `loginInfo` 验证；调用方提供 `validateToken` 时由其完成验证，允许持久化时在回调成功后落盘。Client 的共享换票由 `ConsoleSession` 单独管理。未传入已解析凭证且当前 Profile 缺少 AK/SK 时返回 `null`，不跨 Profile 借用凭证。
- `auth generate-access-token` 只签发并输出，不做 Console 验证、不持久化；首次登录的校验直接走 `callConsoleGateway`，不得递归进入刷新流程。

### 例外:agent 命令的分层鉴权与 SDK 凭证内存注入

`bl managed-agent *` 按调用链分两层:

- **离线命令** — `init`、`validate`、`state list/show/rm`:`auth: "none"`，只读写本地文件，无需登录;引擎侧传 `credentials: "none"` 跳过凭证断言
- **联网命令** — `plan`、`apply`、`destroy`、`state import`、`skill-list`、全部 `session *`:统一声明 `auth: "apiKey"` 硬门禁，authStage 经 `resolveApiKey(sources)` 解析 Bailian 凭证(flag > env > active profile config)，缺失报统一 AUTH;引擎层再断言 Bailian key 非空。例外:`plan --no-refresh` / `plan --dry-run` 传 `credentials: "none"` 并强制 `refresh: false`（不联网、不回写 state，不查 provider key），两种离线模式均不要求登录，也不兑换凭证或创建 API Key。普通 `plan` 和 `apply --no-refresh` 仍需凭证。

`bl managed-agent` 是 Bailian-only 产品入口：命令不暴露 `--provider`，`init` 只生成 `providers.bailian`，所有远端调用固定传 `provider: "bailian"`。`resolveAgentProjectConfig` 在创建 SDK runtime 前通过 `assertBailianOnlyProviders` 拒绝包含非 Bailian Provider 的手写配置；共享 `@openagentpack/sdk` 仍可保留多 Provider 能力。

凭证不以真实值写入 `process.env`，而是经 `packages/commands/src/commands/managed-agent/_engine/` 的**内存注入管道**(`resolveAgentProjectConfig`)注入 SDK，管道五步:

1. `prepareProviderEnv()` — 调用 SDK 的凭证 bootstrap，再把凭证类 env(`CREDENTIAL_ENV_KEYS`，含兼容别名)中仍为 undefined 的项占位为 `""`，使 agents.yaml 插值阶段能够完成并由 CLI 输出明确的 Bailian-only 配置错误
2. `resolveProjectConfig` — 完成插值；随后 `normalizeInterpolatedProviderBlocks()` 把插值为空导致的 YAML `null` 归一为 `""`，避免空 key 在 SDK zod 层提前报 "received null"
3. `injectProviderCredentials()` — 联网时将 CLI 解析的 Key 和地址一起注入 SDK，覆盖 YAML 和项目环境中的旧选址。用 `resolveManagedApiBaseUrl` 统一补齐 AgentStudio 服务路径。旧配置里的工作空间随模型连接更新。自定义代理通过 `--base-url` 或 CLI 模型配置指定。离线时仅补齐 SDK 本地校验所需字段。
4. `scrubCredentialEnv()` — 从 `process.env` 删除全部凭证变量(真实凭证此后只存于 config 对象 → provider adapter 实例内存，不驻留 env / 不被子进程继承)
5. `assertBailianOnlyProviders(providers)` — 拒绝非 Bailian Provider；随后 `assertProviderCredentials(providers)` 在 Bailian `api_key` 为空时给出 CLI 权威 `AUTH` 错误和登录 hint；离线命令传 `credentials: "none"` 跳过 key 断言，但仍执行 Bailian-only 配置校验

禁止命令层直接 `readConfigFile` 裸读凭证；Bailian 字段以 CLI 鉴权链为唯一信源。SDK bootstrap 期间读取到的兼容凭证变量也会在配置解析后统一清扫。

### 例外:工作空间 Webhook 的轻量 SDK context

`managed-agent webhook` 是工作空间 API，使用 `auth: "apiKey"`，不加载 `agents.yaml`、项目 `.env` 或 State，也不走上述项目凭证 bootstrap。命令通过 `managed-agent/_engine/**` 的轻量 context，将 `ctx.client.exportApiCredential()`、解析后的 Base URL 与工作空间作用域仅在内存中交给 SDK，固定 `provider: "bailian"`，并按 runtime 的 `settings.timeout` 构造请求 `AbortSignal`。不得用 YAML 临时文件拼接 Provider，也不得另建一条 HTTP 或凭证解析链。

- Webhook 沿用 `ctx.client.baseUrl` 和 `ctx.client.modelWorkspaceId`，不再从控制台配置重新选址。使用 `--base-url` 指定地址。
- 所有 Webhook 写操作声明 `risk: "high"`；`--dry-run` 在创建 SDK context、读取项目文件或请求远端前返回，不要求 API Key。
- `create` / `reset-secret` 成功响应中的 `signing_secret` 保留在用户请求的结果中；verbose 诊断和错误输出必须脱敏，不得把成功响应的密钥复制到日志。服务端错误的普通 message 仍原样透传。

## 必查清单

### A. core 层(类型 + 解析)

- [ ] `packages/core/src/types/command.ts`:
  - 如新增鉴权域,扩展 `AuthRequirement`
  - 更新 `credentialFlagDefs()` 暴露该域可见的 flag
  - 必要时新增 `*_AUTH_FLAGS`
  - `workspace_id` 是作用域字段而非 credential,不要把它放进 `ConsoleCredential`;读取方式按命令 `auth` 域区分:
    - `auth: "console"` 命令通过 `CONSOLE_AUTH_FLAGS` 自动获得 `--workspace-id`,由 `buildSettings()` 解析到 `settings.workspaceId`,命令统一从 `settings.workspaceId` 读取
    - `auth: "apiKey"` 命令按[空间 ID 的三种用途](#空间-id-的三种用途)区分选址与业务参数。
    - `auth: "openapi"` 和 `"none"` 命令如需 `--workspace-id`，自声明业务参数并从 `ctx.flags.workspaceId` 读取。
- [ ] `packages/core/src/auth/types.ts`:
  - 新增 credential 类型 / source / scope 字段
- [ ] `packages/core/src/auth/resolver.ts`:
  - 新增或调整 resolver,保持优先级注释清晰
  - 新增/调整 resolver hint 时保持产品无关,不要新增 `bl` / `kscli` 硬编码;当前遗留的 `bl auth login` hint 如被触碰,迁到 runtime `enhanceHint`
- [ ] `packages/core/src/auth/store.ts`:
  - 如果新方式需要持久化,扩展 `AuthStore` / `AuthPersistPatch`
- [ ] `packages/core/src/config/schema.ts`:
  - `ConfigFile` 加 disk 字段(snake_case)
  - `Settings` 加运行时字段(如果命令需要读取)
- [ ] `packages/core/src/config/loader.ts`:
  - `buildSources()` / `buildSettings()` 把 flag/env/file 读到正确层

### B. runtime 层

- [ ] `packages/runtime/src/create-cli.ts`:
  - parse flags 时纳入新的全局/凭证域 flag
  - `globalFlags` 与 `ownFlags` 分流正确
- [ ] `packages/runtime/src/middleware.ts:authStage`:
  - 根据 `command.auth` 解析 credential 并注入 `ctx.client`
  - `optionalConsole` 仅用于可选副凭证。Console 解析失败不得影响 API Key 或 OpenAPI 主流程
  - `settings.dryRun` 下是否允许缺 credential 的策略明确
- [ ] `packages/runtime/src/error-handler.ts`:
  - AUTH hint 增强使用 `binName`,不要硬编码 `bl`
  - URL 从 `packages/runtime/src/urls.ts` import

### C. command 层

- [ ] `packages/commands/src/commands/auth/login.ts`:
  - 新增/调整登录 flag 与流程
  - 持久化只走 `ctx.authStore.login(...)`
- [ ] `packages/commands/src/commands/auth/status.ts`:
  - 分别显示 model / console / openapi 鉴权状态,并 mask token
- [ ] `packages/commands/src/commands/auth/logout.ts`:
  - 清理范围与双凭证并存规则一致
- [ ] 新的业务命令设置正确 `auth`:
  - 模型域请求 → `auth: "apiKey"`
  - Console Gateway → `auth: "console"`
  - 阿里云 OpenAPI 请求 → `auth: "openapi"`
  - 本地/登录/配置 → `auth: "none"`

### D. 用户面文档

- [ ] `README.md` / `README.zh.md` "Authentication" 段落
- [ ] 按[功能开发时同步维护 Skill](skill-change.md#功能开发时同步维护)，核对共享协议、安装指南和领域命令的凭证要求。

### E. 测试

- [ ] 网关变更对照[连接优先级](../../packages/core/tests/config-priority.test.ts)、[地址分类](../../packages/core/tests/model-gateway.test.ts)和 [Profile 与自动建 Key](../../packages/runtime/tests/auth-profile-fallback.test.ts)。按影响范围检查旧公共、trial、Workspace、Token Plan 及代理请求的目标、空间头和重试次数。
- [ ] 区分旧选址参数和资源 ID 的冲突。dry-run 只验证计划。线上写入须核对实际请求头，按返回 ID 回读资源归属，清理并回查本轮测试资源。
- [ ] `packages/commands/tests/e2e/auth.e2e.test.ts` 增加新方式的 happy / failure 路径；浏览器回调契约在 `packages/commands/tests/login-console.test.ts` 覆盖
- [ ] e2e harness 与产品入口对齐解析 `BAILIAN_PRE`（`harness/identity.ts` 的 `E2E_HARNESS_CLI_OPTIONS`，subprocess 与 in-process 两条路径共用）；预发用例不得只在单测注入 `deps.settings.preControlPlane` 而绕过 harness 验证
- [ ] mask token 的输出格式不变(避免泄漏)
- [ ] 如调整 resolver 优先级，补 core/runtime 单测覆盖对应凭证链；AK/SK 为 flag > 百炼 env > file > 阿里云 env，并验证不跨来源拼接

## 完成后自查

本仓库同时存在 `bl`(packages/cli) 与 `kscli`(packages/kscli) 两个入口,二者共享 core/runtime 鉴权链路,但暴露的命令不同。如果改动会影响两个入口共用的命令或错误提示,再分别验证它们各自实际暴露的路径;不要假设 `kscli` 也有 `bl auth *` 命令。

```sh
# 各种凭证组合
unset DASHSCOPE_API_KEY ALIBABA_CLOUD_ACCESS_KEY_ID ALIBABA_CLOUD_ACCESS_KEY_SECRET
HOME=/tmp/empty pnpm -F bailian-cli exec tsx src/main.ts auth status

# flag 注入(凭证域 flag 只在对应业务命令可见,auth status 不接收)
pnpm -F bailian-cli exec tsx src/main.ts text chat --message hi --api-key sk-xxx --base-url https://ws-example.cn-beijing.maas.aliyuncs.com --dry-run
pnpm -F bailian-cli exec tsx src/main.ts token-plan list-seats --access-key-id ak-xxx --access-key-secret sec-xxx --dry-run
pnpm -F bailian-cli exec tsx src/main.ts auth login --open-api --access-key-id ak-xxx --access-key-secret sec-xxx --dry-run

# env 注入
DASHSCOPE_API_KEY=sk-xxx DASHSCOPE_BASE_URL=https://ws-example.cn-beijing.maas.aliyuncs.com pnpm -F bailian-cli exec tsx src/main.ts auth status
ALIBABA_CLOUD_ACCESS_KEY_ID=ak-xxx ALIBABA_CLOUD_ACCESS_KEY_SECRET=sec-xxx pnpm -F bailian-cli exec tsx src/main.ts auth status
```

Console 登录/网关相关改动:

```sh
pnpm -F bailian-cli exec tsx src/main.ts auth login --console
pnpm -F bailian-cli exec tsx src/main.ts usage stats --dry-run --output json --workspace-id ws-xxx
```

注意:`usage stats --dry-run` 仍会先校验 workspace,必须传入 `--workspace-id`(或 `BAILIAN_WORKSPACE_ID` / config `workspace_id`)。

## 常见漏点

- ✗ 加了新 token 来源但忘了改 resolver 优先级,实际不生效
- ✗ `ConfigFile` / `Settings` 加字段但 `parseConfigFile` 或 `buildSettings` 没读
- ✗ `auth login` 写成功但 `auth status` 不识别(两边走的 storage path 不一致)
- ✗ token mask 显示完整 token,日志泄漏
- ✗ `auth: "console"` 命令误用 `apiKey` 域,config 只有 API key 时会把 `sk-...` 发到网关
- ✗ 新增 core resolver hint 时写死产品命令,导致 `kscli` 等入口提示错误
- ✗ Windows 上用 `cmd /c start` 打开带 `&` 的 URL 时没把整段目标括起来，浏览器会丢失后续参数。打开参数走 `packages/commands/src/commands/shared/local-server.ts` 的 `buildOpenInvocation`（dsh 插件里有一份同步实现）
