import type { AnyCommand, LocalizedText } from "bailian-cli-core";

/**
 * Wrap a command as a deprecated alias of its replacement product path.
 *
 * The wrapper keeps the original auth/risk/flags/prepare/validate intact (via
 * spread) and only adds user-facing deprecation signals: a `[Deprecated]`
 * description prefix, a leading note pointing at the replacement, and a stderr
 * warning emitted on invocation. Pass `{ soon: true }` to mark the alias as
 * deprecated soon instead of already deprecated. `--help` is rendered by the
 * runtime before `run`, so it shows the note without emitting the warning.
 *
 * This lives in the product layer: the command library stays path-agnostic and
 * the runtime gains no deprecation concept.
 */
export function deprecatedCommand(
  command: AnyCommand,
  replacementPath: LocalizedText,
  options?: { soon?: boolean },
): AnyCommand {
  const soon = options?.soon === true;
  const note: LocalizedText =
    typeof replacementPath !== "string"
      ? replacementPath
      : soon
        ? {
            "en-US": `Deprecated soon: use \`bl ${replacementPath}\` instead. This command will be removed in a future release.`,
            "zh-CN": `即将废弃：请改用 \`bl ${replacementPath}\`。该命令将在未来版本移除。`,
          }
        : {
            "en-US": `Deprecated: use \`bl ${replacementPath}\` instead. This command will be removed in a future release.`,
            "zh-CN": `已废弃：请改用 \`bl ${replacementPath}\`。该命令将在未来版本移除。`,
          };
  const prefix = (text: LocalizedText): LocalizedText =>
    typeof text === "string"
      ? `${soon ? "[Deprecated soon]" : "[Deprecated]"} ${text}`
      : {
          "en-US": `${soon ? "[Deprecated soon]" : "[Deprecated]"} ${text["en-US"]}`,
          "zh-CN": `${soon ? "[即将废弃]" : "[已废弃]"} ${text["zh-CN"]}`,
        };
  return {
    ...command,
    description: prefix(command.description),
    notes: [note, ...(command.notes ?? [])],
    async run(ctx) {
      if (typeof replacementPath !== "string") {
        ctx.output.warning({
          code: soon ? "DEPRECATED_SOON_COMMAND" : "DEPRECATED_COMMAND",
          message: note,
        });
        return command.run(ctx);
      }
      if (soon) {
        // warning() already prefixes "Warning"/"警告"; keep the message itself unprefixed.
        ctx.output.warning({
          code: "DEPRECATED_SOON_COMMAND",
          message: {
            "en-US": `This command will be deprecated soon; use \`bl ${replacementPath}\` instead.`,
            "zh-CN": `该命令即将废弃，请改用 \`bl ${replacementPath}\`。`,
          },
        });
      } else {
        ctx.output.info({
          "en-US": `Warning: this command is deprecated; use \`bl ${replacementPath}\` instead.`,
          "zh-CN": `警告：该命令已废弃，请改用 \`bl ${replacementPath}\`。`,
        });
      }
      return command.run(ctx);
    },
  };
}
