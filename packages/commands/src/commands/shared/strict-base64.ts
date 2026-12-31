import { BailianError, ExitCode } from "bailian-cli-core";

const STANDARD_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Decode standard base64, rejecting invalid characters and illegal padding. */
export function decodeStrictBase64(value: string): Buffer {
  if (value.length % 4 !== 0 || !STANDARD_BASE64.test(value)) {
    throw invalidBase64();
  }
  const decoded = Buffer.from(value, "base64");
  if (decoded.toString("base64") !== value) throw invalidBase64();
  return decoded;
}

function invalidBase64(): BailianError {
  return new BailianError(
    "Invalid base64 audio data. / 音频数据不是合法的 base64。",
    ExitCode.GENERAL,
  );
}
