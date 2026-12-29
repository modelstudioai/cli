# 模型上下架

## 触发条件

- 上线新的 Qwen / Wan / CosyVoice / 等模型
- 切换某命令的默认模型(如 `bl text chat` 默认从 qwen3.7-max 切到 qwen3.7-plus)
- 废弃 / 服务端下架旧模型
- 默认切换伴随渠道预设、协议或参数约束变化(如 HappyWan 级 video 默认)

模型本身是阿里云后端在管,本仓库要做的是**让 CLI 能正确调用 + 文档/AI 入口准确反映可用模型清单**。

## 动手前:先定范围

先选一类改动(三类清单不同),并在 PR 描述里写清「这次究竟切什么」。**不要**从普通 API 推断套餐能力,也不要从标准版推断 Prime。

| 类型             | 典型目标                  | 旧型号 `--model <legacy>`                                    | 必做范围                                                             |
| ---------------- | ------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------- |
| **新增可选型号** | CLI 能显式调用新 ID       | 通常不变                                                     | A–E;若有新 endpoint / 请求体 / 参数约束再加 F                        |
| **切换默认**     | 省略 `--model` 时走新默认 | **仍须走通**(见 F 兼容条)                                    | **A–E + 默认值盘点(下节)**;渠道 / 协议 / 参数有变化时再加 F 其余专项 |
| **服务端下架**   | 停止宣传/调用已下线 ID    | 不一定保留;须定 Profile 钉住旧 ID 的处理、替代型号与用户说明 | A–E + 默认值盘点;按协议/文档迁移需要勾选 F                           |

**切换默认时,默认值盘点不可跳过**(即使只是纯字符串换默认)。是否进入 **F 的选址 / 协议 / 参数专项**由渠道、协议或参数是否变化决定,不由「文本还是多模态」决定。

### 范围表(写入 PR 描述)

按入口和渠道记录实际型号与验证结果，注明依据和日期。以下为[视频选模](../../packages/commands/src/commands/video/model-defaults.ts)示例，除注明的参数外均采用默认设置。

| `video generate` 场景                | 预期型号       | 原因                                                     |
| ------------------------------------ | -------------- | -------------------------------------------------------- |
| Workspace 端点，未配置默认模型       | `happywan`     | 命令默认                                                 |
| Profile 使用当前 Token Plan 预设     | `happywan`     | Profile 默认                                             |
| Token Plan 端点，未配置默认模型      | `wan3.0-video` | 套餐端点的命令默认                                       |
| Profile 默认 `happywan`，传 `--seed` | `wan3.0-video` | 兼容旧参数。显式选 `happywan` 并传 `--seed` 则报参数错误 |

把「**只换默认模型**」和「**补齐新模型全部 API 能力**」明确分开;本期不做的能力写进领域 skill notes 为 **CLI 暂未覆盖**,避免用户把模型 API 能力当成 CLI 已支持。

## 必查清单

### A. 命令实现

- [ ] `packages/commands/src/commands/<group>/<action>.ts`:
  - `--model` flag 的 description 里"default:"反映新默认值
  - 命令内部 `const model = flags.model || settings.defaultXxxModel || "<default>"` 的 fallback 字符串
  - 如果命令维护一个 supported-models 列表(如 `speech/synthesize.ts:MODEL_VOICES`),增删条目
  - 如果不同模型有不同接口路径或请求体形状,确保分支覆盖(精确 ID / 明确前缀,勿模糊子串误伤)
- [ ] 模型如有特殊接口路径,看 `packages/core/src/client/endpoints.ts`
- [ ] 如果新增的是某产品入口专属能力,确认 `packages/cli/src/commands.ts` 或其它入口 map 是否需要暴露/隐藏

### B. 类型层

- [ ] `packages/core/src/types/api.ts` 的 request/response 类型如果跟模型相关,同步字段

### C. 命令手册

- [ ] 若 `--model` 的 description 含 default,改命令后跑 `pnpm --filter bailian-cli run generate:reference` 更新对应 `skills/<skill>/references/commands/<group>.md` 并提交
- [ ] 同步**拥有该命令的领域 skill**「When to use which command」表中的 Default model(现主要是 `bailian-gen`;精调相关看 `bailian-finetune` 正文示例)。hub `bailian-cli` 已瘦身,一般**不必**再写领域默认模型(见 [skill-change.md](skill-change.md))

### D. 用户面文档

- [ ] `README.md` / `README.zh.md`:
  - Quick Start 示例如使用了具体型号,确认仍可用
  - 顶部 introduction 段落如提到"Qwen-Omni"等品牌名,无需变(模型代号变化不算品牌变)

### E. 测试层

- [ ] 按 [cli-e2e-tests.md](cli-e2e-tests.md) 维护 e2e：断言不硬编码废弃模型 ID；新模型至少一条 happy-path 集成
- [ ] 固定测试夹具里出现旧 ID **不等于**漏改(标「有意保留」即可)

### 默认值盘点(切换默认时必做;搜全,但不要全局替换)

**任何**「切换默认」改动在 A–E 之后都要做本节,即使没有端点/协议/参数变化、也不进入下面的 F。新增可选型号若只影响显式 `--model`,可跳过;若同时改了某处 default,仍要做。

- [ ] 全仓搜旧 ID、新 ID **和** `default_*_model` / `UI_MODEL_*` / profile preset 等配置键
- [ ] 每个运行入口标 **跟随切换 / 有意保留 / 不适用**(例:pipeline `packages/runtime/src/pipeline/steps/bl-api.ts` 的 `video/generate` 可有独立内置默认,不一定跟 CLI 命令同步,但必须有人明确决定)
- [ ] 核对并有意分叉时写进命令 `notes` / CHANGELOG:
  - 命令内置 default
  - `settings.defaultXxxModel`(若有)
  - config UI:`packages/commands/src/commands/config/shared.ts`
  - Token Plan 预设:`packages/core/src/config/profile-presets.ts`(套餐预设 ≠ 命令在「无 Profile 默认值」时的回退字符串)
- [ ] 与 C 同 PR:领域 skill 路由表 + `generate:reference`

### F. 有选址 / 协议或参数变化时的专项检查

当默认切换(或新型号)涉及特定域名、渠道预设分叉、多入口请求体差异或参数合法集合变化时启用本段。纯字符串换默认且无上述变化:做完 A–E + 默认值盘点即可,**跳过 F**。

#### F1. 默认模型与网关

- [ ] 区分命令默认、套餐预设和旧参数兼容规则。按[网关规则](auth-change.md#服务端能力与网关)发送请求，不按域名或 Key 前缀拒绝显式型号。
- [ ] 地区和变体 ID 按协议复用模型族的参数校验。服务端拒绝时原样返回，不自动换网关或型号。

#### F2. 多入口能力矩阵(generate / ref / edit / …)

- [ ] 每个产品入口写清:支持模型集合、默认模型、请求体形状
- [ ] 不支持入口:**拒绝**(禁止接受错误型号却发另一模型的 body)
- [ ] 支持集合用**实测兼容 ID**或官方 ID 精确匹配,不要仅靠名称连字符/子串推断
- [ ] 字段语义变化时(如 voice 编码):配对规则明确;多余输入报 `USAGE`,禁止静默丢弃

#### F3. 参数约束与省略语义

- [ ] 按模型写清关键参数合法集合与省略时服务端默认
- [ ] `validate` + flag description / help 双语一致
- [ ] 省略行为相对旧默认变化时:CHANGELOG + skill / `notes` migration。见 [changelog-write.md](changelog-write.md)、[command-flag-change.md](command-flag-change.md)

#### F4. dry-run 契约

- [ ] `--dry-run` **不**触发临时上传 / 计费侧写;本地路径用 preview / redact 占位
- [ ] dry-run 的 `request` / `endpoint` / `model` 与真实提交路径语义一致
- [ ] e2e:本地文件 + `--dry-run` 断言无 upload 网络调用

#### F5. 兼容与显式回退

- [ ] **切换默认**时:旧模型仍可 `--model <legacy>` 走通
- [ ] **服务端下架**时:不套用上条;改为定 Profile 钉住旧 ID 的行为、替代型号与用户说明
- [ ] legacy-only flags 在无 `--model` 时的默认选择规则写进 `notes`,并有 e2e
- [ ] 显式新模型 + 不兼容 flag → `USAGE`(不要静默 drop)

#### F6. 成对验收(扩展 E)

每新增一项本地限制，至少各给一个应拒绝、一个应放行的输入。网关能力用服务端响应验证。地区变体成功时除退出码外，断言最终 `model`、endpoint 与关键请求体字段。

| 检查项                    | 失败或边界用例                     | 正常用例                                         |
| ------------------------- | ---------------------------------- | ------------------------------------------------ |
| 网关选择                  | 服务端拒绝时原样返回，不能改投别处 | 旧公共、trial、Workspace 都按选定地址发请求      |
| 渠道默认分叉              | 省略型号时核对旧参数兼容规则       | 无旧参数时检查套餐预设与命令默认                 |
| 编辑 / 其它入口 allowlist | generate-only 型号进 edit          | 既有合法编辑型号(如 `wan2.7-videoedit`)          |
| 参数约束                  | 非法 duration 等                   | 合法边界值 / 省略走 API 默认                     |
| 多 ref 配对               | 语音数 > 媒体数                    | 等量配对                                         |
| dry-run                   | (副作用) 不得 upload               | dry-run 仍输出正确 `model` / endpoint / 占位 URL |

- [ ] 分别验证普通 Key 与 Token Plan 在有无 Profile 默认值时的选模结果，单测旧参数兼容分支。
- [ ] 显式指定新旧型号，检查请求中的型号、接口路径和关键参数。仅切换默认值时保留旧型号调用。

#### F7. 异步 / Profile 取回(按适用)

按 [Profile 选择规则](config-profile-change.md#2-保持选择语义)检查凭证来源和后续请求。

- [ ] 隐式激活的命名 Profile 触发能力回退时，保留其默认模型，模型连接取自 `default`
- [ ] 上传、提交和轮询使用同一连接。另起命令查询或下载 HappyWan / Prime 视频任务时，按提交结果传回 `--base-url` 和 `--config`，沿用提交时的 Key。

#### F8. 发版与文档

- [ ] 用户可见默认 / 省略语义变更 → 按 [changelog-write.md](changelog-write.md) 写 EN/ZH
- [ ] 本分支若随发版:七包版本锁步、勿与 `main` 已占用版本号撞车 → [publish.md](publish.md)

## 完成后自查

用**该命令真实必填 flag**,优先 `--dry-run --output json`(不是 `--json`,也不是所有命令都有 `--message`)。

```sh
# 省略 --model:应命中本次约定的默认(看 scope 表)
pnpm -F bailian-cli exec tsx src/main.ts <command> --dry-run --output json <required-flags>

# 显式新标准版 + 兼容渠道:应成功,并检查 stdout 里的 model / endpoint / 关键字段
pnpm -F bailian-cli exec tsx src/main.ts <command> --model <new-model> --dry-run --output json <required-flags>

# 显式旧型号(切换默认时):应仍成功
pnpm -F bailian-cli exec tsx src/main.ts <command> --model <legacy-model> --dry-run --output json <required-flags>

# 网关能力只在实际请求或模拟服务响应中验证，dry-run 只核对目标和参数
# 本地文件 + dry-run:应无临时上传
```

交付前分别记录省略型号、显式新型号和显式旧型号的结果。dry-run 只能证明请求计划。

## 常见漏点

- ✗ 改了命令默认模型,但 SKILL.md frontmatter 或领域路由表 Default model 仍写老型号 → AI agent 调用时仍按老型号宣传
- ✗ 只改了 `references/commands/` / flag description,忘改 `bailian-gen`(等) SKILL 路由表
- ✗ 废弃模型时只删了代码,e2e 测试还在跑,CI 红
- ✗ 新模型需要不同的接口路径，却只改默认型号，漏改请求构造
- ✗ 只改 generate(等)命令默认,跳过「默认值盘点」,漏掉 Token Plan `profile-presets` / config UI / pipeline 等落点,或把套餐预设与命令回退字符串混为一谈
- ✗ 根据一次实测把套餐、旧公共或 trial 的模型能力写成 CLI 拦截规则
- ✗ `--dry-run` 仍先 `uploadFile`,有配额 / OSS 副作用
- ✗ 多 voice / 多 ref 按 index 配对时静默丢弃多余输入
- ✗ 用名称子串推断能力,误伤合法型号(如 `wan2.7-videoedit`)
- ✗ 省略 duration(等)行为变了,但 CHANGELOG / skill notes 未写 migration
- ✗ 只验提交,不验 Profile/workspace 来源与后续 `task get` / `download`
- ✗ 本分支独立 bump 版本号,与 `main` 已发布版本撞车(见 [publish.md](publish.md))
- ✗ 把「切默认」做成「下架」或反过来,导致旧型号误杀或 Profile 钉住旧 ID 无说明
