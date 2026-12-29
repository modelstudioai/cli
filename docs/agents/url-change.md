# URL / 渠道变更

## 触发条件

- 控制台域名变更(如 `bailian.console.aliyun.com` → 新域名)
- API endpoint 迁移。模型域先读[服务端能力与网关](auth-change.md#服务端能力与网关)
- 文档站迁移
- 调整 / 删除 / 新增渠道追踪参数(`source_channel` 等)

## URL 的分层架构

```
core/auth/resolver.ts                   ← 模型连接与地址优先级
core/config/model-gateway.ts            ← 缺省模型地址
core/config/model-endpoints.ts          ← 官方域名与地域识别
core/client/endpoints.ts                ← 接口路径及服务专用地址
core/config/schema.ts                   ← 旧公共地址常量 / 文档站 / OpenAPI
  REGIONS{cn, us, intl}     dashscope.aliyuncs.com 等
  DOCS_HOSTS{cn, us, intl}  help.aliyun.com/zh/model-studio
  BAILIAN_HOST              bailian.cn-beijing.aliyuncs.com (OpenAPI)

runtime/src/urls.ts                      ← 用户面控制台 URL
  BAILIAN_CONSOLE_ROOT      bailian.console.aliyun.com
  INTERNATIONAL_CONSOLE_ROOT modelstudio.console.alibabacloud.com
  modelKeyPage              按站点、模型地域和订阅类型选择 Key 管理页
  BAILIAN_CONSOLE           BAILIAN_CONSOLE_ROOT/cn-beijing
  API_KEY_PAGE              BAILIAN_CONSOLE/?tab=app#/api-key
  TOKEN_PLAN_PAGE           BAILIAN_CONSOLE_ROOT/cn-beijing?tab=plan#/efm/subscription/overview
  MCP_WEBSEARCH_PAGE        mcpMarketplaceDetailPage("WebSearch")
  mcpMarketplaceDetailPage    BAILIAN_CONSOLE?tab=mcp#/mcp-market/detail/<serverCode>

core/files/upload.ts                     ← model baseUrl → 同源临时上传 endpoint
  上传策略                  在模型地址下请求 /api/v1/uploads，文件本体按策略上传至 OSS
  UploadOptions.baseUrl     直接 SDK 调用未提供时使用 resolveGatewayOrigin({}) 的默认值
```

Prime 与普通对话共用 Chat Completions 路径。Prime 预览用 `Client.url` 展示完整地址，
视频上传与任务提交沿用当前模型连接。业务命令无需根据 Workspace ID 选址。

已有媒体 URL 不触发本地上传。需要临时上传时使用当前模型地址，服务端错误原样透传，
不跨网关重试。`Client.resolveImageInput` 在 Token Plan 地址下将本地图片转为 Data URI。

## 必查清单

### A. TS 源码(必须 import,不准硬编码)

- [ ] 区分模型网关、接口路径与控制台链接，按上表修改对应模块。`REGIONS` 中的旧公共地址不能直接作为新命令的默认地址。
- [ ] 从 `packages/core/src/config/schema.ts` 核对公共 API 和文档基址，从 `packages/core/src/config/model-endpoints.ts` 核对模型站点识别。按服务检查 client 层的地域与工作空间地址推导。
- [ ] 用户可见的控制台跳转集中在 `packages/runtime/src/urls.ts`。另查 `packages/commands/src/commands/auth/login-console.ts` 的登录站点映射和两个独立 dsh 插件各自的地址。
- [ ] 从仓库根目录搜索受影响的域名，逐项确认用途与归属。

```sh
rg -n 'https://bailian\.console\.aliyun\.com|https://dashscope[a-z-]*\.aliyuncs\.com' packages/*/src -g '*.ts'

rg -n 'dashscope.*aliyuncs\.com|maas\.aliyuncs\.com|workspaceMaaSOrigin' packages/commands/src -g '*.ts'
# 真实请求使用 Client 解析的地址，业务命令不拼网关域名
```

### B. 非 TS 文件(只能人工同步,无法 import)

- [ ] 按[功能开发时同步维护 Skill](skill-change.md#功能开发时同步维护)核对手册和指南中的 API、控制台及文档链接。
- [ ] `README.md` / `README.zh.md` 中所有 URL；内容图必须用可公网绝对 URL，且根目录与 `packages/cli` 逐字节一致（`assertReadmeSync`）。`img.alicdn.com` 会被 GitHub Camo 拒绝；相对路径在 npm 上解析不到。优先 `https://raw.githubusercontent.com/modelstudioai/cli/main/assets/...`

### C. 渠道追踪参数

- [ ] **当前现状**:TS 源码不带追踪参数;用户可点击的 `https://bailian.console.aliyun.com` 跳转(README、package README、skill setup 正文链接)统一带 `spm=a2ty07.github`。行内代码、站点标识、代码块里的域名没有跳转,不加
- [ ] 如未来调整追踪参数,统一评估上述用户面文档,不要单点改造成不一致
- [ ] grep `source_channel=` / `spm=`,确认每个残留都属于预期用户面文档或已批准的追踪入口

## 完成后自查

```sh
# 验证错误 hint 不再泄漏旧 URL
vp test packages/runtime/tests/error-handler.test.ts

# 验证 banner / help
pnpm -F bailian-cli exec tsx src/main.ts                     # banner
pnpm -F bailian-cli exec tsx src/main.ts --help              # 根帮助
```

## 常见漏点

- ✗ 改了 `urls.ts` / 登录站点 / 文档 deep link 但忘记同步 README(用户最先看到)
- ✗ README 内容图用相对路径或阿里云 CDN：发版 `assertReadmeSync` / GitHub Camo / npm 子包 README 至少会坏一处
- ✗ 在 runtime / command 文件里 inline `https://bailian.console.aliyun.com/...` 而不是从 `urls.ts` import
- ✗ 在 core 的 hint 里写 URL(违反 [error-hint-change.md](error-hint-change.md) 不变量 1)
