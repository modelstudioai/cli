# Memory 管控命令实施计划

交付 12 个 `bl memory` 入口。先完成 workspace 路由和库命令，再接入规则与实体，最后通过 CLI 串起创建、写入和回读。参数、返回字段和验收场景以[命令规格](management-spec.md)为准，完整调用示例见[设计文档](management-design.md)。

## 1. 接通 workspace 路由和库命令

- [x] 在 `packages/core/src/client/endpoints.ts` 补齐库、规则、实体的路径构造，复用 `memoryEndpoint`。动态路径段编码一次，查询参数交给现有 `buildQuery`。在 `packages/core/src/types/api.ts` 定义请求与响应类型，并从现有公共入口导出。
- [x] 在 `packages/commands/src/commands/memory/` 按现有 `profile-*.ts` 的组织方式实现 `library create/list/get/update/delete`。从 `packages/commands/src/index.ts` 导出命令，并在 `packages/cli/src/commands.ts` 注册；后续两个资源组沿用这两个入口。每个命令声明 API Key 鉴权，复用 workspace 解析、HTTP client 和双语输出。
- [x] 从 `library list` 起复用三个新列表的分页校验与参数映射。验证整数及边界、省略时使用服务端默认值、第二页与空页。库更新仅提交显式字段，允许清空描述。删库沿用 runtime 高风险确认，单独校验显式库 ID。
- [x] 验收普通详情和统计详情各一次 GET。只有 `--statistics` 发送 `need_statistics=true`；空库四个顶层计数在 JSON 和文本中均显示为零。建库响应的顶层 ID 可直接传入详情命令。

## 2. 接入抽取规则

- [x] 实现并注册 `rule create/list/get/update/delete`。复用 Memory 的库和项目 ID 参数命名。查询和删除的库 ID 放在 query，创建和更新的库 ID 放在 body。删除必须同时给出库、项目 ID。
- [x] 依据 spec 区分创建默认值与 PATCH。create 省略字段时交给服务端采用默认配置。update 保留显式的 `false`、空串和 `-1`；只传定位字段时返回用法错误。校验已给出的类型、套餐、场景、多模态组合；依赖已有规则状态的校验交给服务端，让单字段更新只发一次 PATCH。
- [x] 验收 observation 和 skill 两种创建方式，以及只改指令正文、清空正文、切回默认指令、关闭命中续期。用非默认库核对每种请求的库 ID 位置和返回的顶层 `project_id`。

## 3. 接入实体查询

- [x] 实现并注册 `entity list/get`。列表用 `/entities`，支持分页、库、类型与关键词筛选。详情用单数 `/entity`，库和实体 ID 均为必填 query 参数。用请求替身断言列表发送 `entity_type=user`；列表与详情的响应 fixture 均使用实测的 `type: "user"`，检查文本显示类型、JSON 保留字段名。
- [x] 验收列表保留服务端排序和总数，文本正确区分缺失计数与零。实体列表使用 `profile_count`，库统计使用 `user_profile_count`。用同一用户 ID 从实体详情转入已有 `memory list`，回读时保留原库和项目范围。

## 4. 验证 CLI 契约并同步用户入口

- [x] 核对库和规则 create 的双语参数帮助、带描述的示例和由元数据生成的参考。验收省略描述可正常创建，以及有、无描述时的 list/get 输出。在 Memory Skill 的应用资源管理段写明：用途已知时随创建填写描述；用户已给 ID 时沿用；需要选资源时先浏览候选，必要时用 get 核对范围和配置。
- [x] 在 `packages/commands/tests/e2e/topic-routes.ts` 登记最小测试路由。优先用 `runCommandInProcess` 配合本地回环服务覆盖 12 个入口的实际方法、路径、query/body、响应及双语输出。断言 dry-run 发出零次业务请求，真实执行每个管控命令只发一次业务请求。
- [x] 两个删除命令分别覆盖缺失、空串、纯空白 ID，带 `--yes` 仍须本地拒绝。有效 ID 分别验证 dry-run、无交互未确认、已确认成功及网关拒绝；前三种执行路径的 DELETE 次数依次为 0、0、1。对网关错误检查原始业务码和请求 ID。
- [x] 从产品命令表验证中英文 help。回归既有 `memory add --project-id` 与 `memory profile get/show/delete`。按[仓库测试规范](../agents/cli-e2e-tests.md)保留代表性的子进程验证，记录新增测试耗时。
- [x] 更新 Memory 能力矩阵、用法指南及 `skills/bailian-memory/SKILL.md` 中的应用资源管理入口；同步修订测试说明里「只能从控制台取库或规则 ID」的旧说法。运行 `pnpm run sync:skill-assets` 生成命令参考，以 `packages/cli/tests/skill-memory-reference.test.ts` 核对注册路径与手册一致。运行 `vp check` 和 `vp test`。

## 5. 实现并运行用户旅程测试

- [x] 加强现有 J1 默认库首次使用用例：沿用随机用户、未指定库和项目的 add/list/search 及节点清理，将搜索断言从匹配「徒步」改为包含列表中目标节点的 `memory_node_id`。扩展测试助手以支持 J9 时，J1 继续省略作用域参数。
- [x] 在 `packages/commands/tests/e2e/memory/journeys/` 新增管控旅程用例，逐条实现 [spec 的 J9–J12](management-spec.md#用户旅程验收)。参考知识库冷启动和内容运维用例的唯一标记、回读验证和对照资源断言。每条用例可单独运行，后一步直接消费上一步 CLI 返回的 ID。
- [x] 扩展现有 `MemoryJourney` 的命令路由、资源登记和清理，使写入、列举和搜索能携带本次库及项目作用域。创建成功即登记库和规则 ID；在 `finally` 中按依赖清理，仅处理本次自建资源。复用 `eventually` 等待可见性，只重试读取。将步骤、请求 ID、清理错误和遗留 ID 写入现有 `evidence.json`。
- [x] 将 J9–J12 加入 `tools/test-memory-journeys.mjs` 的 CLI 套件清单，测试标题以对应编号开头。用已开通 Memory 且允许清理临时库的测试 workspace 运行 `node tools/test-memory-journeys.mjs --layer cli`，核对 `summary.md` 中四条旅程各有实际结果。单命令离线用例继续覆盖参数组合、错误和双语输出。

执行结果见[测试报告](management-test-report.md)。J12 已执行，现有测试空间的删库 API 返回 `403 PermissionDenied`，真实网关的成功分支仍待白名单空间验收。

J9 按所属库、`is_default` 和 `memory_type` 查找默认观察规则，新库可能同时包含其他规则。默认库本身的删除结果留作[非阻塞 TODO](management-spec.md#后续-todo)。
