import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { BailianError, ExitCode } from "bailian-cli-core";

export type ReportMode = "direct" | "template" | "guided";
export function destination(file: string, mode: ReportMode = "guided") {
  return {
    path: resolve(file),
    mode,
    format: extname(file).toLowerCase() === ".pdf" ? "pdf" : "html",
  };
}
type Target = ReturnType<typeof destination>;
async function browser() {
  const paths =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : process.platform === "win32"
        ? [
            process.env.ProgramFiles,
            process.env["ProgramFiles(x86)"],
            process.env.LOCALAPPDATA,
          ].flatMap((base) =>
            base
              ? [
                  join(base, "Google/Chrome/Application/chrome.exe"),
                  join(base, "Microsoft/Edge/Application/msedge.exe"),
                ]
              : [],
          )
        : [];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir.startsWith("/"))
      for (const name of ["google-chrome", "chromium", "chromium-browser", "google-chrome-stable"])
        paths.push(join(dir, name));
  }
  for (const path of paths) {
    try {
      await access(path, constants.X_OK);
      if ((await lstat(path)).isDirectory()) continue;
      return path;
    } catch {
      continue;
    }
  }
  throw new BailianError(
    "PDF requires local Chrome or Chromium. Use --report file.html instead. / PDF 需要本机安装 Chrome 或 Chromium，也可用 --report file.html。",
    ExitCode.GENERAL,
  );
}
function fileError(path: string, error: unknown): never {
  const code = (error as NodeJS.ErrnoException)?.code;
  const message =
    code === "EEXIST"
      ? "File exists. Choose a new filename. / 文件已存在，请换一个文件名。"
      : code === "ENOENT"
        ? "Check the parent directory. / 请检查上级目录是否存在。"
        : "Check the output directory and permissions. / 请检查输出目录及写入权限。";
  throw new BailianError(`--report ${path} (${code ?? "I/O"}) ${message}`, ExitCode.GENERAL);
}
async function print(html: string, executable: string) {
  const folder = await mkdtemp(join(tmpdir(), "bailian-report-"));
  try {
    const source = join(folder, "report.html");
    const pdf = join(folder, "report.pdf");
    await writeFile(source, html, { mode: 0o600 });
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) =>
        /^(?:PATH|HOME|USER|LANG|TMPDIR|TEMP|TMP|LOCALAPPDATA|SystemRoot|WINDIR|USERPROFILE)$/i.test(
          name,
        ),
      ),
    );
    await promisify(execFile)(
      executable,
      [
        "--headless",
        "--disable-background-networking",
        "--disable-extensions",
        "--disable-sync",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-default-apps",
        "--host-resolver-rules=MAP * ~NOTFOUND",
        "--user-data-dir=" + join(folder, "profile"),
        "--no-pdf-header-footer",
        "--print-to-pdf=" + pdf,
        pathToFileURL(source).href,
      ],
      { timeout: 45000, windowsHide: true, env },
    );
    const bytes = await readFile(pdf);
    if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error();
    return bytes;
  } catch {
    throw new BailianError(
      "Local PDF printing failed. Check Chrome or use .html. / 本地 PDF 打印失败，请检查 Chrome 或使用 .html。",
      ExitCode.GENERAL,
    );
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}
// Reject unusable destinations before inference. Exclusive create also protects against races.
export async function prepareWriter(target: Target) {
  const { path } = target;
  try {
    const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (existing) throw Object.assign(new Error(), { code: "EEXIST" });
    await access(dirname(path), constants.W_OK);
  } catch (error) {
    fileError(path, error);
  }
  const executable = target.format === "pdf" ? await browser() : undefined;
  return async (html: string) => {
    const data = executable ? await print(html, executable) : html;
    try {
      await writeFile(path, data, { flag: "wx", mode: 0o600 });
    } catch (error) {
      fileError(path, error);
    }
  };
}
