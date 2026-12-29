import { formatCommand, type CommandOutput, type LocalizedText } from "bailian-cli-core";
import { akskGuidePage, openApiPasteCommand } from "bailian-cli-runtime";
import { isOpenPathTimeout, openInBrowser } from "../shared/local-server.ts";
import { resolveConsoleOrigin, type LoginDeps } from "./login-console.ts";

/**
 * How long this guide may wait on the OS opener before calling the outcome
 * unconfirmed. The command prints a paste-ready follow-up command and must hand the
 * prompt back for it, so it opts into a cap that other `openPath` callers do not pay.
 */
const OPEN_WAIT_CAP_MS = 5_000;

export interface OpenApiGuideOptions {
  site?: string;
  /** Profile name to echo as `--config` in the paste-ready command. */
  config?: string;
  noBrowser?: boolean;
}

type GuideDeps = Omit<LoginDeps, "output"> & {
  output: Pick<CommandOutput, "result" | "warning">;
};

function localizeGuide(deps: GuideDeps, text: LocalizedText): string {
  if (typeof text === "string") return text;
  return deps.localize ? deps.localize(text) : text["en-US"];
}

/** Console URL for the OpenAPI AK/SK browser guide. */
export function resolveAkskGuideUrl(site?: string): string {
  return akskGuidePage(resolveConsoleOrigin(site));
}

/** The guide never receives credentials or waits for an authorization callback. */
export async function runOpenApiGuide(
  deps: GuideDeps,
  options: OpenApiGuideOptions = {},
): Promise<{ url: string; browserOpened: boolean }> {
  const url = resolveAkskGuideUrl(options.site);
  const paste = openApiPasteCommand(formatCommand(deps.identity), options);
  const data = {
    action: "auth.login",
    method: "open-api-guide",
    url,
    paste_command: paste,
    no_browser: !!options.noBrowser,
    config_file: deps.authStore.path,
  };
  if (deps.settings.dryRun) {
    const preview = options.noBrowser
      ? localizeGuide(deps, {
          "en-US":
            "Would print the AccessKey setup URL and follow-up command without opening a browser:",
          "zh-CN": "将打印 AccessKey 配置地址与后续命令，不自动打开浏览器：",
        })
      : localizeGuide(deps, {
          "en-US":
            "Would open the AccessKey setup URL in your browser and print the follow-up command:",
          "zh-CN": "将在浏览器中打开 AccessKey 配置地址并打印后续命令：",
        });
    deps.output.result(data, { text: `${preview}\n${url}\n${paste}` });
    return { url, browserOpened: false };
  }

  // Print text before a slow OS opener can block it. JSON needs the opener's outcome.
  const result = { ...data, config: deps.settings.configName ?? "default" };
  if (deps.settings.output === "text") {
    deps.output.result(result, {
      text: localizeGuide(deps, {
        "en-US": `Open the AccessKey setup page in your browser:\n${url}\nAfter setup, replace the placeholders and run this command locally to save the pair:\n${paste}`,
        "zh-CN": `请在浏览器中打开 AccessKey 配置页面：\n${url}\n完成向导后，请替换占位符并在本地运行以下命令保存密钥对：\n${paste}`,
      }),
    });
  }

  let browserOpened = false;
  if (!options.noBrowser) {
    try {
      await openInBrowser(url, { timeoutMs: OPEN_WAIT_CAP_MS });
      browserOpened = true;
    } catch (error: unknown) {
      if (isOpenPathTimeout(error)) {
        deps.output.warning(
          localizeGuide(deps, {
            "en-US":
              "Could not confirm the browser opened: the system open command did not return in time. Open the setup URL manually if no tab appeared.",
            "zh-CN":
              "未能确认浏览器是否打开：系统打开命令超时未返回。若没有新标签页，请手动打开配置地址。",
          }),
        );
      } else {
        const reason = error instanceof Error ? error.message : String(error);
        deps.output.warning(
          localizeGuide(deps, {
            "en-US": `Could not open a browser automatically (${reason}). Open the setup URL manually.`,
            "zh-CN": `无法自动打开浏览器（${reason}）。请手动打开配置地址。`,
          }),
        );
      }
    }
  }

  if (deps.settings.output === "json") {
    deps.output.result({ ...result, browser_opened: browserOpened });
  }
  return { url, browserOpened };
}
