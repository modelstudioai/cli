# Memory 管控命令规格与验收

2026-12-02 · 待实现 · 产品范围见[管控命令设计](management-design.md)。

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
| `rule delete`    | 必填 `--project-id`，可选 `--library-id`                     | DELETE `/memory_projects/{project_id}`  | 库 ID 在 query；成功返回 `request_id`                                |
| `entity list`    | 分页，可选 `--library-id`、`--entity-type user`、`--keyword` | GET `/entities`                         | query；关键词部分匹配实体 ID，返回 `memory_entities`，按更新时间倒序 |
| `entity get`     | 必填 `--library-id`、`--entity-id`                           | GET `/entity`                           | 两个 ID 均在 query；返回实体基本信息                                 |

库 ID 字段为 `memory_library_id`，实体 ID 为 `entity_id`，实体类型为 `entity_type`。三个 list 统一接受 `--page` 和 `--page-size`，映射到 `page_num` 和 `page_size`。每次返回一页。页码为正整数，服务端默认 1，默认上限 2000；每页 1–100 条，默认 10 条。省略参数时采用服务端默认值。

## 创建和更新

库名称至少含一个非空白字符，最多 32 个字符，workspace 内唯一。库描述最多 128 个字符。`library update --description ''` 清空描述。创建返回的 `is_default` 为 false，库内已含一条默认观察规则。库和规则的 create/update 参数均不接受 `--is-default`。

规则配置的 CLI 参数与 JSON 字段如下。create 省略的配置采用服务端默认值，update 只发送显式给出的可变配置。规则 ID 和所属库由请求定位，`--library-id` 本身不构成一次更新。

| 参数                                | JSON 字段              | 取值和更新语义                                                                                                                                 |
| ----------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `--name` / `--description`          | `name` / `description` | 名称至少含一个非空白字符，最多 32 字符；描述默认上限 512 字符，更新传空串可清空                                                                |
| `--memory-type`                     | `memory_type`          | observation（创建默认）或 skill；创建后类型固定，支持用作列表筛选                                                                              |
| `--plan-version`                    | `plan_version`         | pro（创建默认）或 lite；skill 仅支持 pro                                                                                                       |
| `--extract-scene`                   | `extract_scene`        | efficient 或 intelligent；普通观察规则默认 efficient，skill 仅支持 intelligent，lite 仅支持 efficient；已有 intelligent 规则不可降为 efficient |
| `--support-multi-modal true\|false` | `support_multi_modal`  | JSON 布尔值，创建默认 false；仅 observation + pro + intelligent 可启用                                                                         |
| `--instruction-type`                | `instruction_type`     | default 或 custom；创建默认 default，skill 仅支持 default。更新传 default 可切回默认指令                                                       |
| `--custom-instruction`              | `custom_instruction`   | custom 模式且内容非空时生效，默认上限 2048 单位（中文按字、英文按词）；更新传空串可清空                                                        |
| `--expired-in-days`                 | `expired_in_days`      | 1–180 的整数或 -1（永不过期）；创建默认 180                                                                                                    |
| `--auto-refresh true\|false`        | `auto_refresh`         | JSON 布尔值，创建默认 true；显式 false 关闭命中续期                                                                                            |

CLI 校验必填参数、枚举、分页、有效更新字段及显式传入的参数组合。涉及已有规则状态的约束交由服务端判定，PATCH 可以只改一项。名称冲突、资源状态和配额等服务端错误按仓库错误契约原样透传。

## 输出和删除行为

- JSON 返回服务端业务对象，保留原字段及 `request_id`。三个列表保留对应的数组、`page_num`、`page_size` 和 `total`，空页返回空数组。文本视图显示 ID 与名称（实体显示 ID 与类型），库和规则可识别默认项。
- `library get --statistics` 的文本和 JSON 均展示观察节点数 `observation_count`、技能节点数 `skill_count`、实体数 `memory_entity_count`、画像数 `user_profile_count`。默认查询省略统计参数。合法的零要显示为零。
- 实体列表项可选的 `observation_count`、`skill_count`、`profile_count` 有值才展示，缺失时保留缺失语义。实体详情返回 ID、所属库、类型及时间。库详情和实体列表的画像数分别使用各自的原字段名。
- 两个 delete 声明高风险，由 runtime 提供 `--yes`。删库的确认说明覆盖库内节点、画像、模板、实体与规则，删规则的确认说明覆盖该项目及其下可删除的节点。无交互且缺少确认时返回既有 `requires_confirmation`。服务端删库权限不足时透传 `403 PermissionDenied`。
- 支持现有 `--dry-run` 预览方法、目标和适用的请求体，跳过业务请求。help、文本结果、本地参数错误和风险提示有中英文版本，JSON 字段与语言无关。

## 验收场景

| 场景                                               | 可观察结果                                                                                                                  |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 在只配置 API Key 与 workspace 的环境执行 12 个入口 | 请求使用 workspace Memory 路由和 Bearer 鉴权；没有 Console 凭证依赖。缺少 workspace 或必填 ID 时，在业务请求前报错          |
| 建库 → 列出默认规则 → 新建自定义规则 → 写入记忆    | 新库 ID 可用于规则列表；自定义规则返回的 `project_id` 可直接传入既有 `memory add --project-id`                              |
| 比较库详情的普通及统计查询，含空库                 | 各发一次 GET；只有显式统计的请求带 `need_statistics=true`；空库的四个零完整显示                                             |
| 在非默认库查询、更新、删除规则                     | 核对三种方法的库 ID 位置；PATCH 保留 false 与空串；仅有定位字段的 PATCH 被拒绝；显式提供 -1 可保存永不过期策略              |
| 查询第二页、无匹配关键词和缺失可选计数的实体       | 服务端分页与总数被保留；缺失计数与零可区分；精确查询命中单数路径 `/entity`                                                  |
| 删除预览、未确认删除和服务端拒绝                   | dry-run 与未确认操作都不发送 DELETE；获准删除只发送一次 DELETE；权限不足或资源不存在时保留服务端消息和请求 ID               |
| 检查产品入口和既有调用方                           | 新增 12 条路径均有中英文帮助及参数参考；原有 `memory profile get/show/delete` 语义和 `memory add --project-id` 调用保持兼容 |

方法、参数位置、可选字段与错误透传适合用请求替身验证。真实网关验收使用已授权的测试 workspace，分别记录普通 API Key 的读取、写入和白名单删除结果，以及能否读回新建资源。workspace 维度统计单独跟进。
