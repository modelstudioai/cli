# 配置项扩展

## 触发条件

- 新增 env var(如 `DASHSCOPE_*` / `BAILIAN_*` / `NO_COLOR`)
- 给 `~/.bailian/config.json` 加字段
- 给全局 flag 加新选项(`--xxx`)
- 改 config 字段优先级

## 配置三层来源

```
flag (--xxx)   ─┐
                ├─ buildSources() + buildSettings() ─→ Settings(命令读取面)
env (XXX=yyy)  ─┤
                │
config 文件     ─┘
~/.bailian/config.json
```

优先级一般是 **flag > env > config 文件 > 默认值**,具体见 `packages/core/src/config/loader.ts`。

## 必查清单

`_telemetry_account` 是按 Profile 持久化的内部状态，含绑定摘要和已验证账号 UID，补录期间可能只有下次允许尝试的时间。通过登录和遥测路径更新，配置命令及配置 UI 不展示该字段。变更绑定的凭证或站点时由配置写入层清除旧记录。

### A. 类型定义

- [ ] `packages/core/src/config/schema.ts`:
  - `Settings`(运行时有效配置面)加新字段
  - `ConfigFile`(disk 形状,snake_case)加新字段(如果允许写文件)
  - `parseConfigFile()` 解析新字段
  - 如果是 enum 字段,加校验
  - 如果是数组字段,明确“缺失 / 空数组 / 非法值”的不同语义；安全策略字段的非法值必须 fail closed

### B. 加载逻辑

- [ ] `packages/core/src/config/loader.ts`:
  - `buildSources()` 如需新增来源,把 flag/file/env 纳入 sources
  - `buildSettings()` 加新字段的合并逻辑(`flags.x ?? process.env.XXX ?? file.x ?? default`)
  - 开启型 switch(如 `quiet`)未传时解析为 `false`,环境变量回退用 `flags.quiet || env.DASHSCOPE_QUIET === "1"`,不要用 `??` 将默认 `false` 当作显式关闭
  - 校验(数值范围、枚举合法性等)
  - 校验失败抛 `BailianError(USAGE)`

### C. 全局 flag(如果加的是 flag)

- [ ] `packages/core/src/types/command.ts:GLOBAL_FLAGS`
- [ ] `packages/runtime/src/registry.ts` 会**自动**从 `GLOBAL_FLAGS` 生成 root help;`tools/generate-reference.ts` 会生成 `references/commands/index.md` 的全局 flag 段
- [ ] flag 的 type 标注(`switch` / `boolean` / `number` / `array` / `string`),让 `packages/runtime/src/args.ts` 正确解析

### D. 命令使用方

- [ ] 用到新字段的命令文件直接读 `ctx.settings.xxx`,不要重复解析 env/config
- [ ] 配置展示 / 修改命令同步:
  - `packages/commands/src/commands/config/show.ts` 显示新字段
  - 可通过 `config set` 修改时，更新 `packages/commands/src/commands/config/shared.ts` 的 `VALID_KEYS`、必要的 `KEY_ALIASES` 和校验逻辑，并同步 `set.ts` 中的参数说明
  - `packages/commands/src/commands/config/shared.ts` 的 `UI_BOOLEAN_KEYS` 登记布尔 key，让 Config UI 渲染为开关
  - `packages/commands/src/commands/config/ui.ts` / `ui-html.ts` 能按原类型往返数组字段,不能把 `[]` 保存成字段缺失

### E. 文档

- [ ] 按[功能开发时同步维护 Skill](skill-change.md#功能开发时同步维护)，核对全局参数和配置来源优先级。
- [ ] `README.md` / `README.zh.md` 的 env var 表格

### F. 测试

- [ ] 单测覆盖优先级:flag > env > file
- [ ] 校验失败抛错(非法值)
- [ ] 默认值正确
- [ ] 数组配置覆盖 CLI 逗号/JSON 输入、Config UI 往返、去重和显式空数组

## 完成后自查

```sh
# 查看当前 Profile 和配置文件路径。通过配置解析测试或实际使用该字段的命令核对来源优先级。
pnpm -F bailian-cli exec tsx src/main.ts config show --output json

# 在临时配置目录中验证非敏感字段的写入与回读
(
  BAILIAN_CONFIG_DIR="$(mktemp -d)" || exit 1
  export BAILIAN_CONFIG_DIR
  pnpm -F bailian-cli exec tsx src/main.ts config set --key <key> --value <value>
  pnpm -F bailian-cli exec tsx src/main.ts config show --output json
)
```

## 常见漏点

- ✗ `Settings` 接口加字段但 `buildSettings` 没填,运行时永远 undefined
- ✗ `ConfigFile` 用 camelCase 字段名(disk schema 应该是 snake_case)
- ✗ 全局 switch 没标 `type: "switch"`,被当成需要值的 `--xxx <value>`
- ✗ 加了 env var 但 README 表格没更新,用户不知道有这条
- ✗ `config show` 不显示新字段,用户改了无法回查
- ✗ UI 用 `String([])` 把显式空数组渲染为空串,保存后意外关闭安全策略
