# `bailian-context` (`pctx`)

## 本机 Web 工作空间

在本机打开 pctx 后台的根地址。用 ⌘ K 或 Ctrl K 搜索本机索引的标题、标签、摘要、正文、画像、关注事项与已加载的近期记录。按 Enter 打开首项，Esc 关闭。外观可随系统或手动切换。页面不把上下文写入浏览器持久存储。

- 「概览」和「处理记录」只读取本机数据。记录在服务端按本机日期范围、状态、类型、来源和关键词筛选。每页 12 条，快照有效期 5 分钟，新记录需刷新后查看。日志与检索以磁盘实际留存为准，V3 任务按身份、授权期限、证据有效期和可见性过滤，需在线复核的任务不显示。批准时间与文档修改时间都不代表上传时间。没有留存的历史不补造。
- 「我的上下文」默认浏览本机。主动读取云画像、记忆、技能或知识库目录会使用当前绑定并计入用量。目录每页 10 条，云端翻页也会请求百炼。技能仅显示已批准且在线核验成功的版本。云端内容在页面上保留至多 30 秒，换页清除，重新读取会再次核验。检索模式不开放管理目录。
- 「用量」从本机账本按快照查询。切换到逐次明细可筛选发送、重试和轮询。缓存命中未发送请求，请在操作视图查看。快照失效后重新查询。
- 「设置」预演不采集数据。实际外发还要经过运行时的身份、资源和来源检查。私聊与附件分别授权，日记即时分流和 Dream 归纳分别判断，轨迹送审不会直接启用技能。插件启用、重载、混合检索、Dream 和初始化可能访问外部服务。

Web 设置通过带版本号的 /v1/preferences 保存。配置已被其他入口修改时会拒绝过期草稿，重新载入后再修改。Dream 支持每天运行时间、启停与单独的云归纳授权。可调整本地检索结果条数、最低分和分差。技能审核会在线核验内容，批准时再次比对版本。在「来源与插件」选择 Agent，查看接入状态、采集能力和生效上限。预览后确认会立即写入与 CLI 共用的本机策略，下一次事件起生效。恢复继承会清除该宿主全部覆盖项。接入和修复仍需通过 CLI 操作。

启用本机令牌时，读取 /v1/inbox 和 /v1/traces 也须携带 x-pctx-token。云端目录与画像接口仅接受带令牌的 POST。不要将后台暴露到公网。

Local-First Personal Agent Context engine in `modelstudioai/cli` (`packages/bailian-context`).

- **CLI command**: `pctx`
- **Local data home**: `~/.bailian-context/` (override with `PCTX_HOME`)
- V3 keeps explicit local visibility scopes local. The old sync-private and include-private options do not authorize V3 cloud access.
- **Design & Spec**: [`docs/context/design.md`](../../docs/context/design.md) · [`docs/context/spec.md`](../../docs/context/spec.md) · [`docs/context/plan.md`](../../docs/context/plan.md)

## 隐私与同步

策略保存在当前租户和身份的 V3 本地目录中。旧版配置、授权时间与历史记录保持原样。默认启用本地逻辑检测，语义检测与私密自动同步默认关闭。设置页和 CLI 使用相同的版本号。写入前可加 `--preview` 预演，加 `--version-id <version>` 拒绝过期修改。

```sh
pctx privacy show
pctx privacy set --enabled on --logic on --semantic off --sync-private off --preview
pctx sources list --effective
pctx sources set dingtalk.direct --collect on --sync off --dream off
pctx privacy records
pctx privacy mark --record <id> --scope private
pctx privacy mark --source dingtalk.group --account <org:account> --object <conversation-id> --scope local
pctx privacy mark --source agents.documents --path <directory> --scope stop
pctx usage summary --kind model --purpose privacy
```

`private` 标记仅在原有来源、读者和目标权限内适用。`local` 禁止同步，`stop` 停止新增采集，`inherit` 清除指定覆盖。单条误判可用 `ordinary` 纠正，不能解除继承限制或凭据保护。群聊和私聊均按账号与稳定会话 ID 区分，不能用展示名代替。Agent 项目使用宿主名和规范项目路径。撤回设置不会补传历史。

开启语义检测后，待判断片段会先发送给模型，可能消耗 Token，即使结果为私密，本次发送也已发生。仅开语义检测可能增加调用量。未确认疑义、无推理授权、失败或超出片段检查能力的内容暂停外发。旧版 `--scope private` 继续仅限本地。关闭来源同步会同时阻止自动实时和夜间外发。Dream 参与方式为 `active`、`reference`、`off`，配置本身不会开启原本未授权的来源。

## 接入编程助手

可只使用 CLI。交互式 `pctx init` 按用户配置目录检测宿主，输入 `all` 选择检测项、逗号分隔多选或回车稍后处理。非交互初始化不会修改宿主。运行前确保宿主进程的 PATH 能找到 pctx，重新打开宿主并按其提示信任 Hook。安装时不会扫描旧会话。

```sh
pctx connect                    # 交互选择
pctx connect --all              # 所有五项，包括尚未检测到的宿主
pctx connect claude             # 也支持 codex、cursor、qoder、antigravity 或 agy
pctx connect qoder --transcript-root "/path/to/专用 转录目录"
pctx agents
pctx agents doctor
pctx agents repair claude       # 恢复缺失的托管项
pctx permissions --host claude --mode local --chat on --documents off
pctx permissions --host claude --inherit
pctx disconnect claude          # 停止新采集，保留已有证据
pctx connect skill --dir "./我的技能"    # 在目标目录下创建 bailian-context/SKILL.md
pctx connect mcp                # 打印可复制的 stdio 配置
```

| 宿主与官方协议                                                   | 用户配置与启动                                                            | 新增内容和降级                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Codex 本机](https://developers.openai.com/codex/hooks)          | CODEX_HOME 或 ~/.codex，hooks.json 和 config.toml                         | SessionStart 建立 sessions 末尾游标，读取用户消息与明确的最终回答，识别成功的 apply_patch                                                                                                                                                                                         |
| [Claude Code](https://code.claude.com/docs/en/hooks)             | CLAUDE_CONFIG_DIR 或 ~/.claude，settings.json，用户 MCP 在 ~/.claude.json | projects 下会话 ID 一致的纯文本消息，Write、Edit、MultiEdit                                                                                                                                                                                                                       |
| [Cursor IDE](https://cursor.com/docs/agent/hooks)                | ~/.cursor/hooks.json v1，sessionStart                                     | 按 conversation_id 和 generation_id 配对 beforeSubmitPrompt 与 afterAgentResponse，忽略思考事件。afterFileEdit 登记变更，不读取未规定格式的转录                                                                                                                                   |
| [Qoder IDE](https://docs.qoder.com/extensions/hooks)             | ~/.qoder/settings.json，SessionStart 或首次 UserPromptSubmit              | 增量读取 projects 下 transcript 目录中的会话 JSONL，核对 sessionId、消息类型和角色，过滤工具结果、进度和推理。Write、Edit 成功后登记                                                                                                                                              |
| [Qoder CLI](https://docs.qoder.com/cli/hooks)                    | 与 IDE 共用用户配置                                                       | 配对 UserPromptSubmit.prompt 和 Stop.last_assistant_message。仅接受符合已知协议的转录，缺失或格式不符时保留明确的可见消息事件                                                                                                                                                     |
| [Antigravity IDE 和 CLI](https://antigravity.google/docs/hooks/) | ~/.gemini/config/hooks.json 原生格式                                      | PreInvocation、Stop 比对 lastUserInput，PostToolUse 检查工具结果。CLI 1.5.22+ 和 App 2.38+ 提供 rootConversationId 时排除子会话。原生协议未说明日志逐行结构，也未在 Stop 提供助手正文，显示 missing assistant。不会读取 brain 或扫描 artifactDirectoryPath，需通过 Skill 主动交付 |

已配置或待重启只代表配置写入。doctor 发现缺项时报告异常，尚无事件时显示未验证。Codex、Claude Code 和 Qoder 支持 transcript_path 和 transcriptPath。自定义目录须提前用 --transcript-root 绑定，每个会话只接受匹配其 ID 的文件，首次从末尾开始，重启续读。轮转或截断后按可验证的时间恢复接入后的新增记录，报告 rotation gap。未写完的行下次续读，每次最多处理 2 MiB。丢失的旧文件、无时间或无稳定消息 ID 的重复内容、最后一次 Hook 后才写入的尾部可能无法恢复。进程目录与项目不一致时不登记原件。

宿主继承全局限制，模式依次为 local、search、manual、auto。chat 和 documents 可分别设为 on 或 off。私密范围禁用自动采集。新增对话保留在本地 V3 目录，仅在 auto、日记分流开启且知识库配置齐备时才允许后台调用模型并向百炼知识库归档。无法证明发言人为本人时不写个人记忆。开启原件归档后，成功变更的文档经复验并稳定约五分钟后可上传原件。断开不会撤回已登记的交付件。历史内容需另行选择，沿用下文的 backfill 授权和预览流程。

Skill 优先使用 MCP，缺少 Hook 时可主动提交已登记的相对文件名或使用 `pctx deliver --final -- "报告.md"`。context_forget 仅预览，用户核对后执行 `pctx forget "查询词" --apply`。旧版 connectors install 保留，已有同名自定义 Skill 或 MCP 配置冲突时会停止写入，请先核对原配置。宿主和 pctx 在同一系统用户下运行，安装绑定不能抵御已可读取该用户配置的恶意本地进程。

## pctx usage · 用量查询

Only pctx-initiated operations appear in the local ledger. Independent CLI tools, external SDKs and host model calls are outside its scope.

只统计 pctx 发起的操作及其后台任务。独立运行的 bl、kscli、外部 SDK 和宿主模型不采集，无须安装采集器。代理只在执行端记一次，重试、轮询和实际发送分别显示。查询用量本身不增加调用数。服务未返回的 token 显示未知。历史日志不回填为用量。

```bash
pctx usage summary --kind all --tz Asia/Shanghai
pctx usage list --kind model --model qwen-plus --purpose split --limit 20 --json
pctx usage list --kind memory --operation search --view attempt --json
pctx usage list --kind knowledge --view command --command pctx.kb.sync --json
```

日期窗口使用 `--from`（含）和 `--to`（不含）。用 `--cursor` 继续翻页，用 `pctx usage show <id> --snapshot <snapshot>` 查看同一快照的逻辑操作。查询发送或命令详情时带上原 `--view`。参见 [V3 隔离验收与统计口径](docs/v3-acceptance.md)。

## 初始化与权限

全新安装运行 `pctx init` 即启用 V3、百炼和自动归档。该命令只初始化本地目录。已有凭据和业务空间时，运行 `pctx init --cloud` 可一并创建或复用百炼资源，可能产生费用。已有配置重复初始化保留原选择。已开通资源也可通过 `pctx setup` 直接绑定。

本地 Web 的「设置 → 初始化与连接」显示资源状态。「归档策略」可预览外发范围，保存仅提交有变化的字段。草稿留在当前页面，刷新后丢弃。运行 `pctx restart` 让常驻后台加载新权限，也可使用以下命令。

```bash
pctx permissions
pctx permissions --mode manual
pctx permissions --dingtalk local
pctx permissions --default-scope private
pctx curate "这条记录只保存在本机" --scope private
pctx query "仅在本机检索" --scope private
```

| 模式   | 允许的操作                                                                                |
| ------ | ----------------------------------------------------------------------------------------- |
| local  | 仅本地处理，关闭百炼                                                                      |
| search | 增加普通查询的云端检索                                                                    |
| manual | 增加手动授权的模型判断与批准后投递                                                        |
| auto   | 合格的新日记和原创 Wiki 自动分流，符合条件的内容写库，启用的 Dream 按权限归纳新增原始证据 |

可在初始化时用 `--mode` 指定模式。自动处理可能产生模型和存储费用。本人陈述用 `pctx curate "…" --self` 确认归属。手动归档文件仍需单独确认。钉钉插件独立启用，默认跟随全局自动归档。

V3 使用显式范围，缺省按默认范围记录。私密内容请标成 `private`。凭据特征、私密标记等规则只作补充，不能自动辨别所有私人话题。单次 `--local` 不改变记录的范围。

## Quick Start

```bash
# 1. Initialize ~/.bailian-context/
pctx init

# 2. (Optional) Configure Bailian credentials & provision cloud Memory + Knowledge suites
# Auth fallback priority: ~/.bailian-context/config.json -> env -> ~/.bailian/config.json (active_config)
pctx setup --import-bl
pctx cloud init --type all

# Manual credential or cloud resource ID overrides are also supported:
pctx setup --api-key <key> --workspace-id <ws> --library-id <lib> --index-id <idx> --agent-id <agent>

# 3. Install connectors (Skill + Lifecycle Hooks) for your agents (use --global or --dir <repo>)
pctx connectors install codex --global
pctx connectors install agy --global
pctx connectors install claude --dir /path/to/repo
pctx connectors install cursor --dir /path/to/repo

# 4. Start the local BFF daemon in background (logs -> ~/.bailian-context/cache/daemon.log; pass --foreground to stay attached)
pctx serve
pctx status
# Stop or restart anytime:
# pctx restart
# pctx stop

# 5. Recall, expand, and curate (automatically routes via the running daemon when available)
pctx profile --json
pctx query "gateway whitelist" --mode memories --json
pctx expand <id> --json
pctx curate "Memory delete requires project whitelist check" -f src/memory.ts --detach

# 6. Inspect diagnostic logs, check size stats, clean logs, or run a single command with --debug
pctx logs
pctx logs -f --level warn
pctx logs --stats
pctx logs clean
pctx query "gateway whitelist" --mode hybrid --debug
```

The global Codex connector supplies the article-learning rule on session startup and resume, and in its bundled skill. Ask “学习一下这篇文章” with a source: Codex reads it, saves its title, source and conclusions as a local wiki card, and verifies the card with `pctx expand` before reporting success. A request to summarize alone does not request a write. Re-run the connector installer when upgrading an existing installation to refresh its skill and hooks. Codex may ask you to review a new hook in `/hooks`; the bundled skill also supplies the workflow in hosts where a hook is not running.

## Optional Pluggable External Sources

Core `bailian-context` has **zero hard dependency on DingTalk or any external office app**.
Enable the built-in `dingtalk-dws` plugin only when local `dws` CLI is installed:

```bash
pctx plugin doctor dingtalk-dws
pctx plugin mode dingtalk-dws poll
pctx plugin enable dingtalk-dws
pctx plugin list
pctx plugin disable dingtalk-dws
```

`poll` reads paginated chat history every 60 seconds without opening a DingTalk Stream. It starts at enable time, persists the account checkpoint, and rereads a 30-second overlap with message-ID deduplication. `live` uses the configured event subscriptions. With the daemon running, `pctx plugin mode dingtalk-dws live` and `pctx plugin mode dingtalk-dws poll` switch the active collector. When disabled, the command only saves the selection. Use `pctx plugin list --json` to inspect the mode, health, and last successful poll.

In poll mode, DingTalk meeting notices with a minutes ID or a Shanji link queue the corresponding summary. For the `minutes` or `all-messages` subscription, pctx also checks the current account's own and shared minutes every five minutes, with a seven-day lookback and catch-up from the last successful scan. A connector restricted to one direct chat uses notices in that chat only. Meeting invitations alone do not supply a summary.

In V3 local shadow mode (`local` tenant and principal), the enabled built-in DingTalk plugin inherits its account, checkpoint, target and ignore filters. Private chats require an existing direct target, `all-messages` or `all-direct`. Unknown chat types are skipped. A changed account stops collection until explicitly re-enabled. Diary copies stay local. New V3 configurations enable automatic routing for eligible group and direct messages, linked documents and minutes after account, channel and privacy checks. SDK integrations still supply their own policy.

V3 沿用已启用的内置钉钉插件和原轮询断点。忽略名单优先，定向会话不扩大范围。账号变化会暂停采集。新用户启用插件后，归档默认跟随全局 auto。已有安装保留原选择。使用 `pctx permissions --dingtalk auto` 开启跟随，或 `pctx permissions --dingtalk local` 只保留本地采集。也可在「初始化与权限」中切换，修改后重启后台。

- 自动模式可将合格的新群聊和私聊消息、轮询关联的钉钉文档及纪要送百炼拆分和分流，可能产生费用。仅选中的知识片段写知识库。发言人的 OpenDingTalkId 与当前组织、用户经通讯录核对后才能作为本人证据，或使用同一组织的可信用户 ID。昵称和引用不能证明本人身份。他人的消息不写入个人记忆和画像。
- 外发由本机来源授权控制。缺少 canShareExternally 不代表钉钉确认允许分享。已开启的来源在当前账号可读且未发现限制时可自动处理。钉钉明确禁止外发、转发、阅读或下载，或检测到私密、受限、引用、转发标记时拦截。请仅在有权向百炼发送内容的范围开启。私聊是会话类型，scope private 始终禁止自动外发。
- 用 `pctx permissions --groups auto --direct auto --dws-documents auto --minutes auto --attachments auto` 分别配置群聊、私聊、关联文档、纪要及附件。任一项可单独设 local，例如 `pctx permissions --direct local` 同时阻止私聊消息及其关联文件、纪要和附件外发。修改后重启后台。旧配置缺分项时保留原限制，legacy 表示旧权限。启用仅适用于生效后的新消息，已有数据不会因调整偏好重新上传。
- 忽略名单、定向范围和私聊订阅先于云归档检查。未知会话类型跳过。非空纪要白名单继续生效，无合规消息关联的账号扫描纪要仅本地。链接参数不进入模型，超过 8192 字节的正文不自动发送。日记副本不参与云 Dream。关闭自动归档不删除已提交的云端内容。

#### V3 分项开关

`pctx permissions --json` 的 `permissions.controls` 显示偏好和自定义敏感词数量。全局模式、来源权限、私密范围和审核规则仍优先。修改后请重启后台。下表中每项可单独设置，未指定时保留原值。

| 参数                                     | 默认     | 行为                                                                                                                                                             |
| ---------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--wiki auto` 或 `local`                 | auto     | 控制新增原创 Wiki 的自动分流，合格片段仅入知识库                                                                                                                 |
| `--daily auto` 或 `local`                | auto     | 仅控制普通日记即时分流。夜间归纳独立，需同时关闭时另用 `pctx dream disable-cloud`。单条禁止外发用 `--scope private`                                              |
| `--facts auto` 或 `manual`               | auto     | 关闭后不自动写事实，仍可显式批准。知识、画像和前置模型判断独立                                                                                                   |
| `--skill-review manual` 或 `auto`        | manual   | 仅在全局 auto 下，对 `pctx memory task` 主动提供的已完成、已验证、可复用轨迹自动送百炼抽取。使用前仍须按版本批准。`--review-only` 可单次保留待审，不扫描会话历史 |
| `--sensitive-file ./terms.json` 或 `off` | 无附加词 | 替换或清空附加的禁止外发词。内置规则和 private 限制一直生效                                                                                                      |
| `--backfill off` 或 `manual`             | off      | 只允许预览和逐批确认。开启本身不读取、不投递历史                                                                                                                 |
| `--cloud-limit-fen N` 或 `off`           | off      | 统一云请求月度预留上限，单位为分。0 会阻止所有新百炼请求，包括检索、初始化、上传、轮询。`--reserve-fen N` 设置单次预留下限，至少 1 分，默认 1 分                 |

敏感词文件用 UTF-8 JSON 字符串数组，例如 `["示例项目代号","未公开方案"]`，最多 64 KiB、128 项，每项最多 128 个字符。按字面子串匹配，统一全半角、大小写并去除格式控制字符。词表保存在本地配置，不应填真实密钥。规则覆盖原始记录、钉钉内容、可提取的文档文字、检索词、任务轨迹和归纳。图片、改写和未识别的敏感信息仍需人为判断。设置不会撤销已发送的内容。

**历史补归档**

先运行 `pctx permissions --backfill manual`。每次仅处理显式指定的范围，预览不调用百炼。示例中的 TOKEN 换成预览返回的 approval，文件顺序和其他参数须保持一致。

```sh
pctx archive backfill --as knowledge -- ./guide.md ./policy.txt
pctx archive backfill --as knowledge --approve TOKEN -- ./guide.md ./policy.txt
pctx archive backfill --as memory --self -- ./confirmed.txt
pctx archive backfill --dws groups --from 2026-12-15T10:00:00+08:00 --to 2026-12-15T10:30:00+08:00
```

- 本地文件限定 pctx 数据目录之外的 UTF-8 MD、TXT，最多 50 份。默认知识库，每份最多 1 MiB。本人记忆须指定 `--as memory --self`，每份最多 8192 字节。先自行核对来源和发布权，不接收私密、受限、同批重复或已识别的派生内容。
- 钉钉可选 `groups` 或 `direct`。预览和批准均会用绑定账号只读访问钉钉，按时间左闭右开核对本地已登记、未投递、可验证的旧消息。需在当前来源启用前，单次最多 1 小时、100 条合格文本。仅全局 auto 和相应自动渠道已启用时可用。忽略名单、定向和上游限制照常生效。缺发言人、会话类型、版本或原文依据的旧记录跳过。不拉取历史附件，不改采集断点。批准后按当前双模型规则执行。
- 批准码限当前内容、账号、目标及策略，15 分钟内单次使用。变更后重新预览。任务分项执行，部分失败先用 `pctx archive status` 核对回执，不重放整批。

**统一预留预算**

`pctx permissions --cloud-limit-fen 1000` 设置 10 元月度预留上限。`pctx budget --json` 查看 UTC 自然月、累计预留、余额及拦截次数。限制覆盖同一 pctx 本机身份下的百炼模型、记忆、知识库和初始化请求。每次发送前用 SQLite 事务预留，上传、轮询和再次尝试各自计入，失败不退。关闭后暂停计提，重新开启沿用当月累计，未开启期间不追算。

本地规则取每请求下限和估算值中较高者。模型按请求字节数和声明的输出上限估算，事实、画像、技能分别按 18、25、300 毫元估算，其他请求按单次下限预留。该限制无法保证平台账单封顶，尤其不涵盖持续存储、服务内部计量、独立客户端及钉钉源读取。原有 `--monthly-limit-fen` 记忆抽取专项预算仍单独生效。预算耗尽可能暂停回执核对，应先核实待处理任务。

#### 自动归档与隐私

- 新增的普通日记及独立编写的 Wiki 先做本地检查，再交给模型。Wiki 只将判为知识的原始片段送知识库，不送个人记忆。附有外部来源、引用或文件的 Wiki、Dream 投影和历史文件不自动重扫。主动加 --local 或使用有权的 --scope private 可仅存本地。
- 本地筛查覆盖常见凭据、手机号、邮箱、身份证号、未公开报价提示及私密、草稿、临时、派生标记。规则只能识别部分文字特征，不识别图片内的秘密。禁止依赖自动筛查授权外发。模型判断跳过时，获准片段可能已经提供给模型。
- 画像、兴趣、关注事项和本地技能文件不整份上传。云画像按本人新证据和模板抽取。完整任务轨迹经授权提交百炼原生技能项目，技能版本另行审批。见 [V3.2 记忆规则](docs/v3.2-memory.md)。

#### 发言人与事实主体

五类宿主只有能匹配本机 Orca 本人设备、已接受提交、项目、会话和原文时才会认定本人。Codex 还须匹配轮次，其他宿主要求半分钟内唯一匹配的原生会话提交。独立运行且缺少这些证明时身份保持未知。钉钉按账号及目录映射验证。本人发送不代表事实属于本人。模型分别判断原文片段的主体和去向，省略主语的稳定偏好可进入记忆候选。引用、代拟、冲突和证据不足不自动写入个人记忆。审批、私密控制和撤销仍生效。管控台用量页分别显示发言人、候选、任务及回执，统计当前身份留存的记录。

#### Agent 文档与钉钉附件原件

- 在可信项目内可执行 `pctx deliver --host codex --watch -- reports` 明确授权一个专用交付目录。该目录须在用户主目录的普通项目下，目录内以后新建的直接子文件在稳定五分钟后可自动上传。不要放入未获授权的文件。取消用 `pctx deliver --host codex --unwatch -- reports`。仅编辑既有文件请用 Hook 或明确登记，程序不遍历子目录。
- Orca 仅处理启用后新出现的本地 Bot 交付。交付评论必须和独立的附件认领记录、Bot 所属会话、已接入宿主、项目、权限及时间匹配。按认领 ID 核验单个目录中的唯一文件，原件和提取内容分别保留哈希。首次启动不回填，后台离线超过十分钟的交付可能跳过。聊天中单独出现的路径无效。
- HTML 表格与正文、Mermaid、SVG 文字及结构、正式 JSON/YAML 报告（文件名含 report 等标识，仅 title 和 body 两个字符串字段）及无目录的简单 ZIP 在本地提取，云端仅接收文本。上限 200 万字节，ZIP 最多 32 个纯文本、Markdown 或受支持的图文文件，总解压上限 200 万字节。脚本、外链、样式、复杂压缩包或无法解析的内容留在本地。

新配置默认跟随 V3 auto，旧配置缺少对应权限时保持本地。先用 `pctx permissions --json` 核对身份、空间、知识库及生效状态 `agentDocuments`、`groupAttachments`。确认有权上传后才执行 `pctx permissions --mode auto --agent auto --dingtalk auto --attachments auto`，按需启用内置钉钉插件并重启后台。auto 也会开启上文的日记和授权消息处理，可能产生费用。用 `--agent local`、`--attachments local` 分别退出，`--dingtalk local` 或停用插件也会阻止附件归档。全局 local、search、manual 和默认私密范围均不自动上传原件。

- 在可信项目使用 `pctx connectors install codex`（也支持 claude 或 agy），检查宿主实际加载的 PostToolUse。Codex 仅匹配 apply_patch 声明和成功输出交集，Claude 匹配 Write、Edit、MultiEdit，agy（含 orca 别名）匹配受支持的文件写入或替换事件。Cursor 依靠规则，Desktop 仅提供 MCP。Shell、未安装或不兼容的 hook 需宿主主动声明。只在可信本机执行，CLI 与 stdin 无法认证调用者身份。
- 定稿时在项目目录运行 `pctx deliver --final -- "报告.md"`，下次后台维护立即处理（启动约 2 秒，之后每 30 秒）。普通声明等最后一次写入稳定 5 分钟。只检查登记路径，重启恢复队列。无宿主声明的变更仅留待核对，需重新声明。禁止登记历史、第三方或无权外发的材料。请在处理敏感项目之前关闭此来源，内容检测无法保证识别所有秘密。
- poll 和 live 都要求原账号、明确群聊或私聊、有效消息时间与 openMessageId，以及 DWS 返回的顶层 attachments 元数据。仅用同一账号的 `chat +messages-resource-download` 取原件，mediaId 同时绑定会话与消息，fileId 由钉盘校验访问权。正文、卡片和链接不能授权下载。不同 DWS 版本可能不返回这些字段，缺少证据、原件或授权时不上传，需核对上游能力。
- 支持不超过 10 MiB 的 UTF-8 Markdown、TXT、可提取文字的 PDF（macOS PDFKit）及 DOCX、PPTX、XLSX（系统 Python 3）。检查失败时不发送。通过检查的原始字节使用散列文件名写入关联知识库，不用摘要替代。登记、上传、解析和单文件索引均不保证可检索，仍需检索探针通过。Wiki、技能、画像、关注和兴趣是本地检索、审批和偏好状态，此通道不会同步这些文件。

Outside V3, with Bailian enabled and Memory configured, pctx submits new DingTalk messages to Memory `add-async` in batches of at most 50. Only identified self messages use the user role. Other speakers are labeled as context. The account hash, conversation, sender, message ID and time accompany each batch. Private chats marked with scope `private` stay local unless `syncPrivate` is enabled. The checkpoint advances on acceptance. pctx does not poll for completion or replay previously processed history.

DingTalk journal copies cannot enter Dream. Original messages require a current grant for the specific channel and explicit cloud synthesis authorization. Local mode never requires cloud inference.

Collected Markdown is stored under `sources/plugin-dingtalk-dws/<account hash>/minutes/` in the pctx home. Each meeting has one local file with its source link, summary and available decisions and action items. Delayed results retry with backoff across daemon restarts. When Knowledge sync is configured, only minutes from conversations in `minutesAutoKb` upload automatically. Other polled minutes require Inbox approval. Private plugin archives stay local. To check collection counts, run `pctx logs --module plugin` and look for `dws.minutes_polled`.

Poll also checks links and cards in confirmed group messages for DingTalk text documents. It resolves AliDocs node links (including document shortcuts) and edit/preview links under the same DWS profile. Each accessible document has one local JSON summary in `sources/plugin-dingtalk-dws/<account hash>/documents/`, with its title, revision when available, content hash and originating messages. Sharing it again refreshes the summary and adds the source. The local summary is never used for Knowledge ingestion. With Knowledge sync configured, approve the Inbox candidate to recheck access and send the complete, unchanged document. A changed version requires a new candidate. Access denials are skipped for that message; transient failures retry up to five attempts. External share short links (`/i/p/`), ordinary files and spreadsheets are outside this collector. Logs report `newDocumentRefs` and `dws.documents_polled` counts.

To explicitly backfill older messages when enabling a disabled plugin in poll mode, pass `--since` with an ISO timestamp to `pctx plugin enable dingtalk-dws`.

Community plugins can be registered via `pctx plugin add <id> <npm-pkg-or-esm-path> --scope default`.

### V3 手动云归档

手动模式执行 pctx permissions --mode manual。使用当前百炼空间和已关联的库。pctx archive status 查看任务，pctx permissions 查看配置状态。

- `pctx query "检索词" --mode hybrid --scope default` 默认或加 `--cloud` 时，每次都向获准的 Memory 和知识库发送简短检索词，再合并本地结果。请勿输入整段会话。需要仅本地时加 `--no-cloud`（兼容 `--local`）。private 查询不出网。MCP `context_recall`、HTTP 和 SDK 使用布尔值 `cloud`，省略等于 true。详见[查询权限和各库状态](docs/recall-processing.md)。
- 自动召回用 `pctx permissions --host codex --recall smart` 设置。smart 先查本机再查云端，parallel 同时查两端。两者在授权范围内从当前问题提取简短主题词，即使本地命中也会查云，可复用有效结果。仅本机用 local，关闭自动召回用 off。
- `pctx archive plan note.md --allow-model --self` 明确允许将选定文件发给 Plus 拆分，将通过校验的陈述逐条交给 Decision 判断，可能产生费用。仅本人陈述使用 `--self`。输出将显示原文范围和建议，尚未写库。明确用途可改用 `--as knowledge` 或 `--as memory --self`，不调用两个模型。
- 核对预览后执行 `pctx archive approve PLAN note.md --knowledge` 或 `--memory`。两个选项可一起使用，各自批准该库所有 candidate 片段。A 为知识摘录，附检索核验标记。B 为本人原话，用 messages 提交抽取。review 和 skip 不发送。文件改动、目标变更或计划超过 15 分钟时需重新生成。
- `pctx archive status PLAN` 查看任务。pending 等待后续核验，done 表示已核验，empty 表示抽取完成但无节点，unknown 需核对结果，不能直接重发。守护进程独立检查已批准任务的回执。用 `pctx usage summary` 查看 pctx 调用统计。

手动选择 UTF-8 的 .md 或 .txt，拆分和记忆上限 8192 字节，直接知识归档上限 1 MiB。勿选含敏感信息或未经许可的材料。本地上下文目录、隐藏文件及符号链接不可选。V3 关闭旧版 kb sync 与插件原文直传。自动分流使用上文所述的独立权限。

### 新安装如何选择权限

1. 本地使用可直接初始化并运行后台。要让某个 Agent 调用 pctx，按宿主安装连接器。不会自动监控整个磁盘。
2. 钉钉采集需先安装并登录 DWS，确认账号、会话、忽略名单、私聊和纪要范围，再启用内置插件。doctor 只检查命令可用性，实际可读范围取决于钉钉账号。poll 从启用点开始，历史消息另用 --since。纪要扫描可能回看最近 7 天。
3. 全新配置默认启用 V3、百炼和自动归档。已有配置保留原选择。旧版可能自动提交钉钉消息到 Memory，请先查看 pctx permissions，再决定是否启用 V3。
4. 本地 Dream 默认每天 23 点治理日记。自动模式关联完整知识库后同时启用云归纳，保留明确关闭的决定。手动模式可用 pctx dream enable-cloud --knowledge 独立授权。pctx dream status 查看状态，pctx dream disable-cloud 单独关闭。修改后重启后台。

   云端 Dream 串行处理本轮开始时的完整主题。旧配置 maxUnits 仍用于本地治理，不限制云端主题。单条等待关联证据，信息不足时等新证据，已结束的无结论记录不自动重跑。长主题先分段提取原句，再整体判断，仍超限则留审。用 `pctx dream history --json` 核对各来源与任务回执，送模条数按原文去重，模型次数包含分段请求。

   同一身份和授权目标下，Dream 汇总获准主动归纳、可公开复用的独立原文。群聊、普通私聊、各项目和不同 Agent 的用户输入、日记都可同批，来源用于核权、追溯和统计。公开指在现有授权内可复用，不会开放给其他用户。私密、高风险、缺少权限或版本证明的内容不参与。仅参考材料不能补足证据数。撤权后重新核验依赖它的知识。

   本地按整组共有的关键词或具体标题筛选候选，建议使用具体的【主题】并在正文写明对象。仅时间相近或间接相关不足以归组，纯同义表达可能漏配。云端核对对象与条件，逐条引用独立原文。长主题按请求容量分段，不限制来源数或每组 8 条。

   用 `pctx dream --dry-run --json` 查看 `jointCandidates`（有值时为多来源候选主题数）。预览不做远端隐私判定，待判材料不计入。历史 `jointRequests` 按实际共同送模请求计数，分段或重试可能多次。历史 `jointClaims` 统计本轮自动提交时逐条引用多个来源的结论，`pctx dream usage --json` 仅统计当前仍可验证复用的逐条联合引用。旧记录缺字段时不推断。

   对于已开启归纳且支持配对回复事件的宿主，在同一会话 30 分钟内紧接着输入「确认上述方案，允许 Dream 引用上一条回复」，可让上一条符合安全检查的短回复作为参考。可在确认前添加【主题】。仍须有两条独立原文支持结论。

5. 云 Dream 复核开启后新增的普通日记、Agent 用户原话及单独授权的群聊和私聊原消息。私密段、钉钉日记副本、手改旧文件、来源不明、疑似凭据及超过 8192 字节的段落不参加。使用 `pctx curate ... --local` 可让本次日记留在本机。同一授权内至少两条独立原文支持同一话题才会归纳。可用「【话题名】」开头明确话题。正式文档单独入库，Dream 以已核验版本的片段摘要值检查覆盖，匹配明确话题时可取回校验一致的短句。按需参考内容不算独立证据。
6. `pctx dream --dry-run` 只做本地预览。待语义确认的输入可能不计入预览。`pctx dream --if-due` 检查错过的窗口，`pctx dream` 手动执行。仅归纳结果和核验标记写入知识库，不自动写 Memory。冲突和修订候选暂停。异步任务以索引和检索验证为准。
   长主题分片只返回原句编号。格式不符时每片最多纠正一次，仍失败只把该片涉及的原文留审，其余原文等待重新分组。最终归纳使用本批非空原文的 E 编号，引用重复、越界或指向未选中原文的结论单独剔除。全部引用无效或格式错误时最多纠正一次。历史的 validation 记录校验阶段、错误类别及计数，不记录响应原文。
   使用 `pctx dream failed-batches <unix-ms> --json` 查看原运行中的失败批次。用 `pctx dream recover-batch <unix-ms> <条数> <批次ID> --dry-run --json` 预览，确认后把 `--dry-run` 换为 `execute`。仅允许无参考材料、原件和授权完整且尚未投递的格式或引用失败批次，执行时重新核验并一次性领取，不处理其他主题。
7. `pctx dream history --json` 查看最近 50 次归纳的来源计数、原因和任务状态，`pctx dream show --latest` 查看最近一次。明细需当前身份和权限。`pctx dream retry --failed` 会重新取证并可能再次调用模型，不领取无关新材料。限流按 1、5、15、60 分钟及更晚的服务端要求退避。权限拒绝暂停本次授权域，未知写入不重发。

### 隐私、来源与审核

在 Web 隐私页分别设置自动检测、逻辑、语义和私密同步。语义检测会向已授权模型发送片段，默认关闭。疑义材料会等待确认，即使开启私密同步也不会自动归档。停采、仅本地、凭据保护及父级限制优先。来源页分别管理采集、实时同步和 Dream 的主动归纳、按需参考或排除。旧版聊天实时授权不会自动扩展到夜间。仅在确实需要时运行 `pctx sources set dingtalk.direct --dream active` 或为 dingtalk.group 单独授权。

- 用 `pctx privacy scopes` 查看本机已识别的对象。先执行 `pctx privacy mark --scope-id <id> --scope local --preview`，确认后去掉 --preview。inherit 恢复继承，不补传旧内容。
- 用 `pctx privacy records` 查看判定。确认误判后可执行 `pctx privacy mark --record <id> --scope ordinary`。记录纠正不能解除上级限制。
- 用 `pctx dream reviews --json` 查看候选。将返回的 id 和 expires 原样填入 `pctx dream approve <id> --expires <ms>`。reject 驳回，renew 重新核实。过期或证据改变时先复查。批准知识修订可能发起云写入，新版本核验成功后才在本机替换旧版。
- 本人可用 `pctx curate '关注事项：周三复核' --self`、`兴趣：摄影`、`画像：语言：中文` 或 `技能：检查：先看摘要` 维护本地条目。画像和技能需审批。用 `pctx dream configure focus off` 或 `pctx dream configure interest off` 关闭对应维护，on 开启。

本机 API 需携带后台令牌并具备对应权限。GET /v1/privacy/scopes、/v1/dream/history 和 /v1/dream/reviews 分别列出对象、历史及审核项。POST /v1/dream/reviews 接受 `{"action":"configure","kind":"focus","enabled":false}` 或带 id、expires 的 approve、reject、renew。POST /v1/dream/retry 的 `{"failed":true}` 会重新核实失败项并可能触发模型。修改隐私与来源策略先用 preview 预览，提交时带上当前版本，遇到版本冲突须刷新重查。

[隔离验收及限制](docs/dream-isolated-validation.md)

### Dream 知识复用

- `pctx dream usage --json` 查看当前身份的知识任务、来源、结论数及复用统计。当前目录最近 50 条已返回的引用可用于核对反馈。明细授权关闭时不增加复用记录。
- `pctx dream repair-links all --json` 仅预览。可用任务 ID 替代 all。加上位置参数 `execute` 后，仅对缺少旧版依据位置的任务用已有文件标记查询百炼。只读取对应云文件的依据编号，重建正文及带标记的上传内容并校验两份摘要。成功仅保存依据映射，不重传、不重新归纳。未匹配、已失效及存在歧义的记录不开放。
- 公开结论可跨宿主和项目检索，返回前校验整个来源链。云片段须来自同一文件且包含完整结论。每条结论单独返回，省略或开启云端查询仍按原授权查云，`--no-cloud` 仅查本地。
- `pctx dream share <任务ID> <宿主> <项目绝对目录>` 只给指定已接入的宿主和目录共享这一版可核验的归纳结论，不授权原聊天。用相同参数执行 `pctx dream unshare` 撤销。仅支持来源权限明确的 Agent 和钉钉笔记，含未核实引用或外部文档的归纳暂不跨域共享。撤销影响后续查询，无法收回已送入宿主的文本。
- 在原项目目录执行 `pctx dream feedback <trace> <ref> used` 确认可核验的实际采纳。可将 used 换成 injected 或 cited，分别确认 Hook 注入或引用。只接受已返回的引用，各阶段重复提交只计一次。统计以单次请求和结论为单位，同一结论本地和云端都命中只计一次。Hook 返回不代表宿主读到。能配对的同轮助手回复明确包含方括号包裹的引用 ID 时也计入引用。同轮自动引用要求可核对的轮次和成功写出的 Hook。未确认的使用情况未知。复用统计不存问题、回答或结论原文。

- 开启明细时，已绑定的 MCP 提供 `context_feedback`。仅用本轮 Hook 或主动查询返回的 `traceId`、Dream 引用 `ref` 和事件 `received`、`cited` 或 `used` 提交本地回执。校验宿主、项目、来源有效性和召回有效期，禁止附加正文。Hook 写出仅表示标准输出成功。自动召回的明确接收回执或手工确认计入注入。Agent 自报引用和自报采纳单列，实际采纳以人工核实为准。未回执不表示未使用。常驻 MCP 客户端需重连后才能发现新工具。
