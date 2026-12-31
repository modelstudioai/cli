# Config Profile 与激活状态变更清单

适用于新增 Profile 预设、修改命名 Profile 选择规则、调整 `active_config`，或新增/修改 `bl config list/use/show/ui` 等 Profile 管理能力。

## 1. 保持存储边界

- Profile 业务字段继续由 `ConfigFile` / `CONFIG_FILE_KEYS` 管理。
- `active_config` 是 `config.json` 顶层元数据，不得进入命名 Profile block，也不得被 `config set` 当作普通字段写入。
- 识别命名 Profile 时必须排除业务字段和顶层元数据。
- 旧配置缺少 `active_config` 时继续等价于激活 `default`。

## 2. 保持选择语义

```text
显式 --config <name> > active_config > default
```

- 保留 `sources.flags.config`，区分显式选择和隐式激活。
- `--config default` 必须显式选择顶层配置并绕过命名激活项。
- 普通命令的显式 `--config` 只覆盖本次选择，不修改持久化激活状态；例外是
  `auth login --config ...`，凭证落盘成功后自动激活该 Profile。
- 显式 `--config` 锁定文件来源。指定 `--api-key`、`--base-url` 或对应环境变量也会跳过能力回退。Key 与地址按[网关规则](auth-change.md#服务端能力与网关)解析。
- 仅隐式激活的命名 Profile 参与能力回退。`api_key_capabilities` 缺失或命中时沿用自身，未命中（含空列表）时从 `default` 读取 Key、地址及绑定。其他 Settings 和激活状态不变。
- 能力 ID 默认取叶子路径（如 `video.task.get`），命令可用 `authCapability` 指定，例如 `search web` 的模型模式使用 `text.chat`。
- Token Plan 预设在订阅 Key 登录成功时写入目标 Profile，包括自定义名称。能力清单只追加缺项，运行时不按 Profile 名称补预设。
- Pipeline 等进程内调用链也要复用统一的 `buildSources()`，避免绕过激活状态。
- Console access token 自动刷新等后台读写必须携带 `settings.configName`，不得直接读写顶层 default。

## 3. 保持读写命令交互一致

- `auth login`、`config set` 等写命令未传 `--config` 时修改当前激活项。
- `auth login --config <name>` 显式指定不存在的 Profile 时，仅在凭证实际落盘时
  创建和激活；`config set --config <name>` 可创建但不自动激活。
- `config show`、`auth status` 和业务消费等读命令不得因为显式指定不存在的名称而创建 Profile。
- `auth logout` 默认只清理当前激活项；显式 `--config` 只清理指定项。
- 按凭证域退出时必须清理该域的完整字段集合，例如 OpenAPI 同时清理 AK、SK 和 STS `security_token`。
- 所有生产代码读取“当前配置”时优先经过 `buildSources()` 或携带解析后的 `configName`；直接调用无名称的 `readConfigFile()` / `writeConfigFile()` 只适用于明确操作顶层 default 的底层能力。

## 4. 保持状态一致性

- `config use` 只能激活已经存在的命名 Profile；`default` 始终有效。
- 配置文件中的 `active_config` 指向不存在的 Profile 时返回 usage error，不静默回退。
- 删除当前激活的命名 Profile 时，同一次落盘切回 `default`，不得留下悬空引用。
- 改 Key 或地址时用 [reconcileModelConnection](../../packages/core/src/config/model-base-url.ts) 清理旧绑定。仅换 Key 时，不沿用表单回显的旧自动生成地址。
- 配置写入继续使用临时文件 + rename，避免中断后留下半写文件。

## 5. 命令与展示联动

- 新增/重命名命令时同步 `packages/commands/src/index.ts` 和产品入口 `packages/cli/src/commands.ts`。
- `config list` 标识所有 Profile 与当前激活项。
- `config show`、`auth status` 只输出本次最终选择的 `config` 和 `config_file`，不重复携带激活状态。
- `config show` 分开展示已存 `base_url`、环境变量及 `effective_base_url`。生效地址为 `null` 时检查 `model_connection_error`。Key 须脱敏，JSON 用 `active` 标明来源。
- Key 与显式地址来自不同来源且通过校验时，`authStage` 向 stderr 输出一次 `API_KEY_BASE_URL_SOURCE_MISMATCH`。
- `config ui` 账户和语言跟随文件中的激活项，包含其他终端的 `config use`。显式 `--config` 固定选择，直到在页面激活 Profile 或删除所选项。只编辑不切换。旧标签页不能对新选择执行登录或退出。已发起的登录回调只写原 Profile，不切回、不重建已删除项。
- 配置页指定的命名 Profile 不存在时，提示先创建再登录，不启动 OAuth 或 Console 授权。`default` 始终可用。
- 配置页保存、激活、删除、登录和退出都带上读取时的 Profile 版本。写入前在配置文件锁内校验，冲突时提示刷新。登录回调沿用启动版本，退出先校验再撤销凭证。新建命名 Profile 时由持久化层写入内部 `_profile_id`，用于识别同名重建，旧配置无需迁移。
- 计算版本时忽略 `aliyun_oauth` 的字段顺序和两个续期时间 `access_token_expires_at`、`sts_expires_at`，保留会话、授权与地域校验。表单保存基于锁内最新配置，保留后台续期结果。
- 配置页账户与快速开始根据 `modelConnectionIssue` 展示模型地址修复提示，文案复用 `modelConnectionHint`。单独判断 Console 和 OpenAPI 的登录状态。
- `config ui` 展示并可编辑完整 `ConfigFile`（含 `console_*`、`telemetry`），保存时按类型（数字/布尔/枚举）归一化写回；`config set` 仍只暴露较窄的 `VALID_KEYS`。UI 未管理的顶层元数据（如 `active_config`）不进入 Profile block，仍由写盘逻辑单独保留。
- `config ui` 使用占位文字展示内置默认值。保存时只提交用户填写或选择的值，防止把默认模型和公共 `base_url` 写成显式配置。
- `config ui` 只读展示本地 agent 生态：Skills 跨全部 agent skill 目录（`~/.agents/skills` 及各 agent 的 `skills/`，含软链接）按 id 聚合并标注安装来源；MCP、Agents 从各 agent 本地配置读取。
- `config ui` 提供 Assets 资产管理：扫描 `output_dir`（默认 `~/bailian-output`）下的 `images/videos/speech/omni` 分类及根目录散落文件，按分类与生成时间（mtime）标记，支持按分类筛选、内联预览（图/视频/音频）与删除单个文件；文件读取与删除均通过限定在输出目录内的路径校验（防目录穿越）。
- 同步 E2E topic routes，并按[功能开发时同步维护 Skill](skill-change.md#功能开发时同步维护)核对 Profile 选择和配置示例。

## 6. 最小测试矩阵

- 旧配置无 `active_config` -> `default`。
- 激活命名 Profile 后，无 `--config` 的命令选择该 Profile。
- 对照隐式激活、显式 `--config` 和连接覆盖，验证能力清单缺失、命中、未命中及空列表的行为。
- 用订阅 Key 登录自定义 Profile，验证预设写入并保留已有能力。
- 显式命名 `--config` 和 `--config default` 均覆盖激活项且不修改磁盘状态。
- 激活不存在的 Profile 失败且不写盘。
- 悬空 `active_config` 明确失败。
- 删除激活 Profile 后切回 `default`。
- 登录、退出、`config set` 分别覆盖“当前激活项”和“显式不存在名称成功后创建”。
- 显式 `auth login --config <name>` 成功后激活该 Profile，失败或 dry-run 不创建、不切换；
  `--config default` 成功后切回 `default`。
- Console token 自动刷新不从其他 Profile 借用 AK/SK，也不把新 token 写入其他 Profile。
- 仅 API Key 域参与能力回退。回退后地址和空间绑定跟随 Key，模型默认值跟随所选 Profile。[旧版空间命令](auth-change.md#旧版空间命令的兼容范围)仅从实际提供 Key 的 Profile 读取兼容用的 `workspace_id`。已配置专属地址时不受控制台空间影响。
- 回退提示写明用户命令和模型凭证来源 `default`，不得宣称已切换 Profile 或显示内部能力 ID。dry-run 和后续鉴权失败时也保留提示。
- 对照两种情况。仅传普通环境变量 Key 时不能借用已存地址。用命令行地址覆盖已存 Key 的地址时继续请求并告警。
- 两类告警均写 stderr，`--quiet` 保留，JSON 按行输出 `warning`，不插空行，不含凭证。
- `config list/show/use/ui`、`auth status` 和依赖默认模型的消费命令覆盖对应 E2E；`config show` 覆盖 env 脱敏与 active 标记。
- `config ui` 覆盖保存时保留顶层元数据（如 `active_config`），继续允许空值清除字段，并覆盖 `console_*`/`telemetry` 的类型归一化与枚举校验。
- Assets:`listAssets` 覆盖分类归类、时间倒序、目录缺失返回空；`resolveAssetPath` 覆盖目录穿越拦截;`contentType` 覆盖常见扩展名映射。

## 7. 完成检查

```sh
pnpm run sync:skill-assets
vp check
vp test
```

命令 E2E 会启动本地子进程，Config UI 测试还会监听 `127.0.0.1` 临时端口；受限沙箱内出现 `EPERM` 时，需要在允许本地进程和端口的环境中复跑。
