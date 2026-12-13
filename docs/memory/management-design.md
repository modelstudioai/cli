# Memory 管控命令设计

参数和返回字段见[命令规格与验收](management-spec.md)。

## 使用场景

在已开通 Memory 的 workspace 配好 API Key 后，用户可以直接用 `bl memory add --user-id … --messages …` 写入第一条记忆。省略库和项目 ID 时使用默认库和默认观察规则，无需执行 `memory init`。

开发者可以在 CLI 中创建记忆库和抽取规则，将返回的 ID 用于写入，再按库查看记忆分布、定位用户。

| 用户要做的事                           | 产品入口                                                 | 资源范围                        |
| -------------------------------------- | -------------------------------------------------------- | ------------------------------- |
| 建库、命名、查看库内容量及管理生命周期 | `bl memory library`，包含 create、list、get、update      | workspace 下的库                |
| 配置观察记忆或技能记忆的抽取行为       | `bl memory rule`，包含 create、list、get、update、delete | 库下的抽取项目 `memory_project` |
| 按最近更新时间浏览或定位用户           | `bl memory entity`，包含 list、get                       | 库下的实体，当前类型为 user     |

## 命名与资源关系

- 新增资源使用 `list` 查询集合，使用 `get` 按 ID 查询单项。已有 `memory profile show` 展示模板，`memory profile get` 读取用户画像，两条命令各有含义。
- 面向用户的资源名为 `rule`。一条规则对应一个抽取项目，参数沿用 `--project-id`，JSON 保留服务端的 `project_id`，创建结果可直接传给 `memory add`。
- 库和规则的描述供人和 agent 选择资源时参考。创建命令的参数帮助建议写一句用途：库说明服务哪个业务、保存哪类记忆；规则说明适用于什么输入、要抽取什么。Memory Skill 的应用资源管理段指导 agent 在用户未指定 ID 时结合名称、描述和当前任务选择候选，遇到歧义再请用户选择。
- 新库自带默认观察规则。库和规则的 `is_default` 供展示与脚本筛选，默认项由服务端决定。规则的 create、list、get、update 和实体列表省略库 ID 时使用默认库。精确查实体必须指定库 ID，删除规则必须同时指定库 ID 和项目 ID。
- 规则的 `--expired-in-days` 设置记忆有效期。`--auto-refresh` 控制记忆命中时是否刷新过期时间，默认开启。
- 库的当前规模随详情按需读取。一次 `library get --statistics` 同时得到库信息和四项计数，避免客户端遍历实体估算。

## 从配置到排查

以下示例假设 workspace 已配置，使用 jq 读取创建结果的顶层 ID。写入和回读使用同一组库、规则和用户 ID。

```sh
set -e
library_id=$(bl memory library create --name travel --description '供行程规划助手保存旅客的出行偏好' --output json | jq -er '.memory_library_id')
project_id=$(bl memory rule create --library-id "$library_id" --name preferences --memory-type observation \
  --description '用于行程规划对话，记录旅客明确表达的交通和住宿偏好' \
  --instruction-type custom --custom-instruction '提取用户明确表达的旅行偏好' --output json | jq -er '.project_id')
bl memory add --library-id "$library_id" --project-id "$project_id" \
  --user-id traveler_example --messages '[{"role":"user","content":"我旅行时喜欢坐火车。"}]'
bl memory library get --library-id "$library_id" --statistics
bl memory entity list --library-id "$library_id" --keyword traveler
bl memory entity get --library-id "$library_id" --entity-id traveler_example
bl memory list --library-id "$library_id" --project-id "$project_id" --user-id traveler_example
```

## 接入现有 CLI

1. 在 `packages/core/src/client/endpoints.ts` 增加 Memory 路径构造，复用 `memoryEndpoint(workspaceId, path)` 定位 workspace，动态路径段编码一次。集合、详情和可选统计字段按服务端 JSON 建模。
2. 在 `packages/commands/src/commands/memory/` 定义命令，声明 `auth: "apiKey"`。复用现有 workspace、库作用域、query 构造器以及注入的 HTTP client。每次调用直接发送规格中的单个业务请求。PATCH 使用调用方显式给出的值，保留空字符串和 false 的语义。
3. 通过 `packages/commands/src/index.ts` 导出，在 `packages/cli/src/commands.ts` 注册产品路径。help、风险说明和文本输出同时提供中英文。随实现同步 Memory 手册与 `bailian-memory` 自动生成的命令参考。
4. `rule delete` 复用 runtime 的高风险确认和 dry-run，提示将清理该项目下可删除的记忆节点。删除记忆库请使用百炼控制台。
