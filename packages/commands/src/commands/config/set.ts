import { defineCommand, maskToken, MODEL_AUTH_FLAGS, type ConfigFile } from "bailian-cli-core";
import { configKeyBaseUrl, SECRET_KEYS, resolveKey, validateAndCoerce } from "./shared.ts";

export default defineCommand({
  description: { "en-US": "Set a config value", "zh-CN": "设置配置项" },
  auth: "none",
  usageArgs: "--key <key> --value <value> [--base-url <url>]",
  flags: {
    baseUrl: {
      ...MODEL_AUTH_FLAGS.baseUrl,
      description: {
        "en-US":
          "Save with --key api_key. Required for ordinary API keys. Token Plan keys keep the saved official Token Plan URL or use the plan default.",
        "zh-CN":
          "与 --key api_key 一起保存，普通 Key 必填。订阅 Key 沿用已保存的官方 Token Plan 地址，未配置时使用套餐默认地址。",
      },
    },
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
    "--key api_key --value <api-key> --base-url https://ws-example.cn-beijing.maas.aliyuncs.com",
    "--key language --value zh-CN",
    "--key output --value json",
    "--key timeout --value 600",
    "--key watermark --value false",
    "--key base_url --value https://ws-example.cn-beijing.maas.aliyuncs.com",
    "--config company-plan --key api-key-capabilities --value text.chat,image.generate",
  ],
  validate(flags) {
    if (flags.baseUrl !== undefined && resolveKey(flags.key) !== "api_key")
      return "--base-url requires --key api_key. / --base-url 仅可与 --key api_key 一起使用。";
  },
  async run(ctx) {
    const { settings, flags } = ctx;
    const key = flags.key;
    const value = flags.value;

    // Resolve hyphen aliases to underscore keys and validate/coerce the value.
    const resolvedKey: string = resolveKey(key);
    const coerced = validateAndCoerce(key, value);
    const connection =
      resolvedKey === "api_key"
        ? { base_url: configKeyBaseUrl(value, flags.baseUrl, ctx.configStore.read().base_url) }
        : {};
    const shown = SECRET_KEYS.has(resolvedKey) ? maskToken(String(coerced)) : coerced;
    const preview = { [resolvedKey]: shown, ...connection };

    if (settings.dryRun) {
      ctx.output.result({
        would_set: preview,
        config: settings.configName ?? "default",
        config_file: ctx.configStore.path,
      });
      return;
    }

    await ctx.configStore.write({
      [resolvedKey]: coerced,
      ...connection,
    } as Partial<ConfigFile>);

    ctx.output.result({
      ...preview,
      config: settings.configName ?? "default",
      config_file: ctx.configStore.path,
    });
  },
});
