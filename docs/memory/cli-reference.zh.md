# Memory

使用 `bl memory` 为应用保存和检索长期记忆。可以直接使用默认记忆库，也可以为业务创建独立的库、配置抽取规则、查看库中的记忆实体。事实记忆和技能记忆按节点读取，用户画像按用户和模板读取。

> 可用 `bl memory --help` 查看本机版本提供的命令，用子命令的 `--help` 查看参数。删除前可加 `--dry-run` 预览目标。执行删除需显式加 `--yes`，缺少确认时退出码为 7。

## 配置业务空间

使用已开通记忆服务的业务空间，以及属于该空间的 API Key。以下示例采用 Bash 等兼容 shell 的写法。[Memory 鉴权说明](https://docs.bailian.console.aliyun.com/zh/model-studio/memory/authentication)

```bash
export DASHSCOPE_API_KEY='<your-api-key>'
export BAILIAN_WORKSPACE_ID='<your-workspace-id>'
```

CLI 优先使用命令参数 `--workspace-id`，其次读取 `BAILIAN_WORKSPACE_ID`，最后读取配置项 `workspace_id`。如需持久配置，可运行 `bl config set --key workspace_id --value <id>`。记忆服务按账号限流，写入为 120 QPM，检索为 300 QPM，全部接口合计 3000 QPM。遇到 HTTP 429 时请退避重试。[限流说明](https://docs.bailian.console.aliyun.com/zh/model-studio/memory/limits)

默认库可直接写入。要操作指定库，先用 `bl memory library list --output json` 查找 `memory_library_id`。下文示例中的 shell 变量请替换为实际值。例如将查到的库 ID 赋给 `LIBRARY_ID`，如 `LIBRARY_ID=lib_xxx`。

| 示例变量                   | 从哪里取值                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| `LIBRARY_ID`               | `library list` 或 `library create` 返回的 `memory_library_id`                             |
| `RULE_ID`、`SKILL_RULE_ID` | `rule list` 或 `rule create` 返回的 `project_id`。技能示例选择 `memory_type=skill` 的规则 |
| `NODE_ID`、`SKILL_NODE_ID` | `list` 或 `search` 返回的 `memory_node_id`。导出时选择技能节点                            |
| `SCHEMA_ID`                | `profile create` 或 `profile list` 返回的 `profile_schema_id`                             |

## 命令速查

| 能力               | 命令                       | 说明                       |
| ------------------ | -------------------------- | -------------------------- |
| 写入与检索         | `bl memory add`            | 保存内容或从对话抽取记忆   |
|                    | `bl memory sync`           | 从本地文件或目录同步记忆   |
|                    | `bl memory search`         | 按文本或对话检索相关节点   |
| 记忆节点管理       | `bl memory list`           | 分页列出某个用户的节点     |
|                    | `bl memory node show`      | 查看节点详情               |
|                    | `bl memory update`         | 修改节点正文和元数据       |
|                    | `bl memory delete`         | 删除指定记忆节点           |
| 画像模板与用户画像 | `bl memory profile create` | 定义共享的画像属性         |
|                    | `bl memory profile list`   | 分页查询画像模板           |
|                    | `bl memory profile show`   | 读取模板定义和属性 ID      |
|                    | `bl memory profile update` | 更新模板及其属性定义       |
|                    | `bl memory profile delete` | 删除画像模板               |
|                    | `bl memory profile get`    | 读取某个用户的画像值       |
| 技能记忆           | `bl memory skill export`   | 导出技能节点的正文         |
| 记忆库管理         | `bl memory library create` | 创建业务记忆库             |
|                    | `bl memory library list`   | 分页查找记忆库             |
|                    | `bl memory library get`    | 查看库详情和可选统计       |
|                    | `bl memory library update` | 修改库名或业务描述         |
| 抽取规则管理       | `bl memory rule create`    | 创建事实或技能抽取规则     |
|                    | `bl memory rule list`      | 按类型列出库中的规则       |
|                    | `bl memory rule get`       | 查看单条规则的配置         |
|                    | `bl memory rule update`    | 修改抽取配置或有效期       |
|                    | `bl memory rule delete`    | 删除规则及其下可删除的节点 |
| 记忆实体查询       | `bl memory entity list`    | 分页查找记忆实体           |
|                    | `bl memory entity get`     | 读取指定实体的基本信息     |

下文各命令的参数表列出业务参数。各命令均支持 `--help`、`--output json` 和 `--dry-run`。工作空间和 API Key 可按上文统一配置。数组型选项通过重复参数传入。

## 写入与检索

### bl memory add

保存明确事实时传 `--content`。希望从上下文抽取事实、技能或画像时传 `--messages`。两项至少提供一项，同时提供时自定义内容优先。默认等待全部子任务进入终态。

**语法**

```bash
bl memory add --user-id <id> [--messages <json>] [--content <text>] [flags]
```

| 参数                         | 类型   | 必填 | 说明                                                                                            |
| ---------------------------- | ------ | ---- | ----------------------------------------------------------------------------------------------- |
| `--user-id <id>`             | string | 是   | 业务侧的用户标识。写入、检索和读取画像时使用同一个值。                                          |
| `--messages <json>`          | string | 否   | 对话消息 JSON 数组。支持 user、assistant、tool 角色，最多 50 条。                               |
| `--content <text>`           | string | 否   | 直接保存的正文，最多 512 个字符。                                                               |
| `--profile-schema <id>`      | string | 否   | 同时抽取画像时使用的模板 ID。                                                                   |
| `--extract-mode <mode>`      | string | 否   | 传 `profile_only` 仅抽取画像，同时提供 `--messages` 和 `--profile-schema`，并省略 `--content`。 |
| `--skill-name <name>`        | string | 否   | 技能名称，与技能描述和标签一起提供。                                                            |
| `--skill-description <text>` | string | 否   | 技能描述，与名称和标签一起提供。                                                                |
| `--skill-tags <tag>`         | array  | 否   | 技能标签，可重复传入以指定多个标签。                                                            |
| `--meta-data <json>`         | string | 否   | 自定义元数据，传入 JSON 对象。                                                                  |
| `--wait <seconds>`           | number | 否   | 本地等待预算，单位为秒，默认 120。设为 0 时立即返回提交回执。                                   |
| `--project-id <id>`          | array  | 否   | 抽取规则 ID。消息写入可重复使用，最多 5 个。直接保存内容时最多 1 个。                           |
| `--library-id <id>`          | string | 否   | 指定目标库。省略时使用默认库。                                                                  |

**示例**

```bash
bl memory add --user-id demo-user --content '偏好靠窗座位'
bl memory add --user-id demo-user --library-id "$LIBRARY_ID" --project-id "$RULE_ID" --messages '[{"role":"user","content":"出差时我一般坐高铁，喜欢靠窗。"}]' --output json
bl memory add --user-id demo-user --messages '[{"role":"user","content":"下次订票优先选高铁。"}]' --wait 0 --output json
```

提交回执中的 `event_id` 用于标识异步任务。查看或修改具体节点时，请从结果、列表或检索响应中取 `memory_node_id`。等待超时或部分任务失败时，可先在相同范围回查已写入的数据，再决定是否重新提交。

### bl memory sync

将本地记忆写入指定实体。每次运行都会重新读取并提交选中来源的全部内容。默认按段直存原文，重复运行可能产生相同正文的多个节点。先用 `--dry-run` 预览每段正文、来源、跳过的文件及预计 Add 次数，再去掉该参数执行写入。

```bash
bl memory sync --file "topics/project notes.md" --user-id demo --dry-run
bl memory sync --dir ./memories --user-id demo --extract --dry-run
```

| 参数                                             | 用法                                                                                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--file`、`--dir`                                | 二选一。目录递归读取 UTF-8 的 Markdown（含 MDC）、TXT、JSON 和 JSONL。结构化文件使用 `{"memory":"正文"}` 或 `{"type":"memory","content":"正文"}` 记录。 |
| `--user-id`                                      | 必填，百炼接收记忆的实体 ID。                                                                                                                           |
| `--extract`                                      | 默认关闭。省略或传 `false` 时按段直存，每段最多 512 个 UTF-16 代码单元。传 `--extract` 或 `--extract true` 时，服务从每份文件或记录重新抽取记忆。       |
| `--workspace-id`、`--library-id`、`--project-id` | 依次指定目标业务空间、记忆库和抽取规则，与 `memory add` 使用相同约定。                                                                                  |

目录扫描会跳过名为 `.git`、`node_modules` 和 `.bailian` 的子目录，匹配时忽略大小写。Windows PowerShell 5.1 用户新建记忆文件时可用 `Set-Content -Encoding utf8` 指定 UTF-8 编码，已有的 UTF-16 文件请先另存为 UTF-8。

正式写入按段返回位置、状态及已收到的事件 ID。若提示结果待确认，请先用 `memory list` 核对该实体的节点，再决定是否重跑。

### bl memory search

提供 `--query` 或 `--messages`。两项同时出现时使用消息数组。默认检索事实记忆。查找技能时，显式传入技能类型和对应规则。

**语法**

```bash
bl memory search --user-id <id> [--query <text>] [flags]
```

| 参数                       | 类型   | 必填 | 说明                                                                              |
| -------------------------- | ------ | ---- | --------------------------------------------------------------------------------- |
| `--user-id <id>`           | string | 是   | 业务侧的用户标识。写入、检索和读取画像时使用同一个值。                            |
| `--query <text>`           | string | 否   | 用于检索的文本，CLI 将它包装为一条用户消息。                                      |
| `--messages <json>`        | string | 否   | 对话消息 JSON 数组。与查询文本同时给出时优先使用此数组。                          |
| `--top-k <n>`              | number | 否   | 返回的最大节点数。请传 1–100 的整数，服务端默认 10。                              |
| `--min-score <score>`      | number | 否   | 相似度下限，范围 0–1，默认 0.3，仅 Pro 检索生效。                                 |
| `--memory-types <type>`    | array  | 否   | 可重复传入 `observation` 和 `skill`。默认仅检索事实记忆。                         |
| `--memory-type <type>`     | string | 否   | 旧版别名，请使用 `--memory-types`。两者互斥。                                     |
| `--project-ids <id>`       | array  | 否   | 按规则 ID 限定检索范围，可重复传入。                                              |
| `--project-id <id>`        | array  | 否   | 旧版别名，请使用 `--project-ids`。两者互斥。                                      |
| `--plan-version <version>` | string | 否   | 可选 `pro` 或 `lite`，不区分大小写。Pro 开启重排，Lite 关闭重排。服务端默认 Pro。 |
| `--library-id <id>`        | string | 否   | 指定目标库。省略时使用默认库。                                                    |

**示例**

```bash
bl memory search --user-id demo-user --query '订票时我有什么偏好？' --plan-version pro --min-score 0.5
bl memory search --user-id demo-user --library-id "$LIBRARY_ID" --project-ids "$SKILL_RULE_ID" --memory-types skill --query '怎么检查行程？' --plan-version lite --top-k 5 --output json
```

零命中时，成功的 JSON 响应仍可含有 `request_id`、生效的 `plan_version` 和空的 `memory_nodes`。若刚完成写入，核对用户、库、规则、类型和抽取状态。

## 记忆节点管理

### bl memory list

适合浏览同一用户、同一规则下的节点。查询自定义规则时，传入写入时使用的库 ID 和规则 ID。

**语法**

```bash
bl memory list --user-id <id> [flags]
```

| 参数                | 类型   | 必填 | 说明                                                   |
| ------------------- | ------ | ---- | ------------------------------------------------------ |
| `--user-id <id>`    | string | 是   | 业务侧的用户标识。写入、检索和读取画像时使用同一个值。 |
| `--page-size <n>`   | number | 否   | 每页条数，默认 10。                                    |
| `--page <n>`        | number | 否   | 页码，从 1 开始，默认 1。                              |
| `--project-id <id>` | string | 否   | 限定一条规则。省略时列出默认规则下的节点。             |
| `--library-id <id>` | string | 否   | 指定目标库。省略时使用默认库。                         |

**示例**

```bash
bl memory list --user-id demo-user --library-id "$LIBRARY_ID" --project-id "$RULE_ID" --page 1 --page-size 20 --output json
```

响应中的 `memory_nodes` 是当前页，`total` 是结果总数。

### bl memory node show

用节点 ID 查看正文、节点类型、状态及服务返回的元数据。

**语法**

```bash
bl memory node show --node-id <id> [flags]
```

| 参数             | 类型   | 必填 | 说明              |
| ---------------- | ------ | ---- | ----------------- |
| `--node-id <id>` | string | 是   | 目标记忆节点 ID。 |

**示例**

```bash
bl memory node show --node-id "$NODE_ID" --output json
```

### bl memory update

传入完整的新正文。若目标为技能节点，还需同时提供技能名称、描述和标签。

**语法**

```bash
bl memory update --node-id <id> --content <text> [flags]
```

| 参数                         | 类型   | 必填 | 说明                                         |
| ---------------------------- | ------ | ---- | -------------------------------------------- |
| `--node-id <id>`             | string | 是   | 目标记忆节点 ID。                            |
| `--content <text>`           | string | 是   | 替换节点原内容的完整正文，最多 512 个字符。  |
| `--meta-data <json>`         | string | 否   | 自定义元数据，传入 JSON 对象。按键增量合并。 |
| `--skill-name <name>`        | string | 否   | 技能名称，与技能描述和标签一起提供。         |
| `--skill-description <text>` | string | 否   | 技能描述，与名称和标签一起提供。             |
| `--skill-tags <tag>`         | array  | 否   | 技能标签，可重复传入以指定多个标签。         |
| `--library-id <id>`          | string | 否   | 指定目标库。省略时使用默认库。               |

**示例**

```bash
bl memory update --node-id "$NODE_ID" --library-id "$LIBRARY_ID" --content '长途出差优先乘高铁，偏好靠窗座位' --meta-data '{"source":"preference-review"}'
```

正文整体替换，`--meta-data` 对已有元数据做增量合并。

### bl memory delete

确认 list 或 search 返回的节点 ID 及所属库。删除作用于该节点，已抽取的用户画像有独立的生命周期。

**语法**

```bash
bl memory delete --node-id <id> [flags]
```

| 参数                | 类型   | 必填   | 说明                                 |
| ------------------- | ------ | ------ | ------------------------------------ |
| `--node-id <id>`    | string | 是     | 目标记忆节点 ID。                    |
| `--library-id <id>` | string | 否     | 指定目标库。省略时使用默认库。       |
| `--yes`             | switch | 执行时 | 确认删除。仅预览时使用 `--dry-run`。 |

**示例**

```bash
bl memory delete --node-id "$NODE_ID" --library-id "$LIBRARY_ID" --dry-run
bl memory delete --node-id "$NODE_ID" --library-id "$LIBRARY_ID" --yes
```

删除后，按 ID 查询详情仍可能看到删除状态。

## 画像模板与用户画像

### bl memory profile create

至少定义一个具名属性。建议填写模板和属性描述，说明要收集的信息，便于 Agent 在多个模板中选择。创建后取返回的 `profile_schema_id`。

**语法**

```bash
bl memory profile create --name <name> --attributes <json> [flags]
```

| 参数                       | 类型   | 必填 | 说明                                                                                       |
| -------------------------- | ------ | ---- | ------------------------------------------------------------------------------------------ |
| `--name <name>`            | string | 是   | 名称，最多 32 个字符。                                                                     |
| `--description <text>`     | string | 否   | 建议填写模板用途，例如适用于哪些用户及业务场景。                                           |
| `--attributes <json>`      | string | 是   | 非空 JSON 数组，每个属性必须有 `name`。可选 `description`、`default_value`。               |
| `--plan-version <version>` | string | 否   | 抽取档位，取小写 `pro` 或 `lite`。                                                         |
| `--extract-scene <scene>`  | string | 否   | 抽取场景，`efficient` 为高效指令执行，`intelligent` 为智能抽取。模板默认使用 `efficient`。 |
| `--library-id <id>`        | string | 否   | 指定目标库。省略时使用默认库。                                                             |

**示例**

```bash
bl memory profile create --library-id "$LIBRARY_ID" --name '出行偏好' --description '用于规划差旅行程' --attributes '[{"name":"交通方式","description":"用户偏好的长途交通工具"}]' --extract-scene efficient --plan-version lite --output json
```

### bl memory profile list

列出库中的模板，按名称、描述和 ID 确认要使用的模板。

**语法**

```bash
bl memory profile list [flags]
```

| 参数                | 类型   | 必填 | 说明                           |
| ------------------- | ------ | ---- | ------------------------------ |
| `--page-size <n>`   | number | 否   | 每页条数，默认 10。            |
| `--page <n>`        | number | 否   | 页码，从 1 开始，默认 1。      |
| `--library-id <id>` | string | 否   | 指定目标库。省略时使用默认库。 |

**示例**

```bash
bl memory profile list --library-id "$LIBRARY_ID" --page 1 --output json
```

### bl memory profile show

返回共享模板及其属性定义。更新或移除已有属性前，先在 `attributes` 中找到目标 `attribute_id`。

**语法**

```bash
bl memory profile show --schema-id <id> [flags]
```

| 参数                | 类型   | 必填 | 说明                           |
| ------------------- | ------ | ---- | ------------------------------ |
| `--schema-id <id>`  | string | 是   | 画像模板 ID。                  |
| `--library-id <id>` | string | 否   | 指定目标库。省略时使用默认库。 |

**示例**

```bash
bl memory profile show --schema-id "$SCHEMA_ID" --library-id "$LIBRARY_ID" --output json
```

### bl memory profile update

至少提供名称、描述、档位、抽取场景或属性操作中的一项。只有显式传入的字段会更新。属性操作作用于共享模板。

**语法**

```bash
bl memory profile update --schema-id <id> [flags]
```

| 参数                             | 类型   | 必填 | 说明                                                             |
| -------------------------------- | ------ | ---- | ---------------------------------------------------------------- |
| `--schema-id <id>`               | string | 是   | 画像模板 ID。                                                    |
| `--name <name>`                  | string | 否   | 新名称，最多 32 个字符。                                         |
| `--description <text>`           | string | 否   | 新描述。省略保留原值，传空字符串清空。                           |
| `--attributes-operations <json>` | string | 否   | JSON 操作数组，支持 `add`、`update`、`delete`。                  |
| `--plan-version <version>`       | string | 否   | 抽取档位，取小写 `pro` 或 `lite`。                               |
| `--extract-scene <scene>`        | string | 否   | 抽取场景，`efficient` 为高效指令执行，`intelligent` 为智能抽取。 |
| `--library-id <id>`              | string | 否   | 指定目标库。省略时使用默认库。                                   |

**示例**

```bash
bl memory profile update --schema-id "$SCHEMA_ID" --library-id "$LIBRARY_ID" --attributes-operations '[{"op":"add","name":"座位","description":"用户偏好的座位位置"}]'
bl memory profile update --schema-id "$SCHEMA_ID" --library-id "$LIBRARY_ID" --name '差旅偏好' --dry-run
```

属性操作中，`add` 必须提供 `name`，`update` 和 `delete` 必须提供 `attribute_id`。

### bl memory profile delete

永久删除模板及其属性定义，基于该模板抽取的用户画像也将无法访问。

**语法**

```bash
bl memory profile delete --schema-id <id> [flags]
```

| 参数                | 类型   | 必填   | 说明                                 |
| ------------------- | ------ | ------ | ------------------------------------ |
| `--schema-id <id>`  | string | 是     | 画像模板 ID。                        |
| `--library-id <id>` | string | 否     | 指定目标库。省略时使用默认库。       |
| `--yes`             | switch | 执行时 | 确认删除。仅预览时使用 `--dry-run`。 |

**示例**

```bash
bl memory profile delete --schema-id "$SCHEMA_ID" --library-id "$LIBRARY_ID" --dry-run
bl memory profile delete --schema-id "$SCHEMA_ID" --library-id "$LIBRARY_ID" --yes
```

### bl memory profile get

写入时传入模板 ID，读取时使用同一用户、模板和库。画像由服务异步抽取，首次读取时某些属性值可能仍为空。

**语法**

```bash
bl memory profile get --schema-id <id> --user-id <id> [flags]
```

| 参数                | 类型   | 必填 | 说明                                                   |
| ------------------- | ------ | ---- | ------------------------------------------------------ |
| `--schema-id <id>`  | string | 是   | 画像模板 ID。                                          |
| `--user-id <id>`    | string | 是   | 业务侧的用户标识。写入、检索和读取画像时使用同一个值。 |
| `--library-id <id>` | string | 否   | 指定目标库。省略时使用默认库。                         |

**示例**

```bash
bl memory add --user-id demo-user --library-id "$LIBRARY_ID" --profile-schema "$SCHEMA_ID" --extract-mode profile_only --messages '[{"role":"user","content":"我偏好坐高铁出差。"}]'
bl memory profile get --user-id demo-user --library-id "$LIBRARY_ID" --schema-id "$SCHEMA_ID" --output json
```

## 技能记忆

### bl memory skill export

先找到技能规则和节点，再用节点 ID 导出。文本输出可直接保存为 Markdown，JSON 输出还保留响应中的技能名称、描述和标签。

**语法**

```bash
bl memory skill export --node-id <id> [flags]
```

| 参数             | 类型   | 必填 | 说明              |
| ---------------- | ------ | ---- | ----------------- |
| `--node-id <id>` | string | 是   | 目标记忆节点 ID。 |

**示例**

```bash
bl memory rule list --library-id "$LIBRARY_ID" --memory-type skill --output json
bl memory add --user-id demo-user --library-id "$LIBRARY_ID" --project-id "$SKILL_RULE_ID" --content '先核对车次，再确认出发日期。' --skill-name '核对车票' --skill-description '出票前核对行程' --skill-tags '出行'
bl memory list --user-id demo-user --library-id "$LIBRARY_ID" --project-id "$SKILL_RULE_ID" --output json
bl memory skill export --node-id "$SKILL_NODE_ID" --output text > ticket-check.md
```

## 记忆库管理

### bl memory library create

需要为应用独立存放记忆时创建库。成功响应的顶层 `memory_library_id` 可用于后续命令。

**语法**

```bash
bl memory library create --name <name> [flags]
```

| 参数                   | 类型   | 必填 | 说明                                                           |
| ---------------------- | ------ | ---- | -------------------------------------------------------------- |
| `--name <name>`        | string | 是   | 名称，最多 32 个字符。同一业务空间内须唯一。                   |
| `--description <text>` | string | 否   | 最多 128 个字符。建议写明业务用途及数据范围，方便 Agent 选库。 |

**示例**

```bash
bl memory library create --name '差旅助手' --description '存放差旅助手使用的交通和住宿偏好' --output json
```

新库含默认观察规则。用 `rule list` 查询该库中的实际规则。

### bl memory library list

按关键词匹配库名、库 ID 或描述。从 `memory_libraries` 读取匹配项，`is_default` 标识默认库。

**语法**

```bash
bl memory library list [flags]
```

| 参数               | 类型   | 必填 | 说明                           |
| ------------------ | ------ | ---- | ------------------------------ |
| `--page <n>`       | number | 否   | 页码，1–2000，默认 1。         |
| `--page-size <n>`  | number | 否   | 每页 1–100 条，默认 10 条。    |
| `--keyword <text>` | string | 否   | 按库名、库 ID 或描述部分匹配。 |

**示例**

```bash
bl memory library list --keyword '差旅' --page 1 --page-size 10 --output json
```

### bl memory library get

需要核对库内资源规模时追加 `--statistics`。

**语法**

```bash
bl memory library get --library-id <id> [flags]
```

| 参数                | 类型   | 必填 | 说明                             |
| ------------------- | ------ | ---- | -------------------------------- |
| `--library-id <id>` | string | 是   | 目标记忆库 ID。                  |
| `--statistics`      | switch | 否   | 加此开关返回库内各类资源的计数。 |

**示例**

```bash
bl memory library get --library-id "$LIBRARY_ID" --statistics --output json
```

统计字段分别是观察节点数 `observation_count`、技能节点数 `skill_count`、实体数 `memory_entity_count` 和画像数 `user_profile_count`。

### bl memory library update

至少传入一个要修改的字段。省略描述会保留原值。在 PowerShell 中可传入 `--description=` 清空描述。

**语法**

```bash
bl memory library update --library-id <id> [flags]
```

| 参数                   | 类型   | 必填 | 说明                                           |
| ---------------------- | ------ | ---- | ---------------------------------------------- |
| `--library-id <id>`    | string | 是   | 目标记忆库 ID。                                |
| `--description <text>` | string | 否   | 新描述。省略保留原值，传空字符串清空。         |
| `--name <name>`        | string | 否   | 新名称，最多 32 个字符。同一业务空间内须唯一。 |

**示例**

```bash
bl memory library update --library-id "$LIBRARY_ID" --description '仅存放经用户确认的差旅偏好'
```

## 抽取规则管理

### bl memory rule create

规则决定从消息中抽取什么。创建成功后从顶层 `project_id` 取规则 ID，写入时传给 `--project-id`。

**语法**

```bash
bl memory rule create --name <name> [flags]
```

| 参数                                  | 类型    | 必填 | 说明                                                                                           |
| ------------------------------------- | ------- | ---- | ---------------------------------------------------------------------------------------------- |
| `--library-id <id>`                   | string  | 否   | 指定目标库。省略时使用默认库。                                                                 |
| `--name <name>`                       | string  | 是   | 名称，最多 32 个字符。                                                                         |
| `--description <text>`                | string  | 否   | 最多 512 个字符。建议写明适用输入和要抽取的内容，方便 Agent 选规则。                           |
| `--plan-version <version>`            | string  | 否   | 抽取档位，取小写 `pro` 或 `lite`。创建默认 Pro。                                               |
| `--extract-scene <scene>`             | string  | 否   | 抽取场景，`efficient` 为高效指令执行，`intelligent` 为智能抽取。事实规则默认使用 `efficient`。 |
| `--support-multi-modal <true\|false>` | boolean | 否   | 传 `true` 开启图文抽取，或传 `false` 关闭。仅 Pro 智能抽取的事实规则支持开启。创建默认关闭。   |
| `--custom-instruction <text>`         | string  | 否   | 自定义抽取指令正文。用于告诉服务应提取哪些信息。                                               |
| `--expired-in-days <days>`            | number  | 否   | 有效期为 1–180 个整天。`-1` 表示永不过期。创建默认 180 天。                                    |
| `--auto-refresh <true\|false>`        | boolean | 否   | 传 `true` 时，命中记忆会刷新其过期时间。传 `false` 关闭续期。创建默认开启。                    |
| `--instruction-type <mode>`           | string  | 否   | 取 `default`（默认指令）或 `custom`（自定义指令）。创建时默认取 `default`。                    |
| `--memory-type <type>`                | string  | 否   | 事实记忆取 `observation`，技能记忆取 `skill`。创建默认取 `observation`，类型创建后固定。       |

**示例**

```bash
bl memory rule create --library-id "$LIBRARY_ID" --name '交通偏好' --description '从差旅对话中提取交通偏好' --memory-type observation --instruction-type custom --custom-instruction '提取用户明确表达的交通工具和座位偏好' --output json
bl memory rule create --library-id "$LIBRARY_ID" --name '行程核对步骤' --description '从操作对话中提取可重复使用的核对步骤' --memory-type skill --plan-version pro --extract-scene intelligent --output json
```

事实规则默认使用 `efficient`。Lite 仅支持 `efficient`。技能规则使用 `pro`、`intelligent` 和默认指令。图文抽取只适用于 `observation`、`pro`、`intelligent` 的组合。

### bl memory rule list

按类型筛选事实规则或技能规则。结合名称和描述选用规则，从 `memory_projects` 中读取 `project_id`。

**语法**

```bash
bl memory rule list [flags]
```

| 参数                   | 类型   | 必填 | 说明                                           |
| ---------------------- | ------ | ---- | ---------------------------------------------- |
| `--library-id <id>`    | string | 否   | 指定目标库。省略时使用默认库。                 |
| `--page <n>`           | number | 否   | 页码，1–2000，默认 1。                         |
| `--page-size <n>`      | number | 否   | 每页 1–100 条，默认 10 条。                    |
| `--memory-type <type>` | string | 否   | 事实记忆取 `observation`，技能记忆取 `skill`。 |

**示例**

```bash
bl memory rule list --library-id "$LIBRARY_ID" --memory-type observation --output json
```

### bl memory rule get

查看规则类型、抽取档位、指令、有效期和命中续期设置。用于修改规则前核对现有配置。

**语法**

```bash
bl memory rule get --project-id <id> [flags]
```

| 参数                | 类型   | 必填 | 说明                                     |
| ------------------- | ------ | ---- | ---------------------------------------- |
| `--library-id <id>` | string | 否   | 指定目标库。省略时使用默认库。           |
| `--project-id <id>` | string | 是   | 抽取规则 ID，对应返回字段 `project_id`。 |

**示例**

```bash
bl memory rule get --library-id "$LIBRARY_ID" --project-id "$RULE_ID" --output json
```

### bl memory rule update

至少传入一个可变字段。规则所属库和类型在创建后固定。切换抽取场景时需与档位兼容，已有智能抽取规则不支持降为高效抽取。

**语法**

```bash
bl memory rule update --project-id <id> [flags]
```

| 参数                                  | 类型    | 必填 | 说明                                                                           |
| ------------------------------------- | ------- | ---- | ------------------------------------------------------------------------------ |
| `--library-id <id>`                   | string  | 否   | 指定目标库。省略时使用默认库。                                                 |
| `--project-id <id>`                   | string  | 是   | 抽取规则 ID，对应返回字段 `project_id`。                                       |
| `--name <name>`                       | string  | 否   | 新名称，最多 32 个字符。                                                       |
| `--description <text>`                | string  | 否   | 新描述。省略保留原值，传空字符串清空。                                         |
| `--plan-version <version>`            | string  | 否   | 抽取档位，取小写 `pro` 或 `lite`。                                             |
| `--extract-scene <scene>`             | string  | 否   | 抽取场景，`efficient` 为高效指令执行，`intelligent` 为智能抽取。               |
| `--support-multi-modal <true\|false>` | boolean | 否   | 传 `true` 开启图文抽取，或传 `false` 关闭。仅 Pro 智能抽取的事实规则支持开启。 |
| `--custom-instruction <text>`         | string  | 否   | 自定义抽取指令正文。用于告诉服务应提取哪些信息。传空字符串可清空。             |
| `--expired-in-days <days>`            | number  | 否   | 有效期为 1–180 个整天。`-1` 表示永不过期。                                     |
| `--auto-refresh <true\|false>`        | boolean | 否   | 传 `true` 时，命中记忆会刷新其过期时间。传 `false` 关闭续期。                  |
| `--instruction-type <mode>`           | string  | 否   | 取 `default`（默认指令）或 `custom`（自定义指令）。                            |

**示例**

```bash
bl memory rule update --library-id "$LIBRARY_ID" --project-id "$RULE_ID" --expired-in-days 30 --auto-refresh false
bl memory rule update --library-id "$LIBRARY_ID" --project-id "$RULE_ID" --instruction-type default --dry-run
```

更新只发送显式传入的配置。例如，关闭命中续期只需传 `--auto-refresh false`。

### bl memory rule delete

同时指定库 ID 和规则 ID。先查看规则详情并预览目标，确认后执行。

**语法**

```bash
bl memory rule delete --library-id <id> --project-id <id> [flags]
```

| 参数                | 类型   | 必填   | 说明                                     |
| ------------------- | ------ | ------ | ---------------------------------------- |
| `--library-id <id>` | string | 是     | 目标记忆库 ID。                          |
| `--project-id <id>` | string | 是     | 抽取规则 ID，对应返回字段 `project_id`。 |
| `--yes`             | switch | 执行时 | 确认删除。仅预览时使用 `--dry-run`。     |

**示例**

```bash
bl memory rule delete --library-id "$LIBRARY_ID" --project-id "$RULE_ID" --dry-run
bl memory rule delete --library-id "$LIBRARY_ID" --project-id "$RULE_ID" --yes
```

## 记忆实体查询

### bl memory entity list

在库中按实体 ID 的一部分搜索。列表按更新时间倒序返回，JSON 中的 `memory_entities` 包含实体 ID 和类型。

**语法**

```bash
bl memory entity list [flags]
```

| 参数                   | 类型   | 必填 | 说明                           |
| ---------------------- | ------ | ---- | ------------------------------ |
| `--library-id <id>`    | string | 否   | 指定目标库。省略时使用默认库。 |
| `--page <n>`           | number | 否   | 页码，1–2000，默认 1。         |
| `--page-size <n>`      | number | 否   | 每页 1–100 条，默认 10 条。    |
| `--keyword <text>`     | string | 否   | 按实体 ID部分匹配。            |
| `--entity-type <type>` | string | 否   | 实体类型，目前可选 `user`。    |

**示例**

```bash
bl memory entity list --library-id "$LIBRARY_ID" --entity-type user --keyword 'demo' --output json
```

### bl memory entity get

用库 ID 和实体 ID 核对实体的归属、类型及时间信息。查看该用户的节点时，将同一个实体 ID 传给 `memory list --user-id`。

**语法**

```bash
bl memory entity get --library-id <id> --entity-id <id> [flags]
```

| 参数                | 类型   | 必填 | 说明                   |
| ------------------- | ------ | ---- | ---------------------- |
| `--library-id <id>` | string | 是   | 目标记忆库 ID。        |
| `--entity-id <id>`  | string | 是   | 目标实体的 entity_id。 |

**示例**

```bash
bl memory entity get --library-id "$LIBRARY_ID" --entity-id demo-user --output json
```
