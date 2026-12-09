# `bl capability` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command                 | Authentication | Description                                                 |
| ----------------------- | -------------- | ----------------------------------------------------------- |
| `bl capability list`    | No Auth        | Read the capability catalog bundled with the installed CLI  |
| `bl capability updates` | No Auth        | Read capability changes since the last acknowledged version |

## Command details

### `bl capability list`

| Field              | Value                                                      |
| ------------------ | ---------------------------------------------------------- |
| **Name**           | `capability list`                                          |
| **Description**    | Read the capability catalog bundled with the installed CLI |
| **Authentication** | No Auth                                                    |
| **Usage**          | `bl capability list [flags]`                               |

#### Flags

_No command-specific flags._

#### Notes

- Offline and read-only for reach purposes: listing never consumes a reach opportunity, never checks for updates and never sends telemetry. On the first read it may create the local diff baseline used by later upgrade deltas.

#### Examples

```bash
bl capability list
```

```bash
bl capability list --output json
```

### `bl capability updates`

| Field              | Value                                                       |
| ------------------ | ----------------------------------------------------------- |
| **Name**           | `capability updates`                                        |
| **Description**    | Read capability changes since the last acknowledged version |
| **Authentication** | No Auth                                                     |
| **Usage**          | `bl capability updates [flags]`                             |

#### Flags

_No command-specific flags._

#### Notes

- Claiming a delta marks that target version as reached, so a second read returns empty. Incompatible changes belong to the auto-update notice; this only reports new capabilities and changed purposes.

#### Examples

```bash
bl capability updates
```

```bash
bl capability updates --output json
```
