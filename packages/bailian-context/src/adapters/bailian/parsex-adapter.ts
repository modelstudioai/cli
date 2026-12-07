import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { parsexBaseUrl, parsexEndpoint } from "bailian-cli-core";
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
}

export class BailianParsexAdapter {
  private readonly transport: BailianTransport;

  constructor(transport: BailianTransport) {
    this.transport = transport;
  }

  /**
   * Read plain text files directly; invoke Bailian ParseX only for temporary complex
   * formats (PDF/PPTX/DOCX/images) that need immediate inspection without polluting KB.
   */
  async parseToMarkdown(filePath: string): Promise<ParsexResult> {
    if (isPlainTextFile(filePath)) {
      return {
        markdown: readFileSync(filePath, "utf-8"),
        usedParsex: false,
      };
    }

    const buf = readFileSync(filePath);
    const dataUri = `data:application/octet-stream;base64,${buf.toString("base64")}`;
    const url = parsexEndpoint(parsexBaseUrl("cn-beijing"), "parse", "submit");
    const resp = await this.transport.requestJson<{
      output?: { markdown?: string; text?: string };
      markdown?: string;
    }>({
      url,
      method: "POST",
      body: {
        file_name: basename(filePath),
        file_data: dataUri,
        output_format: "markdown",
      },
    });

    const markdown = resp.output?.markdown ?? resp.output?.text ?? resp.markdown;
    if (!markdown) {
      throw new ContextError(
        "BAILIAN_ERROR",
        `ParseX returned empty markdown for ${basename(filePath)}`,
        502,
      );
    }
    return { markdown, usedParsex: true };
  }
}
