# `bl skill` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command           | Authentication                  | Description                                                                         |
| ----------------- | ------------------------------- | ----------------------------------------------------------------------------------- |
| `bl skill add`    | API Key when required by source | Install skills from the Bailian skill registry into local agents                    |
| `bl skill get`    | API Key when required by source | Get skill details, installed versions and paths from the public registry or OpenAPI |
| `bl skill init`   | No Auth                         | Install all bailian-* skills (one-shot bootstrap for new environments)              |
| `bl skill list`   | API Key when required by source | List registry skills and local installations by agent, scope and status             |
| `bl skill remove` | No Auth                         | Remove locally installed skills (registry is untouched)                             |
| `bl skill search` | API Key when required by source | Search the workspace or public OSS registry and show local skill installations      |
| `bl skill update` | API Key when required by source | Update installed skills from their original sources                                 |

## Command details

### `bl skill add`

| Field              | Value                                                                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `skill add`                                                                                                                                                     |
| **Description**    | Install skills from the Bailian skill registry into local agents                                                                                                |
| **Authentication** | API Key when required by source                                                                                                                                 |
| **Usage**          | `bl skill add (--name <name,...> \| --code <code,...> \| --all) [--agent <agent\|all>] [--scope user\|project] [--skill-version <version>] [--with-mcp <bool>]` |

#### Flags

| Flag                        | Type    | Required | Description                                                                                                                              |
| --------------------------- | ------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--workspace-id <id>`       | string  | no       | Workspace ID for API endpoint URL (or set BAILIAN_WORKSPACE_ID)                                                                          |
| `--source <oss\|store>`     | string  | no       | Select store for the Skill OpenAPI on a Beijing workspace endpoint or oss for the public registry. International sites support oss only. |
| `--agent <agent\|all>`      | string  | no       | Target agent ID, or all detected agents                                                                                                  |
| `--scope <user\|project>`   | string  | no       | Installation scope (default user)                                                                                                        |
| `--skill-version <version>` | string  | no       | Install and pin this exact version                                                                                                       |
| `--with-mcp <bool>`         | boolean | no       | Read serverCode entries from mcp-config.json beside SKILL.md and activate inactive dependencies (default true).                          |
| `--all`                     | switch  | no       | Install all skills from the public OSS registry                                                                                          |
| `--name <name,...>`         | string  | no       | Public OSS registry skill names, separated by commas                                                                                     |
| `--code <code,...>`         | string  | no       | Skill codes returned by skill search --source store, separated by commas                                                                 |
| `--api-key <key>`           | string  | no       | API key                                                                                                                                  |
| `--base-url <url>`          | string  | no       | API base URL                                                                                                                             |

#### Notes

- On international sites, --name and --all install public OSS skills without checking or activating MCP dependencies. Use --with-mcp false to suppress the warning.
- Use --dry-run to inspect the selected package versions and preview MCP activation. Installation activates inactive dependencies and may incur charges. Public OSS packages install without a key. Checking their declared MCP services requires a Bailian API key. Use --with-mcp false to install only.

#### Examples

```bash
bl skill add --all
```

```bash
bl skill add --name spark-video,bailian-model-recommend
```

```bash
bl skill add --code skill_example --agent cursor --scope project --skill-version 1.0 --dry-run
```

### `bl skill get`

| Field              | Value                                                                               |
| ------------------ | ----------------------------------------------------------------------------------- |
| **Name**           | `skill get`                                                                         |
| **Description**    | Get skill details, installed versions and paths from the public registry or OpenAPI |
| **Authentication** | API Key when required by source                                                     |
| **Usage**          | `bl skill get (--name <name> \| --code <code>) [--with-mcp <bool>]`                 |

#### Flags

| Flag                  | Type    | Required | Description                                                                                                   |
| --------------------- | ------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `--workspace-id <id>` | string  | no       | Workspace ID for API endpoint URL (or set BAILIAN_WORKSPACE_ID)                                               |
| `--with-mcp <bool>`   | boolean | no       | Read declared MCP server codes from the latest version package (default true, null if the manifest is absent) |
| `--name <name>`       | string  | no       | Skill name in the public OSS registry                                                                         |
| `--code <code>`       | string  | no       | OpenAPI skill_code returned by skill search                                                                   |
| `--api-key <key>`     | string  | no       | API key                                                                                                       |
| `--base-url <url>`    | string  | no       | API base URL                                                                                                  |

#### Examples

```bash
bl skill get --name bailian-cli
```

```bash
bl skill get --code skill_example --with-mcp false
```

### `bl skill init`

| Field              | Value                                                                  |
| ------------------ | ---------------------------------------------------------------------- |
| **Name**           | `skill init`                                                           |
| **Description**    | Install all bailian-* skills (one-shot bootstrap for new environments) |
| **Authentication** | No Auth                                                                |
| **Usage**          | `bl skill init`                                                        |

#### Flags

_No command-specific flags._

#### Notes

- Fetches the registry index and installs every skill whose name starts with `bailian-`.
- Installs the `bailian-*` subset of `bl skill add --all`.

#### Examples

```bash
bl skill init
```

### `bl skill list`

| Field              | Value                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `skill list`                                                                                                                                      |
| **Description**    | List registry skills and local installations by agent, scope and status                                                                           |
| **Authentication** | API Key when required by source                                                                                                                   |
| **Usage**          | `bl skill list [--name <name,...> \| --code <code,...> \| --source oss\|store] [--agent <agent\|all>] [--scope user\|project] [--status <s,...>]` |

#### Flags

| Flag                      | Type   | Required | Description                                                                                                                              |
| ------------------------- | ------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--workspace-id <id>`     | string | no       | Workspace ID for API endpoint URL (or set BAILIAN_WORKSPACE_ID)                                                                          |
| `--source <oss\|store>`   | string | no       | Select store for the Skill OpenAPI on a Beijing workspace endpoint or oss for the public registry. International sites support oss only. |
| `--name <name,...>`       | string | no       | Public OSS registry skill names, separated by commas                                                                                     |
| `--code <code,...>`       | string | no       | Skill codes returned by skill search --source store, separated by commas                                                                 |
| `--agent <agent\|all>`    | string | no       | Target agent ID, or all detected agents                                                                                                  |
| `--scope <user\|project>` | string | no       | Installation scope (default user)                                                                                                        |
| `--status <s,...>`        | string | no       | Comma-separated installation states                                                                                                      |
| `--api-key <key>`         | string | no       | API key                                                                                                                                  |
| `--base-url <url>`        | string | no       | API base URL                                                                                                                             |

#### Notes

- In Beijing, list combines store and oss results by default. Same-name skills keep separate rows and installation states. Untracked paths appear once as local. Use --source store or --code for OpenAPI only, or --source oss or --name for OSS only.
- Use a Beijing workspace endpoint for the Skill API. When no URL is configured, --workspace-id selects the workspace. International sites default to the public OSS registry.
- States: installed, outdated, not-installed, missing (tracked path absent), untracked (local files without a lock record).

#### Examples

```bash
bl skill list
```

```bash
bl skill list --status installed,outdated --output text
```

```bash
bl skill list --source store
```

```bash
bl skill list --source oss --status not-installed
```

```bash
bl skill list --name spark-video
```

```bash
bl skill list --code skill_example
```

```bash
bl skill list --agent cursor --scope project --status installed,outdated
```

### `bl skill remove`

| Field              | Value                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| **Name**           | `skill remove`                                                                                                 |
| **Description**    | Remove locally installed skills (registry is untouched)                                                        |
| **Authentication** | No Auth                                                                                                        |
| **Usage**          | `bl skill remove (--name <all\|name,...> \| --code <code,...>) [--agent <agent\|all>] [--scope user\|project]` |

#### Flags

| Flag                      | Type   | Required | Description                                                                                                                              |
| ------------------------- | ------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--source <oss\|store>`   | string | no       | Select store for the Skill OpenAPI on a Beijing workspace endpoint or oss for the public registry. International sites support oss only. |
| `--agent <agent\|all>`    | string | no       | Target agent ID, or all detected agents                                                                                                  |
| `--scope <user\|project>` | string | no       | Installation scope (default user)                                                                                                        |
| `--name <name,...>`       | string | no       | Public OSS registry skill names, separated by commas                                                                                     |
| `--code <code,...>`       | string | no       | Skill codes returned by skill search --source store, separated by commas                                                                 |

#### Examples

```bash
bl skill remove --name spark-video
```

```bash
bl skill remove --name all
```

```bash
bl skill remove --code skill_example --agent cursor --scope project --dry-run
```

### `bl skill search`

| Field              | Value                                                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `skill search`                                                                                                                     |
| **Description**    | Search the workspace or public OSS registry and show local skill installations                                                     |
| **Authentication** | API Key when required by source                                                                                                    |
| **Usage**          | `bl skill search [--source oss\|store] [--keyword <text>] [--type official\|private] [--page <n>] [--page-size <n>] [--limit <n>]` |

#### Flags

| Flag                         | Type   | Required | Description                                                                                                                              |
| ---------------------------- | ------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--workspace-id <id>`        | string | no       | Workspace ID for API endpoint URL (or set BAILIAN_WORKSPACE_ID)                                                                          |
| `--source <oss\|store>`      | string | no       | Select store for the Skill OpenAPI on a Beijing workspace endpoint or oss for the public registry. International sites support oss only. |
| `--keyword <text>`           | string | no       | Search skill names and descriptions                                                                                                      |
| `--type <official\|private>` | string | no       | Filter by skill type (case-insensitive). Private skills are available only from store.                                                   |
| `--page <n>`                 | number | no       | Starting page (default 1)                                                                                                                |
| `--page-size <n>`            | number | no       | Results per request (1–100, default 30)                                                                                                  |
| `--limit <n>`                | number | no       | Maximum results across pages (default one page)                                                                                          |
| `--api-key <key>`            | string | no       | API key                                                                                                                                  |
| `--base-url <url>`           | string | no       | API base URL                                                                                                                             |

#### Notes

- Searching with --source store uses a workspace endpoint and a Bailian API key. International sites default to the public OSS registry. For OSS results, use skill_name with --name to get or install a skill.
- page_start and page_end identify the requested pages within the 10000-record window. installations lists managed, missing and untracked locations.

#### Examples

```bash
bl skill search --keyword pdf --type official
```

```bash
bl skill search --source oss --keyword bailian
```

```bash
bl skill search --page 2 --page-size 10 --limit 25
```

### `bl skill update`

| Field              | Value                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `skill update`                                                                                                                                    |
| **Description**    | Update installed skills from their original sources                                                                                               |
| **Authentication** | API Key when required by source                                                                                                                   |
| **Usage**          | `bl skill update [--name <name,...> \| --code <code,...> \| --all] [--source oss\|store] [--agent <agent\|all>] [--scope user\|project] [--diff]` |

#### Flags

| Flag                      | Type   | Required | Description                                                                                                                              |
| ------------------------- | ------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--workspace-id <id>`     | string | no       | Workspace ID for API endpoint URL (or set BAILIAN_WORKSPACE_ID)                                                                          |
| `--source <oss\|store>`   | string | no       | Select store for the Skill OpenAPI on a Beijing workspace endpoint or oss for the public registry. International sites support oss only. |
| `--agent <agent\|all>`    | string | no       | Target agent ID, or all detected agents                                                                                                  |
| `--scope <user\|project>` | string | no       | Installation scope (default user)                                                                                                        |
| `--diff`                  | switch | no       | Show changed files, or the required download in a preview                                                                                |
| `--all`                   | switch | no       | Update all installed skills in the selected scope (default)                                                                              |
| `--name <name,...>`       | string | no       | Public OSS registry skill names, separated by commas                                                                                     |
| `--code <code,...>`       | string | no       | Skill codes returned by skill search --source store, separated by commas                                                                 |
| `--api-key <key>`         | string | no       | API key                                                                                                                                  |
| `--base-url <url>`        | string | no       | API base URL                                                                                                                             |

#### Notes

- Text output shows each reported agent's status, reason and installation path. Use --output json for the full structured report.
- By default and with --all, update installed store and OSS skills in Beijing, or only OSS skills on international sites. Use --name all or --source oss for OSS only, and --source store for store only.
- Other Skill commands check for updates to unpinned installations from the selected source. Available updates appear on stderr. Removal uses the cached check offline.

#### Examples

```bash
bl skill update
```

```bash
bl skill update --all
```

```bash
bl skill update --name all
```

```bash
bl skill update --name spark-video
```

```bash
bl skill update --code skill_example --agent cursor --scope project --diff --dry-run
```
