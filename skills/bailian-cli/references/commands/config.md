# `bl config` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command           | Authentication | Description                                      |
| ----------------- | -------------- | ------------------------------------------------ |
| `bl config agent` | No Auth        | Configure a coding agent to use DashScope API    |
| `bl config list`  | No Auth        | List config profiles and show the active profile |
| `bl config set`   | No Auth        | Set a config value                               |
| `bl config show`  | No Auth        | Display current configuration                    |
| `bl config ui`    | No Auth        | Open a local web UI to manage config profiles    |
| `bl config use`   | No Auth        | Set the active config profile                    |

## Command details

### `bl config agent`

| Field              | Value                                                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `config agent`                                                                                                                |
| **Description**    | Configure a coding agent to use DashScope API                                                                                 |
| **Authentication** | No Auth                                                                                                                       |
| **Usage**          | `bl config agent --agent <name> (--base-url <url> \| --region <region>) (--api-key <key> \| --key <encoded>) --model <model>` |

#### Flags

| Flag                                                                      | Type   | Required | Description                                                                                       |
| ------------------------------------------------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------- |
| `--agent <claude-code\|qwen-code\|opencode\|openclaw\|hermes\|codex\|pi>` | string | yes      | Target agent: claude-code, qwen-code, opencode, openclaw, hermes, codex, pi                       |
| `--base-url <url>`                                                        | string | no       | API base URL                                                                                      |
| `--region <region>`                                                       | string | no       | Model Studio region (e.g. cn-beijing, ap-southeast-1); converted into --base-url. Token Plan only |
| `--api-key <key>`                                                         | string | no       | API key                                                                                           |
| `--key <encoded>`                                                         | string | no       | Obfuscated API key from the web console (starts with "o1_"); decoded into --api-key               |
| `--model <model>`                                                         | string | yes      | Default model name                                                                                |
| `--context-window <tokens>`                                               | number | no       | OpenClaw only: model context window in tokens (default: 256000)                                   |
| `--wire-api <chat\|responses>`                                            | string | no       | Codex only: wire protocol (default: responses). "chat" only works with legacy Codex <= 0.80.0     |

#### Examples

```bash
bl config agent --agent claude-code --base-url https://ws-example.cn-beijing.maas.aliyuncs.com/apps/anthropic --api-key sk-xxxxx --model qwen3-max
```

```bash
bl config agent --agent qwen-code --base-url https://ws-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1 --api-key sk-xxxxx --model qwen3-coder-plus
```

```bash
bl config agent --agent codex --base-url https://ws-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1 --api-key sk-xxxxx --model qwen3-coder-plus
```

### `bl config list`

| Field              | Value                                            |
| ------------------ | ------------------------------------------------ |
| **Name**           | `config list`                                    |
| **Description**    | List config profiles and show the active profile |
| **Authentication** | No Auth                                          |
| **Usage**          | `bl config list`                                 |

#### Flags

_No command-specific flags._

#### Examples

```bash
bl config list
```

```bash
bl config list --output json
```

### `bl config set`

| Field              | Value                                                          |
| ------------------ | -------------------------------------------------------------- |
| **Name**           | `config set`                                                   |
| **Description**    | Set a config value                                             |
| **Authentication** | No Auth                                                        |
| **Usage**          | `bl config set --key <key> --value <value> [--base-url <url>]` |

#### Flags

| Flag               | Type   | Required | Description                                                                                                                                                                                                         |
| ------------------ | ------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--base-url <url>` | string | no       | Save with --key api_key. Required for ordinary API keys. Token Plan keys keep the saved official Token Plan URL or use the plan default.                                                                            |
| `--key <key>`      | string | yes      | Config key (language, base_url, output, output_dir, timeout, watermark, api_key, api_key_capabilities, access_token, access_key_id, access_key_secret, security_token, default_*_model, workspace_id, skill_fanout) |
| `--value <value>`  | string | yes      | Value to set                                                                                                                                                                                                        |

#### Examples

```bash
bl config set --key api_key --value <api-key> --base-url https://ws-example.cn-beijing.maas.aliyuncs.com
```

```bash
bl config set --key language --value zh-CN
```

```bash
bl config set --key output --value json
```

```bash
bl config set --key timeout --value 600
```

```bash
bl config set --key watermark --value false
```

```bash
bl config set --key base_url --value https://ws-example.cn-beijing.maas.aliyuncs.com
```

```bash
bl config set --config company-plan --key api-key-capabilities --value text.chat,image.generate
```

### `bl config show`

| Field              | Value                         |
| ------------------ | ----------------------------- |
| **Name**           | `config show`                 |
| **Description**    | Display current configuration |
| **Authentication** | No Auth                       |
| **Usage**          | `bl config show`              |

#### Flags

_No command-specific flags._

#### Examples

```bash
bl config show
```

```bash
bl config show --output json
```

### `bl config ui`

| Field              | Value                                         |
| ------------------ | --------------------------------------------- |
| **Name**           | `config ui`                                   |
| **Description**    | Open a local web UI to manage config profiles |
| **Authentication** | No Auth                                       |
| **Usage**          | `bl config ui [--port <port>] [--no-open]`    |

#### Flags

| Flag            | Type   | Required | Description                                   |
| --------------- | ------ | -------- | --------------------------------------------- |
| `--port <port>` | number | no       | Port to listen on (default: random free port) |
| `--no-open`     | switch | no       | Do not open the browser automatically         |

#### Examples

```bash
bl config ui
```

```bash
bl config ui --port 8787
```

```bash
bl config ui --no-open
```

### `bl config use`

| Field              | Value                         |
| ------------------ | ----------------------------- |
| **Name**           | `config use`                  |
| **Description**    | Set the active config profile |
| **Authentication** | No Auth                       |
| **Usage**          | `bl config use --name <name>` |

#### Flags

| Flag            | Type   | Required | Description                       |
| --------------- | ------ | -------- | --------------------------------- |
| `--name <name>` | string | yes      | Existing profile name, or default |

#### Examples

```bash
bl config use --name token-plan
```

```bash
bl config use --name default
```
