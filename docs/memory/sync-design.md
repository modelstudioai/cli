# Memory CLI 本地记忆同步设计

**状态：已实现，默认按段直存。**

开发者可以把本机 Agent 已整理的记忆写入百炼，随后使用相同的库和实体 ID 通过 `memory list` 或 `memory search` 回读。每次显式运行 `bl memory sync` 都全量处理选定来源中的记忆文件或 IDE 记忆记录。CLI 负责发现、解析和分段，Memory 服务沿用现有异步写入协议。

## 同步流程

```mermaid
flowchart TD
    A["选择一个来源：文件、目录或 Agent"] --> B["读取匹配的文件或 IDE 记忆记录，解析正文和适用范围"]
    B --> C{"本次是否开启抽取？"}
    C -->|开启| D["构造 messages：每份文本或每条结构化记录一条消息"]
    C -->|关闭| E["构造 custom_content：每段最多 512 个 UTF-16 代码单元"]
    D --> F["汇总各项输入的分段、预计 Add 次数及无法处理的内容"]
    E --> F
    F --> G{"是否指定 --dry-run？"}
    G -->|是| H["显示目标、待提交正文和预计次数，结束预览"]
    G -->|否| I["向目标实体提交可处理的内容，调用 POST /add-async"]
    I --> J["按事件 ID 查询处理结果，汇总成功、失败或待确认项"]
```

## 命令契约

| 参数                      | 是否必填   | 行为                                                                                     |
| ------------------------- | ---------- | ---------------------------------------------------------------------------------------- |
| `--file <path>`           | 来源三选一 | 读取一个受支持的 UTF-8 记忆文件，格式见下表。                                            |
| `--dir <path>`            | 来源三选一 | 递归扫描指定目录及各级子目录内的受支持文件，沿用 `knowledge doc sync --dir` 的目录语义。 |
| `--agent <name>`          | 来源三选一 | 按 Agent 类型定位本地记忆。取值和适用平台见[自动发现来源表](#按-agent-发现来源)。        |
| `--user-id <id>`          | 必填       | 接收记忆的实体 ID。                                                                      |
| `--workspace-id <id>`     | 可选       | 指定目标工作空间，省略时沿用现有 CLI 的环境变量或配置。                                  |
| `--library-id <id>`       | 可选       | 指定目标记忆库，省略时使用默认库。                                                       |
| `--project-id <id>`       | 可选       | 指定一条目标记忆规则，省略时使用服务端默认规则。                                         |
| `--extract [true\|false]` | 可选       | 省略或传 `false` 时按段直存。单写 `--extract` 或传 `true` 时开启抽取。                   |
| `--dry-run`               | 可选，全局 | 本地预览文件、分段、请求正文及预计 Add 次数，写入请求数为零。                            |
| `--output <text\|json>`   | 可选，全局 | 选择可读文本或供脚本、Agent 使用的 JSON 输出。                                           |

例如，`bl memory sync --agent codex --user-id me --extract --dry-run` 预览抽取请求；`bl memory sync --file ./preferences.md --user-id me` 直接保存文件正文。

## 文件类型与目录遍历

两个入口共用下表。扩展名忽略大小写，文件按 UTF-8 读取。

| 格式                       | 首版识别规则                                                                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.md`、`.markdown`、`.mdc` | Markdown 正文；MDC 另解析规则文件头。                                                                                                                                                                              |
| `.txt`                     | 纯文本正文，空行分段，单个换行保留。                                                                                                                                                                               |
| `.json`、`.jsonl`          | 接受显式记忆记录，如 `{"memory":"偏好简短回答"}`；也接受 `{"type":"memory","content":"偏好简短回答"}`。正文字段须为字符串。JSON 支持单条或记录数组，JSONL 每个非空行一条。仅取声明的记忆正文，保持记录顺序和边界。 |

结构化文件先完整校验再规划提交。首版不推断任意 JSON 对象中哪个字段代表记忆，例如配置或聊天日志里的普通 `content`。直接指定格式不支持或结构不匹配的文件时返回错误；目录扫描时跳过该文件、记录原因并继续。

- `--dir` 默认递归到所有层级，扫描范围以指定目录为根。沿用 Knowledge 的遍历约定，跳过 `.git/`、`node_modules/`、`.bailian/` 及符号链接，避免沿链接走出目录或形成循环。其他隐藏子目录也参与扫描，例如 `.cursor/rules/`。
- 手工指定目录时按格式收集文件，包括目录中的 `README.md`、`AGENTS.md` 等。按 Agent 的存储布局识别记忆是 `--agent` 的行为。
- `--dry-run` 按相对路径列出命中文件及跳过原因。目录内没有匹配文件时，显示命中 0 个文件、预计 0 次 Add。

## macOS 与 Windows 兼容性

`--file`、`--dir` 和写入参数在两端相同。下面的相对路径示例可在 macOS 终端和 Windows PowerShell 中直接使用：

```console
bl memory sync --dir "./测试项目/记忆 归档" --user-id me --dry-run
```

- **路径与文件内容**。文件访问使用 Node 原生路径和文件系统 API，按当前工作目录解析相对路径；Windows 接受盘符绝对路径和可访问的 UNC 共享路径。仅在相对路径排序和输出时将本机分隔符统一为 `/`，保留文件名大小写。目录遍历跳过符号链接和 Windows 目录联接（junction）。解析前去除文件起始的 UTF-8 BOM，将 CRLF 统一为 LF；行号、分段和长度限制均基于该文本。同样的正文应产生相同的请求计划。[Node.js 路径语义](https://nodejs.org/api/path.html#windows-vs-posix)
- **Agent 来源**。项目内相对路径从选中的项目解析；用户目录用 `os.homedir()` 定位。命令帮助只列出当前平台在来源表中支持的取值。遇到当前平台不支持的取值时返回用法错误，并列出可用值。[Node.js 用户主目录](https://nodejs.org/api/os.html#oshomedir)

### Windows 用户如何使用

`bl memory sync --help` 展示 `--file`、`--dir`、`--agent` 三种来源。在 Windows PowerShell 中运行时，`--agent` 的可选值为 `codex`、`antigravity-rules`、`claude`、`qwen`、`gemini`、`openclaw`、`qwenwork`。这份列表表示当前系统支持的来源，实际同步还需要相应客户端已生成本地记忆。macOS 的同一条帮助额外展示 `qoder-app`、`qoder-ide`，说明适用于国际版。

已有 Codex 本地记忆时，可以用第一条命令预览。对于 Qoder App，在「设置 → 记忆」打开目录后，将所选主题文件的完整路径粘贴到提示中（含空格的路径无需另加引号）。Qoder IDE 用户可先通过 App 的「设置 → 数据导入」选择 IDE 记忆。`me` 为示例目标实体 ID，运行时换成实际值。

```powershell
bl memory sync --agent codex --user-id me --dry-run

$memoryFile = Read-Host "请输入记忆文件的完整路径"
bl memory sync --file "$memoryFile" --user-id me --dry-run
```

核对预览中的目标、正文和请求次数后，移除 `--dry-run` 即可提交。若用户从 macOS 示例复制了 `--agent qoder-ide`，Windows 在参数解析阶段返回用法错误并列出上述七个值，写入请求数为零。Windows 帮助的示例区同时展示 `--file` 的用法，方便用户切换来源。

## 按 Agent 发现来源

`--agent` 先解析来源，再进入与 `--file` 相同的读取和规划流程。按相对路径排序，预览列出使用的记忆目录和选中的文件。已识别的空目录正常返回 0 个请求；无法定位来源或识别布局时，报告检查过的位置，并提示用 `--file` 或 `--dir` 指向实际文件。

| Agent                                                  | 定位与选择                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex（`codex`）                                       | 尊重 `CODEX_HOME`，默认根为 `~/.codex`；兼容 `memories/`、`memories_v2/`。优先采用显式版本对应的存储；CLI 未指定版本时沿用已有 v1，新的主目录默认用 v2，显式关闭双写时按官方规则用 v1，迁移期只读一个已识别的有效来源。首版选择整理后的 `MEMORY.md`，缺失时使用 `memory_summary.md`。预览标明这是用户级存储，可包含多个项目。                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Qoder App 国际版（macOS，`qoder-app`）                 | 使用桌面端配置根（国际版默认 `~/.qoder`，尊重其生效的配置目录）下的 `projects/<project-key>/memory/`，按当前工作区选择主题 Markdown；`MEMORY.md` 中的索引链接仅用于导航。全局记忆目录 `<配置根>/memory/` 可通过 `--dir` 显式同步。CLI 与 App 可能指向同一目录，预览列出实际来源。[App 记忆](https://docs.qoder.com/qoder/memory)                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Qoder IDE 国际版（macOS，`qoder-ide`）                 | macOS 国际版适配器只读打开 `~/Library/Application Support/Qoder/SharedClientCache/cache/db/local.db`，从 `agent_memory` 取当前项目的有效长期记忆。每条记录作为一份逻辑输入，保留标题与正文，沿用同一套分段和写入流程。[官方 IDE 数据导入](https://docs.qoder.com/qoder/data-import)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Google Antigravity App 项目规则（`antigravity-rules`） | 选择当前项目 `.agents/rules/` 直属的有效 Markdown 规则，包含用户通过 `/learn` 确认并保存到该目录的规则。预览标记为「项目规则」。来源范围见下文。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Claude Code（`claude`）                                | 读取用户配置中的 `autoMemoryDirectory`（项目配置存在不同覆盖值时，提示从 `/memory` 选取实际来源），或在同时设置 `CLAUDE_CONFIG_DIR` 和 `CLAUDE_CODE_PROJECT_DIR_NAME`（Claude Code 2.1.234 起）时读取配置的 `projects/<项目名>/memory/`。预览标明显式配置可由多个项目共享。使用默认项目目录时，通过下文的文件入口选择。收集主题 Markdown；`MEMORY.md` 中纯导航行只用于定位，独立记忆正文仍纳入。可在 Claude Code 的 `/memory` 面板打开当前 Auto Memory 目录。[Claude Code Memory](https://code.claude.com/docs/en/memory)                                                                                                                                                                                                                                                                            |
| Qwen Code（`qwen`）                                    | 使用当前 checkout 的 `~/.qwen/projects/<project>/memory/`。按 Qwen 的 worktree 映射读取主题文件和 `pinned/` 里的记忆；即使生成的 `MEMORY.md` 索引因长度截断也能找到主题正文。用户级记忆可显式选择 `--dir ~/.qwen/memories`。按客户端版本解析记忆目录。当前上游用 `getProjectKey` 生成带路径散列的键；旧版只替换特殊字符，多个中文项目名可能落到同一目录。旧目录缺乏唯一归属时跳过，用户可通过 `/memory → Open auto-memory folder` 核对。[记忆目录实现](https://github.com/QwenLM/qwen-code/blob/f55bc1adb36b57cc2a5408680c1717c81fda3492/packages/core/src/memory/paths.ts) · [路径转换](https://github.com/QwenLM/qwen-code/blob/f55bc1adb36b57cc2a5408680c1717c81fda3492/packages/core/src/utils/paths.ts) · [Qwen Code Memory](https://qwenlm.github.io/qwen-code-docs/en/users/features/memory/) |
| Gemini CLI（`gemini`）                                 | 首期自动选择当前项目的私有记忆，只读查询客户端运行时目录中的 `projects.json`，按项目登记的短标识定位 `tmp/<project>/memory/`。与客户端一致，Windows 先解析绝对路径再转小写；存在 `.project_root` 时核对归属。仅从此处选取生效的 Markdown 记忆。候选补丁 `.inbox/`、聊天目录和技能文件不在选择范围内。项目共享 `GEMINI.md` 和个人 `~/.gemini/GEMINI.md` 通过 `--file` 显式选择。[记忆分层](https://geminicli.com/docs/tools/memory/) · [候选补丁](https://geminicli.com/docs/cli/auto-memory/) · [存储目录](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/config/storage.ts) · [项目登记与归属](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/config/projectRegistry.ts)                                                                          |
| OpenClaw（`openclaw`）                                 | 解析本机配置的 Agent 工作区，默认工作区为 `~/.openclaw/workspace`。只选其长期记忆 `MEMORY.md`。有多个工作区时优先选与当前目录唯一匹配的工作区，无法确定时提示显式指定文件；Windows 原生安装与 WSL2 分别使用运行 Agent 的环境和工作区，WSL2 用户可在同一发行版内运行同步。每日笔记可另用 `--file` 或 `--dir` 选择。[工作区说明](https://docs.openclaw.ai/concepts/agent-workspace) · [Windows 部署方式](https://docs.openclaw.ai/platforms/windows)                                                                                                                                                                                                                                                                                                                                                   |
| 千问办公桌面端（`qwenwork`）                           | 读取用户级长期记忆 `~/.qwenworkcn/awareness/main/MEMORY.md`，兼容官方另一份说明中的 `~/.qwenwork/awareness/main/MEMORY.md`。两处都有内容且无法确认当前来源时列出候选。可从记忆页的「存储位置 → 打开所在文件夹」在资源管理器或 Finder 中确认，再用 `--file` 指定 `MEMORY.md`。画像、人格、短期日记可单独显式选择。[千问办公记忆](https://docs.qwenwork.cn/desktop/memory) · [阿里云存储说明](https://www.alibabacloud.com/help/zh/qwenwork/awareness)                                                                                                                                                                                                                                                                                                                                                 |

表中注明 macOS 的取值仅在该平台提供。具体版本布局由对应的来源解析器识别，目录扫描范围限定在选中的来源内。[Codex 本地记忆](https://developers.openai.com/codex/memories/) · [Codex 记忆产物](https://github.com/openai/codex/blob/main/codex-rs/memories/read/src/usage.rs)

### Qoder 桌面来源解析

- **App 项目标识**。按 App 0.5.20 的规则对选中的工作区根做绝对路径解析，已有目录取真实路径；将每个非 ASCII 字母数字的 UTF-16 代码单元替换为 `-`。结果超过 200 个单位时，取前 200 个、追加 `-` 和原路径散列：初值 5381，按 UTF-16 单位执行 JavaScript 的 `h = (h * 33) ^ codeUnit`，最后对绝对值转 36 进制。只读取精确匹配的项目目录。空目录报告 0 条，路径归属不明时列出候选供用户显式选择。App 的「设置 → 记忆」也可打开对应文件夹。
- **IDE 数据读取**。使用 SQLite 只读连接和一致的读事务，先检查所需列；库不存在时不能创建新库。选取 `status = 'active'` 且 `type = 'long_term_memory'` 的记录，以 `user_id` 隔离来源账号，以 `scope`、`scope_id` 区分全局和项目。目标参数 `--user-id` 仅表示百炼接收实体。默认只选当前项目；工作区描述文件须映射到明确的项目目录。非空库中若不能确定来源账号或项目，报告原因并停止提交。来源账号或客户端布局不明确时，可走官方 IDE → App 自选记忆导入，再显式选择 App 的主题文件。
- **IDE 记录进入计划**。取非空的 `content` 作为正文，`title` 作为标题；预览显示记录 ID、所属范围、片段及预计请求数。同一数据库内的其他表不参与枚举。SQLite 是 IDE 自动发现的专属读取方式，`--dir` 和 `--file` 仍遵循通用格式表。
- **验收**。App 覆盖配置目录覆盖值、含空格的项目路径、长路径散列、同一主题被索引引用、项目与全局隔离。IDE 覆盖空库、数据库模式不匹配、其他账号及项目记录、已失效及短期记录；通过模拟写入请求检查只提交当前账号、当前项目的有效正文。

### Antigravity App 的项目规则

- **可以自动发现的项目规则**。对 `--agent antigravity-rules`，从当前目录向上定位 Git 工作区根，无 Git 时使用当前目录。在根目录的 `.agents/rules/` 只读取直接子文件 `*.md`，跳过符号链接（含目录链接）。这个位置可以同时保存手写规则和经用户确认的 `/learn` 规则，两者共用同一格式。共享的 `AGENTS.md`、`GEMINI.md` 和自定义清单引用的其他文件可用 `--file` 选择。[官方规则发现说明](https://antigravity.google/docs/rules) · [官方 /learn 保存位置](https://antigravity.google/docs/commands/learn/)
- **保留规则的适用条件**。解析 YAML 文件头中的 `trigger`（`always_on`、`glob`、`model_decision` 或 `manual`）。`glob` 需要 `globs` 或 `glob` 匹配条件，`model_decision` 需要 `description`。预览与每个提交片段保留项目及触发条件；无效规则列入跳过清单。正文中的文件引用保留原文。
- **验收**。用两个工作区、有效和无效的规则文件、嵌套目录、符号链接及会话产物构造样本。从一个工作区的子目录运行，仅该工作区直属的有效规则进入预览；分段后每段保留触发条件。即使存在会话摘要，有效规则为零时预计 Add 次数仍为零。

### 显式选择记忆文件

- **Qoder CLI、Claude Code、WorkBuddy Code CLI**。从客户端的 `/memory` 面板打开当前 Auto Memory 目录，用 `--file` 选择需要同步的主题 Markdown。在 Qoder CLI 中需先启用 Auto-Memory。[Qoder CLI](https://docs.qoder.com/cli/memory) · [Claude Code](https://code.claude.com/docs/en/memory) · [WorkBuddy Code CLI](https://www.codebuddy.cn/docs/cli/memory)
- **TRAE 国内版**。在「设置 → 规则与记忆」中打开当前项目的 `project_memory.md`，将这个文件的路径传给 `--file`。同步全局画像时显式选择 `user_profile.md`。[TRAE 记忆](https://docs.trae.cn/ide_memories)
- **Qoder 桌面端（Windows）**。从 Qoder App「设置 → 记忆」打开所选记忆目录，用 `--file` 选择主题 Markdown。要同步 IDE 记忆，可先在 App 的「设置 → 数据导入」中选择本机 IDE 的记忆。[打开记忆目录](https://docs.qoder.com/qoder/memory) · [导入 IDE 记忆](https://docs.qoder.com/qoder/data-import)
- **Cursor、OpenCode**。Cursor 可显式选择导出的 `.mdc`；OpenCode 可显式选择项目 `AGENTS.md` 中的持久指令。两者已可由设计中的通用文件入口覆盖。将规则作为记忆来源时，用户可以通过预览核对作用范围。[Cursor 记忆导出](https://forum.cursor.com/t/are-my-memories-gone/144057/3) · [OpenCode 项目指令](https://opencode.ai/docs/instructions/)

## 写入方式

沿用 [memory add](add.md) 的 `POST /add-async` 接口。两种方式使用同一个目标 workspace、记忆库和 `user_id`。CLI 在本地读取正文并保留项目、文件匹配范围等影响含义的上下文。

| 写入方式 | 请求内容                                                         | 语义                                                                   |
| -------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 关闭抽取 | 每段正文通过 `custom_content` 提交                               | 直接保存已整理的正文，遵循现有单条内容长度限制。                       |
| 开启抽取 | 通过 `messages` 提交待抽取文本，普通文件正文作为一条 `user` 消息 | 由服务端按目标规则抽取。一次提交可能产生多条记忆，也可能没有新的记忆。 |

每次请求只发送表中对应的正文字段。`--extract` 是 CLI 开关，不作为 API 字段发送。指定目标规则时，直存使用 `project_id`，抽取使用 `project_ids`。省略规则时沿用服务端默认值。

## 全量同步与文件分段

每次显式运行 `memory sync` 都读取所选来源中的全部匹配文件或 IDE 记录，包括上次已成功提交的内容。每次正式运行都会再次产生写入请求，可能产生重复记忆。分段仅作用于提交给服务端的正文，源文件保持原样。

### 从文件构造请求

1. 每个文件独立处理，结构化文件内每条显式记录作为独立输入。Markdown 保留原有标题、正文、列表和代码块。对 MDC，单独解析文件头，将其中明确的适用范围（例如 `globs`）作为一行上下文放在正文前；预览同时展示影响适用条件的原始文件头。空正文产生零个请求。
2. 将最终文本放入一种请求字段。直存使用 `custom_content: text`；抽取使用 `messages: [{role: "user", content: text}]`。这里的一条消息承载一段文件原文。两种方式都传 `user_id`，仅在显式选库时传 `memory_library_id`。
3. 例如，文件限定 `tests/**`，正文为“单测使用 Vitest，端到端测试例外。”。以下两个请求对应同一输入，省略了可选目标参数。

```json
{ "user_id": "demo", "custom_content": "适用范围：tests/**\n单测使用 Vitest，端到端测试例外。" }
```

```json
{
  "user_id": "demo",
  "messages": [
    { "role": "user", "content": "适用范围：tests/**\n单测使用 Vitest，端到端测试例外。" }
  ]
}
```

### 分段边界

- 文本优先整份提交，JSON 和 JSONL 优先整条记录提交。直存以最终字符串的 JavaScript `length` 计数，512 恰好可提交；抽取模式下现有 CLI 限制每请求最多 50 条消息，文件每段仅用一条。首版按整份文本文件或单条结构化记录生成一条消息。若服务端拒绝输入长度，报告具体文件及服务端错误。预览显示计划提交次数。
- **章节**按 Markdown 标题树识别。正文中的 ATX 标题（`# 标题` 到 `###### 标题`）及 Setext 标题（标题文字下一行是 `===` 或 `---`）开启章节，直到下一个同级或更高级标题。用 Markdown 块解析识别标题；围栏代码中的 `#`、MDC 文件头分隔线都保留各自原义。首个标题前的正文独立处理。TXT 和 JSON 记录正文默认不推断章节。
- **段落**按 Markdown 的段落块识别。普通文本中空行分段，单换行仍属同一段；列表项连同缩进续行、围栏代码块和表格先作为完整块。TXT 以及提取出的 JSON 字符串按一个或多个空白行分段。
- **组段**按输入顺序尽量装入整章，超长章节再按段落等块处理。单块超出一段预算时继续按句子处理：使用支持中英文的句子边界识别，保留句末标点、闭引号和原文间隔。下一句加入后恰好等于上限就纳入，超出就结束当前段，从这句另起一段。超长代码块或表格先保留完整行，某行仍超限时同样继续细分。
- **单句仍超限**时优先从空白处换段，连续长串按能放入的 Unicode 码点边界续写。每个片段都提交，保留原始顺序，不切断 UTF-16 代理对。标题、范围前缀、空白和标点都计入预算。若重复前缀挤占正文空间，将过长上下文本身按同一规则拆出，后续片段按顺序续写，预览标明所属文件、章节和片段序号。
- 边界示例：无标题、无额外前缀时，三个句子连同各自标点分别占 240、250、80 个 UTF-16 代码单元，直存生成 490 和 80 两段。一个由 540 个 ASCII 字符组成、没有空格的长句，直存生成 512 和 28 两段。

## CLI 接入与执行

| 环节           | 实现责任                                                                                                                                                                                                                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 参数与目标     | 在命令库定义 `memorySync`，在 `packages/cli/src/commands.ts` 注册 `memory sync`。复用 Memory 的 workspace、library、project 参数和实体长度校验。检查来源恰有一个、ID 和路径非空。`extract` 使用可选布尔值，省略时取 `false`，裸参数取 `true`。                                                             |
| 生成请求计划   | 来源解析器产生有序文件或 IDE 记忆记录；文件解析器产生带来源位置的文本；分段器产生有序请求。每项保留来源相对路径、记录序号或行范围、片段序号及实际请求体。先校验整份结构化文件，再纳入计划。正文在本轮规划时读取，同一轮执行消费已规划的内容。                                                              |
| 预览           | 在 `run` 内先生成本地计划，遇 `settings.dryRun` 直接输出。沿用普通 API Key 命令的离线预览路径，避免声明需要远端准备的 `prepare`。预览包括目标、模式、命中文件、跳过原因、预计 Add 次数和各请求正文。                                                                                                       |
| 提交           | 通过注入的 client 和 `memoryAddAsyncPath()` 顺序提交，每个片段一次 POST。复用 `pollMemoryEvents` 的状态判断和 `memory add` 的 120 秒单事件等待预算；一个请求可返回多个事件结果。原始服务错误及返回的 `request_id`、`event_id` 随对应片段输出。                                                             |
| 帮助与命令参考 | 来源表记录每个取值的适用平台。CLI 启动时按 `process.platform` 筛选，生成 `--agent` 的 `choices`，供现有 `--help`、`--introspect` 和参数校验共用。随包发布的 Skill 命令参考与网站文档覆盖所有平台，生成参考时使用完整来源表并标注平台，避免生成文档的主机决定发布内容。帮助列出抽取默认值和原文直存的用法。 |

### 输出与失败语义

- `--output json` 输出 `target`、`extract`、`dry_run`、`summary`、`items`、`skipped`。预览的 `summary.planned_adds` 等于可提交片段数；正式执行另计实际发出的 POST 次数 `summary.attempted_adds`。轮询 GET 和服务端生成的节点不计入 Add 次数。正常执行输出片段位置、状态及回执，完整待提交正文只在预览中展示。
- 来源互斥、缺少必填参数或显式文件格式错误返回用法错误。目录内不支持的格式或结构列入 `skipped`；扫描目录出现权限或读取错误时在发出首个 POST 前报错，避免把缺失的目录误报成空目录。
- 每次 POST 的结果按片段汇总。全部子事件到达成功终态时记为完成；`UNRECORDED` 展示为无记忆变化；单个请求内部分失败时保留各子事件及已成功结果。POST 结果不明、缺少事件 ID 或轮询超时均标为待确认，超时可能仍在服务端执行。
- 首版顺序运行。遇到提交失败、待确认或用户中断时停止发起后续 POST，区分已完成、失败、待确认和未提交。保留已收到的事件 ID，沿用 CLI 既有的错误退出码。再次显式运行会按全量规则重新提交。

## 验收场景

| 用户目标             | 操作与可观察结果                                                                                                                                                                                                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 先看再写             | 对同一份带 `globs` 的 MDC 分别显式开启和关闭抽取。预览发出零个业务请求，逐段检查输入正文与作用范围。正式运行的 POST 数、顺序及请求体与相同输入的预览一致。                                                                                                                                                                    |
| 从目录批量读取       | 混合多层 TXT、Markdown、MDC、JSONL、普通配置、排除目录和符号链接。核对选中清单和跳过原因。与逐个指定对应文件时的请求体比较。结构化文件后段损坏时，该文件产生零个请求。                                                                                                                                                        |
| 同步指定 Agent       | 用合成目录覆盖 Codex 双版本、Qoder 多项目、Claude 显式配置的共享目录、Qwen worktree 隔离和 pinned 主题、Gemini 已应用记忆和待审补丁、OpenClaw 工作区歧义、千问办公双目录并存。对无需额外作用范围的纯文本主题，比较 Agent 和显式文件入口的写入正文；对 Antigravity 项目规则，另断言 Agent 入口在每个片段中保留项目和触发条件。 |
| 保存长规则           | 覆盖下划线标题、代码内伪标题、嵌套列表、跨句例外、超长单句、emoji 和过长前缀。直存每段均满足 512 上限；去除额外重复的上下文后，原序拼接得到完整正文。                                                                                                                                                                         |
| 找回已写入记忆       | 用同一实体、库和规则执行 sync → list → search。核对唯一事实标记及规则的适用范围。连续正式同步同一短文件两次，两轮各一次 POST。                                                                                                                                                                                                |
| 判断是否需要人工核对 | 模拟提交成功后轮询超时、无事件 ID、部分失败和用户中断。核对回执、未提交项、退出码，并断言单次运行中没有自动重发待确认片段。                                                                                                                                                                                                   |

### 双平台验收

在原生 macOS 和 Windows 上从 `bl memory sync` 入口运行同一组用例：在含中文和空格的项目中用 `--file`、`--dir` 和 `--agent antigravity-rules` 预览；比较对应 LF 与 BOM + CRLF 样本的相对路径、片段、预计 Add 次数和模拟提交的请求体。Windows 另测盘符路径、UNC 路径和指向扫描根以外的目录联接。另用项目名相近的两个中文目录验证 Qwen Code 新旧项目键，并用含不同盘符大小写的路径查找同一份 Gemini 项目登记。分平台核对 `--help`、`--introspect` 的 `choices` 与实际接受的取值一致。Windows 帮助应列出七项并提供文件示例；传入 `qoder-ide` 时断言用法错误且没有写入。两端生成的静态参考应一致，并标明 Qoder 桌面自动发现适用的平台。macOS 覆盖 Qoder 桌面来源，Windows 用显式文件入口同步 Qoder 主题文件。

### 默认抽取策略

已有记忆文件默认按段直存，保留其中的规则、命令和代码。需要从归档中重新提炼事实时，显式传入 `--extract`。两种模式每次执行都全量提交，直存时重跑可能产生正文相同的节点。
