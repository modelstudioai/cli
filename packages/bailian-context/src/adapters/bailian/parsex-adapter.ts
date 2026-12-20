import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import {
  parsexBaseUrl,
  parsexEndpoint,
  type ParsexResultResponse,
  type ParsexSubmitRequest,
  type ParsexSubmitResponse,
} from "bailian-cli-core";
import { ContextError } from "../../shared/index.ts";
import type { BailianTransport } from "./client.ts";

const PLAIN_TEXT_EXTS = new Set([
  ".md",
  ".txt",
  ".json",
  ".yaml",
  ".yml",
  ".csv",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".go",
  ".rs",
  ".sh",
  ".sql",
]);

export function isPlainTextFile(filePath: string): boolean {
  return PLAIN_TEXT_EXTS.has(extname(filePath).toLowerCase());
}

export interface ParsexResult {
  markdown: string;
  usedParsex: boolean;
  bizId?: string;
}

export interface ParsexParseOptions {
  workspaceId?: string;
  fileUrl?: string;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  uploadLocalForUrl?: (filePath: string) => Promise<string>;
}

function extractMarkdownFromParsexData(data: Record<string, unknown>): string | undefined {
  if (typeof data["markdown"] === "string" && data["markdown"].trim()) {
    return data["markdown"];
  }
  if (typeof data["text"] === "string" && data["text"].trim()) {
    return data["text"];
  }
  const layouts = data["layouts"];
  if (Array.isArray(layouts)) {
    const parts = layouts
      .map((item) => {
        if (!item || typeof item !== "object") return "";
        const rec = item as Record<string, unknown>;
        return typeof rec["markdown"] === "string"
          ? rec["markdown"]
          : typeof rec["text"] === "string"
            ? rec["text"]
            : "";
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join("\n\n");
  }
  return undefined;
}

export class BailianParsexAdapter {
  private readonly transport: BailianTransport;
  private readonly getWorkspaceId?: () => string | undefined;
  private readonly defaultUploader?: (filePath: string) => Promise<string>;

  constructor(
    transport: BailianTransport,
    options: {
      getWorkspaceId?: () => string | undefined;
      uploadLocalForUrl?: (filePath: string) => Promise<string>;
    } = {},
  ) {
    this.transport = transport;
    this.getWorkspaceId = options.getWorkspaceId;
    this.defaultUploader = options.uploadLocalForUrl;
  }

  /**
   * Read plain text files directly; for temporary complex binary attachments (PDF/PPTX/DOCX/images),
   * follow Bailian ParseX's real two-step async protocol:
   *   1) Submit task (`POST .../parse/submit` with `file_url`) -> `data.biz_id`
   *   2) Poll result (`POST .../parse/result` with `biz_id`) until `data.status === "success"`
   */
  async parseToMarkdown(filePath: string, options: ParsexParseOptions = {}): Promise<ParsexResult> {
    if (isPlainTextFile(filePath)) {
      return {
        markdown: readFileSync(filePath, "utf-8"),
        usedParsex: false,
      };
    }

    const uploader = options.uploadLocalForUrl ?? this.defaultUploader;
    let fileUrl = options.fileUrl;
    if (!fileUrl && /^https?:\/\//i.test(filePath)) {
      fileUrl = filePath;
    }
    if (!fileUrl && uploader) {
      fileUrl = await uploader(filePath);
    }
    if (!fileUrl) {
      throw new ContextError(
        "BAILIAN_ERROR",
        `ParseX requires a reachable fileUrl or configured workspace file uploader for ${basename(filePath)}.`,
        400,
      );
    }

    const workspaceId = options.workspaceId ?? this.getWorkspaceId?.();
    if (!workspaceId) {
      throw new ContextError(
        "BAILIAN_ERROR",
        `Missing Bailian workspaceId for ParseX parsing of ${basename(filePath)}.`,
        400,
      );
    }

    const baseUrl = parsexBaseUrl(workspaceId);
    const ext = extname(filePath).replace(/^\./, "").toLowerCase() || undefined;
    const submitBody: ParsexSubmitRequest = {
      file_url: fileUrl,
      file_name: basename(filePath),
      file_name_extension: ext,
      output: {
        output_file_format: ["markdown"],
      },
    };

    const submitResp = await this.transport.requestJson<ParsexSubmitResponse>({
      url: parsexEndpoint(baseUrl, "parse", "submit"),
      meter: { kind: "source", operation: "parsex.submit" },
      method: "POST",
      body: submitBody,
    });

    const bizId = submitResp?.data?.biz_id;
    if (!bizId || typeof bizId !== "string") {
      throw new ContextError(
        "BAILIAN_ERROR",
        `ParseX submit response missing data.biz_id for ${basename(filePath)}.`,
        502,
      );
    }

    const maxAttempts = options.maxPollAttempts ?? 30;
    const pollIntervalMs = options.pollIntervalMs ?? 2000;
    const resultUrl = parsexEndpoint(baseUrl, "parse", "result");

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const resultResp = await this.transport.requestJson<ParsexResultResponse>({
        url: resultUrl,
        meter: { kind: "source", operation: "parsex.status" },
        method: "POST",
        body: { biz_id: bizId },
      });

      const status = resultResp?.data?.status;
      if (status === "success") {
        const markdown = extractMarkdownFromParsexData(
          resultResp.data as unknown as Record<string, unknown>,
        );
        if (!markdown) {
          throw new ContextError(
            "BAILIAN_ERROR",
            `ParseX succeeded (biz_id=${bizId}) but returned empty markdown.`,
            502,
          );
        }
        return { markdown, usedParsex: true, bizId };
      }

      if (status === "failed") {
        throw new ContextError(
          "BAILIAN_ERROR",
          `ParseX task ${bizId} failed: ${resultResp.data.message ?? resultResp.data.code ?? "unknown error"}`,
          502,
        );
      }

      if (attempt + 1 < maxAttempts && pollIntervalMs > 0) {
        await new Promise((r) => setTimeout(r, pollIntervalMs));
      }
    }

    throw new ContextError(
      "BAILIAN_ERROR",
      `ParseX task ${bizId} timed out after ${maxAttempts} polling attempts.`,
      504,
    );
  }
}
