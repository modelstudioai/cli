import { homedir } from "os";
import { join } from "path";
import { existsSync, readFileSync } from "fs";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { backup, writeJsonAtomic, writeTextAtomic, type AgentDef } from "./utils.ts";

const PROVIDER_KEY = "bailian-cli";
const AUTH_COMMAND_SOURCE = `import { readFileSync } from "node:fs";

const credentialPath = new URL("./bailian-cli-auth.json", import.meta.url);
let credential;
try {
  credential = JSON.parse(readFileSync(credentialPath, "utf8"));
} catch {
  process.stderr.write("Bailian Codex provider credential is unavailable. Re-run bl config agent --agent codex.\\n");
  process.exit(1);
}

if (
  typeof credential !== "object" ||
  credential === null ||
  typeof credential.api_key !== "string" ||
  !credential.api_key.trim()
) {
  process.stderr.write("Bailian Codex provider credential is invalid. Re-run bl config agent --agent codex.\\n");
  process.exit(1);
}

process.stdout.write(credential.api_key);
`;

export default {
  label: "Codex",
  write({ baseUrl, apiKey, model, wireApi: wireApiParam }) {
    const providerDir = join(homedir(), ".codex");
    const configPath = join(providerDir, "config.toml");
    const credentialPath = join(providerDir, "bailian-cli-auth.json");
    const authCommandPath = join(providerDir, "codex-auth.mjs");
    const warnings: string[] = [];

    // config.toml — merge into existing config so unrelated settings
    // (mcp_servers, approval_policy, other providers, ...) are preserved.
    backup(configPath);
    let config: Record<string, unknown> = {};
    if (existsSync(configPath)) {
      try {
        config = parseToml(readFileSync(configPath, "utf-8")) as Record<string, unknown>;
      } catch {
        config = {};
      }
    }

    config.model_provider = PROVIDER_KEY;
    config.model = model;

    // wire_api — current Codex releases only load `wire_api = "responses"`
    // ("chat" is rejected at config load, see openai/codex discussion #7782).
    // "chat" remains an explicit opt-in for users pinned to legacy Codex
    // <= 0.80.0 (the Model Studio path for models without Responses support).
    const wireApi = wireApiParam === "chat" ? "chat" : "responses";
    if (wireApi === "chat") {
      warnings.push(
        'Current Codex releases refuse to load `wire_api = "chat"`; ' +
          "only use --wire-api chat with legacy Codex <= 0.80.0 " +
          "(e.g. `npm install -g @openai/codex@0.80.0`).",
      );
    }

    const providers = (config.model_providers ?? {}) as Record<string, unknown>;
    const existing = (providers[PROVIDER_KEY] ?? {}) as Record<string, unknown>;
    const provider: Record<string, unknown> = {
      ...existing,
      name: PROVIDER_KEY,
      base_url: baseUrl,
      wire_api: wireApi,
      auth: {
        command: process.execPath,
        args: [authCommandPath],
      },
    };
    // Provider auth is separate from Codex's global ChatGPT/API-key login.
    delete provider.env_key;
    delete provider.requires_openai_auth;
    providers[PROVIDER_KEY] = provider;
    config.model_providers = providers;

    // Write provider support files before activating the provider in config.toml.
    backup(credentialPath);
    writeJsonAtomic(credentialPath, { api_key: apiKey });
    writeTextAtomic(authCommandPath, AUTH_COMMAND_SOURCE);
    writeTextAtomic(configPath, stringifyToml(config) + "\n");

    return {
      paths: [configPath, credentialPath, authCommandPath],
      nextStep: "Run `codex` to start using Codex with DashScope.",
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  },
} satisfies AgentDef;
