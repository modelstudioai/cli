# CLI 体检诊断

## 触发条件

- 新增 / 修改 / 删除 `bl doctor` 或其子命令的检查项
- 改报告字段（`findings[].id` / `status` / `reasonCode` / `headline` / `evidence` / `structured` / `subchecks`）
- 改文本渲染、退出码或 completion / unverified 口径
- 给账号探针换证据源或收紧「不能据此推断」边界

用户面命令与参数以 [skills/bailian-cli/references/commands/doctor.md](../../skills/bailian-cli/references/commands/doctor.md) 为准，不要在本清单里复述 flag 表。

## 入口边界（改前先对齐）

| 入口                | 负责什么                                                          | 不要做成什么                                      |
| ------------------- | ----------------------------------------------------------------- | ------------------------------------------------- |
| `bl doctor`         | 离线本机：`path`…`identity`、`agent`（技能）、`agent.mcp`（注册） | 不联网核验凭证；不测 MCP 连通                     |
| `bl doctor auth`    | 按需在线核验 api-key / console；openapi 本地状态                  | 不用模型成功推断控制台/OpenAPI；不为探针 mint STS |
| `bl doctor agent`   | 离线分列：`agent.links` 技能软链、`agent.mcp` 托管 MCP 注册       | 不启动宿主、不 `skill init`、不打开 MCP 会话      |
| `bl doctor account` | 按字段只读查账号证据                                              | 不修复、不开通；一项失败不遮蔽其它字段            |
| `bl doctor ask`     | 按问题做诊断                                                      | 不改成裸 `bl doctor` 的默认行为                   |
| `bl doctor export`  | 导出诊断报告                                                      | —                                                 |

裸 `bl doctor` 直接执行离线本机体检；子命令列表通过 `bl doctor --help` 展示。

未交付入口（`doctor error` / `model` / `endpoint`）不要注册占位路由，也不要在文案里引导用户去跑。

暂缓字段：`doctor account` 当前不输出余额（`account.funds`）与欠费（`account.repayment`），也不调用 BSS `QueryAccountBalance` / `QueryBillOverview`。RAM 侧暂不能使用 `bss:DescribeAcccount` / `bss:DescribeBillList`；重新接入前不要恢复这两行或占位行。

## 必查清单

### A. 报告契约

- [ ] 所有 doctor 命令共用 `packages/core/src/doctor/types.ts` 的 `DoctorReport`（`schemaVersion` / `command` / `findings` / `summary.counts`）；体检探针内部仍产出 `DoctorCheckResult`，经 `buildDoctorReport` 写入同一信封
- [ ] 稳定 `findings[].id`（如 `account.team_plan`、`agent.mcp`）；脚本只认 `id` / `status` / `reasonCode` / `structured`，不解析图标或译文
- [ ] `pass` / `warn` / `fail` 的 `reasonCode` 为 `null`；`unknown` 必须带 `reasonCode`（`not_run` / `not_applicable` / `no_permission` / `timeout` / `no_data` / `unverified` / `inconclusive`）；`subchecks` 仍用 `reason`
- [ ] 缺数不补零；传输失败不推断凭证无效；服务端错误原文透传（见 [error-hint-change.md](error-hint-change.md)）
- [ ] 有顶层 `fail` 才退出 `1`，否则 `0`；`exit 0` ≠ 全部通过
- [ ] 用户可见文案同时提供 `en-US` / `zh-CN`；证据与测试不得带凭证、签名、会话内容
- [ ] 建议操作携带 `suggestionRisk`（`read` / `write-user-exec`），生产端、报告转换与 `Finding.nextSteps` 全程保留；登录、安装、开通、授权、重连等操作不得标成只读

### B. 实现落点

- [ ] 实现放 `packages/commands/src/commands/doctor/`；从 `packages/commands/src/index.ts` 导出
- [ ] 产品路径登记在 `packages/cli/src/commands.ts`；路由 / help 变更后跑 `pnpm run sync:skill-assets`（见 [command-add-remove.md](command-add-remove.md)）
- [ ] 跨鉴权域用 runtime 注入的 `client`；Console token 不当作 OpenAPI 凭证
- [ ] 账号字段证据与边界以 `packages/commands/src/commands/doctor/account.ts` 为准，改探针时同步测例，勿在本清单维护长证据表
- [ ] 优先复用已有只读 API / 解析函数；限制分页与超时；不能取全量时标明「本页 / 抽样」

### C. Agent：技能与 MCP 必须分列

- [ ] 技能软链：`agent`（裸 doctor）/ `agent.links`（`doctor agent`）；修复只提 `skill init`
- [ ] 托管 MCP 注册：顶层 `agent.mcp`（读 `mcp-registrations.json` ↔ 宿主配置，同源 `mcp list`）；失效修复提 `mcp list` / `mcp connect`
- [ ] 不要把 MCP 摘要塞进技能行的 headline / suggestion，避免断链 fail 挂着 `skill init` 却夹带 MCP 文案
- [ ] `mcp_connectivity` 可保持 `not_run`，但 detail 必须写明在线核验命令（`mcp tools --server <code>` / `mcp list`），不要只写「离线不测」

### D. Auth / OpenAPI

- [ ] api-key / console 成功文案用能力证明（如「模型目录可读」「控制台会话有效」），避免「已接受」
- [ ] `auth.openapi`：无约定零副作用探针前不要假装 pass；OAuth 托管且无静态 AK/SK 用 `not_applicable`，勿做成「你没配好」的 `not_run` 缺口
- [ ] doctor 不为探测去 mint / 刷新 STS
  - enforced in code: both online entries (`bl doctor account`, `bl doctor auth`) declare `readOnlyCredentials: true`, so the runtime installs a `cachedOnly` provider (static AK/SK or an already-cached OAuth STS only; no refresh, no exchange, no config write) in every auth domain the command can use, and injects no account-attribution sources (`openApiAccountSources` / `consoleAccountSources`) because attribution signs a identity lookup and caches the uid into the Profile
  - Console commands with `readOnlyCredentials` additionally disable lazy token exchange in `consoleDependencies`; a rejected cached token must fail locally without a token-generation request or config write
  - under `BAILIAN_PRE` the control plane never borrows the model Profile's Console / OpenAPI / OAuth credentials. When the pre Profile itself cannot be read the runtime hands over no control sources and injects no Console client, and `buildDoctorLocalContext` reports that plane as **empty** — crediting the model Profile there would claim a production session the run does not hold. For `doctor account`, an unavailable optional pre control plane also removes an inherited production workspace unless `--workspace-id` is explicit; a readable pre workspace is still adopted
  - doctor-family commands remain available when the selected pre config is corrupted or its `control_environment` does not match; bare `doctor` reports the config as `fail`, while ordinary commands still reject it with a usage error. Doctor recovery must use the typed `ConfigEnvironmentMismatchError` and `configEnvironmentMatches`, never message matching or another environment's config as fallback
  - `credentials.console` answers _what this run holds_, never _what a probe proved_: `resolved` only for a session actually held (static token, or an OAuth `consoleTokens` cache hit found by peeking). An AK/SK that could mint one, or an OAuth profile that merely claims Console, is not a session. Both online entries pass the peek result, so `--type` cannot make the envelope disagree with the rows; the offline entries (`doctor`, `doctor agent`) have no session question and keep the local reading. A held session whose response cannot be interpreted stays `resolved` while the row is `unknown`
  - the Console probe proves a session by reading back a workspace **page**: `unwrapConsoleResponse` alone only says the envelope was healthy, so a success-shaped body carrying no `list` is `unknown` / inconclusive, never 「控制台会话有效」 (same standard as `readAccountWorkspace`)
  - an absent `loginInfo.aliyun.parentUid` is not evidence of a main account: the relation stays unverified (`is_main_account: null`, `parent_uid_masked: null`) instead of being coerced to the current uid; when the account is not frozen the identity row is `unknown` / `inconclusive`, while a frozen account remains `warn`
  - an operation-deny code (`UnauthorizedOperation`, `AccessDenied.Unauthorized`) is a permission denial, not a dead credential — it must not reach the auth list, which is matched first and would turn one ACL refusal into `fail` and exit 1
  - reports persist to `~/.bailian/doctor/last-report.json`, so structured evidence keeps masked values only (`uid_masked` / `parent_uid_masked`), and a base URL contributes its origin, never userinfo or query
  - `errorText` keeps `request_id`; `sanitizeTerminalText` strips control characters from text we did not author (the JSON contract keeps the original string)

### E. 测试

- [ ] 按 [cli-e2e-tests.md](cli-e2e-tests.md) / [test-isolation.md](test-isolation.md) 用隔离 HOME；覆盖成功与拒绝（或空数据 / 超时）至少各一条相关路径
- [ ] 核对同一结果的中文、英文、JSON 与退出码；展示层单测不能代替鉴权或服务端验收
- [ ] 定向跑下方命令，不默认全仓测试

## 完成后自查

```sh
pnpm --filter bailian-cli-commands exec vp test tests/doctor-account-evidence.test.ts tests/doctor-account-display.test.ts tests/doctor-mcp-registration.test.ts tests/e2e/doctor.e2e.test.ts
pnpm --filter bailian-cli-core exec vp test tests/doctor-report.test.ts
pnpm --filter bailian-cli exec vp test tests/e2e/registry.smoke.e2e.test.ts
```

涉及命令描述 / notes 变更时再跑 `pnpm run sync:skill-assets`。

## 常见漏点

- 把 MCP 注册并进 `agent.links`，修复只写了 `skill init`
- 绿色技能行或绿色 `agent` 暗示 MCP 已连通
- 用 STS GetCallerIdentity 做账号 identity；或把 loginInfo 当成 BSS 余额证据
- `team_plan` 未过滤 `StatusList=NORMAL`，把缺余量字段的 `RELEASE` 席位打成 inconclusive
- 新增 `unknown` 子项却用 `not_run` 表示「故意不做」，应考虑 `not_applicable`
- 只改了渲染文案，忘了 JSON `structured` / e2e 固定 ID 顺序（裸 doctor 含 `agent.mcp`）
