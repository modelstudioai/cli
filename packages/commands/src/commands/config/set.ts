import { defineCommand, maskToken, type ConfigFile } from "bailian-cli-core";
import { SECRET_KEYS, resolveKey, validateAndCoerce } from "./shared.ts";

export default defineCommand({
  description: { "en-US": "Set a config value", "zh-CN": "设置配置项" },
  auth: "none",
  usageArgs: "--key <key> --value <value>",
  flags: {
    key: {
      type: "string",
      valueHint: "<key>",
      description: {
        "en-US":
          "Config key (language, base_url, output, output_dir, timeout, watermark, api_key, api_key_capabilities, access_token, access_key_id, access_key_secret, security_token, default_*_model, workspace_id, skill_fanout)",
        "zh-CN":
          "配置项名称（language、base_url、output、output_dir、timeout、watermark、api_key、api_key_capabilities、access_token、access_key_id、access_key_secret、security_token、default_*_model、workspace_id、skill_fanout）",
      },
      required: true,
    },
    value: {
      type: "string",
      valueHint: "<value>",
      description: { "en-US": "Value to set", "zh-CN": "要设置的值" },
      required: true,
    },
  },
  exampleArgs: [
    "--key language --value zh-CN",
    "--key output --value json",
    "--key timeout --value 600",
    "--key watermark --value false",
    "--key base_url --value https://ws-example.cn-beijing.maas.aliyuncs.com",
    "--config company-plan --key api-key-capabilities --value text.chat,image.generate",
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const key = flags.key;
    const value = flags.value;

    // Resolve hyphen aliases to underscore keys and validate/coerce the value.
    const resolvedKey: string = resolveKey(key);
    const coerced = validateAndCoerce(key, value);

    if (settings.dryRun) {
      ctx.output.result({
        would_set: { [resolvedKey]: coerced },
        config: settings.configName ?? "default",
        config_file: ctx.configStore.path,
      });
      return;
    }

    await ctx.configStore.write({
      [resolvedKey]: coerced,
    } as Partial<ConfigFile>);

    const shown = SECRET_KEYS.has(resolvedKey) ? maskToken(String(coerced)) : coerced;
    ctx.output.result({
      [resolvedKey]: shown,
      config: settings.configName ?? "default",
      config_file: ctx.configStore.path,
    });
  },
});
