# `bl update` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command     | Authentication | Description                                         |
| ----------- | -------------- | --------------------------------------------------- |
| `bl update` | No Auth        | Update the CLI to the latest or a specified version |

## Command details

### `bl update`

| Field              | Value                                               |
| ------------------ | --------------------------------------------------- |
| **Name**           | `update`                                            |
| **Description**    | Update the CLI to the latest or a specified version |
| **Authentication** | No Auth                                             |
| **Usage**          | `bl update [--to <version>]`                        |

#### Flags

| Flag             | Type   | Required | Description                                                                                    |
| ---------------- | ------ | -------- | ---------------------------------------------------------------------------------------------- |
| `--to <version>` | string | no       | Install this exact version instead of the latest and pin it until the next update without --to |

#### Examples

```bash
bl update
```

```bash
bl update --to 0.1.14
```
