# 模型上下架

## 触发条件

- 上线新的 Qwen / Wan / CosyVoice / 等模型
- 切换某命令的默认模型(如 `bl text chat` 默认从 qwen3.7-max 切到 qwen3.7-plus)
- 废弃 / 服务端下架旧模型
- 默认切换伴随渠道闸门、协议或参数约束变化(如 HappyWan 级 video 默认)

模型本身是阿里云后端在管,本仓库要做的是**让 CLI 能正确调用 + 文档/AI 入口准确反映可用模型清单**。

## 动手前:先定范围

先选一类改动(三类清单不同),并在 PR 描述里写清「这次究竟切什么」。**不要**从普通 API 推断套餐能力,也不要从标准版推断 Prime。

| 类型             | 典型目标                  | 旧型号 `--model <legacy>`                                    | 必做范围                                                             |
| ---------------- | ------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------- |
| **新增可选型号** | CLI 能显式调用新 ID       | 通常不变                                                     | A–E;若有新 endpoint / 请求体 / 参数约束再加 F                        |
| **切换默认**     | 省略 `--model` 时走新默认 | **仍须走通**(见 F 兼容条)                                    | **A–E + 默认值盘点(下节)**;渠道 / 协议 / 参数有变化时再加 F 其余专项 |
| **服务端下架**   | 停止宣传/调用已下线 ID    | 不一定保留;须定 Profile 钉住旧 ID 的处理、替代型号与用户说明 | A–E + 默认值盘点;按闸门/文档迁移需要勾选 F                           |

**切换默认时,默认值盘点不可跳过**(即使只是纯字符串换默认)。是否进入 **F 的闸门 / 协议 / 参数专项**由渠道、协议或参数是否变化决定,不由「文本还是多模态」决定。

### 范围表(写入 PR 描述)

为每个受影响入口填一行(依据写官方文档或已确认产品契约,并记核对日期;查不到标「待确认」)。Token Plan 勿把「命令内置回退」写成「套餐 Profile 预设」:

| 入口                | 渠道与地域                              | 省略 `--model`                        | 显式新型号                | 显式旧型号          | 依据 / 日期 |
| ------------------- | --------------------------------------- | ------------------------------------- | ------------------------- | ------------------- | ----------- |
| 例:`video generate` | 普通 Key / workspace                    | `happywan`                            | 成功                      | `wan3.0-video` 成功 | …           |
| 例:`video generate` | Token Plan(已应用套餐 Profile 预设)     | `happyhorse-1.1-t2v`(等预设,有意保留) | 标准版可放行 / Prime 拒绝 | …                   | …           |
| 例:`video generate` | Token Plan(仅套餐端点,无模型默认值配置) | 命令回退 `wan3.0-video`               | 标准版可放行 / Prime 拒绝 | …                   | …           |

把「**只换默认模型**」和「**补齐新模型全部 API 能力**」明确分开;本期不做的能力写进领域 skill notes 为 **CLI 暂未覆盖**,避免用户把模型 API 能力当成 CLI 已支持。

## 必查清单

### A. 命令实现

- [ ] `packages/commands/src/commands/<group>/<action>.ts`:
  - `--model` flag 的 description 里"default:"反映新默认值
  - 命令内部 `const model = flags.model || settings.defaultXxxModel || "<default>"` 的 fallback 字符串
  - 如果命令维护一个 supported-models 列表(如 `speech/synthesize.ts:MODEL_VOICES`),增删条目
  - 如果不同模型有不同 endpoint / 请求体形状,确保分支覆盖(精确 ID / 明确前缀,勿模糊子串误伤)
- [ ] 模型如有特殊 endpoint,看 `packages/core/src/client/endpoints.ts`
- [ ] 如果新增的是某产品入口专属能力,确认 `packages/cli/src/commands.ts` 或其它入口 map 是否需要暴露/隐藏

### B. 类型层

- [ ] `packages/core/src/types/api.ts` 的 request/response 类型如果跟模型相关,同步字段

### C. 命令手册

- [ ] 若 `--model` 的 description 含 default,改命令后跑 `pnpm --filter bailian-cli run generate:reference` 更新对应 `skills/<skill>/reference/<group>.md` 并提交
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

### F. 有闸门 / 协议或参数变化时的专项检查

当默认切换(或新型号)涉及特定域名、渠道预设分叉、多入口请求体差异或参数合法集合变化时启用本段。纯字符串换默认且无上述变化:做完 A–E + 默认值盘点即可,**跳过 F**。

#### F1. 渠道 / 端点闸门

- [ ] 新默认若依赖 workspace Maas(或其它非公共 DashScope 域名):在 **upload / submit 之前**做端点预检
- [ ] Token Plan / 旧共享域名:**默认**不得静默切到不支持的新默认;默认解析与 preset 对齐
- [ ] 产品确认某渠道已支持标准版新模型时:**显式** `--model` 应放行;仍可拒绝 Prime / 旧共享域名。**默认不切换 ≠ 禁止显式选模**
- [ ] 显式新型号 + 不兼容 endpoint → `USAGE` + 双语 hint(`--base-url` 或 `--model <legacy>`)
- [ ] 地区 / 变体 ID 纳入同一模型族判断,共享参数校验与请求体组装
- [ ] 成对 e2e:不兼容 endpoint 上传前失败;**兼容渠道上显式标准版成功**(见 F6)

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

每新增一道限制,至少各给**一个应拒绝、一个仍应放行**的输入。地区变体成功时除退出码外,断言最终 `model`、endpoint 与关键请求体字段。

| 限制意图                  | 应拒绝(例)                                                      | 仍应放行(例)                                     |
| ------------------------- | --------------------------------------------------------------- | ------------------------------------------------ |
| 端点闸门                  | 旧共享 DashScope + 新默认型号                                   | 兼容渠道上显式标准版新型号                       |
| 渠道默认分叉              | (无强制拒绝) Token Plan **省略** `--model` 不得误切到不支持默认 | Token Plan **显式**标准版(若产品已支持)          |
| 编辑 / 其它入口 allowlist | generate-only 型号进 edit                                       | 既有合法编辑型号(如 `wan2.7-videoedit`)          |
| 参数约束                  | 非法 duration 等                                                | 合法边界值 / 省略走 API 默认                     |
| 多 ref 配对               | 语音数 > 媒体数                                                 | 等量配对                                         |
| dry-run                   | (副作用) 不得 upload                                            | dry-run 仍输出正确 `model` / endpoint / 占位 URL |

至少覆盖与本次切换相关的组合(按适用勾选):

- [ ] 普通 Key:省略 `--model` 走新默认
- [ ] Token Plan 已应用套餐预设:省略 `--model` 仍走预设(如 happyhorse),不得误切 HappyWan
- [ ] Token Plan 仅端点、无模型默认值:省略 `--model` 走命令约定回退(如 `wan3.0-video`)
- [ ] 显式新标准版 + 兼容渠道(含 Token Plan) → 成功
- [ ] 显式新型号 + 不兼容 endpoint → 上传前失败
- [ ] 显式旧型号 → 成功(切换默认时)
- [ ] 非法关键参数 → 失败;合法值 → 成功
- [ ] 不支持入口 + 新型号 → 失败;合法旧入口型号 → 成功
- [ ] `--dry-run` + 本地文件无上传

#### F7. 异步 / Profile 取回(按适用)

不只验提交请求。规则引用 [config-profile-change.md](config-profile-change.md)(业务空间派生域名跟凭证源;`workspace_id` 与模型默认值来源分离),此处不重写:

- [ ] 命名 Profile 选模型 + 凭证回退到 `default` 的代表场景:模型默认值与 workspace 分别取自正确来源
- [ ] 本地素材处理 → 提交 → 轮询;另起一次 `task get` / `download` 能沿用正确 endpoint 与身份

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

# 不兼容 endpoint:应在上传前 USAGE 失败(不要用「凡 Token Plan 都失败」当验收标准)
# 本地文件 + dry-run:应无临时上传
```

交付前对照范围表:每一行的「省略 / 显式新 / 显式旧」都有对应证据(测试或手工 dry-run 输出)。

## 常见漏点

- ✗ 改了命令默认模型,但 SKILL.md frontmatter 或领域路由表 Default model 仍写老型号 → AI agent 调用时仍按老型号宣传
- ✗ 只改了 `reference/` / flag description,忘改 `bailian-gen`(等) SKILL 路由表
- ✗ 废弃模型时只删了代码,e2e 测试还在跑,CI 红
- ✗ 新模型 endpoint 不一致,但只改了 default,没加 endpoint 分支判断
- ✗ 只改 generate(等)命令默认,跳过「默认值盘点」,漏掉 Token Plan `profile-presets` / config UI / pipeline 等落点,或把套餐预设与命令回退字符串混为一谈
- ✗ 把「渠道默认不切换」做成「渠道永远拒绝显式标准版」;或自查写成「Token Plan 一律失败」与放行规则对打
- ✗ `--dry-run` 仍先 `uploadFile`,有配额 / OSS 副作用
- ✗ 多 voice / 多 ref 按 index 配对时静默丢弃多余输入
- ✗ 用名称子串推断能力,误伤合法型号(如 `wan2.7-videoedit`)
- ✗ 省略 duration(等)行为变了,但 CHANGELOG / skill notes 未写 migration
- ✗ 只验提交,不验 Profile/workspace 来源与后续 `task get` / `download`
- ✗ 本分支独立 bump 版本号,与 `main` 已发布版本撞车(见 [publish.md](publish.md))
- ✗ 把「切默认」做成「下架」或反过来,导致旧型号误杀或 Profile 钉住旧 ID 无说明
