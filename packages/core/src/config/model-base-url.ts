import { createHash } from "node:crypto";
import { BailianError } from "../errors/base.ts";
import { ExitCode } from "../errors/codes.ts";
import type { ConfigFile } from "./schema.ts";

/** Before replacing or removing a key, drop only the URL issued with it. */
export function clearGeneratedModelConnection(file: ConfigFile) {
  if (file.base_url && file.base_url === file._model_key_origin?.workspaceOrigin)
    delete file.base_url;
  delete file._model_key_origin;
  delete file._model_key_request;
}

/**
 * Normalize a model-service base URL to its origin.
 * CLI endpoints append their own API paths, so user-provided paths, query
 * parameters, and fragments must not remain in the stored or resolved base URL.
 */
export function normalizeModelBaseUrl(input: unknown): string {
  if (typeof input !== "string") throw invalidModelBaseUrl(input);
  const trimmed = input.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw invalidModelBaseUrl(input);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw invalidModelBaseUrl(input);
  }

  return parsed.origin;
}

function invalidModelBaseUrl(input: unknown): BailianError {
  return new BailianError(
    `Invalid model base URL "${String(input)}".`,
    ExitCode.USAGE,
    "Use an absolute http(s) URL.",
  );
}

/** A regional inference default applies only to the key created alongside it. */
export function modelKeyOriginBinding(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** Only permit one public MaaS host label for the selected region, without URL components. */
export function workspaceEndpointOrigin(endpoint: unknown, region: string): string | undefined {
  if (typeof endpoint !== "string") return undefined;
  const host = endpoint
    .trim()
    .replace(/^https:\/\//i, "")
    .replace(/\/$/, "")
    .toLowerCase();
  const match = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.([a-z0-9-]+)\.maas\.aliyuncs\.com$/.exec(
    host,
  );
  if (!match || match[1] === "trial" || match[1] === "token-plan" || match[2] !== region)
    return undefined;
  return "https://" + host;
}
