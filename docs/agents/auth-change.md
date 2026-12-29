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
- 安装 OSS Skill 并检查包声明的 MCP 时，`requiresApiKey` 返回 `"optional"`，由 runtime 注入已配置的 API Key。无 MCP 依赖的包可匿名安装。缺少 Key 或配对地址时默认安装 OSS 包并报告跳过 MCP，仅在包声明依赖且显式开启时返回鉴权错误。指定 `--with-mcp false` 可跳过依赖检查。

### 服务端能力与网关

**模型命令声明 `auth: "apiKey"`，用 `ctx.client` 发请求。** 新接入优先使用 Workspace 专属地址（`https://{workspace_id}.{region}.maas.aliyuncs.com`）。旧公共地址按原配置使用，trial 只做缺省兜底。登录能列出模型，不代表能调用所有业务接口。各网关开放的接口会变化，CLI 不按域名、地域或 Key 前缀预判业务能力。

**保留 trial 是为了兼容旧脚本。** 强制补地址会中断只保存了 Key 的脚本。接口失败后自动换网关又可能把凭证发给另一个服务，或重复提交任务。因此只在发请求前选一次地址，服务端拒绝后原样返回错误，不换网关、地域或 Profile 重发。

#### 一次模型请求如何选址

| 用户输入或已保存的配置     | CLI 的行为                                                                                                     | 原因                                                       |
| -------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 登录或临时传入普通 Key     | `--api-key` 配 `--base-url`。环境变量 `DASHSCOPE_API_KEY` 配 `DASHSCOPE_BASE_URL`。缺同来源地址就提示补齐      | 避免把新 Key 发给旧 Profile 的地址或代理                   |
| 已保存 Key，指定或存有地址 | `--base-url` > `DASHSCOPE_BASE_URL` > Profile `base_url`。只覆盖地址时可复用已存 Key，已有旧公共地址照用       | 保留用户指定的代理、旧脚本和临时覆盖，不静默迁移           |
| 已保存普通 Key，缺地址     | 先用该 Key 已验证的专属端点或绑定空间。两者都没有才用 `https://trial.{region}.maas.aliyuncs.com`               | 保留存量用户的首次调用能力，已有 Key 无需再查 Console      |
| 订阅 Key（`sk-sp-`）       | 可省略地址，走 Token Plan 专用规则。注入订阅 Key 时不借用低优先级的普通地址                                    | 普通 Key 的配对要求不能做成全局必填                        |
| Key 和地址均未配置         | 符合[自动建 Key 条件](#console-token-签发与刷新)时按指定空间或唯一默认空间创建，核对后一起保存 Key、地址和绑定 | 防止为错误空间建 Key。只有地址时提示缺 Key，不自动补另一半 |

先按[Profile 选择规则](config-profile-change.md#2-保持选择语义)确定文件来源。显式 `--config` 锁定 Profile，隐式激活的 Profile 才可能按命令能力清单改用 `default` 的模型连接。随后按 `--api-key` > `DASHSCOPE_API_KEY` > 文件 `api_key` 选择 Key。

- **连接解析**由 [resolver.ts](../../packages/core/src/auth/resolver.ts) 的 `resolveApiKey` 和 `resolveModelBaseUrlState` 负责。[model-gateway.ts](../../packages/core/src/config/model-gateway.ts) 归一化 HTTP(S) origin、构造缺省地址。缺省地域依次参考 Key 绑定、命令的 `modelRegion`、当前 OAuth 或 Profile 的控制台地域和站点，最终默认北京。不得用地域提示改写已有地址。
- **校验边界**由 [authStage](../../packages/runtime/src/middleware.ts) 统一处理。模型请求校验凭证、地址、资源归属及本地参数。无效地址不能当作缺省值换成 trial，也不能阻断独立的 Console、OpenAPI、配置修复或离线操作。服务端错误按[错误处理规范](error-hint-change.md)透传。

#### 空间 ID 的三种用途

同一 Profile 的模型 Key、OAuth 和 AK/SK 可能属于不同账号。把控制台空间拼进已有 Key 的地址，会让切换管理空间的动作同时改变模型请求的去向。

| 用途              | 维护规则                                                                                                                                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 模型选址          | 用 `--base-url`。只在历史命令保留 [WORKSPACE_FLAG](../../packages/commands/src/commands/shared/workspace.ts)。[解析器](../../packages/runtime/src/args.ts) 提示废弃并丢弃值，即使冲突也不参与校验或建 Key。新命令不要添加这个兼容参数                  |
| 模型资源归属      | 用 `ctx.client.modelWorkspaceId`。知识库进度等确实需要资源 ID 时保留 `RESOURCE_WORKSPACE_FLAG` 和冲突校验，普通调用不为展示 ID 强制补空间                                                                                                              |
| Console / OpenAPI | 同一 Profile 的 Console 与 AK/SK 共用控制面地域和空间。Console 读取 `settings.workspaceId`，OpenAPI 按接口声明业务参数。保留 `BAILIAN_WORKSPACE_ID` 和 Profile `workspace_id` 的控制面用途，包括首次自动建 Key 选空间。它们不得改变已有 Key 的模型地址 |

**保存 Base URL 的原因**是专属端点的域名前缀可能与实际空间 ID 不同，代理地址也无法靠空间和地域还原。core 优先使用与当前端点匹配的 `_model_key_origin` 绑定，同地域的旧公共或 trial 也可沿用该绑定。业务代码不要拆域名，尤其不能把 `trial`、`token-plan` 当成空间 ID。

例如，控制台选中空间 B，已保存 Key 的专属地址指向空间 A。对话仍发往 A，Console 查询可按 B 过滤。此时 `text chat --workspace-id B` 提示废弃并忽略 B，`knowledge init --workspace-id B` 则因资源空间与 A 冲突而报错。

#### 接入新业务时检查

- [ ] 上传策略、提交、轮询和回读沿用同一模型连接。Managed Agent SDK 在内存中同时接收 CLI 解析的 Key 和地址，项目 YAML 与项目环境变量不得再次选址。
- [ ] 特殊路由集中在 core。同步 Batch 由 [Client.batchChatUrl()](../../packages/core/src/client/client.ts) 处理，`--base-url` 优先，国际和 Token Plan 沿用当前入口，国内默认走 Batch 专用地址。自定义模型导入由 [endpoints.ts](../../packages/core/src/client/endpoints.ts) 适配旧网关路径。Prime 沿用当前模型连接。
- [ ] 不从域名、绑定或控制台空间自动添加 `X-DashScope-WorkSpace`。文本微调建单已忽略旧选址参数。`finetune params`、预置数据集和 OPD 等有显式空间头契约的接口，仅按用户显式传入的业务参数发送。
- [ ] 区分公开来源与云端管理。OSS Skill 安装和可选 MCP 依赖按上方来源规则处理。MCP 管理沿用模型地址，`mcp tools`、`mcp call` 显式指定可信 `--url` 后由该地址接收 Key，无需额外配对 Base URL，也不得自动建 Key。`mcp disconnect` 可离线执行。

### 可选 console 副凭证

`auth: "apiKey"` 的命令可用 `optionalConsole: true` 声明 best-effort console 副凭证(例:`cmodel import` 提交前用 console 目录预检基础模型)。runtime 在注入 apiCred 后尽力 `resolveConsole`;解析失败静默跳过,**不得**让 apiKey 主流程失败。此类命令的 help 会额外展示 console 域 flag(`--console-region` / `--console-site` / `--console-switch-agent`),命令捕获 `client.console` 的 AUTH 错误后降级并 warning。纯 console 请求仍必须声明 `auth: "console"`。

### 一次命令内的凭证与工作空间

- `authStage` 对必需和可选 Console 共用 `consoleDependencies`，按选定的控制面 Profile 确定站点、地域、凭证来源及续期方式。预发配置不可用时不回退到线上 Console。入口只做本地解析，真正发请求时才获取所需凭证。
- `commandCredential` 仅用于同一次命令、同一目标的凭证准备。并发调用共享一次尝试，最终失败后串行探测和批量处理复用原错误，不重新开始重试。下一条命令可按冷却规则重试。成功后仍由凭证提供方检查有效期。不得缓存业务响应、单条业务错误或 UID 查询结果来决定是否重试。
- 需要按空间切换 Console 身份的命令统一使用 `defineWorkspaceConsoleCommand`。非预览执行先检查适用地域，再解析空间，轮询和后续请求复用派生 Client。单纯用工作空间 ID 过滤数据的接口（例如 `usage stats`）不走身份切换。`workspace list` 也不依赖此步骤，避免重复查询。

### 多凭证并存

`~/.bailian/config.json` 可同时保存 `api_key`、`access_token` 与 `access_key_*`。登录任一种方式不得删除另一种:

- `bl auth login --api-key ...` 对普通 Key 条件必填 `--base-url`，只校验该地址。`sk-sp-` 可省略地址，保留 Token Plan 候选校验。`*.maas.aliyuncs.com` 使用 `/compatible-mode/v1/models`，其他地址使用 `/api/v1/models?page_no=1&page_size=1`。成功后原子保存 Key 与地址，失败不写入、不激活 Profile。
- 未显式传 `--config` 时，`sk-sp-*` 自动写入并激活 `token-plan`；普通 `sk-*` / `sk-ws-*` 仅在当前为 `token-plan` 时改写并激活 `default`，否则保留当前 Profile；其他格式不自动切换。显式 `--config` 始终优先。`sk-sp-*` 无论写入哪个 Profile 都会携带 Token Plan 的预设默认模型，并在保留已有项的基础上补齐 `api_key_capabilities`，不自动删除任何已有能力。登录仍不得删除其他鉴权域的凭证
- `bl auth login --console` 更新 `access_token` 以及回调携带的 console 作用域字段；浏览器只负责回传 Console 登录态。兼容旧回调中携带的普通 Key。缺 Key 的推理命令通过 core 的 `ensureModelApiKey` 按需创建，不由浏览器建 Key，也不创建或配置 Token Plan
- 线上 `bl auth login --open-api` **不带** AK/SK：打开控制台 `/aksk-guide` 浏览器引导（不等浏览器回传、不启本地 callback；SecretKey 不会经页面回传）。URL 与粘贴命令必须在等待打开器之前打印（顺序规则与 `login-console.ts`「先注册回调再打开」一致），并且这条等待**由引导自己选择上限**：`openInBrowser(url, { timeoutMs: 5000 })`——Linux `xdg-open` 在部分桌面会挂到浏览器退出，不设上限就会占住终端、用户无法粘贴后续命令。被上限杀掉归类为「未确认」（`isOpenPathTimeout`），文案不得说成失败，也不得宣称「已打开」；结果文案不得与警告重复同一句「请手动打开上方地址」；exit 仍为 0。支持 `--no-browser` 只打印 URL，以及 `--console-site` 选择国内/国际站。粘贴命令**无条件回显**引导页实际使用的 `--console-site`（含显式 `domestic`）与按 `recoveryConfigName` 解析出的 `--config`，使粘贴回来等价于「引导页站点 + 目标 Profile」
- `shared/local-server.ts` 的 `openPath` / `openInBrowser`：**等待上限是 opt-in，默认不设 `timeout`**。这条是硬约束，不要改成全局默认——`config/ui.ts` 的 `/api/agent/open`、`/api/asset/open` 把 reject 映射成 HTTP 400，`config ui` 启动与 `login-console.ts` 把 reject 说成「无法打开默认浏览器」；给它们加默认上限会把「已经打开但慢」误报成失败。要上限的调用方显式传 `timeoutMs`，并**必须**用 `isOpenPathTimeout(error)` 分支出「未确认」。上限生效靠的是到点 `SIGTERM` 杀掉子进程：`child.unref()` 单独不够，`execFile` 的 stdout/stderr 管道句柄仍会 ref 住事件循环（实测仍等满）
- 线上 AK/SK 登录按所选站点签名调用 GetCallerIdentity，验证通过后保存凭据和地域，不覆盖独立的 Console Token。预发没有独立 STS 地址，保留预发控制面校验，禁止转发至线上。
- **命令自有 flag 与 `settings` 的同名字段**：`create-cli.ts` 只把全局 flag 与凭证域 flag（`GLOBAL_FLAGS` + `credentialFlagDefs(cmd)`）放进 `sources`，命令 `flags` map 里声明的键只进 `ctx.flags`。因此 `auth: "none"` 这类命令里，`settings.<field>` **读不到用户传的 flag**，而 `validate()` 收到的是 `ctx.flags`——于是出现「校验放行、执行时静默忽略」的窗口。凡是 run 里要用到命令自有 flag，必须显式 `flags.X || settings.X`，不得只读 `settings.X`；新增这类 flag 时补一条「flag 与 Profile 默认值不一致时以 flag 为准」的用例（`tests/auth-login-openapi-site.test.ts` 是模板）。`--dry-run` 提前 return 的分支不会覆盖这类缺陷，不能作为「flag 生效」的证据
- `auth status` 未配置 OpenAPI 时提示：先 `auth login --open-api` 按引导获取 AccessKey；若已有则用 `--access-key-id` / `--access-key-secret` 直接配置。缺凭证的 AUTH hint 同样指向 `auth login --open-api`，并保留成对 flag / env 说明
- `bl auth logout --console` 只清 `access_token`
- `bl auth logout --open-api` 只清 `access_key_id` / `access_key_secret` / `security_token`
- `bl auth logout` 清 `api_key` + `base_url` + `access_token` + `access_key_*`

解析分工:

- 模型连接解析、来源优先级和空间参数见[服务端能力与网关](#服务端能力与网关)。Profile 能力清单和告警格式见 [config-profile-change.md](config-profile-change.md)。
- 显式 `auth login --config <name>` 成功后激活目标 Profile。未指定时遵循上文登录规则，失败和 dry-run 不切换。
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
- 线上登录的正式 IAM 应用 ID 与授权/换票端点已按站点内置（`aliyun-config.ts`：国内 `ALIYUN_CLI_CLIENT_ID` + signin.aliyun.com/oauth.aliyun.com，国际 `INTL_ALIYUN_CLI_CLIENT_ID` + signin.alibabacloud.com/oauth.alibabacloud.com），首次登录零端点参数即可走通；`--client-id` / `--authorization-url` 等为可选覆盖，端点优先级维持显式参数 > Profile > 按站点内置默认；已存 Profile 仅同 site 复用。`--console-region` 只决定写入 config.json 的 `console_region` 与控制台路由（REGION_GATEWAYS 四组合齐全），缺省按 site 推导（domestic→cn-beijing，international→ap-southeast-1），显式值自由覆盖、不做 site×region 配对拒绝；OAuth 前三跳（signin/token/exchange）端点仅由 site 决定。预发模式由 `bl` 入口解析 `BAILIAN_PRE` 后传入 core/runtime，使用独立配置路径和按 site 分组的端点常量（`control-plane.ts` 的 `PRE_DOMESTIC_GROUP` / `PRE_INTL_GROUP`），不读线上控制面凭据、不隐式回退、不改 hosts/代理。国际预发 IAM 应用已获批（client ID 内置 `PRE_INTL_ALIYUN_CLI_CLIENT_ID`），六端点已于 2026-11-30 全部确认填入 `PRE_INTL_GROUP`（两个 OpenAPI host 由服务端确认；OpenAPI 域名是 region 模板 `modelstudio.{region_id}.aliyuncs.com` / `bailiancontrol.{region_id}.aliyuncs.com`，不区分站点，只有控制台路由区分站点，`resolvePreOpenApiHost` 须同时接受线上区域域名与预发域名）。`intlPreEndpointsConfirmed()` 闸门保留：任一常量回退 undefined 时 live 抛 `unconfirmedIntlPreError()` 双语阻断、dry-run 计入 missing，零网络零写盘；**禁止猜测域名**，新端点仅服务端确认后填入。`BAILIAN_PRE_CONSOLE_ORIGIN/GATEWAY` 在 env 解析期只校验值属于某个已确认站点组，site×value 一致性由命令期 `requirePreEndpoint` 校验。国际 IAM 应用预发与线上均已获批，两段式共用同一 client ID（内置 `INTL_ALIYUN_CLI_CLIENT_ID`，`PRE_INTL_ALIYUN_CLI_CLIENT_ID` 是其别名），`international × online` 已放开并自动使用国际线上端点。Console 浏览器登录与 Bearer 网关须分别确认后显式配置。`BAILIAN_PRE` 下**不再做入口命令黑名单拦截**（已移除 `unsupportedPreGroups` / `hasUnverifiedPreControlPlaneRoute`）；改为按固定规则改写 host。**两套规则分开**：（1）Console/OpenAPI 预发端点遵守「禁止猜测域名、仅服务端确认后填入」（`intlPreEndpointsConfirmed` / `resolvePreOpenApiHost`）；（2）公共 DashScope / Batch / workspace MaaS 映射为 `pre-dashscope.aliyuncs.com`（intl/us 与国内共用）、`pre-batch.dashscope.aliyuncs.com`、`{ws}.{region}.pre-maas`，未就绪时原样暴露 DNS/4xx/5xx，不做逐业务忽略或回线上。改写收口在 `control-plane.ts`；endpoint builders 仍拼线上 host。apiKey 命令故意不带 `sources.preControlPlane`（继续用线上 Profile），靠 `settings.preControlPlane` + Client（含 `baseUrl` getter / `exportApiCredential` / `requestJson` / `mcp` / `connectBailianMcp`）统一改写。RL/OPD 沙箱内 SDK 只收 token、自持线上管理面网关，预发下不另拦，请求仍可能打到线上。`kscli` 不受该产品入口开关影响。
- `aliyun_oauth` 仅保存端点、client_id/scope、会话引用、域激活状态及到期元数据；OAuth AT 不覆盖旧的 Console `access_token`。凭据存于配置目录下独立的 `oauth/<session_ref>.json` 明文文件，绑定会话引用，不写入主配置。Unix 校验目录 `0700` 和文件 `0600` 及所有者，Windows 校验私有 ACL；拒绝非普通文件及链接，使用同目录唯一临时文件、fsync 和原子替换。旧加密会话不迁移，需要重新登录。
- 同一个异步 OpenAPI provider 负责 OAuth AT/RT→STS，Console 换票与 OpenAPI 签名前复用。优先级保持 flag > 百炼 env > 所选 file（静态或 OAuth）> 阿里云 env；临时来源不落盘。`describe/stored` 只读元数据，不读取凭据文件；静态 dry-run 不调用 OAuth，框架更新/遥测仍遵循原设置。
- `/v1/exchange` 接受完整的 PascalCase 或 camelCase STS 字段，不跨两套字段拼接。两种格式均校验非空字符串凭据及未来到期时间，不输出原始响应体。
- RT 刷新开始前保存 pending 状态；新 RT 必须安全持久化后才能继续 STS/业务请求。刷新结果不确定时不重放旧 RT；没有返回新 RT 时保留旧值。会话锁跨进程协调，配置写入使用文件锁、唯一临时文件与原子替换。
- 会话文件绑定端点/client/scope/**site** 指纹（`oauthConfigurationFingerprint` 含 `console_site ?? "domestic"`），公开元数据被改动时须重新登录，不能把旧 RT 发往新端点；存量 beta 会话因指纹加入 site 一次性失效需重登（CHANGELOG 已注明）。同一 OAuth 会话在相同 gateway、region、site 下复用一个 Console Token。`switchAgent` 仅选择本次请求的业务空间，兑换锁、冷却和失效记录也跨空间共享。旧缓存中存在多个不同 Token 时重新兑换一次，成功后只保存新 Token。
- `workspace init` 声明 `auth: "openapi"` 和高风险计费操作，执行需 `--yes`，`--dry-run` 可离线预览。Zelda 调用和 BailianControl 签名请求共用 `ctx.client`，绑定同一组 OpenAPI 凭证。执行前先校验 BailianControl 路由，OAuth 配置缺少 `bailiancontrol_host` 时在任何写操作前退出。显式 AK/SK 可带 STS Token。绑定 OpenAPI 身份的调用保留已有的独立 Console 登录。当前没有 Console 登录时，使用已保存的 OpenAPI 凭据成功换票后保存 Token，OAuth 在安全存储写入成功后恢复 Console 登录。显式传入的临时凭据不落盘。高风险 OpenAPI 命令禁止仅传 `--security-token` 时回退到其他凭证。兑换 Console Token 时需要可写的配置目录。纯 Console Gateway 命令仍声明 `auth: "console"`。`auth generate-access-token` 也复用所选 OpenAPI 凭据，不再要求手工重复输入已登录的凭据。
- 完整退出或 `--aliyun` 撤销 RT 并删除安全缓存；部分 `--console`/`--open-api` 仅停用对应域。删除有 OAuth 会话的 Profile 前必须先退出 OAuth，避免遗留无法撤销的安全缓存。重新登录替换本地引用，不把本地替换描述为服务端旧授权已撤销。

### Console token 签发与刷新

OAuth 和 AK/SK 登录分别验证自己的凭证，获取 Console Token 可以等到首次需要它时再做。两种来源共用 Console 服务，换票可能使先前缓存的会话失效。为避免重复写入，收到会话拒绝时不自动重放业务请求。排查时先看本次换票来源和 Profile，再用只读查询验证续期。

- `packages/core/src/client/console-session.ts` 集中管理 Console 凭证、换票、重试、并发协调及落盘；`Client.console()` 委托给该内部模块，对外调用方式不变。
- `resolveCLIAccessTokenTarget()` 使用控制台地域，未设置时按控制台站点取默认值。Console 和 AK/SK 在同一 Profile 共用地域和空间。模型地址不参与控制面地域选择。
- 登录 OAuth 时保留可用的独立 Console Token、目标和 UID。登录 Console 时保留 OAuth 的可用状态。业务请求和建 Key 优先使用可用的 Console Token。`auth status` 只读取当前状态。缺失、过期或已被拒绝时使用同一套兑换规则。保留显式凭据的优先级，在当前 Profile 内优先使用可用的 OAuth，OAuth 不可用时再用静态 AK/SK。无需匹配旧 Token 的签发账号，也不要求用户确认。需要指定账号时请显式选择 Profile。
- [自动建普通 Key](../../packages/core/src/auth/model-api-key.ts) 限于支持该流程的 `bl` 内置命令。当前实现仅在北京或新加坡，所选 Profile 没有模型连接、没有临时连接覆盖且有可复用的 Console Token、OAuth 或持久化静态 AK/SK 时尝试。临时 AK/SK 或独立 STS 不用于自动建 Key。可选 Key、本地操作、扩展包、预发、dry-run、Token Plan 和 MCP 自定义接收地址均不触发创建。
- Console 登录回调仅在同时返回 API Key 和 Base URL 时保存模型配置。缺少其中一项时保存会话并提示，原有模型配置保持不变。
- 工作空间列表按 `total` 翻页。建 Key 按目标空间的 `tenantId` 选择身份，校验服务返回的专属地址和地域。所有入口在建 Key 前都要求专属地址有效。
- 自动建 Key 时只为本次创建设置 `switchAgent`，不改默认身份。校验目标空间及官方端点后，向 `createApiKey4AgentV4` 发送 `Data.reqDTO`，核对响应中的 `workspace_id` 后，将 `api_key`、`base_url` 及空间绑定记录一次写入，不覆盖控制台的 `workspace_id`。未指定空间时，仅自动建 Key 会查询唯一的默认空间（`defaultAgent === true`）。无匹配或多个匹配时提示指定空间，不创建 Key。
- 查询工作空间和创建 Key 时复用有效的 OAuth Console Token，仅切换空间不会触发重新兑换。自动续期或 UID 查询失败均不阻止保存 Key。单次命令开始后，若用户改动所选 Profile 的凭据或目标，停止本轮兑换或自动建 Key。等待锁、发出建 Key 请求和写回结果时均检查，避免使用另一个账号的 Key。自动建 Key 期间若用户手动配置了 Key，保留用户配置并停止本次调用。只有同一目标下由并发命令自动创建、来源记录与 Key 匹配时才复用。
- 同一 Client 共享在途换票。跨进程在同一把兑换锁内回读、按需签发和保存，只复用签名身份、目标作用域一致且未被拒绝或过期的 Token。显式 `--console-switch-agent` 不修改 Profile 默认值。同一套静态 AK/SK 并发更新默认 Token 时，代理换票独立完成，不复用或覆盖新签发的默认 Token。环境变量和 flag 提供的临时签名凭证换得的 Token 不落盘。
- OAuth 登录保存授权码兑换所得的会话，首次业务调用再按需获取 STS 和 Console Token。新 Token 在业务请求前保存。标准错误流提示兑换来源（OAuth、AK/SK、STS 或 Console Token），不打印凭证内容。OAuth 退出或切换导致保存中止时，停止本次命令，不提示已保存。账号 UID 依照遥测开关单独查询，失败不影响业务。收到结构化 `NotLogined`（包括 HTTP 401/403）时记录本次被拒的 Token，原请求不重放，下次命令再准备凭证。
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
  - `optionalConsole` 只做 best-effort 副注入;console 解析失败不得影响 apiKey 主流程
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
- [ ] 各 `skills/<skill>/references/commands/` 通过 `pnpm run sync:skill-assets` 重建

### E. 测试

- [ ] 模型网关变更覆盖 [地址分类](../../packages/core/tests/model-gateway.test.ts) 与 [Profile、绑定和自动建 Key](../../packages/runtime/tests/auth-profile-fallback.test.ts)。业务测试按改动范围覆盖旧公共、trial、Workspace、Token Plan 及自定义地址，检查最终目标、空间头和请求次数。服务端拒绝时确认未切网关。
- [ ] 改空间参数时对照旧选址参数冲突和真实资源 ID 冲突。涉及写入时，参数预检或 dry-run 仅证明请求计划。线上验证需核对实际请求头，按返回 ID 回读空间与资源归属，清理并回查本次创建的测试资源。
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
