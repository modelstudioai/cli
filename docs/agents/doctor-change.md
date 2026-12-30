# Doctor 检查维护清单

## 范围

- `bl doctor`：本机 PATH、版本、兼容性、配置、凭证存在性、Agent 技能与托管 MCP 注册检查。
- `bl doctor agent`：按宿主检查技能链接和托管 MCP 注册。只读本地文件，不启动宿主或连接 MCP。
- `bl doctor auth`：以已有凭证做只读在线核验。缺失、过期、不可读和权限拒绝须分别报告。
- `bl doctor account`：按字段读取账号证据；单项失败不遮蔽其他字段。不得推断余额或欠费。
- `bl doctor ask` / `bl doctor export` 是已有入口，本次拆分不改其行为。
- 裸 `doctor` 的凭证存在性不等于服务端有效性，在线验证由显式子命令完成。

## 报告契约

- 诊断和内部工具沿用本次选定的环境及 Profile。只有模型凭证可按能力回退，`target.profile` 保留控制面选择，发生回退时另记 `target.model_profile`。
- `doctor auth` 和 `doctor account` 提示在原命令指定 `--output json`，不重拼命令。临时 Key 或地址即使校验失败也标记 `requires_reentry`，不回显原值。

- 固定 `findings[].id`；机器消费方使用 `id`、`status`、`reasonCode`、`structured`，不要解析译文。
- `pass` / `warn` / `fail` 的 `reasonCode` 为 `null`；`unknown` 必须说明未判断原因。
- 仅顶层 `fail` 令命令退出码为 1；退出码 0 不代表每项已验证。
- 文本和 JSON 共用 `buildDoctorReport` 的结果。证据只保留脱敏值；用户文案提供中英文。

## 代码边界

- Doctor 实现放在 `packages/commands/src/commands/doctor/`，报告结构放在 `packages/core/src/doctor/`。
- 裸 `doctor` 和 `doctor agent` 只读本地文件，不发网络请求。
- `doctor auth/account` 只使用静态 AK/SK、已有 API Key 或有效缓存会话；不得刷新、换票、写配置、写遥测账号或自动开通服务。
- 模型地址缺失、无效或无法按地域推导时，裸 `doctor` 的 `config`、`doctor auth` 的 `auth.api_key` 和 `doctor account` 的 `account.model_limits` 复用 `modelConnectionIssue`。标题只写原因，修复字段放在可换行的建议中，不回显地址。离线 `identity` 按来源判断凭证是否存在，在线继续独立检查控制面，不向 trial 发请求。普通模型调用仍严格校验地址。
- 缓存不存在与缓存读取失败分别报告；Console 可换票不等于已有 Console 会话。普通命令不传只读标记时保持原有鉴权路径。
- 建议命令只在 doctor 内格式化，不修改全局 `formatCommand`。
- 修改命令元数据后运行 `pnpm run sync:skill-assets`；修改测试前阅读 [测试维护规范](cli-e2e-tests.md)。

## 验证

运行 doctor 定向单测、在线与离线 E2E、只读鉴权测试和 CLI registry smoke，并检查 `git diff --check` 与 `vp check`。报告原有普通命令定向测试的结果；说明当前平台与未覆盖的其他平台。
