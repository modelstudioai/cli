import {
  maskToken,
  profileSite,
  type AuthStore,
  type CommandOutput,
  type Identity,
  type LocalizedText,
  type Settings,
} from "bailian-cli-core";
import { runAliyunOAuthLogin } from "./aliyun.ts";
import { runConsoleLogin, resolveConsoleOrigin } from "./login-console.ts";
import { modelConnectionHint } from "../shared/model-base-url.ts";

/** Read-only auth snapshot the config UI account widget renders. bl stores no
 * user profile (name/avatar), so this exposes only which credential domains
 * resolve, the console region/site, and a masked token. */
export interface AuthUiStatus {
  authenticated: boolean;
  methods: { apiKey: boolean; console: boolean; openapi: boolean };
  /** Model API key state, shown separately from console / OAuth login. */
  modelApiKey: { configured: boolean; masked?: string; hint?: LocalizedText };
  primary: "console" | "apiKey" | "openapi" | null;
  environment?: "pre";
  region?: string;
  site?: "domestic" | "international";
  masked?: string;
}

/**
 * The auth capability surface the config UI is allowed to use. All `authStore`
 * access is kept inside this module (commands/auth/**), which the lint boundary
 * permits; commands/config/** consumes only this opaque bridge and never
 * touches `authStore` directly.
 */
export interface AuthUiBridge {
  readonly explicitProfile?: string;
  status(profile?: string): AuthUiStatus;
  /**
   * Start Aliyun OAuth login. Resolves once the local callback port is listening
   * (or the --no-browser paste prompt is ready); rejects on startup / bind
   * failure so the UI must not show "waiting for login". Later callback
   * failures are warned only.
   */
  startOAuthLogin(profile?: string): Promise<void>;
  /**
   * Start console browser login (compatible fallback). Same startup contract as
   * {@link startOAuthLogin}.
   */
  startConsoleLogin(profile?: string): Promise<void>;
  /** Log out of the bound Profile in the selected environment. */
  logout(profile?: string): Promise<boolean>;
}

/** Build the bridge from a command context (identity/settings/authStore). */
export function makeAuthUiBridge(ctx: {
  identity: Identity;
  settings: Settings;
  authStore: AuthStore;
  output: Pick<CommandOutput, "info" | "warning" | "debug" | "result">;
  localize?: (text: LocalizedText) => string;
}): AuthUiBridge {
  const { identity, localize, output } = ctx;
  const initialProfile = ctx.settings.configName ?? "default";
  const pre = ctx.settings.preControlPlane !== undefined;
  const warnLoginFailure = (kind: "oauth" | "console", error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (kind === "oauth") {
      output.warning({
        message: {
          "en-US": `OAuth login failed: ${message}. Try console browser login (compatible) or auth login --api-key <key> --base-url <url>.`,
          "zh-CN": `OAuth 登录失败：${message}。可改用控制台浏览器登录（兼容）或 auth login --api-key <key> --base-url <url>。`,
        },
        code: "OAUTH_LOGIN_FAILED",
      });
      return;
    }
    output.warning({
      message: {
        "en-US": `Console login failed: ${message}`,
        "zh-CN": `控制台登录失败：${message}`,
      },
      code: "CONSOLE_LOGIN_FAILED",
    });
  };

  /**
   * Wait until the login flow reports the callback listener is ready. Preflight
   * / bind failures reject the login promise before onListening and surface
   * here; later callback failures are warned only.
   */
  async function launchLogin(
    kind: "oauth" | "console",
    start: (notifyListening: () => void) => Promise<void>,
  ): Promise<void> {
    let notifyListening!: () => void;
    const listening = new Promise<void>((resolve) => {
      notifyListening = resolve;
    });
    let loginPromise: Promise<void>;
    try {
      loginPromise = start(notifyListening);
    } catch (error) {
      warnLoginFailure(kind, error);
      throw error;
    }
    try {
      const outcome = await Promise.race([
        listening.then(() => "listening" as const),
        loginPromise.then(
          () => "completed" as const,
          (error: unknown) => {
            throw error;
          },
        ),
      ]);
      if (outcome === "completed") return;
    } catch (error) {
      warnLoginFailure(kind, error);
      throw error;
    }
    void loginPromise.catch((error) => warnLoginFailure(kind, error));
  }

  return {
    explicitProfile: ctx.authStore.explicitProfile,
    status(profile = initialProfile) {
      const a = ctx.authStore.bindProfile(profile).authStore.describe();
      const methods = {
        apiKey: !!a.apiKey,
        console: !!(a.console || a.aliyunOAuth?.console_enabled),
        openapi: !!(a.openapi || a.aliyunOAuth?.openapi_enabled),
      };
      let masked: string | undefined;
      if (a.console) masked = maskToken(a.console.token);
      else if (a.apiKey) masked = maskToken(a.apiKey.token);
      else if (a.openapi) masked = maskToken(a.openapi.accessKeyId);
      const primary = methods.console
        ? "console"
        : methods.apiKey
          ? "apiKey"
          : methods.openapi
            ? "openapi"
            : null;
      return {
        authenticated: methods.apiKey || methods.console || methods.openapi,
        methods,
        modelApiKey: {
          configured: methods.apiKey,
          ...(a.modelConnectionIssue ? { hint: modelConnectionHint(a.modelConnectionIssue) } : {}),
          ...(a.apiKey ? { masked: maskToken(a.apiKey.token) } : {}),
        },
        primary,
        ...(pre ? { environment: "pre" as const } : {}),
        region:
          a.console?.region ??
          (a.aliyunOAuth?.console_enabled ? a.aliyunOAuth.console_region : undefined),
        site:
          a.console?.site ??
          (a.aliyunOAuth?.console_enabled ? profileSite(a.aliyunOAuth) : undefined),
        masked,
      };
    },
    startOAuthLogin(profile = initialProfile) {
      const { settings, authStore } = ctx.authStore.bindProfile(profile);
      return launchLogin("oauth", (notifyListening) =>
        runAliyunOAuthLogin({
          identity,
          settings,
          authStore,
          localize,
          output,
          onListening: notifyListening,
        }),
      );
    },
    startConsoleLogin(profile = initialProfile) {
      const { settings, authStore } = ctx.authStore.bindProfile(profile);
      const origin = pre
        ? undefined
        : resolveConsoleOrigin(authStore.describe().console?.site ?? settings.consoleSite);
      return launchLogin("console", (notifyListening) =>
        runConsoleLogin(
          origin,
          { identity, settings, authStore, localize, output },
          {
            needApiKey: !pre && !authStore.stored().apiKey,
            onListening: notifyListening,
          },
        ),
      );
    },
    logout(profile = initialProfile) {
      return ctx.authStore.bindProfile(profile).authStore.logout("all");
    },
  };
}
