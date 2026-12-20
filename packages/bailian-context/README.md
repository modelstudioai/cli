# `bailian-context` (`pctx`)

Local-First Personal Agent Context engine in `modelstudioai/cli` (`packages/bailian-context`).

- **CLI command**: `pctx`
- **Local data home**: `~/.bailian-context/` (override with `PCTX_HOME`)
- V3 uses explicit visibility scopes. Private records stay local. The old sync-private and include-private options do not authorize V3 cloud access.
- **Design & Spec**: [`docs/context/design.md`](../../docs/context/design.md) · [`docs/context/spec.md`](../../docs/context/spec.md) · [`docs/context/plan.md`](../../docs/context/plan.md)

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

在本地 Web 的「初始化与权限」页查看或更改设置，也可使用以下命令。常驻后台需要重启以加载新权限。

```bash
pctx permissions
pctx permissions --mode manual
pctx permissions --dingtalk local
pctx permissions --default-scope private
pctx curate "这条记录只保存在本机" --scope private
pctx query "仅在本机检索" --scope private
```

|模式|允许的操作|
|---|---|
|local|仅本地处理，关闭百炼|
|search|增加普通查询的云端检索|
|manual|增加手动授权的模型判断与批准后投递|
|auto|合格的新日记和原创 Wiki 自动分流，符合条件的内容写库，启用的 Dream 归纳新合格日记|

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

|参数|默认|行为|
|---|---|---|
|`--wiki auto` 或 `local`|auto|控制新增原创 Wiki 的自动分流，合格片段仅入知识库|
|`--daily auto` 或 `local`|auto|仅控制普通日记即时分流。夜间归纳独立，需同时关闭时另用 `pctx dream disable-cloud`。单条禁止外发用 `--scope private`|
|`--facts auto` 或 `manual`|auto|关闭后不自动写事实，仍可显式批准。知识、画像和前置模型判断独立|
|`--skill-review manual` 或 `auto`|manual|仅在全局 auto 下，对 `pctx memory task` 主动提供的已完成、已验证、可复用轨迹自动送百炼抽取。使用前仍须按版本批准。`--review-only` 可单次保留待审，不扫描会话历史|
|`--sensitive-file ./terms.json` 或 `off`|无附加词|替换或清空附加的禁止外发词。内置规则和 private 限制一直生效|
|`--backfill off` 或 `manual`|off|只允许预览和逐批确认。开启本身不读取、不投递历史|
|`--cloud-limit-fen N` 或 `off`|off|统一云请求月度预留上限，单位为分。0 会阻止所有新百炼请求，包括检索、初始化、上传、轮询。`--reserve-fen N` 设置单次预留下限，至少 1 分，默认 1 分|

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

#### Agent 文档与钉钉附件原件

新配置默认跟随 V3 auto，旧配置缺少对应权限时保持本地。先用 `pctx permissions --json` 核对身份、空间、知识库及生效状态 `agentDocuments`、`groupAttachments`。确认有权上传后才执行 `pctx permissions --mode auto --agent auto --dingtalk auto --attachments auto`，按需启用内置钉钉插件并重启后台。auto 也会开启上文的日记和授权消息处理，可能产生费用。用 `--agent local`、`--attachments local` 分别退出，`--dingtalk local` 或停用插件也会阻止附件归档。全局 local、search、manual 和默认私密范围均不自动上传原件。

- 在可信项目使用 `pctx connectors install codex`（也支持 claude 或 agy），检查宿主实际加载的 PostToolUse。Codex 仅匹配 apply_patch 声明和成功输出交集，Claude 匹配 Write、Edit、MultiEdit，agy（含 orca 别名）匹配受支持的文件写入或替换事件。Cursor 依靠规则，Desktop 仅提供 MCP。Shell、未安装或不兼容的 hook 需宿主主动声明。只在可信本机执行，CLI 与 stdin 无法认证调用者身份。
- 定稿时在项目目录运行 `pctx deliver --final -- "报告.md"`，下次后台维护立即处理（启动约 2 秒，之后每 30 秒）。普通声明等最后一次写入稳定 5 分钟。只检查登记路径，重启恢复队列。无宿主声明的变更仅留待核对，需重新声明。禁止登记历史、第三方或无权外发的材料。请在处理敏感项目之前关闭此来源，内容检测无法保证识别所有秘密。
- poll 和 live 都要求原账号、明确群聊或私聊、有效消息时间与 openMessageId，以及 DWS 返回的顶层 attachments 元数据。仅用同一账号的 `chat +messages-resource-download` 取原件，mediaId 同时绑定会话与消息，fileId 由钉盘校验访问权。正文、卡片和链接不能授权下载。不同 DWS 版本可能不返回这些字段，缺少证据、原件或授权时不上传，需核对上游能力。
- 支持不超过 10 MiB 的 UTF-8 Markdown、TXT、可提取文字的 PDF（macOS PDFKit）及 DOCX、PPTX、XLSX（系统 Python 3）。检查失败时不发送。通过检查的原始字节使用散列文件名写入关联知识库，不用摘要替代。登记、上传、解析和单文件索引均不保证可检索，仍需检索探针通过。Wiki、技能、画像、关注和兴趣是本地检索、审批和偏好状态，此通道不会同步这些文件。

Outside V3, with Bailian enabled and Memory configured, pctx submits new DingTalk messages to Memory `add-async` in batches of at most 50. Only identified self messages use the user role. Other speakers are labeled as context. The account hash, conversation, sender, message ID and time accompany each batch. Private chats marked with scope `private` stay local unless `syncPrivate` is enabled. The checkpoint advances on acceptance. pctx does not poll for completion or replay previously processed history.

V3 local collection excludes DingTalk from Dream. Automatic mode can call Plus and Decision for eligible new local notes. Local mode never requires cloud inference.

Collected Markdown is stored under `sources/plugin-dingtalk-dws/<account hash>/minutes/` in the pctx home. Each meeting has one local file with its source link, summary and available decisions and action items. Delayed results retry with backoff across daemon restarts. When Knowledge sync is configured, only minutes from conversations in `minutesAutoKb` upload automatically. Other polled minutes require Inbox approval. Private plugin archives stay local. To check collection counts, run `pctx logs --module plugin` and look for `dws.minutes_polled`.

Poll also checks links and cards in confirmed group messages for DingTalk text documents. It resolves AliDocs node links (including document shortcuts) and edit/preview links under the same DWS profile. Each accessible document has one local JSON summary in `sources/plugin-dingtalk-dws/<account hash>/documents/`, with its title, revision when available, content hash and originating messages. Sharing it again refreshes the summary and adds the source. The local summary is never used for Knowledge ingestion. With Knowledge sync configured, approve the Inbox candidate to recheck access and send the complete, unchanged document. A changed version requires a new candidate. Access denials are skipped for that message; transient failures retry up to five attempts. External share short links (`/i/p/`), ordinary files and spreadsheets are outside this collector. Logs report `newDocumentRefs` and `dws.documents_polled` counts.

To explicitly backfill older messages when enabling a disabled plugin in poll mode, pass `--since` with an ISO timestamp to `pctx plugin enable dingtalk-dws`.

Community plugins can be registered via `pctx plugin add <id> <npm-pkg-or-esm-path> --scope default`.

### V3 手动云归档

手动模式执行 pctx permissions --mode manual。使用当前百炼空间和已关联的库。pctx archive status 查看任务，pctx permissions 查看配置状态。

- `pctx query "检索词" --mode hybrid --scope default` 优先查本地，需要时发送检索词到 Memory 和知识库。仅本地查询加 `--local`。private 查询不出网。
- `pctx archive plan note.md --allow-model --self` 明确允许将选定文件发给 Plus 拆分，将通过校验的陈述逐条交给 Decision 判断，可能产生费用。仅本人陈述使用 `--self`。输出将显示原文范围和建议，尚未写库。明确用途可改用 `--as knowledge` 或 `--as memory --self`，不调用两个模型。
- 核对预览后执行 `pctx archive approve PLAN note.md --knowledge` 或 `--memory`。两个选项可一起使用，各自批准该库所有 candidate 片段。A 为知识摘录，附检索核验标记。B 为本人原话，用 messages 提交抽取。review 和 skip 不发送。文件改动、目标变更或计划超过 15 分钟时需重新生成。
- `pctx archive status PLAN` 查看任务。pending 等待后续核验，done 表示已核验，empty 表示抽取完成但无节点，unknown 需核对结果，不能直接重发。守护进程独立检查已批准任务的回执。用 `pctx usage summary` 查看 pctx 调用统计。

手动选择 UTF-8 的 .md 或 .txt，拆分和记忆上限 8192 字节，直接知识归档上限 1 MiB。勿选含敏感信息或未经许可的材料。本地上下文目录、隐藏文件及符号链接不可选。V3 关闭旧版 kb sync 与插件原文直传。自动分流使用上文所述的独立权限。

### 新安装如何选择权限

1. 本地使用可直接初始化并运行后台。要让某个 Agent 调用 pctx，按宿主安装连接器。不会自动监控整个磁盘。
2. 钉钉采集需先安装并登录 DWS，确认账号、会话、忽略名单、私聊和纪要范围，再启用内置插件。doctor 只检查命令可用性，实际可读范围取决于钉钉账号。poll 从启用点开始，历史消息另用 --since。纪要扫描可能回看最近 7 天。
3. 全新配置默认启用 V3、百炼和自动归档。已有配置保留原选择。旧版可能自动提交钉钉消息到 Memory，请先查看 pctx permissions，再决定是否启用 V3。
4. 本地 Dream 默认每天 23 点治理日记。自动模式关联完整知识库后同时启用云归纳，保留明确关闭的决定。手动模式可用 pctx dream enable-cloud --knowledge 独立授权。pctx dream status 查看状态，pctx dream disable-cloud 单独关闭。修改后重启后台。
5. 云 Dream 仅纳入开启后经 curate 新增、能复核原始段落的 default 本地记录。私密段、钉钉采集、手工改动的旧文件、来源不明、疑似凭据及超过 8192 字节的段落不参加。使用 `pctx curate ... --local` 可让本次日记留在本机。至少两条不同记录才发送正文给 Plus，未到数量就等待。仅归纳结果和核验标记写入知识库，不自动写 Memory。冲突或无法核验的结果暂停，异步任务以索引和检索验证为准。dry-run 不推理、不写库。
