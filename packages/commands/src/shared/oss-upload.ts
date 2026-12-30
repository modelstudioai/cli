import * as fs from "fs";
import { readFile } from "fs/promises";
import { basename } from "path";
import { BailianError, ExitCode, httpTransport, type Client } from "bailian-cli-core";
import { unwrapConsoleResponse } from "bailian-cli-core";

export const OSS_POLICY_API = "zeldaEasy.bmp.ossRpcService.getOssPostPolicy";

export interface OssUploadResult {
  fileKey: string;
  url: string;
}

interface OssPolicy {
  host: string;
  dir: string;
  accessid?: string;
  accessId?: string;
  policy: string;
  signature: string;
  securityToken?: string;
  stsSecurityToken?: string;
}

/** Mirror the console's file-name sanitizer: base ≤60 chars, ext ≤10, restricted charset. */
export function limitFileName(filename: string, maxLength = 60): string {
  const index = filename.lastIndexOf(".");
  let name = filename;
  let extension = "";
  if (index > 0) {
    extension = filename.slice(index);
    name = filename.slice(0, index);
  }
  const segments = name.split("/");
  const base = segments.pop() ?? name;
  const previous = segments.join("/");
  const limited = base.length > maxLength ? base.slice(0, maxLength) : base;
  const limitedExtension = extension.length > 10 ? extension.slice(0, 10) : extension;
  return `${previous ? `${previous}/` : ""}${(limited + limitedExtension).replace(
    /[^\w.\d_\u4e00-\u9fa5/-]/g,
    "",
  )}`;
}

/** Fetch an OSS post policy, upload the file and return the object key. */
export async function uploadToOss(
  client: Pick<Client, "console">,
  policyApi: string,
  data: Record<string, unknown>,
  filePath: string,
  prefix: string,
): Promise<OssUploadResult> {
  const policy = unwrapConsoleResponse(await client.console(policyApi, data)) as OssPolicy;
  if (!policy || typeof policy.host !== "string" || typeof policy.policy !== "string") {
    throw new BailianError(
      "OSS post policy is incomplete. / OSS 上传凭证不完整。",
      ExitCode.GENERAL,
    );
  }
  // The production policy host is protocol-relative ("//bucket.oss-cn-..."): browsers accept it in a
  // form action, fetch does not, so it is normalized to https here.
  const host = policy.host.startsWith("//") ? `https:${policy.host}` : policy.host;
  const directory = policy.dir ?? "";
  const key = `${directory}${prefix}${Date.now()}-${limitFileName(basename(filePath))}`
    .replace(/^[/\\]+/, "")
    .replace("//", "/");
  const accessKeyId = policy.accessid ?? policy.accessId;
  const securityToken = policy.securityToken ?? policy.stsSecurityToken;
  const form = new FormData();
  if (accessKeyId !== undefined) form.append("OSSAccessKeyId", accessKeyId);
  if (securityToken) form.append("x-oss-security-token", securityToken);
  form.append("policy", policy.policy);
  form.append("Signature", policy.signature);
  form.append("key", key);
  form.append("success_action_status", "200");
  // The CLI's supported runtimes stream from disk; keep the commands package importable on Node 18.
  const file =
    typeof fs.openAsBlob === "function"
      ? await fs.openAsBlob(filePath)
      : new Blob([await readFile(filePath)]);
  form.append("file", file, limitFileName(basename(filePath)));
  const response = await httpTransport.fetch(host, { method: "POST", body: form });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new BailianError(
      `Failed to upload ${basename(filePath)} to OSS (HTTP ${response.status}): ${body}`,
      ExitCode.GENERAL,
    );
  }
  return { fileKey: key, url: `${host}/${key}` };
}
