# Memory 管控命令规格与验收

2026-12-02 · 已实现 · 产品范围见[管控命令设计](management-design.md)。

## 命令与请求

下表中命令均以 `bl memory` 开头，路径均相对于 workspace 专属网关的 `/api/v2/apps/memory`。所有命令声明 API Key 鉴权，workspace 依现有方式通过 `--workspace-id`、`BAILIAN_WORKSPACE_ID` 或配置提供。示例和帮助沿用现有 Memory 命令的 ID flag 风格。

| 命令             | 主要参数                                                     | 方法和路径                              | 参数位置 / 返回                                                      |
| ---------------- | ------------------------------------------------------------ | --------------------------------------- | -------------------------------------------------------------------- |
| `library create` | 必填 `--name`，可选 `--description`                          | POST `/libraries`                       | body；返回新库信息及 `memory_library_id`                             |
| `library list`   | 分页，可选 `--keyword`                                       | GET `/libraries`                        | query；按名称、ID 或描述部分匹配，返回 `memory_libraries`            |
| `library get`    | 必填 `--library-id`，可选 `--statistics`                     | GET `/libraries/{memory_library_id}`    | 开启统计时发送 query `need_statistics=true`；返回库详情              |
| `library update` | 必填 `--library-id`，至少提供名称或描述                      | PATCH `/libraries/{memory_library_id}`  | body 仅含 `name`、`description` 中显式传入的字段；返回更新后的库     |
| `library delete` | 必填 `--library-id`                                          | DELETE `/libraries/{memory_library_id}` | 成功返回 `request_id`                                                |
| `rule create`    | 必填 `--name`，可选规则配置与 `--library-id`                 | POST `/memory_projects`                 | body；返回含 `project_id` 的规则详情                                 |
| `rule list`      | 分页，可选 `--library-id`、`--memory-type`                   | GET `/memory_projects`                  | query；返回 `memory_projects`                                        |
| `rule get`       | 必填 `--project-id`，可选 `--library-id`                     | GET `/memory_projects/{project_id}`     | 库 ID 在 query；返回规则详情                                         |
| `rule update`    | 必填 `--project-id` 和至少一个可变字段，可选 `--library-id`  | PATCH `/memory_projects/{project_id}`   | 库 ID 在 body，仅作定位；返回更新后的规则                            |
| `rule delete`    | 必填 `--project-id`、`--library-id`                          | DELETE `/memory_projects/{project_id}`  | 库 ID 在 query；成功返回 `request_id`                                |
| `entity list`    | 分页，可选 `--library-id`、`--entity-type user`、`--keyword` | GET `/entities`                         | query；关键词部分匹配实体 ID，返回 `memory_entities`，按更新时间倒序 |
| `entity get`     | 必填 `--library-id`、`--entity-id`                           | GET `/entity`                           | 两个 ID 均在 query；返回实体基本信息                                 |

库 ID 字段为 `memory_library_id`，实体 ID 为 `entity_id`。`entity list --entity-type user` 发送查询参数 `entity_type=user`。实体列表项和实体详情的响应字段均为 `type`（如 `"type": "user"`），文本视图从该字段读取，JSON 保留原名。三个 list 统一接受 `--page` 和 `--page-size`，映射到 `page_num` 和 `page_size`。每次返回一页。页码为正整数，服务端默认 1，默认上限 2000；每页 1–100 条，默认 10 条。省略参数时采用服务端默认值。

## 创建和更新

库名称至少含一个非空白字符，最多 32 个字符，workspace 内唯一。库描述最多 128 个字符。`library update --description ''` 清空描述。创建返回的 `is_default` 为 false，库内已含一条默认观察规则。库和规则的 create/update 参数均不接受 `--is-default`。

规则配置的 CLI 参数与 JSON 字段如下。create 省略的配置采用服务端默认值，update 只发送显式给出的可变配置。规则 ID 和所属库由请求定位，`--library-id` 本身不构成一次更新。

`library create` 和 `rule create` 的双语 `--description` 帮助标明「可选，建议填写」，并分别提示业务用途与数据范围、适用输入与抽取内容。省略时正常创建，无额外交互或警告。update 的帮助说明省略保留原值、显式空串清空。规则描述供选择规则时参考，自定义抽取指令通过 `--custom-instruction` 配置。

| 参数                                | JSON 字段              | 取值和更新语义                                                                                                                                 |
| ----------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `--name` / `--description`          | `name` / `description` | 名称至少含一个非空白字符，最多 32 字符；描述默认上限 512 字符，更新传空串可清空                                                                |
| `--memory-type`                     | `memory_type`          | observation（创建默认）或 skill；创建后类型固定，支持用作列表筛选                                                                              |
| `--plan-version`                    | `plan_version`         | pro（创建默认）或 lite；skill 仅支持 pro                                                                                                       |
| `--extract-scene`                   | `extract_scene`        | efficient 或 intelligent；普通观察规则默认 efficient，skill 仅支持 intelligent，lite 仅支持 efficient；已有 intelligent 规则不可降为 efficient |
| `--support-multi-modal true\|false` | `support_multi_modal`  | JSON 布尔值，创建默认 false；仅 observation + pro + intelligent 可启用                                                                         |
| `--instruction-type`                | `instruction_type`     | 创建可选 default 或 custom，默认 default，skill 仅支持默认指令。PATCH 用 default 切回默认指令，服务端也接受等义的空字符串。                    |
| `--custom-instruction`              | `custom_instruction`   | 创建时正文可省略。custom 模式下非空正文生效，默认上限 2048 单位（中文按字、英文按词）。PATCH 可单独修改正文，传空字符串清空正文。              |
| `--expired-in-days`                 | `expired_in_days`      | 1–180 的整数或 -1（永不过期）；创建默认 180                                                                                                    |
| `--auto-refresh true\|false`        | `auto_refresh`         | JSON 布尔值。记忆命中时自动刷新过期时间，创建默认开启。显式传 false 关闭续期。                                                                 |

CLI 校验必填参数、枚举、分页、有效更新字段及显式传入的参数组合。涉及已有规则状态的约束交由服务端判定，PATCH 可以只改一项。名称冲突、资源状态和配额等服务端错误按仓库错误契约原样透传。

## 输出和删除行为

- JSON 返回服务端业务对象，保留原字段及 `request_id`。三个列表保留对应的数组、`page_num`、`page_size` 和 `total`，空页返回空数组。文本视图显示 ID 与名称（实体显示 ID 与类型），库和规则可识别默认项。
- 库与规则的 list/get 文本在有描述时展示描述；JSON 保留服务端返回的 `description`。旧资源缺少描述时仍可按名称与 ID 列出和定位。
- `library create --output json` 从顶层 `.memory_library_id` 读取新库 ID，`rule create --output json` 从顶层 `.project_id` 读取新规则 ID。
- `library get --statistics` 的 JSON 在顶层返回观察节点数 `observation_count`、技能节点数 `skill_count`、实体数 `memory_entity_count` 和画像数 `user_profile_count`。文本也展示四项计数，零显示为零。普通查询省略统计参数，响应省略四项计数。
- 实体列表项可选的 `observation_count`、`skill_count`、`profile_count` 有值才展示，缺失时保留缺失语义。实体详情返回 ID、所属库、类型及时间。库详情和实体列表的画像数分别使用各自的原字段名。
- 两个 delete 的资源 ID 均须显式提供。缺少必填 ID、传入空串或纯空白时，CLI 返回本地参数错误。两个 delete 声明高风险，由 runtime 提供 `--yes`。删库的确认说明覆盖库内节点、画像、模板、实体与规则，删规则的确认说明覆盖该项目及其下可删除的节点。无交互且缺少确认时返回既有 `requires_confirmation`。服务端删库权限不足时透传 `403 PermissionDenied`。
- 支持现有 `--dry-run` 预览方法、目标和适用的请求体，跳过业务请求。help、文本结果、本地参数错误和风险提示有中英文版本，JSON 字段与语言无关。

## 验收场景

| 场景                                                  | 可观察结果                                                                                                                                                     |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 在只配置 API Key 与 workspace 的环境执行 12 个入口    | 请求使用 workspace Memory 路由和 Bearer 鉴权；没有 Console 凭证依赖。缺少 workspace 或必填 ID 时，在业务请求前报错                                             |
| 建库 → 列出默认规则 → 新建自定义规则 → 写入并回读记忆 | 用新库和新规则执行 `memory add`，抽取产生节点后，向 `memory list` 传入相同的 `--library-id`、`--project-id`、`--user-id`，能查到该节点                         |
| 比较库详情的普通及统计查询，含空库                    | 各发一次 GET；只有显式统计的请求带 `need_statistics=true`；空库的四个零完整显示                                                                                |
| 在非默认库查询、更新、删除规则                        | 核对三种方法的库 ID 位置；PATCH 保留 false 与空串；仅有定位字段的 PATCH 被拒绝；显式提供 -1 可保存永不过期策略                                                 |
| 创建 custom 规则时省略正文，再分别更新正文和模式      | 创建请求省略 `custom_instruction`。仅传正文时 PATCH 只更新 `custom_instruction`，包括空字符串；仅传 `--instruction-type default` 时只更新 `instruction_type`。 |
| 查询第二页、无匹配关键词和缺失可选计数的实体          | 服务端分页与总数被保留；缺失计数与零可区分；精确查询命中单数路径 `/entity`                                                                                     |
| 删除时缺少必填 ID，或 ID 为空串、纯空白               | 删库检查库 ID，删规则分别检查库 ID 和项目 ID。即使传入 `--yes`，也返回本地参数错误，发送 0 次 DELETE                                                           |
| 删除预览、未确认删除和服务端拒绝                      | dry-run 与未确认操作都不发送 DELETE；获准删除只发送一次 DELETE；权限不足或资源不存在时保留服务端消息和请求 ID                                                  |
| 检查产品入口和既有调用方                              | 新增 12 条路径均有中英文帮助及参数参考；原有 `memory profile get/show/delete` 语义和 `memory add --project-id` 调用保持兼容                                    |

方法、参数位置、可选字段与错误透传适合用请求替身验证。真实网关验收使用已授权的测试 workspace，分别记录普通 API Key 的读取、写入和白名单删除结果，以及能否读回新建资源。workspace 维度统计单独跟进。

### 用户旅程验收

参照[知识库的用户旅程](../../packages/commands/tests/e2e/knowledge/journeys/README.md)，每条用例从一个用户目标开始，通过真实 CLI 创建测试数据，再用后续命令回读并断言业务结果。默认库首次使用复用现有 J1，自建资源的管控场景从 J9 起编号。

| 用例与用户目标                      | 操作过程                                                                                                                                                                        | 通过条件（硬断言）                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| J1 默认库首次使用（已有用例）       | 在已开通 Memory 的 workspace 以新用户直接执行 `memory add`，随后用同一用户执行 `memory list` 和 `memory search`。全程省略库和项目 ID。                                          | 列表读到写入的偏好，节点详情可读，搜索结果包含列表中该节点的 `memory_node_id`。清理本次用户的测试节点。              |
| J9 自建库和规则，保存并找回旅行偏好 | 建库，从规则列表找到自带的默认观察规则；新建自定义观察规则。用新库、规则和合成用户 ID 写入含本次唯一标记的旅行偏好，再按同一范围执行 `memory list`、`memory search`。           | 创建响应与规则列表的库、项目 ID 一致；写入完成后，列表能读到该偏好的标记，检索能召回同一节点 ID。                    |
| J10 为应用选择并调整已有规则        | 给同库内两条自建规则写入不同用途的描述。从 `library list` 和 `rule list` 的结果按描述定位目标，使用查到的 ID 更新目标规则的描述并关闭命中续期，分别用 `rule get` 回读两条规则。 | 候选能按描述区分；目标规则 ID 与预期一致，读回新描述和 `auto_refresh: false`；对照规则的描述和续期设置保持原值。     |
| J11 从库统计定位到具体用户的记忆    | 在新库用同一观察规则给两位合成用户分别写入不同标记。查看 `library get --statistics`，按关键词执行 `entity list`，将返回的实体 ID 传给 `entity get` 和 `memory list --user-id`。 | 空库初始实体数为 0，写入后能看到两位实体；查询命中目标用户和所属库，目标用户的节点含自己的标记且无另一位用户的标记。 |
| J12 下线规则，再清理应用测试库      | 在自建非默认库创建两条自定义规则。先预览删除，再显式确认删除其中一条；用 `rule list/get` 核对，最后删除本次库并用 `library list` 回查。                                         | 预览后目标仍可读；确认后列表中目标 ID 消失、对照规则仍可读；删库后按本次唯一库名查询，结果不含该库 ID。              |

每条旅程独立建数、清理。异步抽取和索引可见性采用有时限的回读轮询；超时报告最后一次观测。召回排序等波动信息只作诊断。缺少 Memory 访问或清理权限时，报告实际阻塞步骤和遗留资源；只有业务断言和清理均完成才计为通过。

## 后续 TODO

- [x] **临时非默认库的默认观察规则。** 生产网关实测：按库 ID、`is_default=true` 和 `memory_type=observation` 定位后，DELETE 返回 200。原规则详情随后返回 `404 MemoryProjectNotFound`，规则列表也移除了该 ID。该次新库还带有一条非默认 skill 规则，验收应按字段定位。清理时 API Key 删库返回 `403 PermissionDenied`；从控制台删除临时库后，按 ID 查询返回 `400 InvalidParameter`，按唯一名称查询列表为空。
- [ ] **默认库本身的删除结果（非阻塞）。** 仅在默认库可丢弃且获授权的 workspace 单独验证。2026-12-02 预发查询曾返回 `403 AccessDenied.Unpurchased`。生产默认库未执行删除，具体结果仍待确认。
