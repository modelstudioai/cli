import { BailianError } from "bailian-cli-core";

export function plainTokenPlanKey(value: unknown): string {
  // Derived child keys use the sk-spd- prefix; personal keys use sk-sp-.
  if (typeof value !== "string" || !/^sk-spd?-[A-Za-z0-9._-]+$/.test(value))
    throw new BailianError(
      "Full Token Plan key unavailable. Verify remote state before retrying; do not create or reset again. / 未取得完整套餐密钥，请先回查远端状态，勿重复创建或重置。",
    );
  return value;
}

// Only redact potential credentials. Keep other provider diagnostics intact.
export function safeMessage(error: unknown, known?: string) {
  const raw = error instanceof Error ? error.message : String(error);
  const message = known ? raw.replaceAll(known, "[REDACTED]") : raw;
  return message.replace(
    /https?:\/\/[^\s"'<>]+|\bsk-[\w.*-]+|Bearer\s+\S+|(?:Token|(?:masked|plain)?api[_-]?key|cardNo|authorization|signature|access_token|refresh_token|authorization_code)["']?\s*[:=]\s*["']?(?:Bearer\s+)?[^\s"',}]+/gi,
    "[REDACTED]",
  );
}
