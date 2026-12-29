# Setup, authentication & configuration

> Hand-maintained guide in `bailian-protocol/references/guides/`.
> Entry point: [SKILL.md → Setup & auth](../../SKILL.md#setup--auth).

Read this when you need to install `bl` or a skill, change credentials/endpoint, or
inspect config keys. Day-to-day command routing lives in the business skills
(`bailian-cli` / `bailian-gen` / …).

Examples stay bare `bl …`. Agents wrap them with [Call attribution](../../SKILL.md#call-attribution-mandatory-for-every-agent-bl-command): `bailian-protocol` for install / `skill init` / `skill add` / `skill update` / `bl update`, `bailian-cli` for auth / config, `bailian-gen` for image / video smoke tests.

---

## Install

**prefer npm** (Node.js **≥ 18.17.0**); use the binary installer only when Node/npm is unavailable.

### 1. Recommended: npm

```bash
# node -v ≥ 18.17.0; global install via npm only (do not use pnpm/yarn)
npm install -g bailian-cli
bl skill init
```

### 2. Fallback: binary (no Node)

When there is no usable Node/npm, or Node is too old for the npm path:

```bash
curl -fsSL https://bailian.aliyun.com/cli/install.sh | bash
# The script runs bl skill init after installing the CLI; if that fails, run it manually
```

Windows PowerShell: `irm https://bailian.aliyun.com/cli/install.ps1 | iex`

Unix `install.sh` prefers the `.tar.gz` asset and does not require `unzip`. Windows keeps `.zip`.

### Skills

- **Supported:** `bl skill init` (installs every `bailian-*`, including `bailian-protocol`)
- **Advanced / subset** (include protocol when needed):

```bash
# bl skill add --name bailian-protocol,bailian-gen
# bl skill add --name bailian-protocol,bailian-finetune
# bl skill add --name bailian-protocol,bailian-managed-agent
# bl skill add --name bailian-protocol,bailian-cli
```

Verify the CLI with `bl --version` (prints `bl X.Y.Z`).

### On-demand installation

Follow the [shared hand-off rules](../../SKILL.md#family-routing--hand-offs) when the protocol is present but a task needs a missing domain skill.

1. Identify the active agent and the scope of the loaded skill (`user` or `project`). For project installs, work from the same project root. Check `bl skill add --help` for flag support. Use the CLI target ID for the actual directory. For example, a project’s shared `.agents/skills` maps to `--agent universal --scope project` and may be visible to multiple agents. If the target is unknown, shared beyond the agreed scope, or unsupported, use the task's `--help` fallback. Never drop the target flags or switch to all agents.
2. After consent, substitute the exact skill name from the routing table, agent ID and scope below. Preview first. Keep `--with-mcp false` to avoid activating services. Proceed only if the destination matches the agreed scope and no existing installation conflicts.

   ```bash
   bl skill add --name <skill> --agent <agent-id> --scope <scope> --with-mcp false --dry-run --output json
   bl skill add --name <skill> --agent <agent-id> --scope <scope> --with-mcp false --output json
   ```

3. Check the result for that target and read `SKILL.md` under its reported `installed_path`. Resume from its routing instructions. If the install or read fails, follow the same fallback without retrying a broader install. A single addition does not trigger the first-install tour.

---

## Authentication

For the exact command-to-auth mapping, read the owning skill's `references/commands/index.md` or run `bl <command> --help`.

Recommended login order: **OAuth → API Key → Console (compatible) → OpenAPI AK/SK**.

For first interactive **Console** or **OpenAPI** commands, prefer **OAuth**. OAuth saves the authorization first and obtains Console and temporary **STS** credentials on demand, so you do not need a long-lived AccessKey upfront. **API Key** commands still need a suitable API Key; a **Token Plan** subscription API Key is for **model consumption**, not every Token Plan operation (seat/member/key management uses OpenAPI / OAuth). Command auth domains describe runtime needs, not the login method. Having credentials does not imply full business permissions.

| Auth          | How                                                                                                                                                                                                                                                          | Used by                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| Aliyun OAuth  | `bl auth login --oauth` or `... --console-site international`                                                                                                                                                                                                | Recommended; Console session + OpenAPI STS (covers both domains)    |
| API key       | `bl auth login --api-key <key> --base-url <workspace-url>`                                                                                                                                                                                                   | Model commands; Token Plan **consumption** keys                     |
| Console       | `bl auth login --console` or `... --console-site international`                                                                                                                                                                                              | Compatible; may create an ordinary API Key                          |
| OpenAPI AK/SK | Prefer OAuth (`bl auth login --oauth`) for Token Plan management; or setup guide `bl auth login --open-api` (or `--no-browser`); if you already have keys: `bl auth login --open-api --access-key-id <id> --access-key-secret <secret>`; or Alibaba env vars | Token Plan management / OpenAPI signing (OAuth STS or static AK/SK) |

Choose credentials by subcommand, even within the same command group.

- Console credentials apply to `flow-agent list`, `workspace list`, `console call`, `usage token-plan`, `usage coding-plan`, `monitor quota check` and `monitor quota history`.
- `monitor quota list`, `monitor quota update` and `monitor quota delete` use an API Key.
- `usage overview`, `usage models`, `usage trend`, `usage breakdown` and `usage dimensions` use OpenAPI credentials (OAuth STS or AK/SK).
- `usage analyze` uses an API Key for a paid Chat request. Live usage queries also require OpenAPI credentials. Supplying `--input` skips the live queries but still sends the analysis request.

```bash
bl auth status
bl auth login --oauth
bl auth login --open-api
bl auth login --open-api --no-browser
bl auth logout
bl auth logout --console
bl auth logout --open-api
bl auth logout --aliyun
```

- Get a DashScope API key: https://bailian.console.aliyun.com/cn-beijing/?spm=a2ty07.github&tab=app#/api-key
- Get a Token Plan API key: https://bailian.console.aliyun.com/cn-beijing?spm=a2ty07.github&tab=plan#/efm/subscription/overview
- Get an Alibaba Cloud AccessKey for OpenAPI AK/SK: run `bl auth login --open-api` (prints the guide URL and a paste-ready follow-up command; add `--no-browser` to skip opening a browser). Guide pages: China https://bailian.console.aliyun.com/aksk-guide , International https://modelstudio.console.alibabacloud.com/aksk-guide . If you already have keys, pass `--access-key-id` / `--access-key-secret`; or use https://ram.console.aliyun.com/manage/ak
- Console / OAuth login sites: China https://bailian.console.aliyun.com?spm=a2ty07.github or international https://modelstudio.console.alibabacloud.com
- No local browser / unattended control-plane use: see [Headless / no-browser authentication](#headless--no-browser-authentication)

### Headless / no-browser authentication

Two supported paths:

1. **Unattended (console / OpenAPI control plane):** inject a complete AccessKey pair via environment variables. This environment-injection path does not require `bl auth login` or interactive browser authorization.

```bash
export BAILIAN_ACCESS_KEY_ID="YOUR_ACCESS_KEY_ID"
export BAILIAN_ACCESS_KEY_SECRET="YOUR_ACCESS_KEY_SECRET"
# For temporary STS credentials, also set:
# export BAILIAN_SECURITY_TOKEN="YOUR_SECURITY_TOKEN"
# or ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET / ALIBABA_CLOUD_SECURITY_TOKEN
bl auth status --output json
```

For OpenAPI commands, credential precedence is: command parameters → `BAILIAN_ACCESS_KEY_ID` / `BAILIAN_ACCESS_KEY_SECRET` → the selected Bailian config → `ALIBABA_CLOUD_ACCESS_KEY_ID` / `ALIBABA_CLOUD_ACCESS_KEY_SECRET`. Prefer a complete `BAILIAN_*` credential group for this CI path. If using `ALIBABA_CLOUD_*`, check that higher-priority parameters or configuration do not override it. See [AK/SK for OpenAPI and Console tokens](#aksk-for-openapi-and-console-tokens) for complete-group and Security Token rules.

For externally supplied temporary STS credentials, inject the AccessKey ID, AccessKey Secret, and Security Token from the same session. Ensure they remain valid when each scheduled job runs, and obtain updated credentials from the credential provider before expiry. Do not assume that injecting STS environment variables configures OAuth automatic renewal.

2. **OAuth cross-device authorization:** on the headless host run `bl auth login --oauth --no-browser`, open the printed authorization URL on a phone or another computer, then paste the **full callback URL** (including `code` and `state`) back into the same CLI session. This is interactive cross-device authorization, not device-code login or unattended CI authentication.

```bash
bl auth login --oauth --no-browser
# International: bl auth login --oauth --no-browser --console-site international
```

For the AccessKey setup guide without opening a browser: `bl auth login --open-api --no-browser` (prints the `/aksk-guide` URL and a paste-ready follow-up command).

### Token Plan model consumption

Get or copy the Token Plan API key from the [subscription overview](https://bailian.console.aliyun.com/cn-beijing?spm=a2ty07.github&tab=plan#/efm/subscription/overview). A `PlainApiKey` returned by `bl token-plan create-key` is the same credential type. It is separate from the OpenAPI AK/SK used by Token Plan management commands.

Token Plan and other subscription plans cannot use `--console` or OAuth for model consumption; log in directly with the subscription API Key:

```bash
bl auth login --api-key sk-sp-xxx
bl text chat --message "Hello"
bl image generate --prompt "A cat"
bl video generate --prompt "A horse running through a field"
```

Ordinary API Keys require the matching workspace endpoint:

```bash
bl auth login --api-key <key> --base-url <workspace-url>
```

### API Key capability fallback

An explicit `--config` pins the selected Profile for this command. The CLI reports each automatic credential exchange and its source on stderr. Without `--config`, the active Profile can limit the API Key commands it supports through `api_key_capabilities`.

- Supported commands use the selected Profile's API Key configuration.
- Unsupported commands read `api_key` and `base_url` from `default`; other settings remain on the
  selected Profile.
- An explicit API Key or Base URL from flags or environment variables disables fallback for that
  command.
- The CLI reports fallback as a warning on stderr, including with `--quiet`. With `--output json`,
  each warning is a single JSON line (JSONL), without blank lines between records. Parse stderr
  separately from the final business result on stdout.

Profiles opt in only by defining `api_key_capabilities`. A missing field disables fallback, while
`[]` makes every API Key command fall back to `default`. This applies to the built-in `token-plan`
Profile too: the CLI never injects a newer preset at runtime. A successful Token Plan API Key login
appends missing preset capabilities without removing existing entries, so log in again to upgrade
the persisted preset.

```bash
bl config set --config company-plan --key api-key-capabilities \
  --value text.chat,image.generate,video.generate
```

Capability IDs are leaf command paths joined with dots, such as `video.task.get`.

Successful login automatically activates the explicitly selected Profile. Use `bl config list` to
inspect it, and switch back when needed:

```bash
bl config list
bl config use --name default
```

API Key login selects and activates the matching built-in Profile only after the credential is saved. Failed login and `--dry-run` do not switch Profiles. Use
`--config default` for a one-command override. Config selection follows explicit `--config` >
persisted `active_config` > `default`; credential and endpoint fields inside the selected Profile
still follow flag > environment > config.

Global flags can precede or follow the complete command path:
`bl --config token-plan auth status` and `bl auth status --config token-plan` select
the same Profile for one invocation without changing `active_config`. Keep command
path segments together. Command-specific and credential flags must follow the path.
Unknown flags, missing flag values, and invalid supplied values return usage exit
code 2, including when the invocation would otherwise display help. A valid bare
root or command-group invocation displays the corresponding help and returns 0.

Activation selects the entire Config for every credential domain, not only model consumption. The only exception is the API Key capability fallback described above. After activating `token-plan`, Token Plan management and Console commands still read their OpenAPI or Console credentials from that Profile. If those credentials remain in `default`, invoke the command with `--config default` or log the corresponding credential domain into `token-plan`.

The built-in `token-plan` preset contains the following defaults. The CLI materializes them only after
a successful Token Plan API Key login. It does not replace them at runtime; run the login
command again to persist a newer preset:

- Base URL: the matching domestic or international Token Plan site
- Text model: `qwen4-max`
- Image model: `wan2.7-image`
- Text-to-video model (`default_video_model`): `happywan`
- Image-to-video model (`default_image_to_video_model`): `happywan`
- Reference-to-video model (`default_reference_to_video_model`): `happywan`
- Speech synthesis model (`default_speech_model`): `qwen-audio-3.0-tts-plus` (Token Plan does not support `qwen-audio-3.1-tts-flash` / `qwen-audio-3.1-tts-plus`)
- Speech recognition model (`default_speech_recognition_model`): `qwen-audio-3.0-asr-flash`
- API Key capabilities: `text.chat`, `vision.describe`, `image.generate`, `image.edit`, `speech.recognize`, `speech.synthesize`, `video.generate`, `video.ref`, `video.task.get`, `video.download`

The usual priority applies to this profile too: per-command `--api-key` / `--base-url`, then `DASHSCOPE_API_KEY` / `DASHSCOPE_BASE_URL`, then the selected profile. Unset environment overrides when you want to use the credentials saved in `token-plan`.

### Console site selection

The selected console site applies to OAuth login, compatible console browser login and Console commands.

Prefer `bl auth login --oauth`. Compatible `bl auth login --console` may create an **ordinary** API Key. Token Plan and other subscription plans cannot use `--console` or OAuth for model consumption; run `bl auth login --api-key <key> --base-url <workspace-url>` instead.

| Site              | Value           | Login URL                                      |
| ----------------- | --------------- | ---------------------------------------------- |
| Domestic (中国站) | `domestic`      | `https://bailian.console.aliyun.com`           |
| International     | `international` | `https://modelstudio.console.alibabacloud.com` |

Use `bl auth login --oauth` for the China site. Add `--console-site international` for the international site. When the flag is omitted, a saved `console_site` continues to apply; otherwise the CLI defaults to `domestic`. Keep `bl auth login --console` only as a compatible path.

**How to choose the site** (first match wins):

1. **`console_site` in `~/.bailian/config.json`** — use it; no need to ask again.
2. **User explicitly says** 国际站 / 全球站 / international / `modelstudio.console.alibabacloud.com` → `international`.
3. **User explicitly says** 国内站 / 中国站 / domestic / `bailian.console.aliyun.com` → `domestic`.
4. **Still unclear** — ask the user which console they use; do not assume domestic.

```bash
bl auth login --oauth

# International
bl auth login --oauth --console-site international

# Compatible console browser login
bl auth login --console
bl auth login --console --console-site international
```

After a successful OAuth or console login, the CLI may persist `console_site` in `~/.bailian/config.json`. You can also set it manually:

```json
{ "console_site": "international" }
```

Use the same `--console-site` on console-gateway commands when it differs from the saved default, e.g. `bl flow-agent list --console-site international`.

### AK/SK for OpenAPI and Console tokens

To obtain and configure AccessKey online, run `bl auth login --open-api` (or `--no-browser`). The CLI prints the `/aksk-guide` URL and a paste-ready follow-up command. Direct guide pages: China https://bailian.console.aliyun.com/aksk-guide , International https://modelstudio.console.alibabacloud.com/aksk-guide .

OpenAPI commands resolve AK/SK as a complete group in this order: command parameters,
`BAILIAN_ACCESS_KEY_ID` / `BAILIAN_ACCESS_KEY_SECRET`, the selected Bailian config,
then `ALIBABA_CLOUD_ACCESS_KEY_ID` / `ALIBABA_CLOUD_ACCESS_KEY_SECRET` (including
credentials supplied by `aliyun bl`). Optional STS tokens come from the same
source: `BAILIAN_SECURITY_TOKEN`, config `security_token`, or
`ALIBABA_CLOUD_SECURITY_TOKEN`. An absent pair is skipped; a partial pair fails
without borrowing fields from another source. `--config` selects only Bailian
configuration; Aliyun configuration is handled by the host.

Console business commands do not accept temporary AK/SK flags. Prepare credentials
in advance: Bailian environment variables, the selected Bailian config, then
Alibaba Cloud environment variables. Console commands continue using an existing access token. If it is missing or
the gateway reports it expired, available AK/SK can obtain a Console token
internally. Each request exchanges at most once; concurrent calls on the same
Client share token issuance and execute their business requests independently.
Late failures for an old token reuse an already refreshed token. Automatically acquired tokens
and environment credentials stay in memory; refreshing an existing local token
with local config AK/SK retains the existing save-after-success behavior.
`auth status` remains read-only. It reports locally resolved credential configuration and sources, plus OAuth session status when configured; it does not validate server-side credential acceptance or business permissions. `OAuth managed` indicates how credentials are managed, not that a business request has succeeded. Verify the specific operation authorized by the user with an actual business request. Model commands still require a separate API Key.

---

## Model endpoint

Pair an ordinary API Key with the workspace API Host `https://{workspace_id}.{region}.maas.aliyuncs.com`. Use `--base-url` for a single command, or set `DASHSCOPE_BASE_URL` with `DASHSCOPE_API_KEY` in scripts. Use `--workspace-id` only where the command documents a resource scope or filter. Commands that mark it as deprecated ignore its value.

Existing saved addresses stay in effect. A saved ordinary key without an address or a workspace uses the same region’s trial host. Service errors are returned directly. Do not retry against another gateway or Profile without an explicit request.

When creating a key, the CLI selects the specified workspace or the single workspace marked as default. If that choice is ambiguous, set `BAILIAN_WORKSPACE_ID` first.

---

## Configuration

- **Config file:** `~/.bailian/config.json`
- **Env:** `DASHSCOPE_API_KEY`, `DASHSCOPE_BASE_URL`, `DASHSCOPE_OUTPUT`, `BAILIAN_ACCESS_KEY_ID`, `BAILIAN_ACCESS_KEY_SECRET`, `BAILIAN_SECURITY_TOKEN`, `ALIBABA_CLOUD_ACCESS_KEY_ID`, `ALIBABA_CLOUD_ACCESS_KEY_SECRET`, `ALIBABA_CLOUD_SECURITY_TOKEN`, `BAILIAN_WORKSPACE_ID`

```bash
bl config show
bl config list
bl config use --name <existing-profile>
bl config use --name default
bl config set --key default-text-model --value qwen4-max
bl config set --key output_dir --value ~/bailian-output
```

Valid config keys: run `bl config set --help`, or if `bailian-cli` is installed read its `references/commands/config.md`.
Do not assume sibling skill paths exist.
