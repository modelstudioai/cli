# `bl auth` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command                         | Authentication | Description                                                                                                                           |
| ------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `bl auth generate-access-token` | AK/SK          | Generate a CLI access token using OpenAPI credentials                                                                                 |
| `bl auth login`                 | No Auth        | Authenticate with Aliyun OAuth (recommended), API key, console browser login (compatible), or OpenAPI AK/SK (credentials can coexist) |
| `bl auth logout`                | No Auth        | Clear stored credentials; full logout also clears the model Base URL                                                                  |
| `bl auth status`                | No Auth        | Show current authentication state                                                                                                     |

## Command details

### `bl auth generate-access-token`

| Field              | Value                                                 |
| ------------------ | ----------------------------------------------------- |
| **Name**           | `auth generate-access-token`                          |
| **Description**    | Generate a CLI access token using OpenAPI credentials |
| **Authentication** | AK/SK                                                 |
| **Usage**          | `bl auth generate-access-token [flags]`               |

#### Flags

| Flag                        | Type   | Required | Description                                                            |
| --------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Examples

```bash
bl auth generate-access-token
```

```bash
bl auth generate-access-token --access-key-id LTAIxxxxx --access-key-secret xxxxx --security-token <token>
```

### `bl auth login`

| Field              | Value                                                                                                                                                                                                                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `auth login`                                                                                                                                                                                                                                                                                  |
| **Description**    | Authenticate with Aliyun OAuth (recommended), API key, console browser login (compatible), or OpenAPI AK/SK (credentials can coexist)                                                                                                                                                         |
| **Authentication** | No Auth                                                                                                                                                                                                                                                                                       |
| **Usage**          | `bl auth login --oauth [--console-site <site>] [--console-region <region>] [--no-browser] \| --api-key <key> \| --console [--no-browser \| --token-stdin --console-region <region>] \| --open-api [--no-browser] [--console-site <site>] [--access-key-id <id> --access-key-secret <secret>]` |

#### Flags

| Flag                                            | Type   | Required | Description                                                                                                                                                                                                                        |
| ----------------------------------------------- | ------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--api-key <key>`                               | string | no       | Model API key to validate and store                                                                                                                                                                                                |
| `--base-url <url>`                              | string | no       | Model API base URL to validate and store with --api-key                                                                                                                                                                            |
| `--console`                                     | switch | no       | Compatible: sign in via console browser callback (China by default; use --console-site international for the international site). Outside pre-release, creates an ordinary API key if needed; subscription plans require --api-key |
| `--no-browser`                                  | switch | no       | With --console or --open-api (setup guide), print the URL without opening a browser; with --oauth, authorize on another device and paste the full callback URL (no local listener)                                                 |
| `--token-stdin`                                 | switch | no       | With --console, read one raw access token from piped stdin and validate before saving; requires --console-region, no browser or local server                                                                                       |
| `--console-region <cn-beijing\|ap-southeast-1>` | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                                                                                                                                           |
| `--console-site <domestic\|international>`      | string | no       | Console site: domestic, international                                                                                                                                                                                              |
| `--open-api`                                    | switch | no       | Open the AccessKey setup guide, or save keys when --access-key-id and --access-key-secret are both set                                                                                                                             |
| `--oauth`                                       | switch | no       | Recommended: sign in with Aliyun OAuth (domestic by default; use --console-site international for the international site). Obtains a Console session with automatic renewal and temporary STS credentials for OpenAPI signing      |
| `--client-id <id>`                              | string | no       | OAuth client ID override (built-in default per site)                                                                                                                                                                               |
| `--scope <scope>`                               | string | no       | OAuth scope (default: openid /internal/bailian/cli)                                                                                                                                                                                |
| `--oauth-base-url <origin>`                     | string | no       | OAuth token service origin (default: https://oauth.aliyun.com; international: https://oauth.alibabacloud.com)                                                                                                                      |
| `--authorization-url <url>`                     | string | no       | Authorization URL override (built-in default per site)                                                                                                                                                                             |
| `--modelstudio-host <hostname>`                 | string | no       | Model Studio POP hostname override (domestic production default: modelstudio.cn-beijing.aliyuncs.com)                                                                                                                              |
| `--console-gateway <origin>`                    | string | no       | Console gateway origin override (domestic production default: https://bailian-cs.console.aliyun.com)                                                                                                                               |
| `--bailiancontrol-host <hostname>`              | string | no       | Optional Bailian Control OpenAPI hostname                                                                                                                                                                                          |
| `--access-key-id <id>`                          | string | no       | Alibaba Cloud Access Key ID to store                                                                                                                                                                                               |
| `--access-key-secret <secret>`                  | string | no       | Alibaba Cloud Access Key Secret to store                                                                                                                                                                                           |

#### Notes

- Choose authentication for the command and execution context; the following options are not sequential setup steps.
- For first interactive Console or OpenAPI use, prefer --oauth. OAuth provides a Console session and temporary STS credentials for OpenAPI signing, without requiring a long-lived AccessKey.
- For model calls that need an API Key, OAuth is not a prerequisite and does not replace a suitable model API Key. Reuse an existing valid configuration; use --api-key only when configuration is needed. Token Plan subscription keys are for model consumption, not Token Plan management (seats/members/keys).
- If the user already has a static AK/SK pair or explicitly chooses that path, keep --open-api (or env/flags). Do not require migrating to OAuth.
- --console remains a compatible browser-login alternative when the user asks for it or OAuth is unavailable.
- Command authentication labels describe runtime credential requirements, not login methods. Credentials do not imply full business permissions.
- International site: add --console-site international. Pre-release needs a configured CLI gateway; any endpoint overrides must match trusted values.
- IAM redirect URI: http://127.0.0.1:12345/oauth/callback (scheme/host/path fixed; loopback port may vary).
- Unattended CI: set BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET (or ALIBABA_CLOUD_*). For STS, also set the matching Security Token and keep it valid for the job.
- --oauth --no-browser: authorize on another device, then paste the full callback URL into this session (interactive; not unattended CI).
- With --open-api and no AccessKey flags, the CLI prints the AccessKey setup guide URL (China: /aksk-guide on bailian.console.aliyun.com; international: /aksk-guide on modelstudio.console.alibabacloud.com) and a paste-ready follow-up command. Add --no-browser to print both without opening a browser.

#### Examples

```bash
bl auth login --oauth
```

```bash
bl auth login --oauth --console-site international
```

```bash
bl auth login --oauth --no-browser
```

```bash
bl auth login --api-key sk-xxxxx
```

```bash
bl auth login --console
```

```bash
bl auth login --console --no-browser --console-site international
```

```bash
bl auth login --console --token-stdin --console-site international --console-region ap-southeast-1
```

```bash
bl auth login --open-api
```

```bash
bl auth login --open-api --no-browser --console-site international
```

```bash
bl auth login --open-api --access-key-id LTAIxxxxx --access-key-secret xxxxx
```

```bash
bl auth login --open-api --access-key-id LTAIxxxxx --access-key-secret xxxxx --console-site international
```

### `bl auth logout`

| Field              | Value                                                                |
| ------------------ | -------------------------------------------------------------------- |
| **Name**           | `auth logout`                                                        |
| **Description**    | Clear stored credentials; full logout also clears the model Base URL |
| **Authentication** | No Auth                                                              |
| **Usage**          | `bl auth logout [--console \| --open-api \| --aliyun] [--dry-run]`   |

#### Flags

| Flag         | Type   | Required | Description                                                             |
| ------------ | ------ | -------- | ----------------------------------------------------------------------- |
| `--aliyun`   | switch | no       | Revoke and remove only the Aliyun OAuth session                         |
| `--console`  | switch | no       | Only clear the console access_token, keep api_key intact                |
| `--open-api` | switch | no       | Only clear OpenAPI AK/SK/STS credentials, keep other credentials intact |

#### Notes

- Full logout or --aliyun revokes the OAuth refresh token. Partial Console/OpenAPI logout disables only that domain. Pre-release logout leaves model and production credentials intact.

#### Examples

```bash
bl auth logout
```

```bash
bl auth logout --console
```

```bash
bl auth logout --open-api
```

```bash
bl auth logout --aliyun
```

```bash
bl auth logout --dry-run
```

### `bl auth status`

| Field              | Value                             |
| ------------------ | --------------------------------- |
| **Name**           | `auth status`                     |
| **Description**    | Show current authentication state |
| **Authentication** | No Auth                           |
| **Usage**          | `bl auth status`                  |

#### Flags

_No command-specific flags._

#### Notes

- Reports locally resolved credential configuration, sources, and OAuth session status for this profile. It does not validate server-side credential acceptance or business permissions.
- Commands need one of three credential domains at runtime: API Key, Console, or OpenAPI. Aliyun OAuth is a login method that can supply Console and OpenAPI credentials; the OAuth block in status is session metadata, not a fourth domain.
- A configured credential or an `OAuth managed` label is not proof that a business request succeeded. Verify only the specific operation the user authorized.

#### Examples

```bash
bl auth status
```

```bash
bl auth status --output json
```
