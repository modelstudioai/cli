# Doctor 检查维护清单

## 范围

- `bl doctor`：本机 PATH、版本、兼容性、配置、凭证存在性、Agent 技能与托管 MCP 注册检查。
- `bl doctor agent`：按宿主检查技能链接和托管 MCP 注册。只读本地文件，不启动宿主或连接 MCP。
- `bl doctor auth`：以已有凭证做只读在线核验。缺失、过期、不可读和权限拒绝须分别报告。
- `bl doctor account`：按字段读取账号证据；单项失败不遮蔽其他字段。不得推断余额或欠费。
- `bl doctor ask` / `bl doctor export` 是已有入口，本次拆分不改其行为。
- 裸 `doctor` 的凭证存在性不等于服务端有效性，在线验证由显式子命令完成。

## `doctor ask` 工具面（白名单派生）

- 工具面 = `DOCTOR_TOOL_MANIFEST` 基线（`packages/core/src/doctor/tool-manifest.ts`，24 条，确定性菜单按工具 id 引用）+ 从运行中产品命令 map 派生的只读命令（`deriveDoctorToolManifest`）。`ctx.siblingCommands` 由 runtime 在 `create-cli.ts` 注入，`doctor/shared.ts` 把它交给 `createDoctorToolHost`；宿主未提供时回退到手写的 `DOCTOR_TOOL_COMMANDS`。
- 派生规则是**默认拒绝**：命令声明 `risk`（即需要 `--yes`）→ 排除；产品层 `[Deprecated]` 别名 → 排除；叶动词不在 `DOCTOR_READ_LEAF_VERBS` / `DOCTOR_READ_EXACT_LEAVES` → 排除；`test/watch/wait` 永不派生。只有显式两档例外可进入：
  - A 档 `DOCTOR_BILLABLE_TOOLS`：只读但每次调用产生模型/检索费用，仅放行 `usage analyze`、`billing analyze`、`knowledge search`；`text chat`、`image generate` 等一律不放行。
  - B 档 `DOCTOR_LOCAL_WRITE_TOOLS`：只写本地文件（export/download）的只读命令，默认放行。
- 派生工具 id 为点号路径（`billing.trend`），凭据域由命令 `auth` 映射：`console`→console，`none`→none，其余（apiKey/openapi）→apiKey。
- 规划器对自由问题按关键词追加菜单：费用类（费用/消费/金额/账单/cost/bill…）→ `billing.trend`（按 base-model Top10）+ `billing.overview`；用量类（用量/调用次数/token/usage…）→ `usage.models` + `usage.overview`。`billing.*`/`usage.*` 用 `start/end`（YYYY-MM-DD，按窗口时区换算），不要传 `startTime/endTime`。新增 label `cost`（费用与消费）。
- LLM 计划只能使用宿主 `list()` 返回的工具 id；`nextSteps` 的命令白名单同样来自该列表（再加 `auth login`、`monitor quota update`、`skill init`）。
- 契约测试：`packages/cli/tests/doctor-tool-allowlist.test.ts` 遍历真实 `bl` 命令 map，断言费用/用量命令可达、A/B 两档精确匹配、无写操作/凭证/任意调用/`risk` 命令泄漏；`packages/core/tests/doctor-tool-allowlist.test.ts` 覆盖分类器、派生与规划器菜单；`packages/runtime/tests/doctor-tool-host.test.ts` 覆盖宿主派生。新增只读命令无需登记即可被 agent 使用；新增需付费或只写本地文件的命令时更新对应档位。

## 报告契约

- 固定 `findings[].id`；机器消费方使用 `id`、`status`、`reasonCode`、`structured`，不要解析译文。
- `pass` / `warn` / `fail` 的 `reasonCode` 为 `null`；`unknown` 必须说明未判断原因。
- 仅顶层 `fail` 令命令退出码为 1；退出码 0 不代表每项已验证。
- 文本和 JSON 共用 `buildDoctorReport` 的结果。证据只保留脱敏值；用户文案提供中英文。

## 代码边界

- Doctor 实现放在 `packages/commands/src/commands/doctor/`，报告结构放在 `packages/core/src/doctor/`。
- 裸 `doctor` 和 `doctor agent` 只读本地文件，不发网络请求。
- `doctor auth/account` 只使用静态 AK/SK、已有 API Key 或有效缓存会话；不得刷新、换票、写配置、写遥测账号或自动开通服务。
- 缓存不存在与缓存读取失败分别报告；Console 可换票不等于已有 Console 会话。普通命令不传只读标记时保持原有鉴权路径。
- 建议命令只在 doctor 内格式化，不修改全局 `formatCommand`。
- 修改命令元数据后运行 `pnpm run sync:skill-assets`；修改测试前阅读 [测试维护规范](cli-e2e-tests.md)。

## 验证

运行 doctor 定向单测、在线与离线 E2E、只读鉴权测试和 CLI registry smoke，并检查 `git diff --check` 与 `vp check`。报告原有普通命令定向测试的结果；说明当前平台与未覆盖的其他平台。
